package control

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// scriptedWorker is a harness process that says yes to everything and keeps what it was told,
// for the paths that start a real worker.
func scriptedWorker(t *testing.T) (command []string, log string) {
	t.Helper()
	dir := t.TempDir()
	log = filepath.Join(dir, "commands.jsonl")
	script := filepath.Join(dir, "worker.sh")
	body := `#!/bin/sh
while IFS= read -r line; do
	printf '%s\n' "$line" >> "` + log + `"
	id=${line#*\"id\":\"}
	id=${id%%\"*}
	printf '{"type":"response","id":"%s","ok":true,"data":{"conversations":[{"id":"7"}]}}\n' "$id"
done
`
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	return []string{"/bin/sh", script}, log
}

func promptsIn(log string) int {
	payload, _ := os.ReadFile(log)
	return strings.Count(string(payload), `"type":"prompt"`)
}

func countCommands(worker *fakeWorker, kind string) int {
	count := 0
	for _, command := range worker.asked() {
		if command.Type == kind {
			count++
		}
	}
	return count
}

func TestOneTimeRequestIsRefusedAndNothingIsKept(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Name: "CODE", OneTime: true,
	})
	answer := waitForSecretAnswer(t, worker, "s1")
	if !answer.Cancelled || answer.Queued || !answer.OneTime ||
		!strings.Contains(answer.Reason, "One-time values need a sandbox") {
		t.Fatalf("one-time answer = %+v", answer)
	}
	if pending := control.StateFor(Caller{}, "7").Pending; len(pending) != 0 {
		t.Errorf("refused one-time request became pending: %+v", pending)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("refused one-time request wrote the pending file: %v", err)
	}
}

func TestAnswerThatOwesARestartResumesAnIdleWorkspace(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	manager, err := sandbox.Open(context.Background(), sandbox.Options{
		DataDir: t.TempDir(), Driver: &fakeProxyDriver{fakeMicroDriver{Host: sandbox.NewHost(), workspace: t.TempDir()}},
	})
	if err != nil {
		t.Fatal(err)
	}
	command, log := scriptedWorker(t)
	control.opts.Sandbox = manager
	control.opts.WorkerCommand = command
	t.Cleanup(control.stopWorker)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.recordSecretsWithKind(nil, "", new(true), "worker")

	if !control.ResolveSecretOutcome(request.ID, SecretResolution{RestartRequired: true, RestartKind: "worker"}) {
		t.Fatal("answer should commit")
	}
	if control.SecretsRestart() {
		t.Error("the owed restart was not applied")
	}
	if got := promptsIn(log); got != 1 {
		t.Errorf("prompts to the restarted worker = %d, want 1", got)
	}
	if document, _ := readPendingFile(t, path); len(document.Continuations) != 0 {
		t.Errorf("continuation still owed: %+v", document.Continuations)
	}
}

func TestConcurrentDispatchStartsOneTurn(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.workerUp = false
	if !control.ResolveSecretOutcome(request.ID, SecretResolution{}) {
		t.Fatal("answer should commit")
	}
	control.workerUp = true

	// A restart holds the lock while two callers ask for the owed turns.
	control.lifecycle.Lock()
	var wait sync.WaitGroup
	for range 2 {
		wait.Go(func() { control.dispatchPendingContinuations(context.Background()) })
	}
	time.Sleep(50 * time.Millisecond)
	control.lifecycle.Unlock()
	wait.Wait()

	if got := countCommands(worker, "prompt"); got != 1 {
		t.Errorf("prompts = %d, want 1", got)
	}
}

func TestStopOrHideWhileAnAnswerIsBeingWrittenCancelsIt(t *testing.T) {
	stop := func(control *Control, _ *fakeWorker) error {
		return control.AbortBy(context.Background(), nil, "7")
	}
	hide := func(control *Control, worker *fakeWorker) error {
		worker.answer["conversations"] = map[string]any{"conversations": []protocol.ConversationInfo{}}
		return control.Hide(context.Background(), Caller{}, "7", true)
	}
	for name, cancel := range map[string]func(*Control, *fakeWorker) error{"stop": stop, "hide": hide} {
		for _, released := range []bool{false, true} {
			t.Run(name, func(t *testing.T) {
				control, worker, path := newPendingTestControl(t)
				request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
				claimed, ok := control.ClaimSecretRequest(request.ID)
				if !ok {
					t.Fatal("claim")
				}
				if err := cancel(control, worker); err != nil {
					t.Fatal(err)
				}
				if released {
					control.ReleaseSecretRequest(request.ID)
				} else if control.ResolveSecretClaim(claimed, SecretResolution{}) {
					t.Error("a cancelled request was still resolved")
				}
				if pending := control.StateFor(Caller{}, "7").Pending; len(pending) != 0 {
					t.Errorf("card survived: %+v", pending)
				}
				document, _ := readPendingFile(t, path)
				if len(document.Requests) != 0 || len(document.Continuations) != 0 {
					t.Errorf("records survived: %+v", document)
				}
				if got := countCommands(worker, "prompt"); got != 0 {
					t.Errorf("prompts = %d, want 0", got)
				}
			})
		}
	}
}

func TestStopBeforeAWaitingContinuationIsSentCancelsIt(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.lifecycle.Lock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		control.ResolveSecretOutcome(request.ID, SecretResolution{})
	}()
	time.Sleep(50 * time.Millisecond)
	if err := control.AbortBy(context.Background(), nil, "7"); err != nil {
		t.Fatal(err)
	}
	control.lifecycle.Unlock()
	<-done
	if got := countCommands(worker, "prompt"); got != 0 {
		t.Errorf("prompts = %d, want 0", got)
	}
}

func TestStopWhileAContinuationIsOnItsWayStopsTheTurn(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	worker.during = func(command protocol.Command) {
		if command.Type != "prompt" {
			return
		}
		if err := control.AbortBy(context.Background(), nil, "7"); err != nil {
			t.Error(err)
		}
	}
	if !control.ResolveSecretOutcome(request.ID, SecretResolution{}) {
		t.Fatal("answer should commit")
	}
	if got := countCommands(worker, "abort"); got != 2 {
		t.Errorf("aborts = %d, want the Stop and one for the turn it missed", got)
	}
}

func TestDrainKeepsPendingRequestsAndContinuations(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	answered := queueTestRequest(t, control, worker, "s1", "ANSWERED", false)
	control.workerUp = false
	if !control.ResolveSecretOutcome(answered.ID, SecretResolution{}) {
		t.Fatal("answer should commit")
	}
	control.workerUp = true
	queueTestRequest(t, control, worker, "s2", "WAITING", false)
	control.conversations = []protocol.ConversationInfo{{ID: "7", Running: true}}
	workspaces := NewWorkspaces(WorkspacesOptions{})
	workspaces.controls["w"] = control

	if err := workspaces.AbortAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !worker.ran("abort") {
		t.Fatal("the drain did not stop the run")
	}
	document, _ := readPendingFile(t, path)
	if len(document.Requests) != 1 || len(document.Continuations) != 1 {
		t.Errorf("drain changed durable records: %+v", document)
	}
}

// stuckProxyDriver substitutes through this process's proxy, and its sandbox cannot be stopped to
// take a change.
type stuckProxyDriver struct {
	fakeMicroDriver
	stops atomic.Int32
}

func (d *stuckProxyDriver) SecretProxyInControl() bool { return true }
func (d *stuckProxyDriver) Stop(context.Context, string) error {
	// Ends a runaway restart loop, so that the test fails instead of hanging.
	if d.stops.Add(1) > 5 {
		return nil
	}
	return errors.New("the sandbox will not stop")
}

func TestAFailedSandboxRestartIsNotRetriedWithoutEnd(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	driver := &stuckProxyDriver{restart: true}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	command, log := scriptedWorker(t)
	control.opts.Sandbox = manager
	control.opts.WorkerCommand = command
	t.Cleanup(control.Close)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.recordSecretsWithKind(nil, "", new(true), "worker")

	if !control.ResolveSecretOutcome(request.ID, SecretResolution{RestartRequired: true, RestartKind: "worker"}) {
		t.Fatal("answer should commit")
	}
	if got := driver.stops.Load(); got != 1 {
		t.Errorf("sandbox restart attempts = %d, want 1", got)
	}
	if !control.SecretsRestart() || promptsIn(log) != 0 {
		t.Errorf("restart owed = %t, prompts = %d; want the turn to wait", control.SecretsRestart(), promptsIn(log))
	}
	if document, _ := readPendingFile(t, path); len(document.Continuations) != 1 {
		t.Errorf("continuation was lost: %+v", document.Continuations)
	}
}

func TestAskingAgainKeepsOneCard(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	first := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	ask := func(id, conversation, description string) {
		control.handleSecretRequest(protocol.Frame{
			Type: "secret_request", ID: id, ConversationID: conversation, Name: "TOKEN", Description: description,
		})
		if answer := waitForSecretAnswer(t, worker, id); !answer.Queued {
			t.Fatalf("answer = %+v", answer)
		}
	}
	ask("s2", "7", "newer wording")
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].RequestID != first.ID || pending[0].Description != "newer wording" {
		t.Fatalf("pending = %+v", pending)
	}

	// A card somebody is answering is left as they see it.
	if _, ok := control.ClaimSecretRequest(first.ID); !ok {
		t.Fatal("claim")
	}
	ask("s3", "7", "too late")
	document, _ := readPendingFile(t, path)
	if len(document.Requests) != 1 || document.Requests[0].Description != "newer wording" {
		t.Fatalf("claimed request changed: %+v", document.Requests)
	}

	// Another conversation waits on its own card.
	ask("s4", "8", "elsewhere")
	if got := control.pendingSnapshot(); len(got) != 2 {
		t.Errorf("pending = %+v, want one per conversation", got)
	}
}

func TestTheWorkersOwnIDDiesWithItsProcess(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	command, _ := scriptedWorker(t)
	control.opts.WorkerCommand = command
	t.Cleanup(control.stopWorker)
	queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	if err := control.RestartWorker(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, ok := control.SecretPrompt("s1"); ok {
		t.Error("a new worker numbers from s1 again, so the old s1 must not find a request")
	}
}

func TestOpenStartsTheWorkspacesThatOweATurn(t *testing.T) {
	command, log := scriptedWorker(t)
	options := WorkspacesOptions{DataDir: t.TempDir(), WorkspacesDir: t.TempDir(), WorkerCommand: command,
		Model: "faux/m"}
	first := NewWorkspaces(options)
	if err := first.Open(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"owed", "waiting"} {
		if err := first.Add(Workspace{Name: name, Path: t.TempDir()}); err != nil {
			t.Fatal(err)
		}
		state := layout.State(options.DataDir, name)
		if err := os.MkdirAll(state, 0o700); err != nil {
			t.Fatal(err)
		}
		document := `{"version":1,"requests":[{"id":"r","conversationId":"7","name":"A"}],"continuations":[]}`
		if name == "owed" {
			document = `{"version":1,"requests":[],"continuations":[{"id":"c","conversationId":"7","name":"A","continuationKind":"queue"}]}`
		}
		if err := os.WriteFile(layout.Pending(state), []byte(document), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	first.Close()

	workspaces := NewWorkspaces(options)
	if err := workspaces.Open(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(workspaces.Close)
	deadline := time.Now().Add(5 * time.Second)
	for promptsIn(log) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if promptsIn(log) != 1 {
		t.Fatalf("prompts = %d, want the owed turn", promptsIn(log))
	}
	var started []string
	for _, workspace := range workspaces.List() {
		if workspaces.controlFor(workspace.Name) != nil {
			started = append(started, workspace.Name)
		}
	}
	if slices.Contains(started, "waiting") {
		t.Errorf("a workspace that owes nothing was started: %v", started)
	}
}
