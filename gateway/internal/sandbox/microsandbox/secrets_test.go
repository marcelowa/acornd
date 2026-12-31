package microsandbox

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestPolicyRenderKeepsSecretValuesOut(t *testing.T) {
	policy := sandbox.Policy{
		Workspace: "/home/me/work",
		Egress:    true,
		Secrets: []sandbox.Secret{{
			Name: "GITHUB_TOKEN", Description: "release token", Value: "value-must-not-be-here",
			Hosts:   []string{"api.github.com", "*.githubusercontent.com"},
			Headers: true, Query: false, Body: false,
		}},
	}
	rendered := string(render(policy))
	if strings.Contains(rendered, "value-must-not-be-here") {
		t.Fatalf("the policy file must not hold a value:\n%s", rendered)
	}
	for _, want := range []string{
		"secrets:",
		"GITHUB_TOKEN:",
		"value: { $msb_env: ACORND_SECRET_0 }",
		`placeholder: "$ACORND_GITHUB_TOKEN"`,
		"allow: [api.github.com, \"*.githubusercontent.com\"]",
		"substitution: { headers: true, query: false, body: false }",
		"require_tls_identity: true",
	} {
		if !strings.Contains(rendered, want) {
			t.Errorf("policy should contain %q:\n%s", want, rendered)
		}
	}
}

// envRecorder is both a Runner and an EnvRunner, so a create's secret environment is
// visible to the test without reaching the real engine.
type envRecorder struct {
	calls [][]string
	envs  [][]string
}

func (r *envRecorder) Run(_ context.Context, args ...string) (string, error) {
	return r.RunEnv(context.Background(), nil, args...)
}

func (r *envRecorder) RunEnv(_ context.Context, env []string, args ...string) (string, error) {
	r.calls = append(r.calls, args)
	r.envs = append(r.envs, env)
	return "", nil
}

func TestCreatePassesSecretValuesInTheProcessEnvironment(t *testing.T) {
	recorder := &envRecorder{}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(recorder)
	driver.installed = true
	dir := t.TempDir()
	policy := sandbox.Policy{
		Workspace: "/home/me/work",
		Egress:    true,
		Secrets: []sandbox.Secret{{
			Name: "GITHUB_TOKEN", Value: "ghp-value", Hosts: []string{"api.github.com"},
			Headers: true,
		}},
	}
	if err := driver.Create(context.Background(), policy, dir); err != nil {
		t.Fatal(err)
	}
	var createEnv []string
	for index, call := range recorder.calls {
		if len(call) > 0 && call[0] == "create" && (len(call) < 2 || call[1] != "--help") {
			createEnv = recorder.envs[index]
		}
	}
	if !contains(createEnv, "ACORND_SECRET_0=ghp-value") {
		t.Fatalf("the value should be in the create process environment, got %v", createEnv)
	}
	written, err := os.ReadFile(filepath.Join(dir, "sandbox.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(written), "ghp-value") {
		t.Fatalf("the policy file must not hold the value:\n%s", written)
	}
}

func contains(values []string, want string) bool {
	return slices.Contains(values, want)
}

func TestSecretSpecUsesTheEngineSpelling(t *testing.T) {
	cases := []struct {
		secret sandbox.Secret
		want   string
	}{
		{secret: sandbox.Secret{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}, want: "TOKEN@api.example.com"},
		{secret: sandbox.Secret{Name: "TOKEN", Hosts: []string{"api.example.com", "*.example.org"}, Headers: true, Query: true}, want: "TOKEN:query@api.example.com,*.example.org"},
		{secret: sandbox.Secret{Name: "TOKEN", Hosts: []string{"api.example.com"}, Query: true, Body: true}, want: "TOKEN:no-headers,query,body@api.example.com"},
	}
	for _, test := range cases {
		if got := secretSpec(test.secret); got != test.want {
			t.Errorf("secretSpec(%+v) = %q, want %q", test.secret, got, test.want)
		}
	}
}

func TestMergeEnvLastWins(t *testing.T) {
	merged := mergeEnv([]string{"PATH=/bin", "TOKEN=host"}, []string{"MSB_HOME=/state"}, []string{"TOKEN=secret"})
	if !contains(merged, "TOKEN=secret") || !contains(merged, "PATH=/bin") || !contains(merged, "MSB_HOME=/state") {
		t.Fatalf("unexpected merge: %v", merged)
	}
	for _, entry := range merged {
		if strings.HasPrefix(entry, "TOKEN=") && entry != "TOKEN=secret" {
			t.Fatalf("the host variable won: %v", merged)
		}
	}
}

func TestRenderQuotesThePlaceholderLiteral(t *testing.T) {
	policy := sandbox.Policy{
		Workspace: "/home/me/work",
		Egress:    true,
		Secrets: []sandbox.Secret{{
			Name: "TOKEN", Value: "value-that-must-not-render", Hosts: []string{"api.example.com"},
			Placeholder: "123456789", Headers: true,
		}},
	}
	rendered := string(renderWithOwner(policy, owner{}))
	for _, want := range []string{
		`    placeholder: "123456789"`,
		`    value: { $msb_env: ACORND_SECRET_0 }`,
		`    substitution: { headers: true, query: false, body: false }`,
	} {
		if !strings.Contains(rendered, want) {
			t.Errorf("policy should contain %q:\n%s", want, rendered)
		}
	}
	if strings.Contains(rendered, "value-that-must-not-render") {
		t.Fatalf("the policy file must not hold a value:\n%s", rendered)
	}

	policy.Secrets[0].Placeholder = ""
	defaulted := string(renderWithOwner(policy, owner{}))
	if !strings.Contains(defaulted, `    placeholder: "$ACORND_TOKEN"`) {
		t.Errorf("an empty placeholder should render the default literal:\n%s", defaulted)
	}
}

func TestYAMLQuotedAlwaysQuotesAndEscapes(t *testing.T) {
	cases := []struct{ in, want string }{
		{"123456789", `"123456789"`},
		{"$MSB_TOKEN", `"$MSB_TOKEN"`},
		{`a"b\c`, `"a\"b\\c"`},
		{"a\nb", `"a\nb"`},
		{"", `""`},
	}
	for _, test := range cases {
		if got := yamlQuoted(test.in); got != test.want {
			t.Errorf("yamlQuoted(%q) = %q, want %q", test.in, got, test.want)
		}
	}
}

func TestSameSecretPolicyComparesHostsAndSubstitution(t *testing.T) {
	desired := []sandbox.Secret{{
		Name: "TOKEN", Hosts: []string{"api.example.com", "*.example.org"},
		Headers: true, Query: true,
	}}
	current := []engineSecret{{
		EnvVar:       "TOKEN",
		Placeholder:  defaultPlaceholder("TOKEN"),
		AllowedHosts: []json.RawMessage{json.RawMessage(`{"exact":"api.example.com"}`), json.RawMessage(`{"wildcard":"*.example.org"}`)},
	}}
	current[0].Substitution.Headers = true
	current[0].Substitution.Query = true
	if !sameSecretPolicy(current, desired) {
		t.Fatal("equal policies should compare equal")
	}
	current[0].Substitution.Query = false
	if sameSecretPolicy(current, desired) {
		t.Fatal("a different substitution should not compare equal")
	}
}

func TestSameSecretPolicyComparesPlaceholders(t *testing.T) {
	desired := func(placeholder string) []sandbox.Secret {
		return []sandbox.Secret{{
			Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: placeholder,
		}}
	}
	current := func(placeholder string) []engineSecret {
		entry := engineToken()
		entry.Placeholder = placeholder
		return []engineSecret{entry}
	}
	cases := []struct {
		name             string
		current, desired string
		same             bool
	}{
		{"same custom placeholder", "123456789", "123456789", true},
		{"different custom placeholder", "123456789", "987654321", false},
		{"our default matches a stored default", "$ACORND_TOKEN", "", true},
		{"old engine default is not our default", "$MSB_TOKEN", "", false},
		{"missing engine field means the engine default", "", "", false},
		{"engine default against desired custom", "", "123456789", false},
		{"engine custom against desired default", "123456789", "", false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := sameSecretPolicy(current(test.current), desired(test.desired)); got != test.same {
				t.Errorf("sameSecretPolicy = %v, want %v", got, test.same)
			}
		})
	}
}

// fixedOutputRunner returns the same output for every engine call.
type fixedOutputRunner struct {
	output string
}

func (r *fixedOutputRunner) Run(context.Context, ...string) (string, error) {
	return r.output, nil
}

func TestInspectReadsThePlaceholderField(t *testing.T) {
	output := `{
		"active_config": {"network": {"secrets": {"secrets": [
			{"env_var": "TOKEN", "placeholder": "123456789", "allowed_hosts": [{"exact": "api.example.com"}], "substitution": {"headers": true}}
		]}}},
		"config": {"network": {"secrets": {"secrets": [
			{"env_var": "TOKEN", "placeholder": "123456789", "allowed_hosts": [{"exact": "api.example.com"}], "substitution": {"headers": true}}
		]}}}
	}`
	runner := &fixedOutputRunner{output: output}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(runner)
	driver.installed = true
	inspect, err := driver.inspect(context.Background(), "ws")
	if err != nil {
		t.Fatal(err)
	}
	if got := inspect.ActiveConfig.secrets(); len(got) != 1 || got[0].Placeholder != "123456789" {
		t.Errorf("active placeholder = %+v", got)
	}
	if got := inspect.Config.secrets(); len(got) != 1 || got[0].Placeholder != "123456789" {
		t.Errorf("stored placeholder = %+v", got)
	}
}

func TestPlaceholderChangeDetection(t *testing.T) {
	custom := engineToken()
	custom.Placeholder = "123456789"
	defaulted := engineToken()
	cases := []struct {
		name    string
		current []engineSecret
		desired []sandbox.Secret
		change  bool
	}{
		{
			name:    "same custom placeholder",
			current: []engineSecret{custom},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "123456789"}},
		},
		{
			name:    "changed custom placeholder",
			current: []engineSecret{custom},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "987654321"}},
			change:  true,
		},
		{
			name:    "custom cleared to default",
			current: []engineSecret{custom},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}},
			change:  true,
		},
		{
			name:    "same default placeholder",
			current: []engineSecret{defaulted},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}},
		},
		{
			name:    "old engine default needs migration",
			current: []engineSecret{{EnvVar: "TOKEN", Placeholder: engineDefaultPlaceholder("TOKEN")}},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}},
			change:  true,
		},
		{
			name:    "new name with our default placeholder",
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}},
			change:  true,
		},
		{
			name:    "new name with custom placeholder",
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "123456789"}},
			change:  true,
		},
		{
			name:    "empty engine field is the old engine default",
			current: []engineSecret{func() engineSecret { entry := engineToken(); entry.Placeholder = ""; return entry }()},
			desired: []sandbox.Secret{{Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true}},
			change:  true,
		},
		{
			name:    "removed secret is not a placeholder change",
			current: []engineSecret{custom},
			desired: nil,
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := placeholderChange(test.current, test.desired); got != test.change {
				t.Errorf("placeholderChange = %v, want %v", got, test.change)
			}
		})
	}
}

func assertPreflightReadOnly(t *testing.T, engine *fakeEngine, forbiddenValue string) {
	t.Helper()
	for _, call := range engine.calls {
		if len(call) == 0 {
			continue
		}
		if call[0] != "list" && call[0] != "inspect" {
			t.Errorf("preflight called engine command %q: %v", call[0], engine.calls)
		}
	}
	for _, env := range engine.envs {
		if slices.ContainsFunc(env, func(entry string) bool {
			return strings.Contains(entry, forbiddenValue)
		}) {
			t.Errorf("preflight put a value in the engine environment: %v", env)
		}
	}
}

func TestPreflightPlaceholderChangeAllowsChangesWithoutUnsupportedPlaceholder(t *testing.T) {
	name := sandbox.Name("/home/me/work")
	custom := engineToken()
	custom.Placeholder = "123456789"
	stored := custom
	stored.Placeholder = "987654321"
	value := "value-must-not-leak"
	desired := sandbox.Secret{
		Name: "TOKEN", Value: value, Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "123456789",
	}
	defaulted := desired
	defaulted.Placeholder = ""
	storedDesired := desired
	storedDesired.Placeholder = "987654321"
	cases := []struct {
		name              string
		status            string
		active, persisted []engineSecret
		desired           []sandbox.Secret
	}{
		{"absent sandbox gets the placeholder at creation", "", nil, nil, []sandbox.Secret{desired}},
		{"unchanged default placeholder", "Running", []engineSecret{engineToken()}, []engineSecret{engineToken()}, []sandbox.Secret{defaulted}},
		{"unchanged custom placeholder", "Running", []engineSecret{custom}, []engineSecret{custom}, []sandbox.Secret{desired}},
		{"placeholder already stored for the next start", "Running", []engineSecret{custom}, []engineSecret{stored}, []sandbox.Secret{storedDesired}},
		{"new name with the engine's default placeholder", "Running", []engineSecret{custom}, []engineSecret{custom}, []sandbox.Secret{
			desired,
			{Name: "OTHER", Value: value, Hosts: []string{"api.example.com"}, Headers: true, Placeholder: engineDefaultPlaceholder("OTHER")},
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			engine := &fakeEngine{
				name: name, status: test.status,
				active: slices.Clone(test.active), persisted: slices.Clone(test.persisted),
			}
			driver := secretDriverFor(t, engine)
			if err := driver.PreflightPlaceholderChange(context.Background(), name, test.desired); err != nil {
				t.Fatalf("preflight should allow this change: %v", err)
			}
			if !reflect.DeepEqual(engine.active, test.active) || !reflect.DeepEqual(engine.persisted, test.persisted) {
				t.Errorf("preflight changed the engine set: active=%+v persisted=%+v", engine.active, engine.persisted)
			}
			assertPreflightReadOnly(t, engine, value)
		})
	}
}

func TestPreflightPlaceholderChangeRefusesUnsupportedChangesWithoutSideEffects(t *testing.T) {
	workspace := "/home/me/work"
	custom := engineToken()
	custom.Placeholder = "123456789"
	other := engineToken()
	other.EnvVar = "OTHER"
	other.Placeholder = "$MSB_OTHER"
	value := "value-must-not-leak"
	changed := sandbox.Secret{
		Name: "TOKEN", Value: value, Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "987654321",
	}
	newCustom := changed
	newCustom.Name = "NEW_TOKEN"
	cleared := changed
	cleared.Placeholder = ""
	cases := []struct {
		name              string
		status            string
		active, persisted []engineSecret
		desired           []sandbox.Secret
	}{
		{"changing a custom placeholder on a running sandbox", "Running", []engineSecret{custom, other}, []engineSecret{custom, other}, []sandbox.Secret{changed}},
		{"adding a new custom placeholder on a running sandbox", "Running", []engineSecret{other}, []engineSecret{other}, []sandbox.Secret{newCustom}},
		{"changing a placeholder on a stopped sandbox", "Stopped", nil, []engineSecret{custom, other}, []sandbox.Secret{changed}},
		{"clearing a custom placeholder to the default", "Running", []engineSecret{custom}, []engineSecret{custom}, []sandbox.Secret{cleared}},
		{"adding a new secret with our default placeholder", "Running", []engineSecret{other}, []engineSecret{other}, []sandbox.Secret{
			{Name: "NEW_TOKEN", Value: "new-secret-value", Hosts: []string{"api.example.com"}, Headers: true},
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			engine := &fakeEngine{
				name: sandbox.Name(workspace), status: test.status,
				active: slices.Clone(test.active), persisted: slices.Clone(test.persisted),
			}
			driver := secretDriverFor(t, engine)
			configPath := filepath.Join(t.TempDir(), "sandbox.yaml")
			configBefore := "sandbox.yaml must stay untouched\n"
			if err := os.WriteFile(configPath, []byte(configBefore), 0o644); err != nil {
				t.Fatal(err)
			}

			err := driver.PreflightPlaceholderChange(context.Background(), engine.name, test.desired)
			if !sandbox.IsSecretRefusal(err) {
				t.Fatalf("want a typed refusal, got %T %v", err, err)
			}
			if _, ok := errors.AsType[sandbox.SecretRefusalError](err); !ok {
				t.Fatalf("errors.AsType did not find SecretRefusalError: %T", err)
			}
			if err.Error() != sandbox.SecretPlaceholderRefusal {
				t.Errorf("refusal = %q, want %q", err.Error(), sandbox.SecretPlaceholderRefusal)
			}
			if strings.Contains(err.Error(), value) {
				t.Fatalf("the refusal leaked a value: %q", err)
			}
			if !reflect.DeepEqual(engine.active, test.active) || !reflect.DeepEqual(engine.persisted, test.persisted) {
				t.Errorf("the engine set changed on refusal: active=%+v persisted=%+v", engine.active, engine.persisted)
			}
			after, err := os.ReadFile(configPath)
			if err != nil {
				t.Fatal(err)
			}
			if string(after) != configBefore {
				t.Errorf("preflight rewrote the sandbox config:\n%s", after)
			}
			assertPreflightReadOnly(t, engine, value)
		})
	}
}

// fakeEngine is a running sandbox whose stored and active secret sets the test controls. It
// applies a live modify to both, a next-start modify to the stored copy, and can refuse a
// live apply the way the real engine does when a name changes.
type fakeEngine struct {
	name       string
	status     string
	active     []engineSecret
	persisted  []engineSecret
	refuseLive bool
	calls      [][]string
	envs       [][]string
}

func (f *fakeEngine) Run(ctx context.Context, args ...string) (string, error) {
	return f.RunEnv(ctx, nil, args...)
}

func (f *fakeEngine) RunEnv(_ context.Context, env []string, args ...string) (string, error) {
	f.calls = append(f.calls, args)
	f.envs = append(f.envs, env)
	switch {
	case len(args) == 0:
		return "", nil
	case args[0] == "list":
		if f.status == "" {
			return "[]", nil
		}
		payload, _ := json.Marshal([]map[string]string{{"name": f.name, "status": f.status}})
		return string(payload), nil
	case args[0] == "inspect":
		payload, _ := json.Marshal(map[string]any{
			"active_config": map[string]any{"network": map[string]any{"secrets": map[string]any{"secrets": f.active}}},
			"config":        map[string]any{"network": map[string]any{"secrets": map[string]any{"secrets": f.persisted}}},
		})
		return string(payload), nil
	case args[0] == "modify":
		f.modify(args)
		return "", nil
	case args[0] == "create" && len(args) > 1 && args[1] == "--help":
		return "", nil
	default:
		return "", nil
	}
}

func (f *fakeEngine) modify(args []string) {
	nextStart := false
	remove := ""
	spec := ""
	for index := 2; index < len(args); index++ {
		switch args[index] {
		case "--next-start":
			nextStart = true
		case "--secret-rm":
			index++
			remove = args[index]
		case "--secret":
			index++
			spec = args[index]
		}
	}
	if remove != "" {
		f.persisted = withoutSecret(f.persisted, remove)
		if !nextStart {
			f.active = withoutSecret(f.active, remove)
		}
		return
	}
	if spec == "" {
		return
	}
	entry := secretFromSpec(spec)
	if nextStart {
		f.persisted = withSecret(f.persisted, entry)
		return
	}
	if f.refuseLive {
		// The engine answered "this needs a restart": the stored copy changed, the running
		// one did not.
		f.persisted = withSecret(f.persisted, entry)
		f.active = nil
		return
	}
	f.active = withSecret(f.active, entry)
	f.persisted = withSecret(f.persisted, entry)
}

func secretFromSpec(spec string) engineSecret {
	at := strings.LastIndex(spec, "@")
	policy := spec[:at]
	hosts := strings.Split(spec[at+1:], ",")
	name := policy
	options := ""
	if before, after, ok := strings.Cut(policy, ":"); ok {
		name, options = before, after
	}
	entry := engineSecret{EnvVar: name, Placeholder: engineDefaultPlaceholder(name)}
	entry.Substitution.Headers = true
	for option := range strings.SplitSeq(options, ",") {
		switch option {
		case "no-headers":
			entry.Substitution.Headers = false
		case "query":
			entry.Substitution.Query = true
		case "body":
			entry.Substitution.Body = true
		}
	}
	for _, host := range hosts {
		kind := "exact"
		if strings.HasPrefix(host, "*.") {
			kind = "wildcard"
		}
		pattern, _ := json.Marshal(map[string]string{kind: host})
		entry.AllowedHosts = append(entry.AllowedHosts, pattern)
	}
	return entry
}

// withSecret models the CLI's modify: an existing secret keeps its placeholder because
// `msb modify --secret` has no placeholder option; a new secret gets the engine default.
func withSecret(entries []engineSecret, entry engineSecret) []engineSecret {
	for index := range entries {
		if entries[index].EnvVar == entry.EnvVar {
			entry.Placeholder = entries[index].Placeholder
			entries[index] = entry
			return entries
		}
	}
	return append(entries, entry)
}

func withoutSecret(entries []engineSecret, name string) []engineSecret {
	out := entries[:0]
	for _, entry := range entries {
		if entry.EnvVar != name {
			out = append(out, entry)
		}
	}
	return out
}

func callsStarting(calls [][]string, command string) [][]string {
	out := [][]string{}
	for _, call := range calls {
		if len(call) > 0 && call[0] == command {
			out = append(out, call)
		}
	}
	return out
}

func callIndex(calls [][]string, command string) int {
	for index, call := range calls {
		if len(call) > 0 && call[0] == command {
			return index
		}
	}
	return -1
}

func secretDriverFor(t *testing.T, engine *fakeEngine) *Microsandbox {
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(engine)
	driver.installed = true
	return driver
}

func engineToken() engineSecret {
	entry := engineSecret{EnvVar: "TOKEN", Placeholder: defaultPlaceholder("TOKEN"), AllowedHosts: []json.RawMessage{json.RawMessage(`{"exact":"api.example.com"}`)}}
	entry.Substitution.Headers = true
	return entry
}

func TestSecretsChangedRotatesLive(t *testing.T) {
	workspace := "/home/me/work"
	engine := &fakeEngine{name: sandbox.Name(workspace), status: "Running", active: []engineSecret{engineToken()}, persisted: []engineSecret{engineToken()}}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "new-value", Hosts: []string{"api.example.com"}, Headers: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if change.RestartRequired {
		t.Error("rotating an existing secret should be live")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 1 || contains(modifies[0], "--next-start") {
		t.Fatalf("expected one live modify, got %v", engine.calls)
	}
	index := callIndex(engine.calls, "modify")
	if index < 0 || !contains(engine.envs[index], "TOKEN=new-value") {
		t.Errorf("the value should reach the modify process environment, got %v", engine.envs)
	}
}

func TestSecretsChangedAddsAtNextStart(t *testing.T) {
	workspace := "/home/me/work"
	engine := &fakeEngine{name: sandbox.Name(workspace), status: "Running"}
	supported := &supportedEngine{fakeEngine: engine, change: sandbox.SecretChange{RestartRequired: true}}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "v", Hosts: []string{"api.example.com"}, Headers: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("adding a secret to a running sandbox needs a restart")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 1 || !contains(modifies[0], "--next-start") {
		t.Fatalf("expected one next-start modify, got %v", engine.calls)
	}
	if len(engine.active) != 0 || len(engine.persisted) != 1 {
		t.Errorf("only the stored set should change: active=%v persisted=%v", engine.active, engine.persisted)
	}
}

func TestSecretsChangedRemovesAtNextStart(t *testing.T) {
	engine := &fakeEngine{name: sandbox.Name("/home/me/work"), status: "Running", active: []engineSecret{engineToken()}, persisted: []engineSecret{engineToken()}}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), engine.name, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("removing a secret from a running sandbox needs a restart")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 1 || !contains(modifies[0], "--secret-rm") || !contains(modifies[0], "--next-start") {
		t.Fatalf("expected a next-start removal, got %v", engine.calls)
	}
}

func TestSecretsChangedStoppedStoresIt(t *testing.T) {
	engine := &fakeEngine{name: sandbox.Name("/home/me/work"), status: "Stopped", persisted: []engineSecret{engineToken()}}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "new", Hosts: []string{"api.example.com"}, Headers: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("a stopped sandbox applies the change at its next start")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 1 || !contains(modifies[0], "--next-start") {
		t.Fatalf("expected a next-start change, got %v", engine.calls)
	}
}

func TestSecretsChangedAbsentDoesNothing(t *testing.T) {
	engine := &fakeEngine{}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), sandbox.Name("/home/me/work"), []sandbox.Secret{{
		Name: "TOKEN", Value: "v", Hosts: []string{"api.example.com"}, Headers: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if change.RestartRequired || len(callsStarting(engine.calls, "modify")) != 0 {
		t.Fatalf("an absent sandbox is nothing to change: %v %v", change, engine.calls)
	}
}

func TestSecretsChangedFallsBackWhenLiveIsRefused(t *testing.T) {
	engine := &fakeEngine{
		name: sandbox.Name("/home/me/work"), status: "Running",
		active: []engineSecret{engineToken()}, persisted: []engineSecret{engineToken()},
		refuseLive: true,
	}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "v", Hosts: []string{"api.example.com"}, Headers: true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("a refused live change should report a restart")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 2 {
		t.Fatalf("expected a live try then a next-start retry, got %v", engine.calls)
	}
	if contains(modifies[0], "--next-start") {
		t.Errorf("the first try should be live: %v", modifies)
	}
	if !contains(modifies[1], "--next-start") {
		t.Errorf("the retry should store it: %v", modifies)
	}
}

// supportedEngine is a fake runner that carries the supported SDK/engine path for
// placeholder changes. It updates the stored set only; the running set stays on the old
// placeholder until the restart its result asks for.
type supportedEngine struct {
	*fakeEngine
	change  sandbox.SecretChange
	err     error
	updates int
}

func (s *supportedEngine) UpdateSecretPlaceholders(_ context.Context, _ string, desired []sandbox.Secret) (sandbox.SecretChange, error) {
	s.updates++
	if s.err != nil {
		return sandbox.SecretChange{}, s.err
	}
	persisted := make([]engineSecret, 0, len(desired))
	for _, secret := range substitutedSecrets(desired) {
		entry := secretFromSpec(secretSpec(secret))
		entry.Placeholder = effectivePlaceholder(secret)
		persisted = append(persisted, entry)
	}
	s.persisted = persisted
	return s.change, nil
}

func TestSecretsChangedRefusesPlaceholderChangeWithoutTouchingAnything(t *testing.T) {
	workspace := "/home/me/work"
	custom := engineToken()
	custom.Placeholder = "123456789"
	other := engineToken()
	other.EnvVar = "OTHER"
	other.Placeholder = "$MSB_OTHER"
	changed := sandbox.Secret{
		Name: "TOKEN", Value: "new-secret-value", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "987654321",
	}
	newCustom := changed
	newCustom.Name = "NEW_TOKEN"
	cleared := changed
	cleared.Placeholder = ""
	cases := []struct {
		name              string
		status            string
		active, persisted []engineSecret
		desired           []sandbox.Secret
	}{
		{"changing a custom placeholder on a running sandbox", "Running", []engineSecret{custom, other}, []engineSecret{custom, other}, []sandbox.Secret{changed}},
		{"adding a new custom placeholder on a running sandbox", "Running", []engineSecret{other}, []engineSecret{other}, []sandbox.Secret{newCustom}},
		{"changing a placeholder on a stopped sandbox", "Stopped", nil, []engineSecret{custom, other}, []sandbox.Secret{changed}},
		{"clearing a custom placeholder to the default", "Running", []engineSecret{custom}, []engineSecret{custom}, []sandbox.Secret{cleared}},
		{"adding a new secret with our default placeholder", "Running", []engineSecret{other}, []engineSecret{other}, []sandbox.Secret{
			{Name: "NEW_TOKEN", Value: "new-secret-value", Hosts: []string{"api.example.com"}, Headers: true},
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			engine := &fakeEngine{
				name: sandbox.Name(workspace), status: test.status,
				active: slices.Clone(test.active), persisted: slices.Clone(test.persisted),
			}
			driver := secretDriverFor(t, engine)
			configPath := filepath.Join(t.TempDir(), "sandbox.yaml")
			configBefore := "sandbox.yaml must stay untouched\n"
			if err := os.WriteFile(configPath, []byte(configBefore), 0o644); err != nil {
				t.Fatal(err)
			}
			activeBefore := slices.Clone(engine.active)
			persistedBefore := slices.Clone(engine.persisted)

			change, err := driver.SecretsChanged(context.Background(), engine.name, test.desired)
			if !sandbox.IsSecretRefusal(err) {
				t.Fatalf("want a typed refusal, got %T %v", err, err)
			}
			if _, ok := errors.AsType[sandbox.SecretRefusalError](err); !ok {
				t.Fatalf("errors.AsType did not find SecretRefusalError: %T", err)
			}
			if err.Error() != sandbox.SecretPlaceholderRefusal {
				t.Errorf("refusal = %q, want %q", err.Error(), sandbox.SecretPlaceholderRefusal)
			}
			if strings.Contains(err.Error(), "new-secret-value") {
				t.Fatalf("the refusal leaked a value: %q", err)
			}
			if change != (sandbox.SecretChange{}) {
				t.Errorf("a refusal returned a change: %+v", change)
			}
			if !reflect.DeepEqual(engine.active, activeBefore) || !reflect.DeepEqual(engine.persisted, persistedBefore) {
				t.Errorf("the engine set changed on refusal: active=%+v persisted=%+v", engine.active, engine.persisted)
			}
			after, err := os.ReadFile(configPath)
			if err != nil {
				t.Fatal(err)
			}
			if string(after) != configBefore {
				t.Errorf("the sandbox config was rewritten on refusal:\n%s", after)
			}
			for _, call := range engine.calls {
				if len(call) > 0 && call[0] != "list" && call[0] != "inspect" {
					t.Errorf("refusal called the engine command %q: %v", call[0], engine.calls)
				}
			}
			for _, env := range engine.envs {
				if slices.ContainsFunc(env, func(entry string) bool {
					return strings.Contains(entry, "new-secret-value")
				}) {
					t.Errorf("a refused change put the value in the engine environment: %v", env)
				}
			}
		})
	}
}

func TestRotationKeepsACustomPlaceholder(t *testing.T) {
	workspace := "/home/me/work"
	custom := engineToken()
	custom.Placeholder = "123456789"
	engine := &fakeEngine{
		name: sandbox.Name(workspace), status: "Running",
		active: []engineSecret{custom}, persisted: []engineSecret{custom},
	}
	driver := secretDriverFor(t, engine)
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "rotated-value", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "123456789",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if change.RestartRequired {
		t.Error("rotating a value should stay live")
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 1 || contains(modifies[0], "--next-start") {
		t.Fatalf("expected one live modify, got %v", engine.calls)
	}
	for _, entries := range [][]engineSecret{engine.active, engine.persisted} {
		if len(entries) != 1 || entries[0].Placeholder != "123456789" {
			t.Errorf("the modify reset the custom placeholder: %+v", entries)
		}
	}
	for _, call := range engine.calls {
		if len(call) > 0 && (call[0] == "create" || call[0] == "rm" || call[0] == "stop") {
			t.Errorf("rotation touched the sandbox lifecycle: %v", call)
		}
	}
}

func TestAddingADefaultSecretKeepsExistingCustomPlaceholders(t *testing.T) {
	workspace := "/home/me/work"
	custom := engineToken()
	custom.Placeholder = "123456789"
	engine := &fakeEngine{
		name: sandbox.Name(workspace), status: "Running",
		active: []engineSecret{custom}, persisted: []engineSecret{custom},
	}
	supported := &supportedEngine{fakeEngine: engine, change: sandbox.SecretChange{RestartRequired: true}}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{
		{Name: "TOKEN", Value: "rotated", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "123456789"},
		{Name: "NEW_TOKEN", Value: "new-value", Hosts: []string{"api.example.com"}, Headers: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("adding a secret to a running sandbox needs a restart")
	}
	persisted := map[string]engineSecret{}
	for _, entry := range engine.persisted {
		persisted[entry.EnvVar] = entry
	}
	if persisted["TOKEN"].Placeholder != "123456789" {
		t.Errorf("the existing custom placeholder was reset: %+v", engine.persisted)
	}
	if persisted["NEW_TOKEN"].Placeholder != "$ACORND_NEW_TOKEN" {
		t.Errorf("the new secret should get the default placeholder: %+v", engine.persisted)
	}
	if len(engine.active) != 1 || engine.active[0].Placeholder != "123456789" {
		t.Errorf("the running set should stay unchanged until restart: %+v", engine.active)
	}
	if supported.updates != 1 {
		t.Fatalf("the SDK path should set the new secret's placeholder after the CLI add: updates=%d", supported.updates)
	}
	modifies := callsStarting(engine.calls, "modify")
	if len(modifies) != 2 {
		t.Fatalf("expected two next-start modifies, got %v", engine.calls)
	}
	for _, call := range modifies {
		if !contains(call, "--next-start") {
			t.Errorf("expected next-start modifies, got %v", modifies)
		}
	}
}

func TestSupportedPlaceholderPathAppliesWithoutCLIModify(t *testing.T) {
	workspace := "/home/me/work"
	custom := engineToken()
	custom.Placeholder = "123456789"
	engine := &fakeEngine{
		name: sandbox.Name(workspace), status: "Running",
		active: []engineSecret{custom}, persisted: []engineSecret{custom},
	}
	supported := &supportedEngine{fakeEngine: engine, change: sandbox.SecretChange{RestartRequired: true}}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	configPath := filepath.Join(t.TempDir(), "sandbox.yaml")
	configBefore := "old config stays until the allowed path applies\n"
	if err := os.WriteFile(configPath, []byte(configBefore), 0o644); err != nil {
		t.Fatal(err)
	}
	desired := []sandbox.Secret{{
		Name: "TOKEN", Value: "new-secret-value", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "987654321",
	}}
	if err := driver.PreflightPlaceholderChange(context.Background(), engine.name, desired); err != nil {
		t.Fatalf("a supported path should pass preflight: %v", err)
	}
	if supported.updates != 0 || len(engine.persisted) != 1 || engine.persisted[0].Placeholder != "123456789" {
		t.Fatalf("preflight must be read-only: updates=%d persisted=%+v", supported.updates, engine.persisted)
	}
	assertPreflightReadOnly(t, engine, "new-secret-value")
	change, err := driver.SecretsChanged(context.Background(), engine.name, desired)
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired {
		t.Error("a running sandbox should report the restart the engine needs")
	}
	if supported.updates != 1 {
		t.Fatalf("supported updates = %d, want 1", supported.updates)
	}
	if len(engine.persisted) != 1 || engine.persisted[0].Placeholder != "987654321" {
		t.Errorf("stored placeholder did not update through the supported path: %+v", engine.persisted)
	}
	if len(engine.active) != 1 || engine.active[0].Placeholder != "123456789" {
		t.Errorf("the running sandbox should keep the old placeholder until restart: %+v", engine.active)
	}
	if len(callsStarting(engine.calls, "modify")) != 0 {
		t.Errorf("the CLI modify must not be called: %v", engine.calls)
	}
	after, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != configBefore {
		t.Errorf("the driver rewrote sandbox.yaml itself:\n%s", after)
	}
	// The stored placeholder waits for the restart; a second call only reports that a
	// restart is owed and must not call either path again.
	change, err = driver.SecretsChanged(context.Background(), engine.name, desired)
	if err != nil {
		t.Fatal(err)
	}
	if !change.RestartRequired || supported.updates != 1 || len(callsStarting(engine.calls, "modify")) != 0 {
		t.Errorf("pending placeholder should only report a restart: change=%+v updates=%d calls=%v", change, supported.updates, engine.calls)
	}
}

func TestSupportedPlaceholderPathReportsNoRestartWhenEngineDoesNotNeedOne(t *testing.T) {
	engine := &fakeEngine{name: sandbox.Name("/home/me/work"), status: "Stopped", persisted: []engineSecret{engineToken()}}
	supported := &supportedEngine{fakeEngine: engine}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	desired := []sandbox.Secret{{
		Name: "TOKEN", Value: "v", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "123456789",
	}}
	if err := driver.PreflightPlaceholderChange(context.Background(), engine.name, desired); err != nil {
		t.Fatalf("a supported path should pass preflight: %v", err)
	}
	if supported.updates != 0 {
		t.Fatalf("preflight must not apply placeholders: updates = %d", supported.updates)
	}
	change, err := driver.SecretsChanged(context.Background(), engine.name, desired)
	if err != nil {
		t.Fatal(err)
	}
	if change.RestartRequired || supported.updates != 1 || len(callsStarting(engine.calls, "modify")) != 0 {
		t.Errorf("the supported path's answer should be returned as-is: %+v updates=%d calls=%v", change, supported.updates, engine.calls)
	}
}

func TestSupportedPlaceholderPathErrorDoesNotFallBackToModify(t *testing.T) {
	custom := engineToken()
	custom.Placeholder = "123456789"
	engine := &fakeEngine{
		name: sandbox.Name("/home/me/work"), status: "Running",
		active: []engineSecret{custom}, persisted: []engineSecret{custom},
	}
	wantErr := errors.New("the SDK could not update the placeholder")
	supported := &supportedEngine{fakeEngine: engine, err: wantErr}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	change, err := driver.SecretsChanged(context.Background(), engine.name, []sandbox.Secret{{
		Name: "TOKEN", Value: "new-secret-value", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "987654321",
	}})
	if !errors.Is(err, wantErr) {
		t.Fatalf("want the supported path's error, got %v", err)
	}
	if change != (sandbox.SecretChange{}) {
		t.Errorf("a failed supported path returned a change: %+v", change)
	}
	if supported.updates != 1 || len(callsStarting(engine.calls, "modify")) != 0 {
		t.Errorf("a failed supported path must not fall back to CLI modify: updates=%d calls=%v", supported.updates, engine.calls)
	}
	if len(engine.persisted) != 1 || engine.persisted[0].Placeholder != "123456789" {
		t.Errorf("a failed supported path changed the stored set: %+v", engine.persisted)
	}
}

// Live: proves the pinned engine accepts a quoted numeric placeholder, reports it in
// inspect, keeps it across a live rotation, changes it through the real script for the next start, and
// leaves the config alone when the script is missing or fails.
func TestLivePlaceholderCreateInspectRotateAndRefuse(t *testing.T) {
	if os.Getenv("ACORND_LIVE_SANDBOX") == "" {
		t.Skip("set ACORND_LIVE_SANDBOX=1 to boot a real sandbox")
	}
	ctx := context.Background()
	dataDir := t.TempDir()
	driver := liveDriver(dataDir)
	manager, err := sandbox.Open(ctx, sandbox.Options{DataDir: dataDir, Driver: driver, Log: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	if problem := manager.Problem(); problem != nil {
		t.Fatalf("no sandbox on this machine: %v", problem)
	}
	workspace := filepath.Join(dataDir, "work")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	policy := sandbox.Policy{
		Workspace: workspace, Image: "debian:stable-slim", Egress: true,
		Secrets: []sandbox.Secret{{
			Name: "TOKEN", Value: "live-secret-value", Hosts: []string{"api.example.com"},
			Placeholder: "123456789", Headers: true,
		}},
	}
	name, err := manager.Produce(ctx, policy, filepath.Join(dataDir, "state"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = manager.Stop(ctx, workspace)
		_ = manager.Remove(ctx, workspace)
	})
	inspect, err := driver.inspect(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	for label, entries := range map[string][]engineSecret{
		"active": inspect.ActiveConfig.secrets(),
		"stored": inspect.Config.secrets(),
	} {
		if len(entries) != 1 || entries[0].Placeholder != "123456789" {
			t.Errorf("%s placeholder = %+v, want 123456789", label, entries)
		}
	}

	rotated := []sandbox.Secret{{
		Name: "TOKEN", Value: "live-rotated-value", Hosts: []string{"api.example.com"},
		Placeholder: "123456789", Headers: true,
	}}
	change, err := driver.SecretsChanged(ctx, name, rotated)
	if err != nil {
		t.Fatalf("rotation through modify: %v", err)
	}
	if change.RestartRequired {
		t.Error("rotation of an existing secret should stay live")
	}
	inspect, err = driver.inspect(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	for label, entries := range map[string][]engineSecret{
		"active after rotation": inspect.ActiveConfig.secrets(),
		"stored after rotation": inspect.Config.secrets(),
	} {
		if len(entries) != 1 || entries[0].Placeholder != "123456789" {
			t.Errorf("%s placeholder = %+v, want 123456789", label, entries)
		}
	}

	changed := []sandbox.Secret{{
		Name: "TOKEN", Value: "live-rotated-value", Hosts: []string{"api.example.com"},
		Placeholder: "987654321", Headers: true,
	}}
	placeholders := func(label, active, stored string) {
		t.Helper()
		inspect, err := driver.inspect(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		for side, want := range map[string]struct {
			entries     []engineSecret
			placeholder string
		}{
			"active": {inspect.ActiveConfig.secrets(), active},
			"stored": {inspect.Config.secrets(), stored},
		} {
			if len(want.entries) != 1 || want.entries[0].Placeholder != want.placeholder {
				t.Errorf("%s %s placeholder = %+v, want %s", label, side, want.entries, want.placeholder)
			}
		}
	}

	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Fatal(err)
	}
	failing := filepath.Join(t.TempDir(), "fail.ts")
	if err := os.WriteFile(failing, []byte("process.exit(1);\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	driver.WithPlaceholderScript(bun, filepath.Join(dataDir, "missing.ts"))
	if change, err := driver.SecretsChanged(ctx, name, changed); !sandbox.IsSecretRefusal(err) || change != (sandbox.SecretChange{}) {
		t.Fatalf("without a script the change should be refused: change=%+v err=%v", change, err)
	}
	placeholders("after refusal", "123456789", "123456789")
	driver.WithPlaceholderScript(bun, failing)
	if change, err := driver.SecretsChanged(ctx, name, changed); err == nil || change != (sandbox.SecretChange{}) {
		t.Fatalf("a failing script should fail the change: change=%+v err=%v", change, err)
	}
	placeholders("after failure", "123456789", "123456789")

	script, err := filepath.Abs("../../../../worker/src/secret-placeholders.ts")
	if err != nil {
		t.Fatal(err)
	}
	driver.WithPlaceholderScript(bun, script)
	change, err = driver.SecretsChanged(ctx, name, changed)
	if err != nil || !change.RestartRequired {
		t.Fatalf("placeholder change: change=%+v err=%v", change, err)
	}
	placeholders("before restart", "123456789", "987654321")

	// A secret the sandbox never had must not make the migration fail.
	added := sandbox.Secret{Name: "ADDED_LATER", Value: "v", Hosts: []string{"api.example.com"}, Headers: true}
	if err := driver.MigrateDefaultPlaceholders(ctx, name, append([]sandbox.Secret{added}, changed...)); err != nil {
		t.Fatalf("migration: %v", err)
	}
	if running, _, err := driver.runningState(ctx, name); err != nil || running {
		t.Fatalf("a sandbox with the old literal live should be stopped: running=%v err=%v", running, err)
	}
	if err := driver.Start(ctx, name, changed); err != nil {
		t.Fatal(err)
	}
	placeholders("after restart", "987654321", "987654321")
}

func TestPlaceholderScriptReceivesNamesAndPlaceholdersOnly(t *testing.T) {
	dir := t.TempDir()
	script := filepath.Join(dir, "set-placeholders.sh")
	capture := filepath.Join(dir, "stdin.json")
	envOut := filepath.Join(dir, "env.txt")
	body := "#!/bin/sh\ncat > " + capture + "\nenv > " + envOut + "\nprintf '{\"sandbox\":\"s\",\"status\":\"applied\"}'\n"
	if err := os.WriteFile(script, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(dir, "state")
	driver := NewMicrosandbox(dir).WithStateDir(state).WithPlaceholderScript("/bin/sh", script)
	secrets := []sandbox.Secret{{
		Name: "TOKEN", Value: "value-must-not-cross", Hosts: []string{"api.example.com"},
		Headers: true, Placeholder: "$ACORND_TOKEN",
	}}
	if err := driver.updatePlaceholdersWithScript(context.Background(), "sb", secrets); err != nil {
		t.Fatal(err)
	}
	payload, err := os.ReadFile(capture)
	if err != nil {
		t.Fatal(err)
	}
	var got placeholderPayload
	if err := json.Unmarshal(payload, &got); err != nil {
		t.Fatal(err)
	}
	if got.Sandbox != "sb" || len(got.Secrets) != 1 || got.Secrets[0].Name != "TOKEN" ||
		got.Secrets[0].Placeholder != "$ACORND_TOKEN" {
		t.Fatalf("script payload = %+v", got)
	}
	if strings.Contains(string(payload), "value-must-not-cross") {
		t.Fatalf("a secret value crossed to the script: %s", payload)
	}
	envText, err := os.ReadFile(envOut)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(envText), "MSB_HOME="+state) {
		t.Errorf("script should see the shared engine state: %s", envText)
	}
	if strings.Contains(string(envText), "value-must-not-cross") {
		t.Errorf("a secret value entered the script environment: %s", envText)
	}
}

func TestMigrateDefaultPlaceholdersUpdatesRunningSandboxAndStopsIt(t *testing.T) {
	workspace := "/home/me/work"
	old := engineToken()
	old.Placeholder = engineDefaultPlaceholder("TOKEN")
	engine := &fakeEngine{
		name: sandbox.Name(workspace), status: "Running",
		active: []engineSecret{old}, persisted: []engineSecret{old},
	}
	supported := &supportedEngine{fakeEngine: engine, change: sandbox.SecretChange{RestartRequired: true}}
	driver := NewMicrosandbox(shortTempDir(t)).WithRunner(supported)
	driver.installed = true
	desired := []sandbox.Secret{{
		Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "$ACORND_TOKEN",
	}}
	if err := driver.MigrateDefaultPlaceholders(context.Background(), engine.name, desired); err != nil {
		t.Fatal(err)
	}
	if supported.updates != 1 {
		t.Fatalf("migration updates = %d, want 1", supported.updates)
	}
	if len(engine.persisted) != 1 || engine.persisted[0].Placeholder != "$ACORND_TOKEN" {
		t.Errorf("stored placeholder not updated: %+v", engine.persisted)
	}
	stops := callsStarting(engine.calls, "stop")
	if len(stops) != 1 || stops[0][1] != engine.name {
		t.Errorf("a running sandbox should be stopped after next-start placeholder update: %v", engine.calls)
	}
	// A second run sees the stored literal already migrated and does nothing.
	engine.calls = nil
	engine.status = "Stopped"
	supported.updates = 0
	if err := driver.MigrateDefaultPlaceholders(context.Background(), engine.name, desired); err != nil {
		t.Fatal(err)
	}
	if supported.updates != 0 || len(callsStarting(engine.calls, "stop")) != 0 {
		t.Errorf("second migration should be a no-op: updates=%d calls=%v", supported.updates, engine.calls)
	}
}

func TestMigrateDefaultPlaceholdersRefusesWithoutPathWithoutTouchingSandbox(t *testing.T) {
	workspace := "/home/me/work"
	old := engineToken()
	old.Placeholder = engineDefaultPlaceholder("TOKEN")
	engine := &fakeEngine{
		name: sandbox.Name(workspace), status: "Running",
		active: []engineSecret{old}, persisted: []engineSecret{old},
	}
	driver := secretDriverFor(t, engine)
	desired := []sandbox.Secret{{
		Name: "TOKEN", Hosts: []string{"api.example.com"}, Headers: true, Placeholder: "$ACORND_TOKEN",
	}}
	err := driver.MigrateDefaultPlaceholders(context.Background(), engine.name, desired)
	if !sandbox.IsSecretRefusal(err) {
		t.Fatalf("want a refusal without a supported path, got %v", err)
	}
	if len(callsStarting(engine.calls, "modify")) != 0 || len(callsStarting(engine.calls, "stop")) != 0 {
		t.Errorf("a refused migration touched the sandbox: %v", engine.calls)
	}
}
