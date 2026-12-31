package microsandbox

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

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

type failingStop struct {
	*supportedEngine
	fail bool
}

func (f *failingStop) Run(ctx context.Context, args ...string) (string, error) {
	if f.fail && args[0] == "stop" {
		return "", errors.New("stop refused")
	}
	return f.supportedEngine.Run(ctx, args...)
}

func (f *failingStop) RunEnv(ctx context.Context, env []string, args ...string) (string, error) {
	if f.fail && args[0] == "stop" {
		return "", errors.New("stop refused")
	}
	return f.supportedEngine.RunEnv(ctx, env, args...)
}

// Opening a workspace calls SecretsChanged: after a migration that failed at the stop, it must
// still report that a restart is owed.
func TestAFailedStopIsStillOwedWhenTheWorkspaceOpens(t *testing.T) {
	supported, driver := migrationEngine(t, "$MSB_TOKEN", "$MSB_TOKEN")
	driver.WithRunner(&failingStop{supportedEngine: supported, fail: true})
	secrets := migrationSecrets()[:1]
	if err := driver.MigrateDefaultPlaceholders(context.Background(), "sb", secrets); err == nil {
		t.Fatal("a failed stop must be reported")
	}
	change, err := driver.SecretsChanged(context.Background(), "sb", secrets)
	if err != nil || !change.RestartRequired {
		t.Fatalf("change=%+v err=%v", change, err)
	}
}

func TestAHungPlaceholderScriptIsCutOff(t *testing.T) {
	script := filepath.Join(t.TempDir(), "hang.sh")
	if err := os.WriteFile(script, []byte("exec sleep 30\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	driver := NewMicrosandbox(t.TempDir()).WithPlaceholderScript("/bin/sh", script)
	driver.placeholderTimeout = 100 * time.Millisecond
	started := time.Now()
	if err := driver.updatePlaceholdersWithScript(context.Background(), "sb", migrationSecrets()); err == nil {
		t.Fatal("a hung script must fail")
	}
	if time.Since(started) > 10*time.Second {
		t.Fatalf("took %s", time.Since(started))
	}
}
