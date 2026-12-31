package control

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

var pendingUUIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func newPendingTestControl(t *testing.T) (*Control, *fakeWorker, string) {
	t.Helper()
	dataDir := t.TempDir()
	state := layout.State(dataDir, "w")
	if err := os.MkdirAll(state, 0o700); err != nil {
		t.Fatal(err)
	}
	path := layout.Pending(state)
	worker := newFakeWorker()
	control := New(Options{
		Workspace:    Workspace{Name: "w", Path: t.TempDir()},
		DataDir:      dataDir,
		StoragePath:  filepath.Join(state, "session.sqlite"),
		PendingPath:  path,
		SettingsPath: layout.Settings(state),
	})
	control.worker = worker
	control.workerUp = true
	control.defaultModel = protocol.ModelBinding{Provider: "faux", ModelID: "m"}
	return control, worker, path
}

func reopenPendingControl(t *testing.T, dataDir, path string) (*Control, *fakeWorker) {
	t.Helper()
	worker := newFakeWorker()
	control := New(Options{
		Workspace:   Workspace{Name: "w", Path: t.TempDir()},
		DataDir:     dataDir,
		StoragePath: filepath.Join(filepath.Dir(path), "session.sqlite"),
		PendingPath: path,
	})
	control.worker = worker
	control.workerUp = true
	control.defaultModel = protocol.ModelBinding{Provider: "faux", ModelID: "m"}
	control.loadPending()
	return control, worker
}

func waitForSecretAnswer(t *testing.T, worker *fakeWorker, requestID string) protocol.Command {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		for _, command := range worker.asked() {
			if command.Type == "secret_answer" && command.SecretRequestID == requestID {
				return command
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("secret answer for %s was not sent", requestID)
	return protocol.Command{}
}

func readPendingFile(t *testing.T, path string) (pendingDocument, string) {
	t.Helper()
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var document pendingDocument
	if err := json.Unmarshal(payload, &document); err != nil {
		t.Fatal(err)
	}
	return document, string(payload)
}

func queueTestRequest(t *testing.T, control *Control, worker *fakeWorker, id, name string, oneTime bool) pendingRequest {
	t.Helper()
	frame := protocol.Frame{
		Type: "secret_request", ID: id, ConversationID: "7", Name: name,
		Description: "desc " + name, Hosts: []string{"api.example.com"},
		Substitution: &protocol.Substitution{Headers: true, Query: true},
		Placeholder:  "123456789", Format: "9 digits", OneTime: oneTime,
	}
	if oneTime {
		// The worker's one-time asks are refused until something can deliver one, so the
		// queue's own handling of such a record is tested by storing it directly.
		if _, refusal := control.persistPendingRequest(frame, "request", true); refusal != "" {
			t.Fatal(refusal)
		}
	} else {
		control.handleSecretRequest(frame)
		answer := waitForSecretAnswer(t, worker, id)
		if !answer.Queued || answer.Cancelled || answer.OneTime || answer.SecretAction != "request" {
			t.Fatalf("queued answer = %+v", answer)
		}
	}
	pending := control.StateFor(Caller{}, "7").Pending
	for _, item := range pending {
		if item.Name == name {
			return pendingRequest{
				ID: item.RequestID, ConversationID: item.ConversationID, Action: item.Action,
				Name: item.Name, Description: item.Description, Hosts: item.Hosts,
				Substitution: item.Substitution, Placeholder: item.Placeholder, Format: item.Format,
				Existing: item.Existing, OneTime: item.OneTime, Scope: item.Scope,
				RevealsGlobal: item.RevealsGlobal,
			}
		}
	}
	t.Fatalf("pending request %s not in state: %+v", name, pending)
	return pendingRequest{}
}

func TestQueuedRequestPersistsBeforeAckAndHydratesState(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	unwatched := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	if !pendingUUIDPattern.MatchString(unwatched.ID) || unwatched.ID == "s1" {
		t.Fatalf("request id should be a control uuid, got %q", unwatched.ID)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("pending file mode = %o, want 600", info.Mode().Perm())
	}
	document, raw := readPendingFile(t, path)
	if document.Version != pendingFileVersion || len(document.Requests) != 1 || len(document.Continuations) != 0 {
		t.Fatalf("pending document = %+v", document)
	}
	request := document.Requests[0]
	if request.ID != unwatched.ID || request.ConversationID != "7" || request.Action != "request" ||
		request.Name != "TOKEN" || request.Hosts[0] != "api.example.com" || request.Placeholder != "123456789" {
		t.Errorf("persisted request = %+v", request)
	}
	for _, forbidden := range []string{`"value"`, "expiresAt", `"ttl"`, "taskId"} {
		if strings.Contains(raw, forbidden) {
			t.Errorf("pending file carries deferred or value field %s: %s", forbidden, raw)
		}
	}
	state := control.StateFor(Caller{}, "7")
	if len(state.Pending) != 1 || !state.Pending[0].Queued || state.Pending[0].RequestID != unwatched.ID {
		t.Fatalf("state pending = %+v", state.Pending)
	}

	// A fresh process hydrates the same pending list and generates sorted ids.
	dataDir := control.opts.DataDir
	reopened, reopenedWorker := reopenPendingControl(t, dataDir, path)
	if got := reopened.StateFor(Caller{}, "7").Pending; len(got) != 1 || got[0].RequestID != unwatched.ID {
		t.Fatalf("reopened state pending = %+v", got)
	}
	if _, ok := reopened.SecretPrompt(unwatched.ID); !ok {
		t.Fatal("reopened control should still offer the pending request")
	}
	second := queueTestRequest(t, reopened, reopenedWorker, "s2", "SECOND", false)
	document, _ = readPendingFile(t, path)
	if len(document.Requests) != 2 || document.Requests[0].ID > document.Requests[1].ID {
		t.Fatalf("pending file order = %+v, want sorted ids", document.Requests)
	}
	if second.ID == unwatched.ID {
		t.Fatal("two requests shared a request id")
	}
	snapshot := reopened.StateFor(Caller{}, "7").Pending
	if len(snapshot) != 2 || snapshot[0].RequestID > snapshot[1].RequestID {
		t.Fatalf("state pending order = %+v, want sorted ids", snapshot)
	}
}

func TestHiddenAndSubagentSecretRequestsAreRefusedWithoutCard(t *testing.T) {
	for _, test := range []struct {
		name       string
		info       protocol.ConversationInfo
		wantReason string
	}{
		{"hidden", protocol.ConversationInfo{ID: "7", Hidden: true}, "hidden"},
		{"subagent", protocol.ConversationInfo{ID: "7", Parent: "1"}, "subagent"},
	} {
		t.Run(test.name, func(t *testing.T) {
			control, worker, path := newPendingTestControl(t)
			control.conversations = []protocol.ConversationInfo{test.info}
			control.handleSecretRequest(protocol.Frame{
				Type: "secret_request", ID: "s1", ConversationID: "7", Name: "TOKEN",
			})
			answer := waitForSecretAnswer(t, worker, "s1")
			if !answer.Cancelled || !strings.Contains(answer.Reason, test.wantReason) {
				t.Fatalf("refusal = %+v", answer)
			}
			if pending := control.StateFor(Caller{}, "7").Pending; len(pending) != 0 {
				t.Fatalf("refused request became pending: %+v", pending)
			}
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Errorf("refused request should not write pending file: %v", err)
			}
		})
	}
}

func TestCorruptOrUnknownPendingFileIsLeftUntouched(t *testing.T) {
	for _, test := range []struct {
		name    string
		payload string
	}{
		{"corrupt", `{"version":1,"requests":`},
		{"unknown version", `{"version":2,"requests":[],"continuations":[]}`},
		{"duplicate ids", `{"version":1,"requests":[{"id":"a","conversationId":"7","name":"A"},{"id":"a","conversationId":"7","name":"B"}],"continuations":[]}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			control, worker, path := newPendingTestControl(t)
			if err := os.WriteFile(path, []byte(test.payload), 0o600); err != nil {
				t.Fatal(err)
			}
			control.loadPending()
			control.handleSecretRequest(protocol.Frame{
				Type: "secret_request", ID: "s1", ConversationID: "7", Name: "TOKEN",
			})
			answer := waitForSecretAnswer(t, worker, "s1")
			if !answer.Cancelled || answer.Queued || !strings.Contains(answer.Reason, "save") {
				t.Fatalf("refusal = %+v", answer)
			}
			after, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if string(after) != test.payload {
				t.Errorf("corrupt pending file changed: %s", after)
			}
			if len(control.StateFor(Caller{}, "7").Pending) != 0 {
				t.Error("corrupt file should not expose pending requests")
			}
		})
	}
}

func TestMissingStateFolderRefusesPersistWithoutRecreatingIt(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	folder := filepath.Dir(path)
	if err := os.RemoveAll(folder); err != nil {
		t.Fatal(err)
	}
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Name: "TOKEN",
	})
	answer := waitForSecretAnswer(t, worker, "s1")
	if !answer.Cancelled || answer.Queued {
		t.Fatalf("purged folder should refuse the request: %+v", answer)
	}
	if _, err := os.Stat(folder); !os.IsNotExist(err) {
		t.Errorf("pending persistence recreated the purged state folder: %v", err)
	}
}

func TestClaimAndCancelAreAtomic(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.workerUp = false

	first, ok := control.ClaimSecretRequest(request.ID)
	if !ok || first.RequestID != request.ID {
		t.Fatalf("first claim = %+v, %v", first, ok)
	}
	if _, ok := control.ClaimSecretRequest(request.ID); ok {
		t.Fatal("a claimed request cannot be claimed twice")
	}
	if _, ok := control.SecretPrompt(request.ID); ok {
		t.Fatal("a claimed request is not offered to another answer")
	}
	control.ReleaseSecretRequest(request.ID)
	claimed, ok := control.ClaimSecretRequest(request.ID)
	if !ok {
		t.Fatal("releasing the claim makes the request answerable again")
	}
	if claimed.ClaimToken == "" {
		t.Fatal("a claim should carry a token for its commit")
	}
	if control.ResolveSecretClaim(SecretPrompt{RequestID: claimed.RequestID}, SecretResolution{Cancelled: true}) {
		t.Fatal("a claim without its token cannot commit")
	}
	if !control.ResolveSecretClaim(claimed, SecretResolution{Cancelled: true, Reason: "the user cancelled"}) {
		t.Fatal("the claim holder should commit its answer")
	}

	raced := queueTestRequest(t, control, worker, "s2", "RACED", false)
	control.workerUp = false
	var results [2]bool
	start := make(chan struct{})
	var wait sync.WaitGroup
	wait.Add(2)
	go func() {
		defer wait.Done()
		<-start
		results[0] = control.ResolveSecretOutcome(raced.ID, SecretResolution{Cancelled: true, Reason: "the user cancelled"})
	}()
	go func() {
		defer wait.Done()
		<-start
		results[1] = control.ResolveSecretOutcome(raced.ID, SecretResolution{Cancelled: true, Reason: "the user cancelled"})
	}()
	close(start)
	wait.Wait()
	if results[0] == results[1] {
		t.Fatalf("exactly one claim should win, got %v", results)
	}
	if len(control.StateFor(Caller{}, "7").Pending) != 0 {
		t.Error("claim winner should remove the pending request")
	}
}

func TestOneTimeAnswerRecordsQueueContinuationAndFailsClosedOnRecovery(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "OTP", true)
	control.workerUp = false
	if !control.ResolveSecretOutcome(request.ID, SecretResolution{
		Action: "request", OneTime: true, Active: true,
		Placeholder: "$ACORND_OTP_PLACEHOLDER", Hosts: []string{"api.example.com"},
		Substitution: &protocol.Substitution{Headers: true, Body: true},
		Format:       "6 digits",
	}) {
		t.Fatal("one-time answer should commit")
	}
	document, raw := readPendingFile(t, path)
	if len(document.Requests) != 0 || len(document.Continuations) != 1 {
		t.Fatalf("pending document = %+v", document)
	}
	continuation := document.Continuations[0]
	if continuation.ID != request.ID || continuation.Action != "request" ||
		continuation.ContinuationKind != "queue" || !continuation.OneTime ||
		continuation.Placeholder != "$ACORND_OTP_PLACEHOLDER" || continuation.Format != "6 digits" ||
		len(continuation.Hosts) != 1 || continuation.Substitution == nil || !continuation.Substitution.Body {
		t.Errorf("one-time continuation = %+v", continuation)
	}
	for _, forbidden := range []string{"value", "expiresAt", `"ttl"`, "taskId", "restartRequired", "restartKind"} {
		if strings.Contains(raw, forbidden) {
			t.Errorf("one-time continuation carries %q: %s", forbidden, raw)
		}
	}

	// A gateway restart has no live grant: the recovered continuation fails closed.
	reopened, reopenedWorker := reopenPendingControl(t, control.opts.DataDir, path)
	reopened.dispatchPendingContinuations(context.Background())
	prompt := findPromptCommand(reopenedWorker, "7")
	if prompt == nil {
		t.Fatal("recovered one-time continuation did not dispatch")
	}
	if !strings.Contains(prompt.Text, "no longer available") || !strings.Contains(prompt.Text, "gateway restarted") ||
		strings.Contains(prompt.Text, "active for one use") {
		t.Errorf("recovered one-time continuation = %q", prompt.Text)
	}
	if document, _ := readPendingFile(t, path); len(document.Continuations) != 0 {
		t.Errorf("dispatched continuation stayed on disk: %+v", document.Continuations)
	}
}

func TestOneTimeLiveContinuationUsesLiveWordingAndPendingSurvivesRestart(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "OTP", true)
	control.workerUp = false
	if !control.ResolveSecretOutcome(request.ID, SecretResolution{
		Action: "request", OneTime: true, Active: true,
		Placeholder: "654321", Hosts: []string{"api.example.com"},
		Substitution: &protocol.Substitution{Headers: true, Query: true},
		Format:       "6 digits",
	}) {
		t.Fatal("one-time answer should commit")
	}
	control.workerUp = true
	control.dispatchPendingContinuations(context.Background())
	prompt := findPromptCommand(worker, "7")
	if prompt == nil {
		t.Fatal("live one-time continuation did not dispatch")
	}
	for _, want := range []string{"active for one use", "654321", "api.example.com", "headers and query", "6 digits", "consumed by the first substitution"} {
		if !strings.Contains(prompt.Text, want) {
			t.Errorf("live one-time prompt missing %q: %q", want, prompt.Text)
		}
	}
	// An unanswered one-time request itself survives a restart.
	second, secondWorker, secondPath := newPendingTestControl(t)
	queued := queueTestRequest(t, second, secondWorker, "s2", "CODE", true)
	reopened, _ := reopenPendingControl(t, second.opts.DataDir, secondPath)
	pending := reopened.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || !pending[0].OneTime || pending[0].RequestID != queued.ID {
		t.Fatalf("one-time pending after restart = %+v", pending)
	}
	if reopened.ResolveSecretOutcome(queued.ID, SecretResolution{OneTime: true, Active: false}) != true {
		t.Fatal("surviving one-time request should still answer after restart")
	}
}

func TestWorkerDeathPreservesDurablePendingAndContinuations(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	queuedSet := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	queuedOneTime := queueTestRequest(t, control, worker, "s2", "OTP", true)
	control.recordSecretsWithKind(nil, "", new(true), "worker")
	if !control.ResolveSecretOutcome(queuedSet.ID, SecretResolution{
		RestartRequired: true, RestartKind: "worker",
	}) {
		t.Fatal("answer should commit")
	}
	control.workerFailed(worker, errors.New("exit status 1"))
	if control.WorkerUp() {
		t.Fatal("worker should be down")
	}
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].RequestID != queuedOneTime.ID || !pending[0].OneTime {
		t.Fatalf("worker death changed pending: %+v", pending)
	}
	document, _ := readPendingFile(t, path)
	if len(document.Requests) != 1 || len(document.Continuations) != 1 ||
		document.Continuations[0].ContinuationKind != "restart" {
		t.Fatalf("worker death changed durable records: %+v", document)
	}
}

func TestStopAndHideCancelPendingAndContinuations(t *testing.T) {
	for _, action := range []string{"stop", "hide"} {
		t.Run(action, func(t *testing.T) {
			control, worker, path := newPendingTestControl(t)
			first := queueTestRequest(t, control, worker, "s1", "FIRST", false)
			queued := queueTestRequest(t, control, worker, "s2", "OTP", true)
			control.workerUp = false
			if !control.ResolveSecretOutcome(first.ID, SecretResolution{}) {
				t.Fatal("answer should store a queue continuation")
			}
			control.workerUp = true
			if action == "stop" {
				if err := control.AbortBy(context.Background(), nil, "7"); err != nil {
					t.Fatal(err)
				}
			} else {
				worker.answer["conversations"] = map[string]any{"conversations": []protocol.ConversationInfo{}}
				if err := control.Hide(context.Background(), Caller{}, "7", true); err != nil {
					t.Fatal(err)
				}
			}
			if pending := control.StateFor(Caller{}, "7").Pending; len(pending) != 0 {
				t.Fatalf("%s left pending requests: %+v", action, pending)
			}
			document, _ := readPendingFile(t, path)
			if len(document.Requests) != 0 || len(document.Continuations) != 0 {
				t.Fatalf("%s left durable records: %+v", action, document)
			}
			_ = queued
		})
	}
}

func TestQueueAndRestartContinuationsRecoverWithRightWording(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	set := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	control.workerUp = false
	if !control.ResolveSecretOutcome(set.ID, SecretResolution{Scope: "workspace"}) {
		t.Fatal("set answer should commit")
	}
	remove := queueTestRequest(t, control, worker, "s2", "GLOBAL_TOKEN", false)
	if control.ResolveSecretOutcome(remove.ID, SecretResolution{
		Action: "remove", Scope: "global", RestartRequired: false,
	}) != true {
		t.Fatal("remove answer should commit")
	}
	control.workerUp = true
	control.dispatchPendingContinuations(context.Background())
	prompt := findPromptCommand(worker, "7")
	if prompt == nil {
		t.Fatal("queue continuations did not dispatch")
	}
	if !strings.Contains(prompt.Text, "the secret TOKEN is now available") ||
		!strings.Contains(prompt.Text, "the global secret GLOBAL_TOKEN was removed") ||
		strings.Contains(prompt.Text, "now available to commands in the sandbox. Continue the task you were doing before you requested it. Use the environment variable GLOBAL_TOKEN") {
		t.Errorf("queue continuation prompt = %q", prompt.Text)
	}
}

// The owed restart can land between applying an answer and recording it, so nothing later would
// dispatch the restart continuation: recording the answer does.
func TestRestartContinuationDispatchesWhenTheRestartAlreadyLanded(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	request := queueTestRequest(t, control, worker, "s1", "TOKEN", false)
	if !control.ResolveSecretOutcome(request.ID, SecretResolution{RestartRequired: true, RestartKind: "worker"}) {
		t.Fatal("answer should commit")
	}
	if findPromptCommand(worker, "7") == nil {
		t.Fatal("the restart continuation did not dispatch")
	}
	if document, _ := readPendingFile(t, path); len(document.Continuations) != 0 {
		t.Errorf("dispatched continuation stayed on disk: %+v", document.Continuations)
	}
}

func TestRemoveQueueRecordsBackingContinuation(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	hosts := []string{"api.example.com"}
	control.opts.Vault = vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v",
		Hosts: &hosts, Placeholder: new("111111111"),
	})
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Action: "remove", Name: "TOKEN",
	})
	answer := waitForSecretAnswer(t, worker, "s1")
	if !answer.Queued || answer.SecretAction != "remove" || answer.Cancelled {
		t.Fatalf("remove queued answer = %+v", answer)
	}
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].Action != "remove" || pending[0].Scope != "global" {
		t.Fatalf("remove pending = %+v", pending)
	}
	control.workerUp = false
	if !control.ResolveSecretOutcome(pending[0].RequestID, SecretResolution{
		Action: "remove", Scope: "global", RevealsGlobal: false, RestartRequired: false, Removed: true,
	}) {
		t.Fatal("remove answer should commit")
	}
	document, raw := readPendingFile(t, path)
	if len(document.Continuations) != 1 || document.Continuations[0].Action != "remove" ||
		document.Continuations[0].Scope != "global" || document.Continuations[0].ContinuationKind != "queue" {
		t.Fatalf("remove continuation = %+v", document.Continuations)
	}
	if strings.Contains(raw, "value") || strings.Contains(raw, "expiresAt") {
		t.Errorf("remove pending file carried forbidden field: %s", raw)
	}
	reopened, reopenedWorker := reopenPendingControl(t, control.opts.DataDir, path)
	reopened.dispatchPendingContinuations(context.Background())
	prompt := findPromptCommand(reopenedWorker, "7")
	if prompt == nil || !strings.Contains(prompt.Text, "the global secret TOKEN was removed and is no longer available in every workspace") {
		t.Fatalf("remove continuation prompt = %+v", prompt)
	}
}

func TestRemoveQueueMarksWorkspaceOverrideRevealingGlobal(t *testing.T) {
	control, worker, _ := newPendingTestControl(t)
	hosts := []string{"api.example.com"}
	store := vaultWith(t,
		vault.Upsert{Name: "TOKEN", Scope: vault.Global, Description: "global", Value: "g", Hosts: &hosts},
		vault.Upsert{Name: "TOKEN", Scope: vault.Workspace, Workspace: control.opts.Workspace.Path, Description: "local", Value: "w", Hosts: &hosts},
	)
	control.opts.Vault = store
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Action: "remove", Name: "TOKEN",
	})
	answer := waitForSecretAnswer(t, worker, "s1")
	if !answer.Queued || answer.SecretAction != "remove" || answer.Cancelled {
		t.Fatalf("remove queued answer = %+v", answer)
	}
	pending := control.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].Scope != "workspace" || !pending[0].RevealsGlobal {
		t.Fatalf("remove pending = %+v", pending)
	}
}

func findPromptCommand(worker *fakeWorker, conversationID string) *protocol.Command {
	for _, command := range worker.asked() {
		if command.Type == "prompt" && command.ConversationID == conversationID {
			copied := command
			return &copied
		}
	}
	return nil
}

// The card stays where the agent asked and ends as one line, also after a restart. The record
// that does that never holds the value.
func TestAnsweredRequestKeepsItsPlaceAndOutcomeWithoutTheValue(t *testing.T) {
	control, worker, path := newPendingTestControl(t)
	ask := func(id, name, call string) string {
		control.handleSecretRequest(protocol.Frame{
			Type: "secret_request", ID: id, ConversationID: "7", ToolCallID: call, Name: name,
			Description: "d", Hosts: []string{"api.example.com"},
		})
		waitForSecretAnswer(t, worker, id)
		for _, item := range control.StateFor(Caller{}, "7").Pending {
			if item.Name == name {
				if item.ToolCallID != call {
					t.Fatalf("pending tool call = %q, want %q", item.ToolCallID, call)
				}
				return item.RequestID
			}
		}
		t.Fatalf("%s is not pending", name)
		return ""
	}

	saved := ask("s1", "SAVED", "call-1")
	cancelled := ask("s2", "CANCELLED", "call-2")
	ask("s3", "STOPPED", "call-3")
	for id, outcome := range map[string]SecretResolution{saved: {Scope: "workspace"}, cancelled: {Cancelled: true}} {
		prompt, ok := control.ClaimSecretRequest(id)
		if !ok || !control.ResolveSecretClaim(prompt, outcome) {
			t.Fatalf("could not resolve %s", id)
		}
	}
	control.cancelSecrets("7")

	reopened, _ := reopenPendingControl(t, control.opts.DataDir, path)
	got := map[string]string{}
	for _, item := range reopened.StateFor(Caller{}, "7").AnsweredSecrets {
		got[item.Name+" "+item.ToolCallID] = item.Outcome
	}
	want := map[string]string{"SAVED call-1": "saved", "CANCELLED call-2": "cancelled", "STOPPED call-3": "cancelled"}
	if !maps.Equal(got, want) {
		t.Fatalf("answered = %v, want %v", got, want)
	}
	if _, raw := readPendingFile(t, path); strings.Contains(raw, "value") {
		t.Fatalf("the queue file must hold no value: %s", raw)
	}
}

func TestAnsweredRequestsAreBoundedAndNeedACardAndAPlace(t *testing.T) {
	control, _, _ := newPendingTestControl(t)
	control.pendingMu.Lock()
	control.rememberAnsweredLocked(pendingRequest{ID: "no-place"}, outcomeSaved)
	control.rememberAnsweredLocked(pendingRequest{ID: "one-time", ToolCallID: "c", OneTime: true}, outcomeSaved)
	control.rememberAnsweredLocked(pendingRequest{ID: "remove", ToolCallID: "c", Action: "remove"}, outcomeSaved)
	for index := range answeredLimit + 1 {
		control.rememberAnsweredLocked(pendingRequest{ID: strconv.Itoa(index), ToolCallID: "c"}, outcomeSaved)
	}
	control.pendingMu.Unlock()
	answered := control.answeredSnapshot()
	if len(answered) != answeredLimit || answered[0].RequestID != "1" {
		t.Fatalf("kept %d, first %q", len(answered), answered[0].RequestID)
	}
}
