package control

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/microsandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

var _ PlaceholderPreflight = (*microsandbox.Microsandbox)(nil)

const (
	preflightValue = "s3cret-value-xyz"
	preflightOld   = "111111111"
	preflightNext  = "222222222"
)

type preflightSubstitution struct {
	Headers bool `json:"headers"`
	Query   bool `json:"query"`
	Body    bool `json:"body"`
}

type preflightEngineSecret struct {
	EnvVar       string                `json:"env_var"`
	Placeholder  string                `json:"placeholder,omitempty"`
	AllowedHosts []map[string]string   `json:"allowed_hosts"`
	Substitution preflightSubstitution `json:"substitution"`
}

// preflightRunner is the engine binary behind a real microsandbox driver. It serves list
// and inspect from the state the test sets and records every call and environment.
type preflightRunner struct {
	name      string
	status    string
	active    []preflightEngineSecret
	persisted []preflightEngineSecret
	calls     [][]string
	envs      [][]string
}

func (r *preflightRunner) Run(ctx context.Context, args ...string) (string, error) {
	return r.RunEnv(ctx, nil, args...)
}

func (r *preflightRunner) RunEnv(_ context.Context, env []string, args ...string) (string, error) {
	r.calls = append(r.calls, append([]string(nil), args...))
	r.envs = append(r.envs, append([]string(nil), env...))
	if len(args) == 0 {
		return "", nil
	}
	switch args[0] {
	case "list":
		if r.status == "" {
			return "[]", nil
		}
		payload, _ := json.Marshal([]map[string]string{{"name": r.name, "status": r.status}})
		return string(payload), nil
	case "inspect":
		payload, _ := json.Marshal(map[string]any{
			"active_config": map[string]any{"network": map[string]any{"secrets": map[string]any{"secrets": r.active}}},
			"config":        map[string]any{"network": map[string]any{"secrets": map[string]any{"secrets": r.persisted}}},
		})
		return string(payload), nil
	default:
		return "", nil
	}
}

func preflightEngineSecrets(secrets []sandbox.Secret) []preflightEngineSecret {
	out := make([]preflightEngineSecret, 0, len(secrets))
	for _, secret := range secrets {
		placeholder := secret.Placeholder
		if placeholder == "" {
			placeholder = "$MSB_" + secret.Name
		}
		hosts := make([]map[string]string, 0, len(secret.Hosts))
		for _, host := range secret.Hosts {
			kind := "exact"
			if strings.HasPrefix(host, "*.") {
				kind = "wildcard"
			}
			hosts = append(hosts, map[string]string{kind: strings.ToLower(host)})
		}
		out = append(out, preflightEngineSecret{
			EnvVar:       secret.Name,
			Placeholder:  placeholder,
			AllowedHosts: hosts,
			Substitution: preflightSubstitution{
				Headers: secret.Headers,
				Query:   secret.Query,
				Body:    secret.Body,
			},
		})
	}
	return out
}

// supportedPreflightRunner adds the supported engine/SDK placeholder path to the same fake
// engine, so the real microsandbox driver sees an engine that can apply a placeholder change.
type supportedPreflightRunner struct {
	*preflightRunner
	restart bool
	updates int
}

func (r *supportedPreflightRunner) UpdateSecretPlaceholders(_ context.Context, _ string, desired []sandbox.Secret) (sandbox.SecretChange, error) {
	r.updates++
	r.persisted = preflightEngineSecrets(desired)
	if !r.restart {
		r.active = preflightEngineSecrets(desired)
	}
	return sandbox.SecretChange{RestartRequired: r.restart}, nil
}

type preflightFixture struct {
	ctx           context.Context
	workspacePath string
	store         *vault.Store
	control       *Control
	base          *preflightRunner
	supported     *supportedPreflightRunner
}

// newPreflightFixture wires a control around a real microsandbox driver. The engine serves
// the old placeholder until the supported path, when requested, applies the new one.
func newPreflightFixture(t *testing.T, supported, restart bool) *preflightFixture {
	t.Helper()
	ctx := context.Background()
	workspacePath := t.TempDir()
	name := sandbox.Name(workspacePath)
	hosts := []string{"api.example.com"}
	store := vaultWith(t, vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Description: "d", Value: preflightValue,
		Hosts: &hosts, Placeholder: stringPointer(preflightOld),
	})
	oldSecrets := []sandbox.Secret{{
		Name: "TOKEN", Value: preflightValue, Hosts: hosts, Headers: true, Placeholder: preflightOld,
	}}
	engine := preflightEngineSecrets(oldSecrets)
	base := &preflightRunner{
		name: name, status: "Running",
		active: slices.Clone(engine), persisted: slices.Clone(engine),
	}
	var runner sandbox.Runner = base
	var supportedRunner *supportedPreflightRunner
	if supported {
		supportedRunner = &supportedPreflightRunner{preflightRunner: base, restart: restart}
		runner = supportedRunner
	}
	driver := microsandbox.NewMicrosandbox(t.TempDir()).WithRunner(runner)
	manager, err := sandbox.Open(ctx, sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	control := controlWithVault(t, store)
	control.opts.Workspace.Path = workspacePath
	control.opts.Sandbox = manager
	oldResolved := control.resolveSecrets(sandbox.DeliverySubstitute)
	control.setActiveSubstitutes(oldResolved.delivered)
	control.setAppliedSecrets(oldResolved.delivered)
	control.recordSecretsWithKind(oldResolved.state, "", boolPointer(false), "")
	return &preflightFixture{
		ctx: ctx, workspacePath: workspacePath, store: store, control: control,
		base: base, supported: supportedRunner,
	}
}

func (f *preflightFixture) preview(t *testing.T) []vault.Entry {
	t.Helper()
	entries, err := f.store.PreviewEntries(vault.Upsert{
		Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer(preflightNext),
	})
	if err != nil {
		t.Fatal(err)
	}
	return entries
}

func assertPreflightDriverReadOnly(t *testing.T, runner *preflightRunner, forbiddenValue string) {
	t.Helper()
	for _, call := range runner.calls {
		if len(call) == 0 {
			continue
		}
		if call[0] != "list" && call[0] != "inspect" {
			t.Errorf("preflight called engine command %q: %v", call[0], runner.calls)
		}
	}
	for _, env := range runner.envs {
		if slices.ContainsFunc(env, func(entry string) bool {
			return strings.Contains(entry, forbiddenValue)
		}) {
			t.Errorf("preflight put a value in the engine environment: %v", env)
		}
	}
}

func TestRefusalFromDriverRecognizesSandboxSecretRefusal(t *testing.T) {
	err := refusalFromDriver(sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal))
	var refused SecretRefusedError
	if !errors.As(err, &refused) {
		t.Fatalf("refusal = %T %v, want SecretRefusedError", err, err)
	}
	if refused.Message != sandbox.SecretPlaceholderRefusal {
		t.Errorf("refusal message = %q, want %q", refused.Message, sandbox.SecretPlaceholderRefusal)
	}
	if refused.Message != PlaceholderRefusalMessage {
		t.Errorf("control refusal message = %q, want %q", refused.Message, PlaceholderRefusalMessage)
	}

	wrapped := refusalFromDriver(fmt.Errorf("preflight: %w", sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal)))
	if !errors.As(wrapped, &refused) || refused.Message != sandbox.SecretPlaceholderRefusal {
		t.Errorf("wrapped sandbox refusal = %v", wrapped)
	}
}

func TestPreflightRefusesUnsupportedPlaceholderChangeThroughMicrosandboxDriver(t *testing.T) {
	fixture := newPreflightFixture(t, false, false)
	beforeGrants := grantsForActive(fixture.control.resolveSecrets(sandbox.DeliverySubstitute).delivered, fixture.control.activeSubstitutes())

	err := fixture.control.preflightSecretChange(fixture.ctx, fixture.preview(t))
	if err == nil {
		t.Fatal("an unsupported placeholder change should be refused")
	}
	var refused SecretRefusedError
	if !errors.As(err, &refused) {
		t.Fatalf("refusal type = %T %v, want SecretRefusedError", err, err)
	}
	if refused.Message != sandbox.SecretPlaceholderRefusal || err.Error() != PlaceholderRefusalMessage {
		t.Errorf("refusal = %q, want %q", err.Error(), sandbox.SecretPlaceholderRefusal)
	}
	if strings.Contains(err.Error(), preflightValue) {
		t.Errorf("refusal leaked the value: %q", err.Error())
	}
	if len(fixture.base.calls) == 0 {
		t.Fatal("preflight should read the engine state")
	}
	assertPreflightDriverReadOnly(t, fixture.base, preflightValue)
	if len(fixture.base.active) != 1 || fixture.base.active[0].Placeholder != preflightOld ||
		len(fixture.base.persisted) != 1 || fixture.base.persisted[0].Placeholder != preflightOld {
		t.Errorf("preflight changed the engine set: active=%+v persisted=%+v", fixture.base.active, fixture.base.persisted)
	}
	resolvedAfter, err := fixture.store.Resolve(fixture.workspacePath)
	if err != nil {
		t.Fatal(err)
	}
	if len(resolvedAfter) != 1 || resolvedAfter[0].Placeholder != preflightOld || resolvedAfter[0].Value != preflightValue {
		t.Errorf("refusal changed the vault: %+v", resolvedAfter)
	}
	if active := fixture.control.activeSubstitutes(); active["TOKEN"] != preflightOld {
		t.Errorf("refusal changed the active placeholder: %+v", active)
	}
	afterGrants := grantsForActive(fixture.control.resolveSecrets(sandbox.DeliverySubstitute).delivered, fixture.control.activeSubstitutes())
	if afterGrants[0].Placeholder != beforeGrants[0].Placeholder {
		t.Errorf("refusal changed the grants: %+v", afterGrants)
	}
	if fixture.control.SecretsRestart() {
		t.Error("refusal should not record a restart")
	}
}

func TestPreflightAllowsSupportedPlaceholderChangeThroughMicrosandboxDriver(t *testing.T) {
	for _, restart := range []bool{true, false} {
		mode := "live"
		if restart {
			mode = "restart"
		}
		t.Run(mode, func(t *testing.T) {
			fixture := newPreflightFixture(t, true, restart)
			if err := fixture.control.preflightSecretChange(fixture.ctx, fixture.preview(t)); err != nil {
				t.Fatalf("a supported placeholder change should pass preflight: %v", err)
			}
			if fixture.supported.updates != 0 || len(fixture.base.persisted) != 1 || fixture.base.persisted[0].Placeholder != preflightOld {
				t.Fatalf("preflight must be read-only: updates=%d persisted=%+v", fixture.supported.updates, fixture.base.persisted)
			}
			assertPreflightDriverReadOnly(t, fixture.base, preflightValue)

			if _, err := fixture.store.Upsert(vault.Upsert{
				Name: "TOKEN", Scope: vault.Global, Placeholder: stringPointer(preflightNext),
			}); err != nil {
				t.Fatal(err)
			}
			updated := fixture.control.resolveSecrets(sandbox.DeliverySubstitute)
			if err := fixture.control.applyEngineSecrets(fixture.ctx, fixture.control.sandboxManager(), updated, true); err != nil {
				t.Fatal(err)
			}
			if fixture.supported.updates != 1 {
				t.Errorf("supported path updates = %d, want 1", fixture.supported.updates)
			}
			if len(fixture.base.persisted) != 1 || fixture.base.persisted[0].Placeholder != preflightNext {
				t.Errorf("stored placeholder = %+v, want %q", fixture.base.persisted, preflightNext)
			}
			for _, call := range fixture.base.calls {
				if len(call) > 0 && call[0] == "modify" {
					t.Errorf("supported path fell back to CLI modify: %v", fixture.base.calls)
				}
			}
			if restart {
				if !fixture.control.SecretsRestart() || fixture.control.SecretsRestartKind() != "sandbox" {
					t.Errorf("restart = %t kind=%q, want sandbox", fixture.control.SecretsRestart(), fixture.control.SecretsRestartKind())
				}
				if active := fixture.control.activeSubstitutes(); active["TOKEN"] != preflightOld {
					t.Errorf("active placeholder changed before restart: %+v", active)
				}
				if len(fixture.base.active) != 1 || fixture.base.active[0].Placeholder != preflightOld {
					t.Errorf("running engine placeholder changed before restart: %+v", fixture.base.active)
				}
			} else {
				if fixture.control.SecretsRestart() || fixture.control.SecretsRestartKind() != "" {
					t.Errorf("live apply should not need a restart: %t %q", fixture.control.SecretsRestart(), fixture.control.SecretsRestartKind())
				}
				if active := fixture.control.activeSubstitutes(); active["TOKEN"] != preflightNext {
					t.Errorf("live apply should update the active placeholder: %+v", active)
				}
				if len(fixture.base.active) != 1 || fixture.base.active[0].Placeholder != preflightNext {
					t.Errorf("live engine placeholder = %+v, want %q", fixture.base.active, preflightNext)
				}
			}
		})
	}
}
