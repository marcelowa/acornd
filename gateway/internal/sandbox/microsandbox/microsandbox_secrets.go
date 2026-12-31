package microsandbox

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// SecretDelivery is host-side substitution: the value never enters the guest.
func (m *Microsandbox) SecretDelivery() sandbox.Delivery { return sandbox.DeliverySubstitute }

// SecretEnvInWorker is false: the worker attaches to the guest, which holds the placeholder,
// and never needs the value.
func (m *Microsandbox) SecretEnvInWorker() bool { return false }

// substitutedSecrets are the ones this engine can deliver: a secret with no allowed host has
// nowhere to be substituted, so it is not put in the policy. The control reports it as
// sandbox.Unavailable rather than booting a sandbox that cannot use it.
func substitutedSecrets(secrets []sandbox.Secret) []sandbox.Secret {
	out := make([]sandbox.Secret, 0, len(secrets))
	for _, secret := range secrets {
		if len(secret.Hosts) == 0 {
			continue
		}
		out = append(out, secret)
	}
	return out
}

// secretEnvVar is the host variable the policy file references. It is deliberately not the
// guest's name: a host that already exports GITHUB_TOKEN cannot accidentally become the
// source of the sandbox's GITHUB_TOKEN.
func secretEnvVar(index int) string { return fmt.Sprintf("ACORND_SECRET_%d", index) }

// secretEnvValues are the create process's extra environment entries. The values exist only
// here and in the engine's memory; the policy file holds source references.
func secretEnvValues(secrets []sandbox.Secret) []string {
	values := []string{}
	for index, secret := range substitutedSecrets(secrets) {
		values = append(values, secretEnvVar(index)+"="+secret.Value)
	}
	return values
}

// startSecretEnv carries both source spellings: a config created from sandbox.yaml uses the
// ACORND_SECRET_<n> source, while one changed by `msb modify --secret NAME@HOST` stores
// the guest name as its source. The start process has to satisfy whichever is stored.
func startSecretEnv(secrets []sandbox.Secret) []string {
	values := append([]string(nil), secretEnvValues(secrets)...)
	for _, secret := range substitutedSecrets(secrets) {
		values = append(values, secret.Name+"="+secret.Value)
	}
	return values
}

// mergeEnv combines environment groups, last wins. A secret named GITHUB_TOKEN must not be
// shadowed by the host's own GITHUB_TOKEN, so a duplicate key is replaced rather than passed
// twice to execve.
func mergeEnv(groups ...[]string) []string {
	values := map[string]string{}
	order := []string{}
	for _, group := range groups {
		for _, entry := range group {
			key, value, ok := strings.Cut(entry, "=")
			if !ok || key == "" {
				continue
			}
			if _, seen := values[key]; !seen {
				order = append(order, key)
			}
			values[key] = value
		}
	}
	out := make([]string, 0, len(order))
	for _, key := range order {
		out = append(out, key+"="+values[key])
	}
	return out
}

// engineSecret is the part of the engine's stored secret entry this side reads. Values are
// never in it.
type engineSecret struct {
	EnvVar       string            `json:"env_var"`
	Placeholder  string            `json:"placeholder"`
	AllowedHosts []json.RawMessage `json:"allowed_hosts"`
	Substitution struct {
		Headers bool `json:"headers"`
		Query   bool `json:"query"`
		Body    bool `json:"body"`
	} `json:"substitution"`
}

type engineConfig struct {
	Network struct {
		Secrets *struct {
			Secrets []engineSecret `json:"secrets"`
		} `json:"secrets"`
	} `json:"network"`
}

func (c engineConfig) secrets() []engineSecret {
	if c.Network.Secrets == nil {
		return nil
	}
	return c.Network.Secrets.Secrets
}

type engineInspect struct {
	ActiveConfig engineConfig `json:"active_config"`
	Config       engineConfig `json:"config"`
}

// inspect reads the engine's own view of one sandbox: what is running and what is stored for
// next start. It is a read, never a mutation.
func (m *Microsandbox) inspect(ctx context.Context, name string) (engineInspect, error) {
	out, err := m.run(ctx, "inspect", name, "--format", "json")
	if err != nil {
		return engineInspect{}, err
	}
	var inspect engineInspect
	if err := json.Unmarshal([]byte(out), &inspect); err != nil {
		return engineInspect{}, fmt.Errorf("cannot read sandbox %s config: %w", name, err)
	}
	return inspect, nil
}

// engineDefaultPlaceholder is the literal microsandbox gives a secret with no custom one.
// It is the engine's own default, not ours: older sandbox configs carry it.
func engineDefaultPlaceholder(name string) string { return "$MSB_" + name }

// defaultPlaceholder is acornd's default for a secret that has no chosen literal.
func defaultPlaceholder(name string) string { return "$ACORND_" + name }

// effectivePlaceholder is the literal the guest sees for a secret. An empty Placeholder on
// a Secret means acornd's default $ACORND_<name>; an empty engine field means the engine's
// own $MSB_<name>, so an old sandbox config compares equal only when it really uses it.
func effectivePlaceholder(secret sandbox.Secret) string {
	if secret.Placeholder != "" {
		return secret.Placeholder
	}
	return defaultPlaceholder(secret.Name)
}

func enginePlaceholder(secret engineSecret) string {
	if secret.Placeholder != "" {
		return secret.Placeholder
	}
	return engineDefaultPlaceholder(secret.EnvVar)
}

// sameSecretPolicy compares the engine's entries to the desired ones by the fields the
// engine stores. Values are absent on purpose: a rotation cannot be seen here, only assumed
// when the policy matches and the engine accepted the live change.
func sameSecretPolicy(current []engineSecret, desired []sandbox.Secret) bool {
	wanted := substitutedSecrets(desired)
	if len(current) != len(wanted) {
		return false
	}
	byName := map[string]engineSecret{}
	for _, secret := range current {
		byName[secret.EnvVar] = secret
	}
	for _, secret := range wanted {
		have, ok := byName[secret.Name]
		if !ok {
			return false
		}
		if enginePlaceholder(have) != effectivePlaceholder(secret) {
			return false
		}
		if have.Substitution.Headers != secret.Headers ||
			have.Substitution.Query != secret.Query ||
			have.Substitution.Body != secret.Body {
			return false
		}
		if !sameHosts(have.AllowedHosts, secret.Hosts) {
			return false
		}
	}
	return true
}

// placeholderChange reports whether desired asks the engine for a different placeholder on
// an existing sandbox. The CLI's modify creates a new secret with the engine's own $MSB_
// default, so any new secret whose placeholder is not that default needs the placeholder
// path too (which runs after the CLI add). A changed placeholder, or clearing a custom one
// back to our default, needs it as well.
func placeholderChange(current []engineSecret, desired []sandbox.Secret) bool {
	byName := make(map[string]engineSecret, len(current))
	for _, secret := range current {
		byName[secret.EnvVar] = secret
	}
	for _, secret := range substitutedSecrets(desired) {
		want := effectivePlaceholder(secret)
		have, ok := byName[secret.Name]
		if !ok {
			if want != engineDefaultPlaceholder(secret.Name) {
				return true
			}
			continue
		}
		if enginePlaceholder(have) != want {
			return true
		}
	}
	return false
}

// sameSecretShape compares the fields the CLI modify sets, ignoring the placeholder. A change
// in this shape needs the CLI first; a placeholder-only change goes through the SDK bridge.
func sameSecretShape(current []engineSecret, desired []sandbox.Secret) bool {
	wanted := substitutedSecrets(desired)
	if len(current) != len(wanted) {
		return false
	}
	byName := map[string]engineSecret{}
	for _, secret := range current {
		byName[secret.EnvVar] = secret
	}
	for _, secret := range wanted {
		have, ok := byName[secret.Name]
		if !ok {
			return false
		}
		if have.Substitution.Headers != secret.Headers ||
			have.Substitution.Query != secret.Query ||
			have.Substitution.Body != secret.Body {
			return false
		}
		if !sameHosts(have.AllowedHosts, secret.Hosts) {
			return false
		}
	}
	return true
}

// placeholdersAfterCLI is what the engine stores after `msb modify` applies desired: existing
// names keep their placeholder, new names get the engine's own default. It lets the caller
// decide whether the SDK bridge still needs to run after the CLI add.
func placeholdersAfterCLI(current []engineSecret, desired []sandbox.Secret) []engineSecret {
	byName := make(map[string]engineSecret, len(current))
	for _, secret := range current {
		byName[secret.EnvVar] = secret
	}
	out := make([]engineSecret, 0, len(substitutedSecrets(desired)))
	for _, secret := range substitutedSecrets(desired) {
		entry, ok := byName[secret.Name]
		if !ok {
			entry = engineSecret{EnvVar: secret.Name, Placeholder: engineDefaultPlaceholder(secret.Name)}
		}
		out = append(out, entry)
	}
	return out
}

// placeholderUpdater is a supported engine/SDK path for changing placeholders on an
// existing sandbox. The pinned CLI's `msb modify --secret` has no placeholder option, so
// the CLI runner does not implement it; the gateway runs a small bun script through the
// Node SDK instead. A test runner can implement this seam directly. Without either path a
// placeholder change is refused before config or sandbox state is touched, rather than
// silently resetting to the default placeholder or recreating the sandbox.
type placeholderUpdater interface {
	// UpdateSecretPlaceholders applies the complete desired set to the existing sandbox.
	UpdateSecretPlaceholders(ctx context.Context, name string, secrets []sandbox.Secret) (sandbox.SecretChange, error)
}

// WithWorkerDir names the worker folder the gateway runs, where the placeholder script is.
func (m *Microsandbox) WithWorkerDir(dir string) *Microsandbox {
	m.workerDir = dir
	return m
}

// WithPlaceholderScript points the SDK placeholder bridge at explicit bun and script paths,
// for tests and for a layout this package does not guess.
func (m *Microsandbox) WithPlaceholderScript(bun, script string) *Microsandbox {
	m.placeholderBun = bun
	m.placeholderScript = script
	return m
}

// hasPlaceholderPath reports whether placeholders can be changed without recreating the
// sandbox: a runner with the seam, or the production bun bridge when no test runner is set.
func (m *Microsandbox) hasPlaceholderPath() bool {
	if _, ok := m.runner.(placeholderUpdater); ok {
		return true
	}
	if m.runner != nil {
		return false
	}
	_, _, ok := m.placeholderBridge()
	return ok
}

// placeholderBridge finds the ensured bun and the worker's placeholder script. The script comes
// from the worker folder the gateway runs, or the one under the install folder. Nothing is looked
// for relative to the current directory: that may be a folder somebody else can write.
func (m *Microsandbox) placeholderBridge() (bun, script string, ok bool) {
	script = m.placeholderScript
	if script == "" {
		worker := m.workerDir
		if worker == "" {
			worker = filepath.Join(m.dataDir, "worker")
		}
		script = filepath.Join(worker, "src", "secret-placeholders.ts")
	}
	if info, err := os.Stat(script); err != nil || info.IsDir() {
		return "", "", false
	}
	bun = m.placeholderBun
	if bun == "" {
		bun = findBun(m.dataDir)
	}
	return bun, script, bun != ""
}

func findBun(dataDir string) string {
	matches, _ := filepath.Glob(filepath.Join(dataDir, "tools", "bun-*", "bun"))
	sort.Sort(sort.Reverse(sort.StringSlice(matches)))
	for _, match := range matches {
		if info, err := os.Stat(match); err == nil && !info.IsDir() {
			return match
		}
	}
	if bun, err := exec.LookPath("bun"); err == nil {
		return bun
	}
	return ""
}

type placeholderPayload struct {
	Sandbox string                  `json:"sandbox"`
	Secrets []placeholderEntryInput `json:"secrets"`
}

type placeholderEntryInput struct {
	Name        string `json:"name"`
	Placeholder string `json:"placeholder"`
}

// updatePlaceholdersWithScript sets each desired placeholder through the Node SDK. Only names
// and placeholder literals cross to the script; no secret value is in the payload, argv, or
// environment.
func (m *Microsandbox) updatePlaceholdersWithScript(ctx context.Context, name string, desired []sandbox.Secret) error {
	bun, script, ok := m.placeholderBridge()
	if !ok {
		return sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal)
	}
	secrets := substitutedSecrets(desired)
	entries := make([]placeholderEntryInput, 0, len(secrets))
	for _, secret := range secrets {
		entries = append(entries, placeholderEntryInput{Name: secret.Name, Placeholder: effectivePlaceholder(secret)})
	}
	payload, err := json.Marshal(placeholderPayload{Sandbox: name, Secrets: entries})
	if err != nil {
		return err
	}
	// A script that hangs must not hold up a workspace, or the gateway opening one at boot.
	ctx, cancel := context.WithTimeout(ctx, cmp.Or(m.placeholderTimeout, time.Minute))
	defer cancel()
	command := exec.CommandContext(ctx, bun, script)
	command.Dir = filepath.Dir(filepath.Dir(script))
	command.Env = mergeEnv(os.Environ(), m.Env())
	command.Stdin = strings.NewReader(string(payload))
	// A cancelled script's children may hold the output pipe open.
	command.WaitDelay = 5 * time.Second
	output, commandErr := command.CombinedOutput()
	if commandErr != nil {
		text := strings.TrimSpace(string(output))
		if text == "" {
			text = commandErr.Error()
		}
		return fmt.Errorf("setting secret placeholders for %s: %s", name, sandbox.FirstLine(text))
	}
	return nil
}

func sameHosts(raw []json.RawMessage, hosts []string) bool {
	return slices.Equal(engineHosts(raw), wantedHosts(hosts))
}

// engineHosts reads the patterns the engine reported, in the same spelling wantedHosts uses so
// the two can be compared as lists.
func engineHosts(raw []json.RawMessage) []string {
	have := make([]string, 0, len(raw))
	for _, item := range raw {
		var pattern map[string]string
		if err := json.Unmarshal(item, &pattern); err != nil {
			// Marked, not skipped: skipped, it compares equal to an empty vault, and a secret
			// this build cannot read would stay in the sandbox for good.
			have = append(have, "unknown:"+string(item))
			continue
		}
		switch {
		case pattern["exact"] != "":
			have = append(have, "exact:"+strings.ToLower(pattern["exact"]))
		case pattern["wildcard"] != "":
			have = append(have, "wildcard:"+strings.ToLower(pattern["wildcard"]))
		case pattern["any"] != "":
			have = append(have, "any")
		default:
			have = append(have, "unknown:"+string(item))
		}
	}
	slices.Sort(have)
	return have
}

// wantedHosts is the vault's list in the engine's vocabulary: a leading *. is a wildcard, and
// everything else is exact. Case is folded because DNS is.
func wantedHosts(hosts []string) []string {
	want := make([]string, 0, len(hosts))
	for _, host := range hosts {
		host = strings.ToLower(host)
		if strings.HasPrefix(host, "*.") {
			want = append(want, "wildcard:"+host)
			continue
		}
		want = append(want, "exact:"+host)
	}
	slices.Sort(want)
	return want
}

// PreflightPlaceholderChange reports whether a desired set can be applied to a sandbox
// that already exists. It reads the engine state only: a placeholder change needs the
// supported engine/SDK path, and without one it is refused before the vault or sandbox is
// touched. A sandbox that does not exist yet gets its placeholders when it is created.
func (m *Microsandbox) PreflightPlaceholderChange(ctx context.Context, name string, secrets []sandbox.Secret) error {
	_, found, err := m.runningState(ctx, name)
	if err != nil {
		return err
	}
	if !found {
		return nil
	}
	inspect, err := m.inspect(ctx, name)
	if err != nil {
		return err
	}
	desired := substitutedSecrets(secrets)
	if !placeholderChange(inspect.Config.secrets(), desired) {
		return nil
	}
	if m.hasPlaceholderPath() {
		return nil
	}
	return sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal)
}

// SecretsChanged reconciles a running sandbox with the vault. The engine can rotate the
// value of a secret that is already there, live; adding or removing a name needs a restart,
// and so does a metadata change it will not take while running. In those cases the stored
// config is updated for the next start and RestartRequired says so. A sandbox that does not
// exist yet gets the set when it is created.
func (m *Microsandbox) SecretsChanged(ctx context.Context, name string, secrets []sandbox.Secret) (sandbox.SecretChange, error) {
	running, found, err := m.runningState(ctx, name)
	if err != nil {
		return sandbox.SecretChange{}, err
	}
	if !found {
		// A sandbox that does not exist yet gets the set when it is created.
		return sandbox.SecretChange{}, nil
	}
	inspect, err := m.inspect(ctx, name)
	if err != nil {
		return sandbox.SecretChange{}, err
	}
	active := inspect.ActiveConfig.secrets()
	persisted := inspect.Config.secrets()
	desired := substitutedSecrets(secrets)

	// Refuse a placeholder change before the CLI can touch stored config or a running sandbox.
	if placeholderChange(persisted, desired) && !m.hasPlaceholderPath() {
		return sandbox.SecretChange{}, sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal)
	}
	if !sameSecretShape(persisted, desired) {
		return m.reshapeSecrets(ctx, name, persisted, desired, running)
	}
	// A placeholder change on an existing set goes through the supported SDK/engine path.
	if placeholderChange(persisted, desired) {
		return m.applyPlaceholderChange(ctx, name, desired, running)
	}
	return m.settleSecrets(ctx, name, active, persisted, desired, running)
}

// settleSecrets is the rest of SecretsChanged, once the stored config has the desired names,
// policy and placeholders.
func (m *Microsandbox) settleSecrets(ctx context.Context, name string, active, persisted []engineSecret, desired []sandbox.Secret, running bool) (sandbox.SecretChange, error) {
	// A placeholder already stored for the next start but not active in the running sandbox
	// needs only a restart; do not call modify for it.
	if running && placeholderChange(active, desired) {
		return sandbox.SecretChange{RestartRequired: true}, nil
	}

	// Not running, or a running config that differs from the stored set, is a restart
	// requirement: keep the stored config current and say so.
	if !running || !sameSecretPolicy(active, desired) {
		return m.restartForSecrets(ctx, name, persisted, desired)
	}
	// The name set and the policy are already in the running sandbox: this is a rotation, or a
	// metadata change the engine can take live.
	return m.applyLive(ctx, name, active, persisted, desired)
}

// reshapeSecrets applies a change in names, hosts or substitution. The CLI goes first and creates
// new secrets with the engine's own $MSB_ default; then the SDK bridge puts the desired
// placeholders on the stored config, because `msb modify --secret` has no placeholder option.
func (m *Microsandbox) reshapeSecrets(ctx context.Context, name string, persisted []engineSecret, desired []sandbox.Secret, running bool) (sandbox.SecretChange, error) {
	if _, err := m.restartForSecrets(ctx, name, persisted, desired); err != nil {
		return sandbox.SecretChange{}, err
	}
	if placeholderChange(placeholdersAfterCLI(persisted, desired), desired) {
		if _, err := m.applyPlaceholderChange(ctx, name, desired, running); err != nil {
			return sandbox.SecretChange{}, err
		}
	}
	return sandbox.SecretChange{RestartRequired: true}, nil
}

// applyPlaceholderChange uses the supported SDK/engine path when the runner provides one,
// otherwise the production bun bridge. Without either it refuses with a readable error and
// nothing is called or rewritten.
func (m *Microsandbox) applyPlaceholderChange(ctx context.Context, name string, desired []sandbox.Secret, running bool) (sandbox.SecretChange, error) {
	if updater, ok := m.runner.(placeholderUpdater); ok {
		return updater.UpdateSecretPlaceholders(ctx, name, desired)
	}
	if m.runner != nil {
		return sandbox.SecretChange{}, sandbox.RefuseSecretChange(sandbox.SecretPlaceholderRefusal)
	}
	if err := m.updatePlaceholdersWithScript(ctx, name, desired); err != nil {
		return sandbox.SecretChange{}, err
	}
	return sandbox.SecretChange{RestartRequired: running}, nil
}

// MigrateDefaultPlaceholders sets the stored placeholders of the secrets an existing sandbox
// already has; the engine cannot add one without its value, so the rest arrive when the workspace
// opens. A running sandbox is stopped while its live config still holds an old literal, including
// one left that way by an earlier attempt that stored the new literal and then failed.
func (m *Microsandbox) MigrateDefaultPlaceholders(ctx context.Context, name string, secrets []sandbox.Secret) error {
	if !m.Installed() {
		return nil
	}
	running, found, err := m.runningState(ctx, name)
	if err != nil || !found {
		return err
	}
	inspect, err := m.inspect(ctx, name)
	if err != nil {
		return err
	}
	stored := heldSecrets(inspect.Config.secrets(), secrets)
	changed := placeholderChange(inspect.Config.secrets(), stored)
	if changed {
		if _, err := m.applyPlaceholderChange(ctx, name, stored, running); err != nil {
			return err
		}
	}
	active := inspect.ActiveConfig.secrets()
	if running && (changed || placeholderChange(active, heldSecrets(active, secrets))) {
		return m.Stop(ctx, name)
	}
	return nil
}

// heldSecrets is the part of desired whose names the engine's config already has.
func heldSecrets(current []engineSecret, desired []sandbox.Secret) []sandbox.Secret {
	names := make(map[string]bool, len(current))
	for _, secret := range current {
		names[secret.EnvVar] = true
	}
	return slices.DeleteFunc(substitutedSecrets(desired), func(secret sandbox.Secret) bool { return !names[secret.Name] })
}

// applyLive applies the set to the running sandbox and reads back what the engine did. A refusal
// that says "restart", and a set that did not land, both become a restart; anything else is an
// answer worth returning as it is.
func (m *Microsandbox) applyLive(
	ctx context.Context,
	name string,
	active, persisted []engineSecret,
	desired []sandbox.Secret,
) (sandbox.SecretChange, error) {
	if err := m.applySecretSet(ctx, name, active, desired, false); err != nil {
		if !restartHint(err) {
			return sandbox.SecretChange{}, err
		}
		return m.restartForSecrets(ctx, name, persisted, desired)
	}
	after, err := m.inspect(ctx, name)
	if err != nil {
		return sandbox.SecretChange{}, err
	}
	if sameSecretPolicy(after.ActiveConfig.secrets(), desired) {
		return sandbox.SecretChange{}, nil
	}
	return m.restartForSecrets(ctx, name, persisted, desired)
}

// runningState says whether this sandbox exists and whether it is up.
func (m *Microsandbox) runningState(ctx context.Context, name string) (running, found bool, err error) {
	instances, err := m.List(ctx)
	if err != nil {
		return false, false, err
	}
	for _, instance := range instances {
		if instance.Name == name {
			return instance.Running(), true, nil
		}
	}
	return false, false, nil
}

// restartForSecrets stores the set for the next start and reports that one is owed. It is the
// answer to every "this cannot be applied live", which is most changes.
func (m *Microsandbox) restartForSecrets(ctx context.Context, name string, persisted []engineSecret, desired []sandbox.Secret) (sandbox.SecretChange, error) {
	if err := m.applySecretSet(ctx, name, persisted, desired, true); err != nil {
		return sandbox.SecretChange{}, err
	}
	return sandbox.SecretChange{RestartRequired: true}, nil
}

// applySecretSet makes the engine's stored or running set match desired. nextStart writes the
// config for the next boot; otherwise it applies to the running sandbox.
func (m *Microsandbox) applySecretSet(ctx context.Context, name string, current []engineSecret, desired []sandbox.Secret, nextStart bool) error {
	if err := m.removeSecrets(ctx, name, current, desired, nextStart); err != nil {
		return err
	}
	return m.addSecrets(ctx, name, desired, nextStart)
}

// removeSecrets drops the names the vault no longer has. A removal is a modify like any other,
// and it goes to the same target the addition below will.
func (m *Microsandbox) removeSecrets(ctx context.Context, name string, current []engineSecret, desired []sandbox.Secret, nextStart bool) error {
	wanted := map[string]bool{}
	for _, secret := range substitutedSecrets(desired) {
		wanted[secret.Name] = true
	}
	for _, secret := range current {
		if wanted[secret.EnvVar] {
			continue
		}
		args := []string{"modify", name, "--secret-rm", secret.EnvVar}
		if nextStart {
			args = append(args, "--next-start")
		}
		if _, err := m.run(ctx, args...); err != nil {
			return err
		}
	}
	return nil
}

// addSecrets writes the set the vault has. The engine reads each value from the host environment
// variable named by the secret, never from argv.
func (m *Microsandbox) addSecrets(ctx context.Context, name string, desired []sandbox.Secret, nextStart bool) error {
	for _, secret := range substitutedSecrets(desired) {
		args := []string{"modify", name, "--secret", secretSpec(secret)}
		if nextStart {
			args = append(args, "--next-start")
		}
		env := []string{secret.Name + "=" + secret.Value}
		if _, err := m.runEnv(ctx, env, args...); err != nil {
			if restartHint(err) {
				return fmt.Errorf("%w: %w", errRestartRequired, err)
			}
			return err
		}
	}
	return nil
}

// errRestartRequired is an internal signal: a live apply was refused, so the caller retries
// against the stored config. It never reaches a user.
var errRestartRequired = fmt.Errorf("secret change requires a restart")

func restartHint(err error) bool {
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "restart") || strings.Contains(message, "no changes were applied")
}

func secretSpec(secret sandbox.Secret) string {
	options := []string{}
	if !secret.Headers {
		options = append(options, "no-headers")
	}
	if secret.Query {
		options = append(options, "query")
	}
	if secret.Body {
		options = append(options, "body")
	}
	spec := secret.Name
	if len(options) > 0 {
		spec += ":" + strings.Join(options, ",")
	}
	return spec + "@" + strings.Join(secret.Hosts, ",")
}
