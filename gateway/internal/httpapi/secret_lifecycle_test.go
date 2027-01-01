package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

// queuedFixture is a room with an admin owner and a guest, a vault, and a worker that has asked
// for the frames the test names.
type queuedFixture struct {
	memberFixture
	ctl           *control.Control
	store         *vault.Store
	ids           map[string]string
	dataDir       string
	workspacePath string
	prompts       string
}

func newQueuedFixture(t *testing.T, frames ...protocol.Frame) queuedFixture {
	t.Helper()
	return newSeededQueuedFixture(t, nil, frames...)
}

// newSeededQueuedFixture lets a test fill the room's vault before the worker asks.
func newSeededQueuedFixture(t *testing.T, seed func(*vault.Store, string), frames ...protocol.Frame) queuedFixture {
	t.Helper()
	binaryPath, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(frames)
	if err != nil {
		t.Fatal(err)
	}
	prompts := filepath.Join(t.TempDir(), "prompts.jsonl")
	t.Setenv("ACORND_TEST_SECRET_WORKER", "1")
	t.Setenv("ACORND_TEST_SECRET_FRAMES", string(encoded))
	t.Setenv("ACORND_TEST_SECRET_PROMPTS", prompts)
	t.Setenv("ACORND_TEST_WORKER_BIN", binaryPath)
	script := filepath.Join(t.TempDir(), "worker.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexec \"$ACORND_TEST_WORKER_BIN\" -test.run='^TestSecretWorkerHelper$'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := vault.Open(t.TempDir() + "/secrets.json")
	if err != nil {
		t.Fatal(err)
	}
	// A global entry gives the removal frames something to remove.
	hosts := []string{"api.example.com"}
	if _, err := store.Upsert(vault.Upsert{Name: "OLD", Scope: vault.Global, Description: "d", Value: "old-value", Hosts: &hosts}); err != nil {
		t.Fatal(err)
	}

	members := newMemberFixture(t)
	dataDir, workspacePath := t.TempDir(), t.TempDir()
	if seed != nil {
		seed(store, workspacePath)
	}
	members.workspaces = control.NewWorkspaces(control.WorkspacesOptions{
		DataDir: dataDir, AdminEmail: "me@example.com", Vault: store, WorkerCommand: []string{script},
	})
	if err := members.workspaces.Add(control.Workspace{
		Name: "house", Path: workspacePath, Kind: control.KindRoom,
		Members: []control.Member{{Email: "me@example.com", Role: control.RoleOwner}},
	}); err != nil {
		t.Fatal(err)
	}
	members.addGuest(t, "me@example.com", "house", "ana@example.com")
	ctl, err := members.workspaces.Ensure(t.Context(), "house")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(members.workspaces.Close)
	subscription, err := ctl.Subscribe(t.Context(), control.Caller{Admin: true}, "7")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ctl.Unsubscribe(subscription.ID) })
	names := make([]string, 0, len(frames))
	for _, frame := range frames {
		names = append(names, frame.Name)
	}
	return queuedFixture{
		memberFixture: members, ctl: ctl, store: store, dataDir: dataDir,
		workspacePath: workspacePath, prompts: prompts,
		ids: waitForSecretPrompts(t, ctl, names...),
	}
}

func ask(id, name string) protocol.Frame {
	return protocol.Frame{Type: "secret_request", ID: id, ConversationID: "7", Name: name, Description: "d", Hosts: []string{"api.example.com"}}
}

func (f queuedFixture) answer(t *testing.T, email, id, body string) *httptest.ResponseRecorder {
	t.Helper()
	return do(t, f.as(t, email), http.MethodPost, "/api/workspaces/house/conversations/7/secrets/"+id, body)
}

// waitForPrompt waits for the automatic turn the gateway starts after an answer.
func (f queuedFixture) waitForPrompt(t *testing.T, text string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		sent, _ := os.ReadFile(f.prompts)
		if strings.Contains(string(sent), text) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no prompt with %q: %s", text, sent)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f queuedFixture) stored(t *testing.T, name string) []vault.Entry {
	t.Helper()
	entries, err := f.store.Resolve(f.workspacePath)
	if err != nil {
		t.Fatal(err)
	}
	var found []vault.Entry
	for _, entry := range entries {
		if entry.Name == name {
			found = append(found, entry)
		}
	}
	return found
}

func (f queuedFixture) assertPending(t *testing.T, id string) {
	t.Helper()
	// SecretPrompt offers only an unclaimed request, so this also proves a refusal let go of it.
	if _, ok := f.ctl.SecretPrompt(id); !ok {
		t.Errorf("request %s should still be pending and unclaimed", id)
	}
}

func assertRefused(t *testing.T, recorder *httptest.ResponseRecorder, status int, sentence string) {
	t.Helper()
	if recorder.Code != status || !strings.Contains(recorder.Body.String(), sentence) {
		t.Errorf("answer = %d %q, want %d %q", recorder.Code, recorder.Body.String(), status, sentence)
	}
}

func TestOnlyTheAdminAnswersAQueuedRequestIntoTheGlobalVault(t *testing.T) {
	fixture := newQueuedFixture(t, ask("s1", "TOKEN"), ask("s2", "OTHER"))
	id := fixture.ids["r1"]
	global := `{"value":"g-value","scope":"global"}`

	assertRefused(t, fixture.answer(t, "ana@example.com", id, global), http.StatusForbidden,
		"only the admin can add or change global secrets")
	fixture.assertPending(t, id)
	if len(fixture.stored(t, "TOKEN")) != 0 {
		t.Fatal("a refused answer wrote the vault")
	}
	assertRefused(t, fixture.answer(t, "bo@example.com", id, global), http.StatusNotFound, "no workspace")

	if recorder := fixture.answer(t, "me@example.com", id, global); recorder.Code != http.StatusOK {
		t.Fatalf("admin global answer = %d %s", recorder.Code, recorder.Body.String())
	}
	if entries := fixture.stored(t, "TOKEN"); len(entries) != 1 || entries[0].Scope != vault.Global {
		t.Errorf("stored = %+v", entries)
	}
	// A guest answers the workspace's own.
	if recorder := fixture.answer(t, "ana@example.com", fixture.ids["r2"], `{"value":"w-value"}`); recorder.Code != http.StatusOK {
		t.Fatalf("guest workspace answer = %d %s", recorder.Code, recorder.Body.String())
	}
	if entries := fixture.stored(t, "OTHER"); len(entries) != 1 || entries[0].Scope != vault.Workspace {
		t.Errorf("stored = %+v", entries)
	}
}

func TestAQueuedAnswerStoresAndStartsANewTurn(t *testing.T) {
	fixture := newQueuedFixture(t, ask("s1", "TOKEN"))
	id := fixture.ids["r1"]

	// The worker's own id is not a request id: it repeats from one worker process to the next.
	assertRefused(t, fixture.answer(t, "me@example.com", "s1", `{"value":"v"}`), http.StatusNotFound, "no secret request is waiting")
	assertRefused(t, do(t, fixture.as(t, "me@example.com"), http.MethodPost,
		"/api/workspaces/house/conversations/8/secrets/"+id, `{"value":"v"}`), http.StatusNotFound, "for this conversation")
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{`), http.StatusBadRequest, "invalid JSON")
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"action":"rename","value":"v"}`), http.StatusBadRequest, `"request" or "remove"`)
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"action":"remove"}`), http.StatusBadRequest, "not a removal")
	fixture.assertPending(t, id)

	recorder := fixture.answer(t, "me@example.com", id, `{"action":"request","value":"queued-value"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"action":"request"`) {
		t.Fatalf("answer = %d %s", recorder.Code, recorder.Body.String())
	}
	if strings.Contains(recorder.Body.String(), "queued-value") {
		t.Errorf("the response carries the value: %s", recorder.Body.String())
	}
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"value":"again"}`), http.StatusNotFound, "no secret request is waiting")
	if entries := fixture.stored(t, "TOKEN"); len(entries) != 1 || entries[0].Value != "queued-value" {
		t.Errorf("stored = %+v", entries)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		sent, _ := os.ReadFile(fixture.prompts)
		if strings.Contains(string(sent), "Automatic continuation") {
			if strings.Contains(string(sent), "queued-value") {
				t.Errorf("the continuation carries the value: %s", sent)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("no continuation reached the worker")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func removal(id, name string) protocol.Frame {
	frame := ask(id, name)
	frame.Action = "remove"
	return frame
}

// A global entry is removed only by an admin who confirms the card: nothing else deletes it,
// and any member may keep it.
func TestAGlobalRemovalNeedsTheAdminsConfirmation(t *testing.T) {
	fixture := newQueuedFixture(t, removal("s1", "OLD"))
	id := fixture.ids["r1"]

	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"value":"v"}`), http.StatusBadRequest, "this request is a removal")
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"action":"remove","scope":"workspace"}`),
		http.StatusBadRequest, "this request removes the global value")
	assertRefused(t, fixture.answer(t, "ana@example.com", id, `{"action":"remove"}`),
		http.StatusForbidden, "only the admin can remove a global secret")
	fixture.assertPending(t, id)
	if entries := fixture.stored(t, "OLD"); len(entries) != 1 || entries[0].Value != "old-value" {
		t.Fatalf("a refused removal changed the entry: %+v", entries)
	}

	recorder := fixture.answer(t, "me@example.com", id, `{"action":"remove"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"removed":true`) {
		t.Fatalf("remove = %d %s", recorder.Code, recorder.Body.String())
	}
	if entries := fixture.stored(t, "OLD"); len(entries) != 0 {
		t.Errorf("the entry is still there: %+v", entries)
	}
	fixture.waitForPrompt(t, "the global secret OLD was removed")
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"action":"remove"}`), http.StatusNotFound, "no secret request is waiting")
}

func TestKeepingASecretDeletesNothing(t *testing.T) {
	fixture := newQueuedFixture(t, removal("s1", "OLD"))
	id := fixture.ids["r1"]

	if recorder := fixture.answer(t, "ana@example.com", id, `{"cancelled":true}`); recorder.Code != http.StatusOK {
		t.Fatalf("guest keep = %d %s", recorder.Code, recorder.Body.String())
	}
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"action":"remove"}`), http.StatusNotFound, "no secret request is waiting")
	if entries := fixture.stored(t, "OLD"); len(entries) != 1 {
		t.Errorf("entries = %+v", entries)
	}
}

// A member confirms the removal of the room's own value, and the global one behind it stays.
func TestAWorkspaceRemovalRevealsTheGlobalValue(t *testing.T) {
	fixture := newSeededQueuedFixture(t, func(store *vault.Store, workspacePath string) {
		hosts := []string{"api.example.com"}
		own := vault.Upsert{
			Name: "OLD", Scope: vault.Workspace, Workspace: workspacePath,
			Description: "d", Value: "room-value", Hosts: &hosts,
		}
		if _, err := store.Upsert(own); err != nil {
			t.Fatal(err)
		}
	}, removal("s1", "OLD"))
	id := fixture.ids["r1"]

	recorder := fixture.answer(t, "ana@example.com", id, `{"action":"remove"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"revealsGlobal":true`) {
		t.Fatalf("remove = %d %s", recorder.Code, recorder.Body.String())
	}
	if entries := fixture.stored(t, "OLD"); len(entries) != 1 || entries[0].Value != "old-value" {
		t.Errorf("entries = %+v", entries)
	}
}

// An entry that is gone by the time the card is confirmed deletes nothing else, and the request
// closes as removed rather than staying with only Keep to press.
func TestAStaleRemovalDeletesNothingAndCloses(t *testing.T) {
	fixture := newQueuedFixture(t, removal("s1", "OLD"))
	id := fixture.ids["r1"]
	if err := fixture.store.Delete(vault.Global, "", "OLD"); err != nil {
		t.Fatal(err)
	}

	recorder := fixture.answer(t, "me@example.com", id, `{"action":"remove"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"removed":true`) {
		t.Fatalf("remove = %d %s", recorder.Code, recorder.Body.String())
	}
	fixture.waitForPrompt(t, "the global secret OLD was removed")
}

// An answer the queue file cannot record is not reported as a success.
func TestAnAnswerThatCannotBeRecordedStaysPending(t *testing.T) {
	fixture := newQueuedFixture(t, ask("s1", "TOKEN"))
	id := fixture.ids["r1"]
	// A folder where the file goes makes the atomic rename fail.
	path := layout.Pending(layout.State(fixture.dataDir, "house"))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(path, "in-the-way"), 0o700); err != nil {
		t.Fatal(err)
	}

	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"cancelled":true}`), http.StatusInternalServerError, "could not be cancelled")
	fixture.assertPending(t, id)
	assertRefused(t, fixture.answer(t, "me@example.com", id, `{"value":"v"}`), http.StatusInternalServerError, "still waiting")
	fixture.assertPending(t, id)
}

func TestTwoAnswersToOneRequestStoreOneValue(t *testing.T) {
	fixture := newQueuedFixture(t, ask("s1", "TOKEN"))
	handler := fixture.as(t, "me@example.com")
	recorders := make([]*httptest.ResponseRecorder, 2)
	var wait sync.WaitGroup
	for index, value := range []string{"first", "second"} {
		wait.Go(func() {
			recorders[index] = do(t, handler, http.MethodPost,
				"/api/workspaces/house/conversations/7/secrets/"+fixture.ids["r1"], `{"value":"`+value+`"}`)
		})
	}
	wait.Wait()
	winner := 0
	if recorders[1].Code == http.StatusOK {
		winner = 1
	}
	if recorders[winner].Code != http.StatusOK || recorders[1-winner].Code != http.StatusNotFound {
		t.Fatalf("answers = %d and %d", recorders[0].Code, recorders[1].Code)
	}
	if entries := fixture.stored(t, "TOKEN"); len(entries) != 1 || entries[0].Value != []string{"first", "second"}[winner] {
		t.Errorf("stored = %+v", entries)
	}
}

// A Stop that lands while an answer is being saved removes the request: the answer is not a
// success, and nobody is told to answer it again.
func TestAnAnswerOvertakenByAStopIsNotReportedAsSuccess(t *testing.T) {
	flow := newSecretAnswerFlow(t, "")
	flow.driver.onPreflight = func() {
		// The fake worker's reply to the abort does not matter here: the queue is cleared first.
		_ = flow.ctl.AbortBy(context.Background(), nil, "7")
	}

	assertRefused(t, flow.answer("r3", `{"value":"v","hosts":["api.example.com"],"placeholder":"222222222"}`),
		http.StatusNotFound, "the secret was saved, but the request was already stopped")
}
