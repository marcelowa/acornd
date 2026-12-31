package control

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/microsandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

const oldSecretVault = `{
  "version": 1,
  "secrets": [
    {
      "name": "TOKEN",
      "description": "old default",
      "scope": "global",
      "value": "value-must-not-leak",
      "hosts": ["api.example.com"],
      "substitution": {"headers": true},
      "allowEnv": true,
      "rotatedAt": "2026-01-01T00:00:00Z"
    },
    {
      "name": "FORM",
      "description": "custom stays",
      "scope": "global",
      "value": "other-value-must-not-leak",
      "hosts": ["api.example.com"],
      "substitution": {"headers": true},
      "placeholder": "123456789",
      "allowEnv": true,
      "rotatedAt": "2026-01-01T00:00:00Z"
    }
  ]
}
`

func migrationFixture(t *testing.T, supported bool) (*Workspaces, *preflightRunner, *supportedPreflightRunner, *vault.Store, string) {
	t.Helper()
	dir := t.TempDir()
	secretsPath := filepath.Join(dir, "secrets.json")
	if err := os.WriteFile(secretsPath, []byte(oldSecretVault), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := vault.Open(secretsPath)
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	old := sandbox.Secret{
		Name: "TOKEN", Value: "value-must-not-leak", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "$MSB_TOKEN",
	}
	engineSecrets := preflightEngineSecrets([]sandbox.Secret{old})
	name := sandbox.Name(workspace)
	base := &preflightRunner{
		name: name, status: "Running",
		active:    append([]preflightEngineSecret(nil), engineSecrets...),
		persisted: append([]preflightEngineSecret(nil), engineSecrets...),
	}
	var runner sandbox.Runner = base
	var supportedRunner *supportedPreflightRunner
	if supported {
		supportedRunner = &supportedPreflightRunner{preflightRunner: base, restart: true}
		runner = supportedRunner
	}
	dataDir := t.TempDir()
	bin := filepath.Join(dataDir, "tools", "microsandbox", microsandbox.Version, "bin", "msb")
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	driver := microsandbox.NewMicrosandbox(dataDir).WithRunner(runner)
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: dataDir, Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	w := NewWorkspaces(WorkspacesOptions{DataDir: dataDir, Vault: store, Sandbox: manager})
	w.registry["personal"] = Workspace{Name: "personal", Path: workspace}
	return w, base, supportedRunner, store, secretsPath
}

func TestSecretPlaceholderMigrationUpdatesSandboxThenVault(t *testing.T) {
	w, base, supported, store, path := migrationFixture(t, true)
	if err := w.migrateSecretPlaceholders(context.Background()); err != nil {
		t.Fatal(err)
	}
	if supported == nil || supported.updates != 1 {
		t.Fatalf("sandbox placeholder update = %d, want 1", supported.updates)
	}
	if len(callsStartingMessages(base.calls, "stop")) != 1 {
		t.Errorf("running sandbox should be stopped after setting next-start placeholder: %v", base.calls)
	}
	metas, err := store.List()
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]string{}
	for _, meta := range metas {
		byName[meta.Name] = meta.Placeholder
	}
	if byName["TOKEN"] != "$ACORND_TOKEN" || byName["FORM"] != "123456789" {
		t.Errorf("migrated placeholders = %+v", byName)
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(payload), `"placeholderPrefix": "ACORND"`) {
		t.Errorf("vault should record the migration:\n%s", payload)
	}
	// A second boot does nothing.
	base.calls = nil
	supported.updates = 0
	if err := w.migrateSecretPlaceholders(context.Background()); err != nil {
		t.Fatal(err)
	}
	if supported.updates != 0 || len(base.calls) != 0 {
		t.Errorf("second migration ran again: updates=%d calls=%v", supported.updates, base.calls)
	}
}

// A sandbox that cannot be updated must not stop the gateway or hold the vault back.
func TestOpenSurvivesASandboxThatCannotMigrate(t *testing.T) {
	w, base, _, store, _ := migrationFixture(t, false)
	if err := w.persist("personal"); err != nil {
		t.Fatal(err)
	}
	if err := w.Open(context.Background()); err != nil {
		t.Fatalf("the gateway must start: %v", err)
	}
	t.Cleanup(w.Close)
	needed, err := store.PlaceholderMigrationNeeded()
	if err != nil || needed {
		t.Fatalf("vault not migrated: needed=%v err=%v", needed, err)
	}
	for _, call := range base.calls {
		if len(call) > 0 && (call[0] == "modify" || call[0] == "stop") {
			t.Errorf("failed migration touched the sandbox: %v", base.calls)
		}
	}
}

func TestSecretPlaceholderMigrationReportsTheFailedSandbox(t *testing.T) {
	w, _, _, _, _ := migrationFixture(t, false)
	err := w.migrateSecretPlaceholders(context.Background())
	if err == nil || !strings.Contains(err.Error(), "personal") {
		t.Fatalf("err = %v", err)
	}
}

func callsStartingMessages(calls [][]string, command string) [][]string {
	out := [][]string{}
	for _, call := range calls {
		if len(call) > 0 && call[0] == command {
			out = append(out, call)
		}
	}
	return out
}
