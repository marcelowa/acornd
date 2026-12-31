package microsandbox

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

func migrationSecrets() []sandbox.Secret {
	token := sandbox.Secret{Name: "TOKEN", Value: "v", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "$ACORND_TOKEN"}
	added := token
	added.Name, added.Placeholder = "ADDED_LATER", "$ACORND_ADDED_LATER"
	return []sandbox.Secret{token, added}
}

func migrationEngine(t *testing.T, stored, active string) (*supportedEngine, *Microsandbox) {
	t.Helper()
	entry := func(placeholder string) []engineSecret {
		secret := engineToken()
		secret.Placeholder = placeholder
		return []engineSecret{secret}
	}
	engine := &fakeEngine{name: "sb", status: "Running", persisted: entry(stored), active: entry(active)}
	supported := &supportedEngine{fakeEngine: engine}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	return supported, driver
}

// The engine cannot add a secret without its value, so the migration names only the ones the
// sandbox already has.
func TestMigrationLeavesOutSecretsTheSandboxLacks(t *testing.T) {
	supported, driver := migrationEngine(t, "$MSB_TOKEN", "$MSB_TOKEN")
	if err := driver.MigrateDefaultPlaceholders(context.Background(), "sb", migrationSecrets()); err != nil {
		t.Fatal(err)
	}
	if len(supported.persisted) != 1 || supported.persisted[0].EnvVar != "TOKEN" {
		t.Fatalf("sent to the engine: %+v", supported.persisted)
	}
}

func TestMigrationStopsASandboxAnEarlierAttemptLeftRunning(t *testing.T) {
	supported, driver := migrationEngine(t, "$ACORND_TOKEN", "$MSB_TOKEN")
	if err := driver.MigrateDefaultPlaceholders(context.Background(), "sb", migrationSecrets()); err != nil {
		t.Fatal(err)
	}
	if supported.updates != 0 || !slices.ContainsFunc(supported.calls, func(call []string) bool { return call[0] == "stop" }) {
		t.Fatalf("updates=%d calls=%v", supported.updates, supported.calls)
	}
}

func TestPlaceholderScriptIsNotTakenFromTheCurrentDirectory(t *testing.T) {
	planted := t.TempDir()
	script := filepath.Join(planted, "worker", "src", "secret-placeholders.ts")
	if err := os.MkdirAll(filepath.Dir(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(script, []byte("planted"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Chdir(planted)
	t.Setenv("ACORND_WORKER", filepath.Join(planted, "worker"))
	driver := NewMicrosandbox(t.TempDir()).WithPlaceholderScript("/bin/sh", "")
	if _, found, ok := driver.placeholderBridge(); ok {
		t.Fatalf("took %s", found)
	}
	if _, found, ok := driver.WithWorkerDir(filepath.Join(planted, "worker")).placeholderBridge(); !ok || found != script {
		t.Fatalf("a named worker folder: %q %v", found, ok)
	}
}
