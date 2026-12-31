package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/microsandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

func TestAnswerPointerSemanticsAndAllOffRefusal(t *testing.T) {
	prompt := control.SecretPrompt{
		Name: "TOKEN", Hosts: []string{"api.example.com"},
		Substitution: &protocol.Substitution{Headers: true, Query: true},
		Placeholder:  "123456789", Format: "old hint",
	}
	if got := answerSubstitution(prompt, secretAnswerBody{}); got == nil || !got.Headers || !got.Query || got.Body {
		t.Errorf("omitted substitution fallback = %+v", got)
	}
	override := &vault.Substitution{Headers: true, Body: true}
	if got := answerSubstitution(prompt, secretAnswerBody{Substitution: override}); got == nil || !got.Headers || got.Query || !got.Body {
		t.Errorf("supplied substitution = %+v", got)
	}
	if got := answerPlaceholder(prompt, secretAnswerBody{}); got == nil || *got != "123456789" {
		t.Errorf("omitted placeholder fallback = %v", got)
	}
	if got := answerPlaceholder(prompt, secretAnswerBody{Placeholder: new("")}); got == nil || *got != "" {
		t.Errorf("explicit empty placeholder should clear, got %v", got)
	}
	if got := answerPlaceholder(prompt, secretAnswerBody{Placeholder: new("987654321")}); got == nil || *got != "987654321" {
		t.Errorf("supplied placeholder = %v", got)
	}
	if got := answerFormat(prompt, secretAnswerBody{}); got == nil || *got != "old hint" {
		t.Errorf("omitted format fallback = %v", got)
	}
	if got := answerFormat(prompt, secretAnswerBody{Format: new("")}); got == nil || *got != "" {
		t.Errorf("explicit empty format should clear, got %v", got)
	}
	noPrompt := control.SecretPrompt{Name: "TOKEN"}
	if got := answerPlaceholder(noPrompt, secretAnswerBody{}); got != nil {
		t.Errorf("empty prompt should pass nil to keep stored, got %q", *got)
	}
	if got := answerFormat(noPrompt, secretAnswerBody{}); got != nil {
		t.Errorf("empty prompt format should pass nil, got %q", *got)
	}

	// An all-off substitution object is a readable refusal before the vault.
	ctl := noEngine(t)
	if _, _, refusal := answerTarget(ctl, prompt, secretAnswerBody{
		Value: "v", Substitution: &vault.Substitution{},
	}); !strings.Contains(refusal, "substitution") {
		t.Errorf("all-off refusal = %q", refusal)
	}
	// A value is allowed to be empty here: the vault decides create vs update.
	if _, _, refusal := answerTarget(ctl, prompt, secretAnswerBody{Value: ""}); refusal != "" {
		t.Errorf("empty value should reach the vault, got %q", refusal)
	}
}

func workspacePathOf(t *testing.T, workspaces *control.Workspaces, name string) string {
	t.Helper()
	for _, workspace := range workspaces.List() {
		if workspace.Name == name {
			return workspace.Path
		}
	}
	t.Fatalf("workspace %q not found", name)
	return ""
}

func decodeSecretMeta(t *testing.T, recorder *httptest.ResponseRecorder) vault.Meta {
	t.Helper()
	var body struct {
		Secret vault.Meta `json:"secret"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not JSON: %v (%s)", err, recorder.Body.String())
	}
	return body.Secret
}

func TestSecretPutPlaceholderFormatRoundTripAndValidation(t *testing.T) {
	fixture := visibilityFixture(t)
	handler := fixture.as(t, "ana@example.com")
	path := workspacePathOf(t, fixture.workspaces, "ana")
	store := fixture.workspaces.Vault()

	created := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"TOKEN","description":"d","value":"s3cret-value","hosts":["api.example.com"],"placeholder":"123456789","format":"  9-digit ID number  "}`)
	if created.Code != http.StatusOK {
		t.Fatalf("create = %d %s", created.Code, created.Body.String())
	}
	if strings.Contains(created.Body.String(), "s3cret-value") {
		t.Fatalf("create response leaked value: %s", created.Body.String())
	}
	meta := decodeSecretMeta(t, created)
	if meta.Placeholder != "123456789" || meta.Format != "9-digit ID number" || !meta.Substitution.Headers {
		t.Errorf("created meta = %+v", meta)
	}

	// Omitted pointers keep stored metadata and an empty value keeps the stored value on update.
	updated := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"TOKEN","description":"new desc","value":""}`)
	if updated.Code != http.StatusOK {
		t.Fatalf("update = %d %s", updated.Code, updated.Body.String())
	}
	meta = decodeSecretMeta(t, updated)
	if meta.Placeholder != "123456789" || meta.Format != "9-digit ID number" || meta.Description != "new desc" {
		t.Errorf("update meta = %+v", meta)
	}
	entries, err := store.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Value != "s3cret-value" || entries[0].Placeholder != "123456789" {
		t.Errorf("stored entry = %+v", entries)
	}

	// Explicit empty pointers clear to the default placeholder / no hint.
	cleared := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"TOKEN","placeholder":"","format":""}`)
	if cleared.Code != http.StatusOK {
		t.Fatalf("clear = %d %s", cleared.Code, cleared.Body.String())
	}
	meta = decodeSecretMeta(t, cleared)
	if meta.Placeholder != "$ACORND_TOKEN" || meta.Format != "" {
		t.Errorf("cleared meta = %+v", meta)
	}

	// A new secret with no value is refused by the vault.
	emptyNew := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"EMPTY","description":"d","hosts":["api.example.com"],"value":""}`)
	if emptyNew.Code != http.StatusBadRequest || !strings.Contains(emptyNew.Body.String(), "needs a value") {
		t.Errorf("new empty value = %d %q", emptyNew.Code, emptyNew.Body.String())
	}

	// Invalid placeholder, duplicate placeholder and value containment are readable 400s with no value.
	invalid := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"OTHER","description":"d","value":"value-two","hosts":["api.example.com"],"placeholder":"bad place"}`)
	if invalid.Code != http.StatusBadRequest || !strings.Contains(strings.ToLower(invalid.Body.String()), "placeholder") {
		t.Errorf("invalid placeholder = %d %q", invalid.Code, invalid.Body.String())
	}
	duplicate := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"OTHER","description":"d","value":"value-two","hosts":["api.example.com"],"placeholder":"$ACORND_TOKEN"}`)
	if duplicate.Code != http.StatusBadRequest || !strings.Contains(duplicate.Body.String(), "TOKEN") {
		t.Errorf("duplicate placeholder = %d %q", duplicate.Code, duplicate.Body.String())
	}
	contained := do(t, handler, http.MethodPost, "/api/workspaces/ana/secrets",
		`{"name":"SECOND","description":"d","value":"contains-555555555-value","hosts":["api.example.com"],"placeholder":"555555555"}`)
	if contained.Code != http.StatusBadRequest {
		t.Errorf("value containment = %d %q", contained.Code, contained.Body.String())
	}
	if strings.Contains(contained.Body.String(), "contains-555555555-value") || strings.Contains(invalid.Body.String(), "value-two") {
		t.Errorf("refusal leaked a value: %q / %q", contained.Body.String(), invalid.Body.String())
	}
	// None of the refused saves touched the vault.
	entries, err = store.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name != "TOKEN" {
		t.Errorf("refused saves changed the vault: %+v", entries)
	}
}

func TestSecretFailureMapsControlRefusalToReadable400(t *testing.T) {
	recorder := httptest.NewRecorder()
	secretFailure(recorder, control.SecretRefusedError{Message: control.PlaceholderRefusalMessage})
	if recorder.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", recorder.Code)
	}
	if got := recorder.Body.String(); !strings.Contains(got, "cannot apply the placeholder change") ||
		!strings.Contains(got, "Nothing was saved") {
		t.Errorf("body = %q", got)
	}

	// A wrapped refusal maps the same way.
	recorder = httptest.NewRecorder()
	secretFailure(recorder, errors.Join(errors.New("context"), control.SecretRefusedError{Message: control.PlaceholderRefusalMessage}))
	if recorder.Code != http.StatusBadRequest {
		t.Errorf("wrapped refusal status = %d", recorder.Code)
	}
}

// httpMicroDriver is a microsandbox-like engine used to prove the HTTP boundary refuses
// unsupported placeholder changes before writing the vault.
type httpMicroDriver struct {
	*sandbox.Host
	workspace      string
	restart        bool
	preflightErr   error
	preflightCalls int
	secretsChanged int
	stops          int
	onPreflight    func()
}

func (d *httpMicroDriver) Stop(context.Context, string) error {
	d.stops++
	return nil
}

func (d *httpMicroDriver) Name() string                                     { return "microsandbox" }
func (d *httpMicroDriver) SecretDelivery() sandbox.Delivery                 { return sandbox.DeliverySubstitute }
func (d *httpMicroDriver) SecretEnvInWorker() bool                          { return false }
func (d *httpMicroDriver) List(context.Context) ([]sandbox.Instance, error) { return nil, nil }
func (d *httpMicroDriver) PreflightPlaceholderChange(_ context.Context, _ string, _ []sandbox.Secret) error {
	d.preflightCalls++
	if d.onPreflight != nil {
		d.onPreflight()
	}
	return d.preflightErr
}
func (d *httpMicroDriver) SecretsChanged(_ context.Context, _ string, _ []sandbox.Secret) (sandbox.SecretChange, error) {
	d.secretsChanged++
	return sandbox.SecretChange{RestartRequired: d.restart}, nil
}

// testMicroDriver is the real microsandbox driver with only the machine probes satisfied, so
// the HTTP test exercises the production preflight contract on any build machine.
type testMicroDriver struct {
	*microsandbox.Microsandbox
}

func (d *testMicroDriver) Installed() bool { return true }
func (d *testMicroDriver) Usable() error   { return nil }

// httpRealMicroRunner is the engine binary behind a real microsandbox driver, so the HTTP
// refusal test proves the production driver's preflight contract rather than a copy of it.
type httpRealMicroRunner struct {
	name  string
	calls [][]string
}

func (r *httpRealMicroRunner) Run(_ context.Context, args ...string) (string, error) {
	r.calls = append(r.calls, append([]string(nil), args...))
	if len(args) == 0 {
		return "", nil
	}
	switch args[0] {
	case "list":
		payload, _ := json.Marshal([]map[string]string{{"name": r.name, "status": "Running"}})
		return string(payload), nil
	case "inspect":
		return `{
			"active_config": {"network": {"secrets": {"secrets": [
				{"env_var": "TOKEN", "placeholder": "111111111", "allowed_hosts": [{"exact": "api.example.com"}], "substitution": {"headers": true}}
			]}}},
			"config": {"network": {"secrets": {"secrets": [
				{"env_var": "TOKEN", "placeholder": "111111111", "allowed_hosts": [{"exact": "api.example.com"}], "substitution": {"headers": true}}
			]}}}
		}`, nil
	default:
		return "", nil
	}
}

func TestHTTPRefusesUnsupportedMicrosandboxPlaceholderChange(t *testing.T) {
	workspacePath := t.TempDir()
	store, err := vault.Open(t.TempDir() + "/secrets.json")
	if err != nil {
		t.Fatal(err)
	}
	hosts := []string{"api.example.com"}
	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Workspace, Workspace: workspacePath,
		Description: "d", Value: "old-secret-value", Hosts: &hosts,
		Placeholder: new("111111111"),
	}); err != nil {
		t.Fatal(err)
	}
	runner := &httpRealMicroRunner{name: sandbox.Name(workspacePath)}
	driver := &testMicroDriver{Microsandbox: microsandbox.NewMicrosandbox(t.TempDir()).WithRunner(runner)}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{
		DataDir: t.TempDir(), AdminEmail: "me@example.com", Vault: store,
		Sandbox: manager, WorkerCommand: []string{"/bin/true"},
	})
	if err := workspaces.Add(control.Workspace{
		Name: "w", Path: workspacePath, Kind: control.KindRoom,
		Members: []control.Member{{Email: "me@example.com", Role: control.RoleOwner}},
	}); err != nil {
		t.Fatal(err)
	}
	ctl, err := workspaces.Ensure(context.Background(), "w")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(workspaces.Close)
	beforeCalls := len(runner.calls)

	handler := New(workspaces, fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}, nil, Gate{}).Handler()
	recorder := do(t, handler, http.MethodPost, "/api/workspaces/w/secrets",
		`{"name":"TOKEN","placeholder":"222222222"}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("refusal status = %d, want 400: %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	if !strings.Contains(body, "cannot apply the placeholder change") || !strings.Contains(body, "Nothing was saved") {
		t.Errorf("refusal body = %q", body)
	}
	if strings.Contains(body, "old-secret-value") {
		t.Errorf("refusal leaked the value: %q", body)
	}
	requestCalls := runner.calls[beforeCalls:]
	sawList, sawInspect := false, false
	for _, call := range requestCalls {
		if len(call) == 0 {
			continue
		}
		switch call[0] {
		case "list":
			sawList = true
		case "inspect":
			sawInspect = true
		default:
			t.Errorf("refusal called engine command %q: %v", call[0], requestCalls)
		}
	}
	if !sawList || !sawInspect {
		t.Errorf("refusal should preflight through the driver, got calls %v", requestCalls)
	}
	entries, err := store.Resolve(workspacePath)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Placeholder != "111111111" || entries[0].Value != "old-secret-value" {
		t.Errorf("refusal changed the vault: %+v", entries)
	}
	state := ctl.StateFor(control.Caller{Admin: true}, "")
	if state.Sandbox.SecretsRestart {
		t.Error("refusal recorded a restart")
	}
	if len(state.Sandbox.Secrets) != 1 || state.Sandbox.Secrets[0].Placeholder != "111111111" {
		t.Errorf("state after refusal = %+v", state.Sandbox.Secrets)
	}
}

// TestSecretWorkerHelper is the child process for the HTTP answer test: it speaks enough of
// the worker protocol to start control, then emits secret requests when a client subscribes.
func TestSecretWorkerHelper(t *testing.T) {
	if os.Getenv("ACORND_TEST_SECRET_WORKER") == "" {
		return
	}
	encoder := json.NewEncoder(os.Stdout)
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		var command struct {
			ID       string `json:"id"`
			Type     string `json:"type"`
			Converse string `json:"conversationId"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &command); err != nil {
			continue
		}
		if command.Type == "attach" {
			_ = encoder.Encode(map[string]any{"type": "response", "id": command.ID, "ok": true, "data": map[string]any{}})
			for _, frame := range helperSecretFrames() {
				_ = encoder.Encode(frame)
			}
			continue
		}
		recordHelperPrompt(command.Type, scanner.Bytes())
		if command.Type == "shutdown" {
			_ = encoder.Encode(map[string]any{"type": "response", "id": command.ID, "ok": true, "data": map[string]any{}})
			os.Exit(0)
		}
		var data any = map[string]any{}
		switch command.Type {
		case "conversations":
			data = map[string]any{"conversations": helperConversations()}
		case "describe":
			// A model to run the continuation with.
			data = protocol.Describe{Providers: []protocol.ProviderInfo{{
				ID: "faux", Authenticated: true, Models: []protocol.ModelInfo{{ID: "m"}},
			}}}
		case "create":
			data = map[string]any{"conversationId": "7"}
		}
		_ = encoder.Encode(map[string]any{"type": "response", "id": command.ID, "ok": true, "data": data})
	}
	os.Exit(0)
}

// helperSecretFrames is what the helper worker asks for: the frames a test put in the
// environment, or the four the answer flow uses.
func helperSecretFrames() []protocol.Frame {
	var frames []protocol.Frame
	if raw := os.Getenv("ACORND_TEST_SECRET_FRAMES"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &frames); err != nil {
			os.Exit(1)
		}
		return frames
	}
	for _, ask := range [][3]string{{"r1", "TOKEN", ""}, {"r2", "EMPTY", "new"}, {"r3", "NEW", "new desc"}, {"r4", "OFF", "off"}} {
		frames = append(frames, protocol.Frame{Type: "secret_request", ID: ask[0], ConversationID: "7", Name: ask[1], Description: ask[2]})
	}
	return frames
}

// helperConversations is one running conversation when a test needs a run in flight.
func helperConversations() []protocol.ConversationInfo {
	if os.Getenv("ACORND_TEST_SECRET_RUNNING") == "" {
		return []protocol.ConversationInfo{}
	}
	return []protocol.ConversationInfo{{ID: "9", Title: "busy", Root: true, Running: true}}
}

// recordHelperPrompt keeps the prompts the gateway sent, so a test can read the continuation.
func recordHelperPrompt(commandType string, line []byte) {
	path := os.Getenv("ACORND_TEST_SECRET_PROMPTS")
	if path == "" || commandType != "prompt" {
		return
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer func() { _ = file.Close() }()
	_, _ = file.Write(append(append([]byte(nil), line...), '\n'))
}

type secretAnswerFlow struct {
	answer        func(id, body string) *httptest.ResponseRecorder
	ids           map[string]string
	driver        *httpMicroDriver
	ctl           *control.Control
	store         *vault.Store
	workspacePath string
}

type secretAnswerResult struct {
	Secret          vault.Meta `json:"secret"`
	RestartRequired bool       `json:"restartRequired"`
	RestartKind     string     `json:"restartKind"`
}

func TestSecretRequestAnswerHTTPFlow(t *testing.T) {
	// A run in flight, so a change that needs a restart waits for it and says so.
	flow := newSecretAnswerFlow(t, "1")
	assertExistingAnswerKeepsStored(t, flow, flow.answer("r1", `{"value":""}`))
	assertNewEmptyAndAllOffRefused(t, flow)
	assertNewAnswerStoresAndReportsSandbox(t, flow)
}

// With nothing running, a change that needs a restart is applied by the answer itself: the run
// that asked has ended, so no later settlement would do it.
func TestAnAnswerRestartsAnIdleSandbox(t *testing.T) {
	flow := newSecretAnswerFlow(t, "")
	answered := flow.answer("r3", `{"value":"new-secret","description":"new desc","hosts":["api.example.com"]}`)
	if answered.Code != http.StatusOK {
		t.Fatalf("answer = %d %s", answered.Code, answered.Body.String())
	}
	if result := decodeAnswerResult(t, answered.Body.Bytes()); result.RestartRequired {
		t.Errorf("an applied restart is still reported as owed: %+v", result)
	}
	if flow.driver.stops == 0 || flow.ctl.SecretsRestart() {
		t.Errorf("the sandbox was not restarted: stops %d, owed %t", flow.driver.stops, flow.ctl.SecretsRestart())
	}
}

func newSecretAnswerFlow(t *testing.T, running string) secretAnswerFlow {
	t.Helper()
	binaryPath, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("ACORND_TEST_SECRET_WORKER", "1")
	t.Setenv("ACORND_TEST_SECRET_RUNNING", running)
	t.Setenv("ACORND_TEST_WORKER_BIN", binaryPath)
	script := filepath.Join(t.TempDir(), "worker.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexec \"$ACORND_TEST_WORKER_BIN\" -test.run='^TestSecretWorkerHelper$'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	workspacePath := t.TempDir()
	store, err := vault.Open(t.TempDir() + "/secrets.json")
	if err != nil {
		t.Fatal(err)
	}
	hosts := []string{"api.example.com"}
	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Workspace, Workspace: workspacePath,
		Description: "stored desc", Value: "stored-secret", Hosts: &hosts,
		Placeholder: new("111111111"), Format: new("old hint"),
	}); err != nil {
		t.Fatal(err)
	}
	driver := &httpMicroDriver{workspace: workspacePath, restart: true}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{
		DataDir: t.TempDir(), AdminEmail: "me@example.com", Vault: store,
		Sandbox: manager, WorkerCommand: []string{script},
	})
	if err := workspaces.Add(control.Workspace{
		Name: "w", Path: workspacePath, Kind: control.KindRoom,
		Members: []control.Member{{Email: "me@example.com", Role: control.RoleOwner}},
	}); err != nil {
		t.Fatal(err)
	}
	ctl, err := workspaces.Ensure(context.Background(), "w")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(workspaces.Close)
	subscription, err := ctl.Subscribe(context.Background(), control.Caller{Admin: true}, "7")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ctl.Unsubscribe(subscription.ID) })
	ids := waitForSecretPrompts(t, ctl, "TOKEN", "EMPTY", "NEW", "OFF")
	handler := New(workspaces, fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}, nil, Gate{}).Handler()
	return secretAnswerFlow{
		answer: func(id, body string) *httptest.ResponseRecorder {
			return do(t, handler, http.MethodPost, "/api/workspaces/w/conversations/7/secrets/"+ids[id], body)
		},
		ids: ids, driver: driver, ctl: ctl, store: store, workspacePath: workspacePath,
	}
}

// waitForSecretPrompts waits for the named requests and returns the control's id for each, keyed
// by the helper's own short id in the order the names were asked (r1, r2, ...).
func waitForSecretPrompts(t *testing.T, ctl *control.Control, names ...string) map[string]string {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		byName := map[string]string{}
		for _, pending := range ctl.StateFor(control.Caller{Admin: true}, "7").Pending {
			byName[pending.Name] = pending.RequestID
		}
		if len(byName) == len(names) {
			ids := map[string]string{}
			for index, name := range names {
				ids[fmt.Sprintf("r%d", index+1)] = byName[name]
			}
			return ids
		}
		if time.Now().After(deadline) {
			t.Fatalf("requests were not pending: %v", byName)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func decodeAnswerResult(t *testing.T, body []byte) secretAnswerResult {
	t.Helper()
	var result secretAnswerResult
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func assertExistingAnswerKeepsStored(t *testing.T, flow secretAnswerFlow, existing *httptest.ResponseRecorder) {
	t.Helper()
	if existing.Code != http.StatusOK {
		t.Fatalf("existing answer = %d %s", existing.Code, existing.Body.String())
	}
	if strings.Contains(existing.Body.String(), "stored-secret") {
		t.Fatalf("answer response leaked value: %s", existing.Body.String())
	}
	result := decodeAnswerResult(t, existing.Body.Bytes())
	if result.Secret.Placeholder != "111111111" || result.Secret.Format != "old hint" ||
		!result.Secret.Substitution.Headers || result.Secret.Description != "stored desc" {
		t.Errorf("existing response meta = %+v", result)
	}
	if result.RestartRequired || result.RestartKind != "" {
		t.Errorf("unchanged existing answer restart = %t %q", result.RestartRequired, result.RestartKind)
	}
	entries, err := flow.store.Resolve(flow.workspacePath)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Value != "stored-secret" || entries[0].Placeholder != "111111111" {
		t.Errorf("existing answer changed stored entry: %+v", entries)
	}
}

func assertNewEmptyAndAllOffRefused(t *testing.T, flow secretAnswerFlow) {
	t.Helper()
	// New secret with an empty value is refused and stays pending.
	emptyNew := flow.answer("r2", `{"value":"","hosts":["api.example.com"]}`)
	if emptyNew.Code != http.StatusBadRequest || !strings.Contains(emptyNew.Body.String(), "needs a value") {
		t.Errorf("new empty answer = %d %q", emptyNew.Code, emptyNew.Body.String())
	}
	if _, ok := flow.ctl.SecretPrompt(flow.ids["r2"]); !ok {
		t.Error("refused new answer should leave the card pending")
	}
	// All-off substitution is refused at the HTTP boundary and writes nothing.
	allOff := flow.answer("r4", `{"value":"v","substitution":{}}`)
	if allOff.Code != http.StatusBadRequest || !strings.Contains(strings.ToLower(allOff.Body.String()), "substitution") {
		t.Errorf("all-off answer = %d %q", allOff.Code, allOff.Body.String())
	}
	if _, ok := flow.ctl.SecretPrompt(flow.ids["r4"]); !ok {
		t.Error("all-off answer should leave the card pending")
	}
}

func assertNewAnswerStoresAndReportsSandbox(t *testing.T, flow secretAnswerFlow) {
	t.Helper()
	// New answer carries edited metadata, and a sandbox restart is reported as sandbox only.
	created := flow.answer("r3", `{"value":"new-secret","description":"new desc","hosts":["api.example.com"],"substitution":{"headers":true,"query":false,"body":true},"placeholder":"987654321","format":"9-digit ID"}`)
	if created.Code != http.StatusOK {
		t.Fatalf("new answer = %d %s", created.Code, created.Body.String())
	}
	if strings.Contains(created.Body.String(), "new-secret") {
		t.Fatalf("new answer leaked value: %s", created.Body.String())
	}
	result := decodeAnswerResult(t, created.Body.Bytes())
	if result.Secret.Placeholder != "987654321" || result.Secret.Format != "9-digit ID" ||
		result.Secret.Substitution.Body != true || result.Secret.Substitution.Query {
		t.Errorf("new response meta = %+v", result)
	}
	if !result.RestartRequired || result.RestartKind != "sandbox" {
		t.Errorf("new answer restart = %t %q, want sandbox", result.RestartRequired, result.RestartKind)
	}
	if flow.ctl.SecretsRestartKind() != "sandbox" {
		t.Errorf("control restart kind = %q", flow.ctl.SecretsRestartKind())
	}
	entries, err := flow.store.Resolve(flow.workspacePath)
	if err != nil {
		t.Fatal(err)
	}
	foundNew := false
	for _, entry := range entries {
		if entry.Name == "TOKEN" && entry.Value != "stored-secret" {
			t.Errorf("existing secret changed: %+v", entry)
		}
		if entry.Name == "NEW" && entry.Value == "new-secret" && entry.Placeholder == "987654321" && entry.Format == "9-digit ID" {
			foundNew = true
		}
	}
	if !foundNew {
		t.Errorf("new secret not stored with metadata: %+v", entries)
	}
}
