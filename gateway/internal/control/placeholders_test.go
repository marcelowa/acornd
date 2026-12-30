package control

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

func stringPointer(value string) *string { return &value }
func boolPointer(value bool) *bool       { return &value }

func TestResolveSecretsCarriesSubstitutionPlaceholderAndFormat(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "s3cret-value",
		Hosts: &hosts, Substitution: &vault.Substitution{Query: true, Body: true},
		Placeholder: stringPointer("123456789"), Format: stringPointer("9-digit ID number"),
	})
	control := controlWithVault(t, store)

	substitute := control.resolveSecrets(sandbox.DeliverySubstitute)
	if len(substitute.delivered) != 1 || len(substitute.state) != 1 {
		t.Fatalf("substitute resolve = %+v", substitute)
	}
	state := substitute.state[0]
	if state.Placeholder != "123456789" || state.Format != "9-digit ID number" {
		t.Errorf("state metadata = %+v", state)
	}
	if state.Substitution != (protocol.Substitution{Headers: false, Query: true, Body: true}) {
		t.Errorf("state substitution = %+v", state.Substitution)
	}
	secret := substitute.delivered[0]
	if secret.Placeholder != "123456789" || !secret.Query || !secret.Body || secret.Headers {
		t.Errorf("delivered secret = %+v", secret)
	}
	encoded, err := json.Marshal(substitute.state)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "s3cret-value") {
		t.Errorf("state leaked the value: %s", encoded)
	}

	environment := control.resolveSecrets(sandbox.DeliveryEnvironment)
	if len(environment.state) != 1 || len(environment.delivered) != 1 {
		t.Fatalf("environment resolve = %+v", environment)
	}
	if environment.state[0].Placeholder != "" || environment.state[0].Delivery != "environment" {
		t.Errorf("environment state should have no placeholder and name the delivery: %+v", environment.state[0])
	}
	if environment.delivered[0].Placeholder != "" || environment.delivered[0].Value != "s3cret-value" {
		t.Errorf("environment delivered secret = %+v", environment.delivered[0])
	}
}

func TestResolveSecretsRefusesLegacyPlaceholderConflict(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.json")
	raw := `{
  "version": 1,
  "secrets": [
    {"name":"TOKEN","description":"d","scope":"global","value":"v1","substitution":{"headers":true},"allowEnv":true},
    {"name":"TOKEN_X","description":"d","scope":"global","value":"v2","substitution":{"headers":true},"allowEnv":true}
  ]
}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := vault.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	control := controlWithVault(t, store)
	resolved := control.resolveSecrets(sandbox.DeliverySubstitute)
	if resolved.problem == "" {
		t.Fatal("legacy default placeholder conflict should be a problem")
	}
	if !strings.Contains(resolved.problem, "TOKEN") || !strings.Contains(resolved.problem, "TOKEN_X") {
		t.Errorf("problem should name both secrets: %q", resolved.problem)
	}
	if len(resolved.delivered) != 0 {
		t.Errorf("a conflicting set must deliver nothing: %+v", resolved.delivered)
	}
}

func TestSecretArgsCarriesMetadataWithoutValues(t *testing.T) {
	delivered := []sandbox.Secret{{
		Name: "TOKEN", Description: "d", Value: "s3cret-value", Placeholder: "123456789",
		Hosts: []string{"api.example.com"}, Headers: true, Query: true,
	}}
	formats := map[string]string{"TOKEN": "9-digit ID number"}
	args := secretArgsWithFormats(sandbox.DeliverySubstitute, delivered, formats)
	if len(args) != 2 || args[0] != "--secrets" {
		t.Fatalf("args = %v", args)
	}
	if strings.Contains(args[1], "s3cret-value") {
		t.Fatalf("args leaked the value: %s", args[1])
	}
	var metadata []map[string]any
	if err := json.Unmarshal([]byte(args[1]), &metadata); err != nil {
		t.Fatal(err)
	}
	entry := metadata[0]
	if entry["placeholder"] != "123456789" || entry["format"] != "9-digit ID number" {
		t.Errorf("metadata = %+v", entry)
	}
	substitution, ok := entry["substitution"].(map[string]any)
	if !ok || substitution["headers"] != true || substitution["query"] != true || substitution["body"] != false {
		t.Errorf("substitution metadata = %+v", entry["substitution"])
	}

	// A default literal is still included for a substitute secret.
	fallback := secretArgsWithFormats(sandbox.DeliverySubstitute, []sandbox.Secret{{Name: "TOKEN", Value: "v"}}, nil)
	if !strings.Contains(fallback[1], `"placeholder":"$MSB_TOKEN"`) {
		t.Errorf("default placeholder missing: %s", fallback[1])
	}

	// Environment metadata makes no substitution claim.
	envArgs := secretArgsWithFormats(sandbox.DeliveryEnvironment, delivered, formats)
	var envMetadata []map[string]any
	if err := json.Unmarshal([]byte(envArgs[1]), &envMetadata); err != nil {
		t.Fatal(err)
	}
	envEntry := envMetadata[0]
	for _, field := range []string{"substitution", "format"} {
		if _, ok := envEntry[field]; ok {
			t.Errorf("environment metadata should omit %s: %+v", field, envEntry)
		}
	}
	if placeholder, ok := envEntry["placeholder"]; !ok || placeholder != "" {
		t.Errorf("environment placeholder should be empty: %+v", envEntry)
	}
	if strings.Contains(envArgs[1], "s3cret-value") {
		t.Errorf("environment metadata leaked the value: %s", envArgs[1])
	}
}

func TestGrantsForUsesPerSecretPlaceholderAndActiveOverrides(t *testing.T) {
	delivered := []sandbox.Secret{
		{Name: "FIRST", Value: "v1", Placeholder: "111111111", Hosts: []string{"a.example.com"}, Headers: true},
		{Name: "SECOND", Value: "v2", Placeholder: "222222222", Hosts: []string{"b.example.com"}, Body: true},
	}
	grants := grantsForActive(delivered, nil)
	if len(grants) != 2 || grants[0].Placeholder != "111111111" || grants[1].Placeholder != "222222222" {
		t.Errorf("grants = %+v", grants)
	}
	active := map[string]string{"FIRST": "999999999"}
	pending := grantsForActive(delivered, active)
	if pending[0].Placeholder != "999999999" || pending[1].Placeholder != "222222222" {
		t.Errorf("active override grants = %+v", pending)
	}
}

func TestPendingPlaceholderChangeKeepsOldGrantUntilRestart(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v", Hosts: &hosts,
		Placeholder: stringPointer("111111111"),
	})
	control := controlWithVault(t, store)
	t.Cleanup(control.Close)
	oldResolved := control.resolveSecrets(sandbox.DeliverySubstitute)
	control.setActiveSubstitutes(oldResolved.delivered)
	control.recordSecretsWithKind(oldResolved.state, "", boolPointer(false), "")
	if _, err := control.startSecretsProxy(sandbox.DeliverySubstitute, oldResolved.delivered); err != nil {
		t.Fatal(err)
	}

	// A value rotation with the same placeholder is live and does not restart.
	if _, err := store.Rotate(vault.Global, "", "TOKEN", "rotated"); err != nil {
		t.Fatal(err)
	}
	rotated := control.resolveSecrets(sandbox.DeliverySubstitute)
	if err := control.applyProxySecrets(context.Background(), rotated, true); err != nil {
		t.Fatal(err)
	}
	if control.SecretsRestart() {
		t.Error("a rotation with the same placeholder should not restart")
	}

	// Substitution locations are also live under the same placeholder.
	updated, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global,
		Substitution: &vault.Substitution{Headers: true, Query: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = updated
	live := control.resolveSecrets(sandbox.DeliverySubstitute)
	if err := control.applyProxySecrets(context.Background(), live, true); err != nil {
		t.Fatal(err)
	}
	if control.SecretsRestart() {
		t.Error("a location change with the same placeholder should be live")
	}

	// A format-only change touches no placeholder, so it needs no restart.
	meta, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global,
		Format: stringPointer("9-digit ID number"),
	})
	if err != nil {
		t.Fatal(err)
	}
	formatOnly := control.resolveSecrets(sandbox.DeliverySubstitute)
	if err := control.applyProxySecrets(context.Background(), formatOnly, true); err != nil {
		t.Fatal(err)
	}
	if control.SecretsRestart() || control.SecretsRestartKind() != "" {
		t.Errorf("format-only change should not restart: kind=%q", control.SecretsRestartKind())
	}
	if formatOnly.state[0].Format != "9-digit ID number" || meta.Format != "9-digit ID number" {
		t.Errorf("format metadata did not update: state=%+v meta=%+v", formatOnly.state[0], meta)
	}

	// A placeholder change is owed a worker restart; the proxy keeps serving the old literal.
	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
	}); err != nil {
		t.Fatal(err)
	}
	changed := control.resolveSecrets(sandbox.DeliverySubstitute)
	if err := control.applyProxySecrets(context.Background(), changed, true); err != nil {
		t.Fatal(err)
	}
	if !control.SecretsRestart() || control.SecretsRestartKind() != "worker" {
		t.Errorf("placeholder change restart = %t kind=%q, want worker", control.SecretsRestart(), control.SecretsRestartKind())
	}
	active := control.activeSubstitutes()
	if active["TOKEN"] != "111111111" {
		t.Errorf("active placeholder changed before restart: %q", active["TOKEN"])
	}
	grants := grantsForActive(changed.delivered, active)
	if len(grants) != 1 || grants[0].Placeholder != "111111111" {
		t.Errorf("pending change should keep old grant: %+v", grants)
	}

	// Only after the worker starts with the new literal does the grant switch.
	control.setActiveSubstitutes(changed.delivered)
	control.recordSecretsWithKind(changed.state, "", boolPointer(false), "")
	active = control.activeSubstitutes()
	if active["TOKEN"] != "222222222" {
		t.Errorf("active placeholder after restart = %q", active["TOKEN"])
	}
	grants = grantsForActive(changed.delivered, active)
	if grants[0].Placeholder != "222222222" {
		t.Errorf("grant after restart = %q", grants[0].Placeholder)
	}
}

func TestFormatOnlyEngineChangeSkipsDriverAndDoesNotRestart(t *testing.T) {
	driver := &fakeMicroDriver{workspace: t.TempDir(), restart: true}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v", Hosts: &hosts,
		Placeholder: stringPointer("111111111"), Format: stringPointer("old hint"),
	})
	control := controlWithVault(t, store)
	control.opts.Sandbox = manager
	oldResolved := control.resolveSecrets(sandbox.DeliverySubstitute)
	control.setAppliedSecrets(oldResolved.delivered)
	control.setActiveSubstitutes(oldResolved.delivered)

	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Format: stringPointer("new hint"),
	}); err != nil {
		t.Fatal(err)
	}
	updated := control.resolveSecrets(sandbox.DeliverySubstitute)
	if err := control.applyEngineSecrets(context.Background(), manager, updated, true); err != nil {
		t.Fatal(err)
	}
	if driver.secretsChanged != 0 {
		t.Errorf("format-only change called driver %d times", driver.secretsChanged)
	}
	if control.SecretsRestart() {
		t.Error("format-only change should not restart")
	}
	if updated.state[0].Format != "new hint" {
		t.Errorf("state format = %q", updated.state[0].Format)
	}
}

func TestEnvironmentEngineMetadataChangeDoesNotRestart(t *testing.T) {
	driver := &fakeEnvDriver{workspace: t.TempDir()}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v",
		Format: stringPointer("old hint"), Placeholder: stringPointer("111111111"),
	})
	control := controlWithVault(t, store)
	control.opts.Sandbox = manager
	oldResolved := control.resolveSecrets(sandbox.DeliveryEnvironment)
	control.setActiveEnv(oldResolved.delivered)

	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Format: stringPointer("new hint"),
		Placeholder: stringPointer("222222222"), Substitution: &vault.Substitution{Query: true},
	}); err != nil {
		t.Fatal(err)
	}
	updated := control.resolveSecrets(sandbox.DeliveryEnvironment)
	if err := control.applyWorkerSecrets(context.Background(), updated, true); err != nil {
		t.Fatal(err)
	}
	if control.SecretsRestart() {
		t.Error("metadata-only environment change should not restart")
	}
	if updated.state[0].Format != "new hint" {
		t.Errorf("state format = %q", updated.state[0].Format)
	}

	if _, err := store.Rotate(vault.Global, "", "TOKEN", "new-value"); err != nil {
		t.Fatal(err)
	}
	rotated := control.resolveSecrets(sandbox.DeliveryEnvironment)
	if err := control.applyWorkerSecrets(context.Background(), rotated, true); err != nil {
		t.Fatal(err)
	}
	if !control.SecretsRestart() || control.SecretsRestartKind() != "worker" {
		t.Errorf("value change should owe a worker restart: %t %q", control.SecretsRestart(), control.SecretsRestartKind())
	}
}

type fakeMicroDriver struct {
	*sandbox.Host
	workspace      string
	restart        bool
	preflightErr   error
	preflightCalls int
	secretsChanged int
	config         string
}

func (d *fakeMicroDriver) Name() string                     { return "microsandbox" }
func (d *fakeMicroDriver) SecretDelivery() sandbox.Delivery { return sandbox.DeliverySubstitute }
func (d *fakeMicroDriver) SecretEnvInWorker() bool          { return false }
func (d *fakeMicroDriver) PreflightPlaceholderChange(_ context.Context, _ string, _ []sandbox.Secret) error {
	d.preflightCalls++
	return d.preflightErr
}
func (d *fakeMicroDriver) SecretsChanged(_ context.Context, _ string, secrets []sandbox.Secret) (sandbox.SecretChange, error) {
	d.secretsChanged++
	if d.restart {
		return sandbox.SecretChange{RestartRequired: true}, nil
	}
	if len(secrets) > 0 {
		d.config = secrets[0].Placeholder
	}
	return sandbox.SecretChange{}, nil
}

type fakeEnvDriver struct {
	*sandbox.Host
	workspace string
}

func (d *fakeEnvDriver) Name() string                     { return "env" }
func (d *fakeEnvDriver) SecretDelivery() sandbox.Delivery { return sandbox.DeliveryEnvironment }
func (d *fakeEnvDriver) SecretEnvInWorker() bool          { return true }
func (d *fakeEnvDriver) SecretsChanged(context.Context, string, []sandbox.Secret) (sandbox.SecretChange, error) {
	return sandbox.SecretChange{RestartRequired: true}, nil
}

func TestMicrosandboxPlaceholderChangePreflightRefusal(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "s3cret-value-xyz",
		Hosts: &hosts, Placeholder: stringPointer("111111111"),
	})
	driver := &fakeMicroDriver{
		workspace: t.TempDir(), config: "old-config",
		preflightErr: errors.New(PlaceholderRefusalMessage),
	}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	control := controlWithVault(t, store)
	control.opts.Workspace.Path = driver.workspace
	control.opts.Sandbox = manager
	oldResolved := control.resolveSecrets(sandbox.DeliverySubstitute)
	control.setActiveSubstitutes(oldResolved.delivered)
	control.recordSecretsWithKind(oldResolved.state, "", boolPointer(false), "")
	beforeGrants := grantsForActive(oldResolved.delivered, control.activeSubstitutes())

	entries, err := store.PreviewEntries(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
	})
	if err != nil {
		t.Fatal(err)
	}
	err = control.preflightSecretChange(context.Background(), entries)
	if err == nil {
		t.Fatal("unsupported placeholder change should be refused")
	}
	var refused SecretRefusedError
	if !errors.As(err, &refused) {
		t.Fatalf("refusal type = %T %v, want SecretRefusedError", err, err)
	}
	if !strings.Contains(err.Error(), "cannot apply the placeholder change") {
		t.Errorf("refusal should be readable: %q", err.Error())
	}
	if strings.Contains(err.Error(), "s3cret-value-xyz") {
		t.Errorf("refusal leaked the value: %q", err.Error())
	}
	if driver.preflightCalls != 1 || driver.secretsChanged != 0 {
		t.Errorf("driver calls preflight=%d changed=%d", driver.preflightCalls, driver.secretsChanged)
	}
	if driver.config != "old-config" {
		t.Errorf("refusal rewrote the driver config: %q", driver.config)
	}
	resolvedAfter, err := store.Resolve(driver.workspace)
	if err != nil {
		t.Fatal(err)
	}
	if len(resolvedAfter) != 1 || resolvedAfter[0].Placeholder != "111111111" || resolvedAfter[0].Value != "s3cret-value-xyz" {
		t.Errorf("refusal changed the vault: %+v", resolvedAfter)
	}
	if active := control.activeSubstitutes(); active["TOKEN"] != "111111111" {
		t.Errorf("refusal changed the active placeholder: %+v", active)
	}
	if afterGrants := grantsForActive(control.resolveSecrets(sandbox.DeliverySubstitute).delivered, control.activeSubstitutes()); afterGrants[0].Placeholder != beforeGrants[0].Placeholder {
		t.Errorf("refusal changed the grants: %+v", afterGrants)
	}
	if control.SecretsRestart() {
		t.Error("refusal should not record a restart")
	}
}

func TestMicrosandboxWithoutPreflightSeamRefusesPlaceholderChange(t *testing.T) {
	driver := &wakeDriver{workspace: t.TempDir()}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v", Hosts: &hosts,
		Placeholder: stringPointer("111111111"),
	})
	control := controlWithVault(t, store)
	control.opts.Workspace.Path = driver.workspace
	control.opts.Sandbox = manager
	entries, err := store.PreviewEntries(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
	})
	if err != nil {
		t.Fatal(err)
	}
	err = control.preflightSecretChange(context.Background(), entries)
	var refused SecretRefusedError
	if !errors.As(err, &refused) || refused.Message != PlaceholderRefusalMessage {
		t.Fatalf("refusal = %v, want %q", err, PlaceholderRefusalMessage)
	}
}

func TestSupportedMicrosandboxPlaceholderPathReportsSandboxRestartOrLive(t *testing.T) {
	for _, restart := range []bool{true, false} {
		name := "live"
		if restart {
			name = "restart"
		}
		t.Run(name, func(t *testing.T) {
			driver := &fakeMicroDriver{workspace: t.TempDir(), restart: restart}
			manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
			if err != nil {
				t.Fatal(err)
			}
			hosts := []string{"api.example.com"}
			store := vaultWith(t, vault.Upsert{
				Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v", Hosts: &hosts,
				Placeholder: stringPointer("111111111"),
			})
			control := controlWithVault(t, store)
			control.opts.Workspace.Path = driver.workspace
			control.opts.Sandbox = manager
			oldResolved := control.resolveSecrets(sandbox.DeliverySubstitute)
			control.setActiveSubstitutes(oldResolved.delivered)
			control.setAppliedSecrets(oldResolved.delivered)

			entries, err := store.PreviewEntries(vault.Upsert{
				Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := control.preflightSecretChange(context.Background(), entries); err != nil {
				t.Fatalf("supported preflight should pass: %v", err)
			}
			if driver.preflightCalls != 1 {
				t.Errorf("preflight calls = %d", driver.preflightCalls)
			}
			if _, err := store.Upsert(vault.Upsert{
				Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
			}); err != nil {
				t.Fatal(err)
			}
			updated := control.resolveSecrets(sandbox.DeliverySubstitute)
			if err := control.applyEngineSecrets(context.Background(), manager, updated, true); err != nil {
				t.Fatal(err)
			}
			if driver.secretsChanged != 1 {
				t.Errorf("driver changed calls = %d", driver.secretsChanged)
			}
			if restart {
				if !control.SecretsRestart() || control.SecretsRestartKind() != "sandbox" {
					t.Errorf("restart = %t kind=%q, want sandbox", control.SecretsRestart(), control.SecretsRestartKind())
				}
				if active := control.activeSubstitutes(); active["TOKEN"] != "111111111" {
					t.Errorf("active changed before sandbox restart: %+v", active)
				}
			} else {
				if control.SecretsRestart() {
					t.Error("live apply should not owe a restart")
				}
				if active := control.activeSubstitutes(); active["TOKEN"] != "222222222" {
					t.Errorf("live apply should update active: %+v", active)
				}
			}
		})
	}
}

func TestHandleSecretRequestDefaultsAndExistingLookup(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "stored desc", Value: "v",
		Hosts: &hosts, Substitution: &vault.Substitution{Query: true, Body: true},
		Placeholder: stringPointer("123456789"), Format: stringPointer("9-digit hint"),
	})
	worker := newFakeWorker()
	control := controlWithWorker(t, worker)
	control.opts.Vault = store
	sub, _ := control.hub.subscribe("7")
	t.Cleanup(func() { control.hub.release(sub.ID) })

	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "r1", ConversationID: "7", Name: "TOKEN",
	})
	prompt, ok := control.SecretPrompt("r1")
	if !ok {
		t.Fatal("request should stay pending")
	}
	if !prompt.Existing || prompt.Description != "stored desc" || len(prompt.Hosts) != 1 || prompt.Hosts[0] != "api.example.com" {
		t.Errorf("existing defaults = %+v", prompt)
	}
	if prompt.Substitution == nil || prompt.Substitution.Headers || !prompt.Substitution.Query || !prompt.Substitution.Body {
		t.Errorf("existing substitution = %+v", prompt.Substitution)
	}
	if prompt.Placeholder != "123456789" || prompt.Format != "9-digit hint" {
		t.Errorf("existing placeholder/format = %+v", prompt)
	}
	select {
	case frame := <-sub.Frames:
		if frame.Type != "secret" || frame.Secret == nil || frame.Secret.Kind != "request" {
			t.Fatalf("event = %+v", frame)
		}
		event := frame.Secret
		if !event.Existing || event.Substitution == nil || event.Placeholder != "123456789" ||
			event.Format != "9-digit hint" || event.Scope != "workspace" {
			t.Errorf("request event = %+v", event)
		}
	case <-time.After(time.Second):
		t.Fatal("request event not published")
	}

	// A new secret defaults headers and its effective default placeholder.
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "r2", ConversationID: "7", Name: "NEW_ONE",
		Description: "new desc", Hosts: []string{"new.example.com"},
	})
	newPrompt, ok := control.SecretPrompt("r2")
	if !ok {
		t.Fatal("new request should be pending")
	}
	if newPrompt.Existing || newPrompt.Substitution == nil || !newPrompt.Substitution.Headers ||
		newPrompt.Substitution.Query || newPrompt.Substitution.Body {
		t.Errorf("new defaults = %+v", newPrompt)
	}
	if newPrompt.Placeholder != "$MSB_NEW_ONE" || newPrompt.Format != "" {
		t.Errorf("new placeholder/format = %+v", newPrompt)
	}

	// Tool fields override stored values.
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "r3", ConversationID: "7", Name: "TOKEN",
		Description: "tool desc", Hosts: []string{"override.example.com"},
		Substitution: &protocol.Substitution{Headers: true, Body: true},
		Placeholder:  "987654321", Format: "override hint",
	})
	override, ok := control.SecretPrompt("r3")
	if !ok {
		t.Fatal("override request should be pending")
	}
	if override.Description != "tool desc" || override.Hosts[0] != "override.example.com" ||
		!override.Substitution.Headers || !override.Substitution.Body || override.Substitution.Query {
		t.Errorf("override defaults = %+v", override)
	}
	if override.Placeholder != "987654321" || override.Format != "override hint" {
		t.Errorf("override placeholder/format = %+v", override)
	}

	// An all-off request is refused before a card, and the tool is told.
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "r4", ConversationID: "7", Name: "ALL_OFF",
		Substitution: &protocol.Substitution{},
	})
	if _, ok := control.SecretPrompt("r4"); ok {
		t.Fatal("all-off request should not open a card")
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		for _, command := range worker.asked() {
			if command.SecretRequestID == "r4" && command.Cancelled {
				if !strings.Contains(command.Reason, "substitution") {
					t.Errorf("all-off reason = %q", command.Reason)
				}
				return
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("all-off request did not answer the tool")
}

func TestAnswerSecretListAndResolveOutcomeMetadata(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "s3cret-value",
		Hosts: &hosts, Substitution: &vault.Substitution{Headers: true, Query: true},
		Placeholder: stringPointer("123456789"), Format: stringPointer("hint"),
	})
	worker := newFakeWorker()
	control := controlWithWorker(t, worker)
	control.opts.Vault = store
	sub, _ := control.hub.subscribe("7")
	t.Cleanup(func() { control.hub.release(sub.ID) })

	control.answerSecretList(protocol.Frame{Type: "secret_list", ID: "l1"})
	asked := worker.asked()
	if len(asked) == 0 || asked[len(asked)-1].Type != "secret_list_answer" {
		t.Fatalf("worker commands = %+v", asked)
	}
	info := asked[len(asked)-1].Secrets[0]
	if info.Substitution == nil || !info.Substitution.Headers || !info.Substitution.Query ||
		info.Placeholder != "123456789" || info.Format != "hint" {
		t.Errorf("list info = %+v", info)
	}
	encoded, _ := json.Marshal(asked[len(asked)-1])
	if strings.Contains(string(encoded), "s3cret-value") {
		t.Errorf("list answer leaked value: %s", encoded)
	}

	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "r1", ConversationID: "7", Name: "TOKEN",
	})
	meta := vault.Meta{
		Name: "TOKEN", Description: "d", Scope: vault.Global, Hosts: hosts,
		Substitution: vault.Substitution{Headers: true, Query: true, Body: false},
		Placeholder:  "987654321", Format: "new hint",
	}
	if !control.ResolveSecretOutcome("r1", SecretResolution{
		Scope: "workspace", RestartRequired: true, RestartKind: "worker", Meta: &meta,
	}) {
		t.Fatal("resolve should find pending request")
	}
	asked = worker.asked()
	answer := asked[len(asked)-1]
	if answer.Type != "secret_answer" || !answer.RestartRequired || answer.RestartKind != "worker" ||
		answer.Substitution == nil || answer.Placeholder != "987654321" || answer.Format != "new hint" {
		t.Errorf("answer command = %+v", answer)
	}
	var event *protocol.SecretEvent
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && event == nil {
		select {
		case frame := <-sub.Frames:
			if frame.Secret != nil && frame.Secret.Kind == "resolved" {
				event = frame.Secret
			}
		case <-time.After(20 * time.Millisecond):
		}
	}
	if event == nil || event.RestartKind != "worker" || event.Placeholder != "987654321" ||
		event.Substitution == nil || event.Format != "new hint" {
		t.Errorf("resolved event = %+v", event)
	}

	// Environment engine list and answer make no substitution claim.
	envDriver := &fakeEnvDriver{workspace: control.opts.Workspace.Path}
	envManager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: envDriver})
	if err != nil {
		t.Fatal(err)
	}
	envWorker := newFakeWorker()
	envControl := controlWithWorker(t, envWorker)
	envControl.opts.Vault = store
	envControl.opts.Sandbox = envManager
	envControl.answerSecretList(protocol.Frame{Type: "secret_list", ID: "l2"})
	envAsked := envWorker.asked()
	envInfo := envAsked[len(envAsked)-1].Secrets[0]
	if envInfo.Substitution != nil || envInfo.Placeholder != "" || envInfo.Format != "" {
		t.Errorf("environment list metadata claimed substitution: %+v", envInfo)
	}
}

func TestTwoWorkspacesGlobalPlaceholderChangeStaysIndependent(t *testing.T) {
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: "v", Hosts: &hosts,
		Placeholder: stringPointer("111111111"),
	})
	first := controlWithVault(t, store)
	second := controlWithVault(t, store)
	t.Cleanup(first.Close)
	t.Cleanup(second.Close)
	oldFirst := first.resolveSecrets(sandbox.DeliverySubstitute)
	oldSecond := second.resolveSecrets(sandbox.DeliverySubstitute)
	first.setActiveSubstitutes(oldFirst.delivered)
	second.setActiveSubstitutes(oldSecond.delivered)
	first.recordSecretsWithKind(oldFirst.state, "", boolPointer(false), "")
	second.recordSecretsWithKind(oldSecond.state, "", boolPointer(false), "")

	if _, err := store.Upsert(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer("222222222"),
	}); err != nil {
		t.Fatal(err)
	}
	newFirst := first.resolveSecrets(sandbox.DeliverySubstitute)
	newSecond := second.resolveSecrets(sandbox.DeliverySubstitute)
	if err := first.applyProxySecrets(context.Background(), newFirst, true); err != nil {
		t.Fatal(err)
	}
	if err := second.applyProxySecrets(context.Background(), newSecond, true); err != nil {
		t.Fatal(err)
	}
	if !first.SecretsRestart() || !second.SecretsRestart() {
		t.Fatal("both workspaces should wait for their own restart")
	}
	// Restarting workspace one updates only its active placeholder and grants.
	first.setActiveSubstitutes(newFirst.delivered)
	first.recordSecretsWithKind(newFirst.state, "", boolPointer(false), "")
	if active := first.activeSubstitutes(); active["TOKEN"] != "222222222" {
		t.Errorf("first active after restart = %+v", active)
	}
	if active := second.activeSubstitutes(); active["TOKEN"] != "111111111" {
		t.Errorf("second active changed with first restart = %+v", active)
	}
	secondGrants := grantsForActive(newSecond.delivered, second.activeSubstitutes())
	if secondGrants[0].Placeholder != "111111111" {
		t.Errorf("running second workspace lost its old grant: %+v", secondGrants)
	}
	if !second.SecretsRestart() || second.SecretsRestartKind() != "worker" {
		t.Errorf("second restart = %t %q", second.SecretsRestart(), second.SecretsRestartKind())
	}
}
