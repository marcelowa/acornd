// the vault: what an engine can do with a secret, and the prompts a turn waits on
//
// Part of the control package. The file is named after the job, not the layer: this is the
// one thing it does, and everything it needs from its siblings is a call, not a comment.
package control

import (
	"context"
	"crypto/sha256"
	"fmt"
	"hash/fnv"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"weak"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/secretsproxy"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

// SandboxSecret is one secret's delivery state, without its value.
type SandboxSecret struct {
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Scope       string   `json:"scope,omitempty"`
	Hosts       []string `json:"hosts,omitempty"`
	Delivery    string   `json:"delivery,omitempty"`
	Status      string   `json:"status,omitempty"`
	// Placeholder is the literal the guest environment holds on a substitute engine, for
	// the prompt and the list tool. Empty on an environment engine.
	Placeholder  string                `json:"placeholder,omitempty"`
	Substitution protocol.Substitution `json:"substitution"`
	Format       string                `json:"format,omitempty"`
}

// pendingSecret is one tool's open request. The worker pointer is the process to answer: a
// restart or a crash can make it stale, and the answer then goes nowhere.
type pendingSecret struct {
	requestID      string
	conversationID string
	worker         workerConn
	name           string
	description    string
	hosts          []string
	substitution   *protocol.Substitution
	placeholder    string
	format         string
	existing       bool
}

// SecretPrompt is a pending request as the HTTP layer needs it. The value is never here.
type SecretPrompt struct {
	RequestID      string
	ConversationID string
	Name           string
	Description    string
	Hosts          []string
	Substitution   *protocol.Substitution
	Placeholder    string
	Format         string
	Existing       bool
}

// secretRuntime is the non-serialized state a workspace keeps beside the vault: the active
// placeholder each started worker or produced sandbox actually holds, the environment
// fingerprint it was started with, the last delivery the engine accepted, and which kind of
// restart is owed. It is keyed by Control because Control's struct is defined beside its
// lifecycle; none of it is ever written to a file.
type secretRuntime struct {
	mu                 sync.Mutex
	activePlaceholders map[string]string
	activeSet          bool
	activeEnv          string
	activeEnvSet       bool
	applied            string
	appliedSet         bool
	restartKind        string
}

// The map key is weak so an evicted workspace's Control and its state can be collected.
var secretRuntimes sync.Map

func secretRuntimeOf(c *Control) *secretRuntime {
	key := weak.Make(c)
	if value, ok := secretRuntimes.Load(key); ok {
		return value.(*secretRuntime)
	}
	state := &secretRuntime{activePlaceholders: map[string]string{}}
	actual, _ := secretRuntimes.LoadOrStore(key, state)
	return actual.(*secretRuntime)
}

func (r *secretRuntime) setActiveSubstitutes(delivered []sandbox.Secret) {
	active := make(map[string]string, len(delivered))
	for _, secret := range delivered {
		active[secret.Name] = secretPlaceholderFor(secret)
	}
	r.mu.Lock()
	r.activePlaceholders = active
	r.activeSet = true
	r.mu.Unlock()
}

func (r *secretRuntime) activeSubstitutes() (map[string]string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]string, len(r.activePlaceholders))
	for name, placeholder := range r.activePlaceholders {
		out[name] = placeholder
	}
	return out, r.activeSet
}

func (r *secretRuntime) setActiveEnv(fingerprint string) {
	r.mu.Lock()
	r.activeEnv = fingerprint
	r.activeEnvSet = true
	r.mu.Unlock()
}

func (r *secretRuntime) activeEnvFingerprint() (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.activeEnv, r.activeEnvSet
}

func (r *secretRuntime) setApplied(fingerprint string) {
	r.mu.Lock()
	r.applied = fingerprint
	r.appliedSet = true
	r.mu.Unlock()
}

func (r *secretRuntime) appliedFingerprint() (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.applied, r.appliedSet
}

func (r *secretRuntime) setRestartKind(kind string) {
	r.mu.Lock()
	r.restartKind = kind
	r.mu.Unlock()
}

func (r *secretRuntime) restartKindValue() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.restartKind
}

func (c *Control) setActiveSubstitutes(delivered []sandbox.Secret) {
	secretRuntimeOf(c).setActiveSubstitutes(delivered)
}

func (c *Control) activeSubstitutes() map[string]string {
	active, _ := secretRuntimeOf(c).activeSubstitutes()
	return active
}

func (c *Control) setActiveEnv(delivered []sandbox.Secret) {
	secretRuntimeOf(c).setActiveEnv(envSecretsFingerprint(delivered))
}

func (c *Control) setAppliedSecrets(delivered []sandbox.Secret) {
	secretRuntimeOf(c).setApplied(appliedFingerprint(delivered))
}

// sandboxSecrets is the vault filtered for one engine: what to deliver, what the interface
// should show, and what could not be read.
type sandboxSecrets struct {
	delivered []sandbox.Secret
	state     []SandboxSecret
	problem   string
}

// secretPlaceholder is the default literal for a substitute secret; an environment engine
// has the real value instead and no placeholder.
func secretPlaceholder(delivery sandbox.Delivery, name string) string {
	if delivery != sandbox.DeliverySubstitute {
		return ""
	}
	return vault.EffectivePlaceholder(name, "")
}

// secretPlaceholderFor is the literal a delivered secret holds, falling back to the default
// only when a caller built the secret without one. Resolved secrets always carry it.
func secretPlaceholderFor(secret sandbox.Secret) string {
	if secret.Placeholder != "" {
		return secret.Placeholder
	}
	return secretPlaceholder(sandbox.DeliverySubstitute, secret.Name)
}

func deliveryFingerprint(delivered []sandbox.Secret) string {
	lines := make([]string, 0, len(delivered))
	for _, secret := range delivered {
		lines = append(lines, fmt.Sprintf("%s=%s", secret.Name, secretPlaceholderFor(secret)))
	}
	slices.Sort(lines)
	return strings.Join(lines, "\n")
}

func activePlaceholdersFingerprint(active map[string]string) string {
	lines := make([]string, 0, len(active))
	for name, placeholder := range active {
		lines = append(lines, name+"="+placeholder)
	}
	slices.Sort(lines)
	return strings.Join(lines, "\n")
}

// envSecretsFingerprint hashes the names and values an environment engine delivered to the
// worker. It stays in memory and is never written to state or logs.
func envSecretsFingerprint(delivered []sandbox.Secret) string {
	lines := make([]string, 0, len(delivered))
	for _, secret := range delivered {
		lines = append(lines, secret.Name+"\x00"+secret.Value)
	}
	slices.Sort(lines)
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return fmt.Sprintf("%x", sum)
}

// appliedFingerprint hashes everything about a delivered set that reaches an engine. Description
// and format hint are absent on purpose: changing only metadata needs no engine call.
func appliedFingerprint(delivered []sandbox.Secret) string {
	lines := make([]string, 0, len(delivered))
	for _, secret := range delivered {
		hosts := append([]string(nil), secret.Hosts...)
		slices.Sort(hosts)
		lines = append(lines, fmt.Sprintf("%q|%q|%q|%t|%t|%t|%t|%q",
			secret.Name, secret.Value, secretPlaceholderFor(secret),
			secret.Headers, secret.Query, secret.Body, secret.AllowEnv, hosts))
	}
	slices.Sort(lines)
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return fmt.Sprintf("%x", sum)
}

// startSecretsProxy makes sure this workspace has a proxy for its secrets, and answers nil when it
// has none to serve: an engine that substitutes nothing, or a vault that resolved to nothing. A
// proxy that is already listening is given the new grants instead of a second listener, which is
// what makes a rotation live rather than a restart.
func (c *Control) startSecretsProxy(delivery sandbox.Delivery, delivered []sandbox.Secret) (*secretsproxy.Proxy, error) {
	proxy, _, err := c.ensureSecretsProxy(delivery, delivered)
	return proxy, err
}

// ensureSecretsProxy is startSecretsProxy with the fact its caller needs: whether the workspace's
// proxy topology changed. Starting the first proxy or stopping the last one is a change the guest
// and the worker cannot absorb, because both learned the old topology when they started; a grant
// swap under the same listener is not.
func (c *Control) ensureSecretsProxy(delivery sandbox.Delivery, delivered []sandbox.Secret) (*secretsproxy.Proxy, bool, error) {
	c.mu.Lock()
	running := c.proxy
	c.mu.Unlock()
	if delivery != sandbox.DeliverySubstitute || len(delivered) == 0 {
		if running != nil {
			c.stopSecretsProxy()
			return nil, true, nil
		}
		return nil, false, nil
	}
	grants := grantsForActive(delivered, c.activeSubstitutes())
	if running != nil {
		running.SetGrants(grants)
		return running, false, nil
	}
	dir := filepath.Join(c.opts.DataDir, "proxy")
	name := c.opts.Workspace.Name
	proxy, err := secretsproxy.New(dir, secretsproxy.Config{
		Grants: grants,
		Addr:   fmt.Sprintf("127.0.0.1:%d", proxyPort(c.opts.Workspace.Path)),
		Logf: func(format string, args ...any) {
			workerpool.Log("secrets %s: "+format, append([]any{name}, args...)...)
		},
	})
	if err != nil {
		return nil, false, err
	}
	// Its own context, not the caller's: the caller is one request, and a proxy that stopped with
	// it would leave the sandbox's forward pointing at a closed port (G1).
	serve, stop := context.WithCancel(context.Background())
	c.mu.Lock()
	c.proxy, c.proxyStop = proxy, stop
	c.mu.Unlock()
	go func() {
		// A proxy that stops is the control's own shutdown, not a failure to report here. Forget
		// it afterwards, so the next change starts a listener instead of handing out a dead one.
		_ = proxy.Serve(serve)
		c.forgetSecretsProxy(proxy)
	}()
	return proxy, true, nil
}

// stopSecretsProxy closes the listener and drops it, so a removed grant cannot stay usable through
// a command that is already running with the proxy's URL.
func (c *Control) stopSecretsProxy() {
	c.mu.Lock()
	stop := c.proxyStop
	c.proxy, c.proxyStop = nil, nil
	c.mu.Unlock()
	if stop != nil {
		stop()
	}
}

// forgetSecretsProxy clears the pointer only when it still names the proxy that stopped. A newer
// listener that replaced it is not this goroutine's to forget.
func (c *Control) forgetSecretsProxy(proxy *secretsproxy.Proxy) {
	c.mu.Lock()
	if c.proxy == proxy {
		c.proxy, c.proxyStop = nil, nil
	}
	c.mu.Unlock()
}

// secretProxyPolicy is what the engine needs to carry the proxy: the URL a command puts in
// HTTPS_PROXY, and the CA a client inside has to trust.
func (c *Control) secretProxyPolicy(proxy *secretsproxy.Proxy) *sandbox.SecretProxy {
	credential := url.UserPassword("acornd", proxy.Token())
	return &sandbox.SecretProxy{
		URL:    "http://" + credential.String() + "@" + proxy.Addr(),
		CAFile: secretsproxy.CAPath(filepath.Join(c.opts.DataDir, "proxy")),
	}
}

// grantsForActive uses the active placeholder for a name the running worker already knows, so
// a pending placeholder change keeps serving the old literal until the worker restarts.
func grantsForActive(delivered []sandbox.Secret, active map[string]string) []secretsproxy.Grant {
	grants := make([]secretsproxy.Grant, 0, len(delivered))
	for _, secret := range delivered {
		placeholder := secretPlaceholderFor(secret)
		if known, ok := active[secret.Name]; ok && known != "" {
			placeholder = known
		}
		grants = append(grants, secretsproxy.Grant{
			Name:        secret.Name,
			Value:       secret.Value,
			Placeholder: placeholder,
			Hosts:       secret.Hosts,
			Headers:     secret.Headers,
			Query:       secret.Query,
			Body:        secret.Body,
		})
	}
	return grants
}

// baselinePlaceholders is the active set the proxy should compare a desired set with. A real
// worker start records it explicitly; a direct test or an adopted state falls back to the
// delivered state already recorded.
func (c *Control) baselinePlaceholders() (map[string]string, bool) {
	active, set := secretRuntimeOf(c).activeSubstitutes()
	if set {
		return active, true
	}
	c.mu.RLock()
	secrets := append([]SandboxSecret(nil), c.sandbox.Secrets...)
	c.mu.RUnlock()
	for _, secret := range secrets {
		if secret.Status != "delivered" || secret.Delivery != "substitute" {
			continue
		}
		placeholder := secret.Placeholder
		if placeholder == "" {
			placeholder = vault.EffectivePlaceholder(secret.Name, "")
		}
		active[secret.Name] = placeholder
	}
	return active, len(active) > 0
}

// refreshProxyGrants gives a running proxy the placeholders the new worker actually holds.
func (c *Control) refreshProxyGrants(delivered []sandbox.Secret) {
	c.mu.RLock()
	proxy := c.proxy
	c.mu.RUnlock()
	if proxy != nil {
		proxy.SetGrants(grantsForActive(delivered, c.activeSubstitutes()))
	}
}

// proxyPort is where a workspace's proxy listens. Derived from the workspace rather than picked,
// because pasta's forward is baked into a sandbox's argv: a gateway that restarts must bind the
// port the sandbox it adopts was booted with, or that workspace's secrets are dead until it is
// recreated.
func proxyPort(workspace string) int {
	sum := fnv.New32a()
	_, _ = sum.Write([]byte(workspace))
	return 20000 + int(sum.Sum32()%40000)
}

// SecretDelivery is the engine's way of delivering a secret, for the card's validation.
func (c *Control) SecretDelivery() sandbox.Delivery {
	if manager := c.sandboxManager(); manager != nil {
		return manager.SecretDelivery()
	}
	return sandbox.DeliverySubstitute
}

// SecretNeedsHost reports whether this engine can only reach a secret's host when the secret
// names one. It states the rule in the domain's words so the transport does not have to know
// how an engine delivers a value.
func (c *Control) SecretNeedsHost() bool {
	return c.SecretDelivery() == sandbox.DeliverySubstitute
}

// resolveSecrets reads the workspace's effective set and asks what this engine can do with
// each entry. A substitute engine needs an allowed host; an environment engine needs the
// admin to have allowed the value inside. A blocked entry stays visible with its reason.
func (c *Control) resolveSecrets(delivery sandbox.Delivery) sandboxSecrets {
	resolved := sandboxSecrets{}
	if c.opts.Vault == nil {
		return resolved
	}
	entries, err := c.opts.Vault.Resolve(c.opts.Workspace.Path)
	if err != nil {
		resolved.problem = err.Error()
		return resolved
	}
	return resolveEntries(entries, delivery)
}

// resolveEntries turns one effective entry list into what an engine receives and what the
// interface shows. A placeholder conflict is a loud problem and delivers nothing.
func resolveEntries(entries []vault.Entry, delivery sandbox.Delivery) sandboxSecrets {
	resolved := sandboxSecrets{}
	if err := vault.ValidateEffectiveSet(entries); err != nil {
		resolved.problem = err.Error()
		return resolved
	}
	for _, entry := range entries {
		state := SandboxSecret{
			Name:        entry.Name,
			Description: entry.Description,
			Scope:       string(entry.Scope),
			Hosts:       append([]string(nil), entry.Hosts...),
			Delivery:    delivery.String(),
			Substitution: protocol.Substitution{
				Headers: entry.Substitution.Headers,
				Query:   entry.Substitution.Query,
				Body:    entry.Substitution.Body,
			},
			Format: entry.Format,
		}
		secret := sandbox.Secret{
			Name:        entry.Name,
			Description: entry.Description,
			Value:       entry.Value,
			Hosts:       append([]string(nil), entry.Hosts...),
			Headers:     entry.Substitution.Headers,
			Query:       entry.Substitution.Query,
			Body:        entry.Substitution.Body,
			AllowEnv:    entry.AllowEnv,
		}
		if delivery == sandbox.DeliverySubstitute {
			effective := vault.EffectivePlaceholder(entry.Name, entry.Placeholder)
			state.Placeholder = effective
			secret.Placeholder = effective
		}
		switch delivery {
		case sandbox.DeliverySubstitute:
			if len(entry.Hosts) == 0 {
				state.Status = "not delivered: no allowed hosts"
				resolved.state = append(resolved.state, state)
				continue
			}
		case sandbox.DeliveryEnvironment:
			if !entry.AllowEnv {
				state.Status = "not delivered: its value may not enter the sandbox"
				resolved.state = append(resolved.state, state)
				continue
			}
		}
		state.Status = "delivered"
		resolved.state = append(resolved.state, state)
		resolved.delivered = append(resolved.delivered, secret)
	}
	return resolved
}

// ApplySecrets reconciles a running workspace with the vault after a change. A substitute
// engine rotates live where it can and stores the rest for the next start; the host engine
// cannot change a running process's environment, so its worker is restarted. A stopped
// workspace has nothing to apply: its next start reads the vault.
func (c *Control) ApplySecrets(ctx context.Context, deferRestart bool) error {
	manager, resolved, delivery, ok, err := c.secretsTarget()
	if err != nil || !ok {
		return err
	}
	if resolved.problem != "" {
		c.recordSecrets(resolved.state, resolved.problem, nil)
		return nil
	}
	if delivery == sandbox.DeliveryEnvironment && manager.SecretEnvInWorker() {
		return c.applyWorkerSecrets(ctx, resolved, deferRestart)
	}
	if delivery == sandbox.DeliverySubstitute && manager.SecretProxyInControl() {
		return c.applyProxySecrets(ctx, resolved, deferRestart)
	}
	return c.applyEngineSecrets(ctx, manager, resolved, deferRestart)
}

// applyEngineSecrets is the answer for an engine whose own surface takes a change: ask it, record
// what it said, and apply a deferred restart now when nobody is running.
func (c *Control) applyEngineSecrets(ctx context.Context, manager *sandbox.Manager, resolved sandboxSecrets, deferRestart bool) error {
	desired := appliedFingerprint(resolved.delivered)
	if applied, ok := secretRuntimeOf(c).appliedFingerprint(); ok && applied == desired {
		// Only metadata the engine does not store changed; a format hint must never restart.
		c.recordSecretsWithKind(resolved.state, "", nil, "")
		return nil
	}
	change, err := manager.SecretsChanged(ctx, c.opts.Workspace.Path, resolved.delivered)
	if err != nil {
		return err
	}
	c.setAppliedSecrets(resolved.delivered)
	if !change.RestartRequired {
		if manager.SecretDelivery() == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
			c.setActiveSubstitutes(resolved.delivered)
		}
		restart := false
		c.recordSecretsWithKind(resolved.state, "", &restart, "")
		return nil
	}
	restart := true
	c.recordSecretsWithKind(resolved.state, "", &restart, "sandbox")
	if !deferRestart && !c.AnyRunning() {
		// Nobody is running: apply it now instead of waiting for a submission that may be
		// hours away. A run in flight, or a card answered during one, waits for that run.
		c.applyPendingSecretRestart(ctx)
	}
	return nil
}

// applyProxySecrets is the proxy engine's answer: a rotation is a grant swap under the listener
// that is already there, so a command is not interrupted for it. A topology or active-placeholder
// change is different: the worker learned the old placeholder literal at start, so it needs a
// restart and the proxy keeps serving the old literal until then.
func (c *Control) applyProxySecrets(ctx context.Context, resolved sandboxSecrets, deferRestart bool) error {
	_, changed, err := c.ensureSecretsProxy(sandbox.DeliverySubstitute, resolved.delivered)
	if err != nil {
		c.recordSecrets(resolved.state, err.Error(), nil)
		return err
	}
	active, _ := c.baselinePlaceholders()
	restart := changed || deliveryFingerprint(resolved.delivered) != activePlaceholdersFingerprint(active)
	c.recordSecretsWithKind(resolved.state, "", &restart, "worker")
	if restart && !deferRestart && !c.AnyRunning() {
		// Nobody is running: apply it now instead of waiting for a submission that may be
		// hours away. A run in flight, or a card answered during one, waits for that run.
		c.applyPendingSecretRestart(ctx)
	}
	return nil
}

// applyWorkerSecrets is the environment engine's answer: a value in the worker's own process
// cannot change under a running turn, so a changed value/name set restarts the worker while a
// metadata-only change updates state. The fingerprint stays in memory and never serializes values.
func (c *Control) applyWorkerSecrets(ctx context.Context, resolved sandboxSecrets, deferRestart bool) error {
	desired := envSecretsFingerprint(resolved.delivered)
	active, set := secretRuntimeOf(c).activeEnvFingerprint()
	if set && active == desired {
		restart := false
		c.recordSecretsWithKind(resolved.state, "", &restart, "")
		return nil
	}
	if !deferRestart && !c.AnyRunning() {
		return c.RestartWorker(ctx)
	}
	restart := true
	c.recordSecretsWithKind(resolved.state, "", &restart, "worker")
	return nil
}

// secretsTarget is what a change applies to. Not ok means there is nothing to apply it to — no
// worker, or no engine — which is a state and not a failure. An err means the engine is there
// and cannot be used.
func (c *Control) secretsTarget() (*sandbox.Manager, sandboxSecrets, sandbox.Delivery, bool, error) {
	if !c.WorkerUp() {
		return nil, sandboxSecrets{}, sandbox.DeliveryEnvironment, false, nil
	}
	manager := c.sandboxManager()
	if manager == nil {
		return nil, sandboxSecrets{}, sandbox.DeliveryEnvironment, false, nil
	}
	if problem := manager.Problem(); problem != nil {
		return nil, sandboxSecrets{}, sandbox.DeliveryEnvironment, false, problem
	}
	delivery := manager.SecretDelivery()
	return manager, c.resolveSecrets(delivery), delivery, true, nil
}

// recordSecrets writes what the vault resolved and tells whoever is watching. A nil restart
// leaves the pending flag alone: a resolution problem says nothing about one, and clearing it
// would cancel a restart that is still owed.
func (c *Control) recordSecrets(secrets []SandboxSecret, problem string, restart *bool) {
	c.recordSecretsWithKind(secrets, problem, restart, "")
}

func (c *Control) recordSecretsWithKind(secrets []SandboxSecret, problem string, restart *bool, kind string) {
	c.mu.Lock()
	c.sandbox.Secrets = secrets
	c.sandbox.SecretsProblem = problem
	if restart != nil {
		c.sandbox.SecretsRestart = *restart
	}
	c.mu.Unlock()
	if restart != nil {
		if *restart {
			secretRuntimeOf(c).setRestartKind(kind)
		} else {
			secretRuntimeOf(c).setRestartKind("")
		}
	}
	c.publish(protocol.Frame{Type: "state"})
}

// applyPendingSecretRestart finishes a change the engine deferred while a run was active.
// It runs after a submission has settled every run. A substitute engine is stopped and
// started so it reads the next-start config (the worker's next tool call wakes it); an
// environment engine gets a fresh worker, whose environment is the delivery.
func (c *Control) applyPendingSecretRestart(ctx context.Context) {
	c.lifecycle.Lock()
	if !c.restartPending() {
		c.lifecycle.Unlock()
		return
	}
	manager := c.sandboxManager()
	if manager == nil {
		c.lifecycle.Unlock()
		return
	}
	applied := c.applyRestart(ctx, manager)
	c.lifecycle.Unlock()
	if applied {
		c.resumeAfterSecrets(ctx)
	}
}

// restartPending is whether a change is waiting, and nothing is running that has to finish
// first.
func (c *Control) restartPending() bool {
	c.mu.RLock()
	restart := c.sandbox.SecretsRestart
	c.mu.RUnlock()
	return restart && !c.AnyRunning()
}

// applyRestart does the kind of restart this engine needs. A proxy engine reads the proxy from the
// sandbox config in the worker, and starting the worker provisions the sandbox first; that also
// restarts a sandbox whose argv predates the proxy. An engine with its own substitution rereads
// its config on the next sandbox start, an environment engine needs a new worker, and everything
// else applies in place.
func (c *Control) applyRestart(ctx context.Context, manager *sandbox.Manager) bool {
	delivery := manager.SecretDelivery()
	switch {
	case delivery == sandbox.DeliverySubstitute && manager.SecretProxyInControl():
		return c.restartWorkerForSecrets(ctx)
	case delivery == sandbox.DeliverySubstitute:
		return c.restartSandboxForSecrets(ctx, manager, delivery)
	case manager.SecretEnvInWorker():
		return c.restartWorkerForSecrets(ctx)
	default:
		return c.reapplySecrets(ctx, manager, delivery)
	}
}

func (c *Control) restartSandboxForSecrets(ctx context.Context, manager *sandbox.Manager, delivery sandbox.Delivery) bool {
	resolved := c.resolveSecrets(delivery)
	policy := c.opts.Workspace.SandboxPolicy(c.opts.DataDir, c.opts.UserHome)
	policy.Secrets = resolved.delivered
	if err := manager.Stop(ctx, c.opts.Workspace.Path); err != nil {
		workerpool.Log("restart sandbox for secrets: %v", err)
		return false
	}
	if _, err := manager.Produce(ctx, policy, filepath.Dir(c.opts.StoragePath)); err != nil {
		workerpool.Log("restart sandbox for secrets: %v", err)
		return false
	}
	c.setAppliedSecrets(resolved.delivered)
	if delivery == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
		c.setActiveSubstitutes(resolved.delivered)
	}
	c.mu.Lock()
	c.sandbox.SecretsRestart = false
	if status, err := manager.Status(ctx, c.opts.Workspace.Path); err == nil {
		c.sandbox.Status = status
	}
	c.mu.Unlock()
	secretRuntimeOf(c).setRestartKind("")
	c.publish(protocol.Frame{Type: "state"})
	return true
}

func (c *Control) restartWorkerForSecrets(ctx context.Context) bool {
	if err := c.RestartWorker(ctx); err != nil {
		workerpool.Log("restart worker for secrets: %v", err)
		return false
	}
	// The flag stays set: a fresh worker reads the vault on its way up, and that is what
	// clears it.
	return true
}

func (c *Control) reapplySecrets(ctx context.Context, manager *sandbox.Manager, delivery sandbox.Delivery) bool {
	resolved := c.resolveSecrets(delivery)
	change, err := manager.SecretsChanged(ctx, c.opts.Workspace.Path, resolved.delivered)
	if err != nil {
		workerpool.Log("apply secrets for %s: %v", c.opts.Workspace.Name, err)
		return false
	}
	c.setAppliedSecrets(resolved.delivered)
	if !change.RestartRequired && delivery == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
		c.setActiveSubstitutes(resolved.delivered)
	}
	c.mu.Lock()
	c.sandbox.SecretsRestart = false
	c.mu.Unlock()
	secretRuntimeOf(c).setRestartKind("")
	c.publish(protocol.Frame{Type: "state"})
	return true
}

// QueueSecretContinuation remembers that a conversation's turn ended because a secret
// needs a sandbox restart. Once the restart lands, the control starts the next turn itself;
// the user does not have to.
func (c *Control) QueueSecretContinuation(conversationID, name string) {
	if conversationID == "" || name == "" {
		return
	}
	c.continuationMu.Lock()
	defer c.continuationMu.Unlock()
	if slices.Contains(c.continuations[conversationID], name) {
		return
	}
	c.continuations[conversationID] = append(c.continuations[conversationID], name)
}

// resumeAfterSecrets starts the turn the deferred restart interrupted. It is called only
// after no run is active and the sandbox/worker has the new set.
func (c *Control) resumeAfterSecrets(ctx context.Context) {
	c.continuationMu.Lock()
	pending := c.continuations
	c.continuations = map[string][]string{}
	c.continuationMu.Unlock()
	for conversationID, names := range pending {
		info, found := c.conversationInfo(conversationID)
		if !found || info.Hidden {
			continue
		}
		text := "Automatic continuation: the secret"
		if len(names) == 1 {
			text += " " + names[0] + " is"
		} else {
			text += "s " + strings.Join(names, ", ") + " are"
		}
		text += " now available to commands in the sandbox. Continue the task you were doing before you requested it. Use the environment variable"
		if len(names) == 1 {
			text += " " + names[0] + "."
		} else {
			text += "s " + strings.Join(names, ", ") + "."
		}
		// The continuation is the install's own words, not a person's: nobody is named, so nothing is prefixed.
		if err := c.Prompt(ctx, Caller{Admin: true}, nil, conversationID, text, protocol.WhenBusyFollowUp, nil); err != nil {
			workerpool.Log("automatic continuation for %s: %v", conversationID, err)
		}
	}
}

// effectiveEntry looks up one secret in the workspace's effective set for request defaults.
func (c *Control) effectiveEntry(name string) (vault.Entry, bool) {
	if c.opts.Vault == nil || name == "" {
		return vault.Entry{}, false
	}
	entries, err := c.opts.Vault.Resolve(c.opts.Workspace.Path)
	if err != nil {
		return vault.Entry{}, false
	}
	for _, entry := range entries {
		if entry.Name == name {
			return entry, true
		}
	}
	return vault.Entry{}, false
}

type secretRequestDefaults struct {
	name         string
	description  string
	hosts        []string
	substitution *protocol.Substitution
	placeholder  string
	format       string
	existing     bool
}

func emptySubstitution(sub *protocol.Substitution) bool {
	return sub == nil || (!sub.Headers && !sub.Query && !sub.Body)
}

func wireSubstitution(sub vault.Substitution) *protocol.Substitution {
	return &protocol.Substitution{Headers: sub.Headers, Query: sub.Query, Body: sub.Body}
}

func copyWireSubstitution(sub *protocol.Substitution) *protocol.Substitution {
	if sub == nil {
		return nil
	}
	copy := *sub
	return &copy
}

// resolveSecretRequest applies the request defaults: a supplied location object wins, an
// omitted one keeps the stored locations for an existing secret and defaults to headers for a
// new one; omitted placeholder/format/description/hosts keep the stored value. An all-off
// location object is refused before any card exists.
func (c *Control) resolveSecretRequest(frame protocol.Frame) (secretRequestDefaults, string) {
	result := secretRequestDefaults{name: frame.Name}
	existing, found := c.effectiveEntry(frame.Name)
	result.existing = found
	substitution, refusal := resolveRequestSubstitution(frame, existing, found)
	if refusal != "" {
		return result, refusal
	}
	result.substitution = substitution
	result.description, result.hosts = resolveRequestText(frame, existing, found)
	result.placeholder, result.format = resolveRequestMetadata(c, frame, existing, found, result.name)
	return result, ""
}

func resolveRequestSubstitution(frame protocol.Frame, existing vault.Entry, found bool) (*protocol.Substitution, string) {
	if frame.Substitution != nil {
		if emptySubstitution(frame.Substitution) {
			return nil, "a secret needs at least one substitution location"
		}
		return copyWireSubstitution(frame.Substitution), ""
	}
	if found {
		return wireSubstitution(existing.Substitution), ""
	}
	return &protocol.Substitution{Headers: true}, ""
}

func resolveRequestText(frame protocol.Frame, existing vault.Entry, found bool) (string, []string) {
	description := ""
	if strings.TrimSpace(frame.Description) != "" {
		description = frame.Description
	} else if found {
		description = existing.Description
	}
	hosts := []string(nil)
	if len(frame.Hosts) > 0 {
		hosts = append([]string(nil), frame.Hosts...)
	} else if found {
		hosts = append([]string(nil), existing.Hosts...)
	}
	return description, hosts
}

func resolveRequestMetadata(c *Control, frame protocol.Frame, existing vault.Entry, found bool, name string) (string, string) {
	if c.SecretDelivery() != sandbox.DeliverySubstitute {
		return "", ""
	}
	placeholder := frame.Placeholder
	switch {
	case placeholder != "":
	case found:
		placeholder = vault.EffectivePlaceholder(name, existing.Placeholder)
	default:
		placeholder = vault.EffectivePlaceholder(name, "")
	}
	format := frame.Format
	if format == "" && found {
		format = existing.Format
	}
	return placeholder, format
}

// handleSecretRequest turns a tool's request into a card for the people watching. A turn
// with nobody attached is answered at once: there is no one to ask, and a tool blocked
// forever would only burn a run.
func (c *Control) handleSecretRequest(frame protocol.Frame) {
	requestID := frame.ID
	conversationID := frame.ConversationID
	if requestID == "" || conversationID == "" {
		return
	}
	c.mu.RLock()
	worker := c.worker
	c.mu.RUnlock()
	if worker == nil {
		return
	}
	request, refusal := c.resolveSecretRequest(frame)
	if refusal != "" {
		go c.answerSecret(worker, requestID, true, "", false, refusal)
		return
	}
	if !c.watchingConversation(conversationID) {
		go c.answerSecret(worker, requestID, true, "", false, "no client is watching this conversation")
		return
	}
	c.secretMu.Lock()
	c.secretRequests[requestID] = &pendingSecret{
		requestID:      requestID,
		conversationID: conversationID,
		worker:         worker,
		name:           request.name,
		description:    request.description,
		hosts:          append([]string(nil), request.hosts...),
		substitution:   copyWireSubstitution(request.substitution),
		placeholder:    request.placeholder,
		format:         request.format,
		existing:       request.existing,
	}
	c.secretMu.Unlock()
	c.publish(protocol.Frame{
		Type:           "secret",
		ConversationID: conversationID,
		Secret: &protocol.SecretEvent{
			Kind:           "request",
			RequestID:      requestID,
			ConversationID: conversationID,
			Name:           request.name,
			Description:    request.description,
			Hosts:          append([]string(nil), request.hosts...),
			Scope:          "workspace",
			Substitution:   copyWireSubstitution(request.substitution),
			Placeholder:    request.placeholder,
			Format:         request.format,
			Existing:       request.existing,
		},
	})
}

// answerSecretList answers a tool that asked what the workspace has. It is a read: no card,
// no pending state, and no value in the answer. An environment engine never claims
// substitution or a placeholder.
func (c *Control) answerSecretList(frame protocol.Frame) {
	c.mu.RLock()
	worker := c.worker
	c.mu.RUnlock()
	if worker == nil {
		return
	}
	delivery := c.SecretDelivery()
	resolved := c.resolveSecrets(delivery)
	infos := make([]protocol.SecretInfo, 0, len(resolved.state))
	restarting := c.SecretsRestart()
	for _, secret := range resolved.state {
		status := secret.Status
		if restarting && status == "delivered" {
			status = "stored; waiting for the sandbox restart"
		}
		info := protocol.SecretInfo{
			Name:        secret.Name,
			Description: secret.Description,
			Scope:       secret.Scope,
			Hosts:       secret.Hosts,
			Delivery:    secret.Delivery,
			Status:      status,
		}
		if delivery == sandbox.DeliverySubstitute {
			sub := secret.Substitution
			info.Substitution = &sub
			info.Placeholder = secret.Placeholder
			info.Format = secret.Format
		}
		infos = append(infos, info)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = worker.CallInto(ctx, protocol.Command{
		Type:            "secret_list_answer",
		SecretRequestID: frame.ID,
		Secrets:         infos,
		Reason:          resolved.problem,
	}, nil)
}

// SecretPrompt returns an open request by id, for the answer endpoint.
func (c *Control) SecretPrompt(requestID string) (SecretPrompt, bool) {
	c.secretMu.Lock()
	defer c.secretMu.Unlock()
	pending, ok := c.secretRequests[requestID]
	if !ok {
		return SecretPrompt{}, false
	}
	return SecretPrompt{
		RequestID:      pending.requestID,
		ConversationID: pending.conversationID,
		Name:           pending.name,
		Description:    pending.description,
		Hosts:          append([]string(nil), pending.hosts...),
		Substitution:   copyWireSubstitution(pending.substitution),
		Placeholder:    pending.placeholder,
		Format:         pending.format,
		Existing:       pending.existing,
	}, true
}

// SecretResolution is the outcome the edge records after writing the vault. Meta is the final
// stored entry; control filters its metadata for an environment engine so no substitution
// claim travels to the worker or the stream.
type SecretResolution struct {
	Cancelled       bool
	Scope           string
	RestartRequired bool
	RestartKind     string
	Reason          string
	Meta            *vault.Meta
}

// ResolveSecretOutcome answers the tool and closes the card with the final metadata and
// restart kind. The value was already written by the HTTP layer; this side carries only the
// outcome.
func (c *Control) ResolveSecretOutcome(requestID string, outcome SecretResolution) bool {
	c.secretMu.Lock()
	pending, ok := c.secretRequests[requestID]
	delete(c.secretRequests, requestID)
	c.secretMu.Unlock()
	if !ok {
		return false
	}
	kind := outcome.RestartKind
	if !outcome.RestartRequired {
		kind = ""
	} else if kind != "worker" && kind != "sandbox" {
		kind = c.SecretsRestartKind()
		if kind == "" {
			kind = c.defaultRestartKind()
		}
	}
	var sub *protocol.Substitution
	placeholder := ""
	format := ""
	if outcome.Meta != nil {
		if c.SecretDelivery() == sandbox.DeliverySubstitute {
			sub = wireSubstitution(outcome.Meta.Substitution)
			placeholder = outcome.Meta.Placeholder
			format = outcome.Meta.Format
		}
	} else if !outcome.Cancelled {
		sub = copyWireSubstitution(pending.substitution)
		placeholder = pending.placeholder
		format = pending.format
	}
	c.answerSecretWith(pending.worker, requestID, outcome.Cancelled, outcome.Scope, outcome.RestartRequired, kind, sub, placeholder, format, outcome.Reason)
	eventKind := "resolved"
	if outcome.Cancelled {
		eventKind = "cancelled"
	}
	c.publish(protocol.Frame{
		Type:           "secret",
		ConversationID: pending.conversationID,
		Secret: &protocol.SecretEvent{
			Kind:            eventKind,
			RequestID:       requestID,
			ConversationID:  pending.conversationID,
			Name:            pending.name,
			Scope:           outcome.Scope,
			Substitution:    sub,
			Placeholder:     placeholder,
			Format:          format,
			Existing:        pending.existing,
			RestartRequired: outcome.RestartRequired,
			RestartKind:     kind,
			Reason:          outcome.Reason,
		},
	})
	return true
}

// ResolveSecret is the compatibility form without a final vault meta: it carries the pending
// request's own metadata on a resolved event.
func (c *Control) ResolveSecret(requestID string, cancelled bool, scope string, restart bool, reason string) bool {
	kind := ""
	if restart {
		kind = c.SecretsRestartKind()
		if kind == "" {
			kind = c.defaultRestartKind()
		}
	}
	return c.ResolveSecretOutcome(requestID, SecretResolution{
		Cancelled: cancelled, Scope: scope, RestartRequired: restart, RestartKind: kind, Reason: reason,
	})
}

// cancelSecrets closes every open request for a conversation, or for the whole workspace
// when the conversation is empty. A run that ended, a worker that died, and an update that
// stopped the process all leave no one to answer.
func (c *Control) cancelSecrets(conversationID string) {
	c.secretMu.Lock()
	ids := []string{}
	for id, pending := range c.secretRequests {
		if conversationID == "" || pending.conversationID == conversationID {
			ids = append(ids, id)
		}
	}
	c.secretMu.Unlock()
	for _, id := range ids {
		c.ResolveSecret(id, true, "", false, "the run ended before the secret was set")
	}
}

// dropSecrets closes the cards without waiting for a worker that is gone or going. The tool
// died with the process; there is nobody to answer.
func (c *Control) dropSecrets(conversationID string) {
	c.secretMu.Lock()
	removed := []*pendingSecret{}
	for id, pending := range c.secretRequests {
		if conversationID == "" || pending.conversationID == conversationID {
			removed = append(removed, pending)
			delete(c.secretRequests, id)
		}
	}
	c.secretMu.Unlock()
	for _, pending := range removed {
		c.publish(protocol.Frame{
			Type:           "secret",
			ConversationID: pending.conversationID,
			Secret: &protocol.SecretEvent{
				Kind:           "cancelled",
				RequestID:      pending.requestID,
				ConversationID: pending.conversationID,
				Name:           pending.name,
				Reason:         "the harness restarted before the secret was set",
			},
		})
	}
}

func (c *Control) answerSecret(worker workerConn, requestID string, cancelled bool, scope string, restart bool, reason string) {
	kind := ""
	if restart {
		kind = c.SecretsRestartKind()
		if kind == "" {
			kind = c.defaultRestartKind()
		}
	}
	var sub *protocol.Substitution
	c.answerSecretWith(worker, requestID, cancelled, scope, restart, kind, sub, "", "", reason)
}

func (c *Control) answerSecretWith(worker workerConn, requestID string, cancelled bool, scope string, restart bool, kind string, sub *protocol.Substitution, placeholder, format, reason string) {
	if worker == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = worker.CallInto(ctx, protocol.Command{
		Type:            "secret_answer",
		SecretRequestID: requestID,
		Cancelled:       cancelled,
		SecretScope:     scope,
		RestartRequired: restart,
		RestartKind:     kind,
		Substitution:    copyWireSubstitution(sub),
		Placeholder:     placeholder,
		Format:          format,
		Reason:          reason,
	}, nil)
}

// SecretsRestart reports whether the last applied change waits for the next sandbox start.
func (c *Control) SecretsRestart() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.sandbox.SecretsRestart
}

// SecretsRestartKind reports which kind of restart is owed: "worker" or "sandbox", empty
// when no restart is pending. There are no other values.
func (c *Control) SecretsRestartKind() string {
	if !c.SecretsRestart() {
		return ""
	}
	kind := secretRuntimeOf(c).restartKindValue()
	if kind == "worker" || kind == "sandbox" {
		return kind
	}
	return c.defaultRestartKind()
}

func (c *Control) defaultRestartKind() string {
	manager := c.sandboxManager()
	if manager != nil && manager.SecretDelivery() == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
		return "sandbox"
	}
	return "worker"
}

// preflightSecretChange refuses a placeholder change on an existing substitute sandbox that
// has no supported driver modify path, before the edge writes the vault. A proxy engine
// supports placeholder changes through the worker restart path and needs no preflight.
func (c *Control) preflightSecretChange(ctx context.Context, entries []vault.Entry) error {
	manager, delivery, ok := c.placeholderPreflightTarget()
	if !ok {
		return nil
	}
	current := resolveEntries(c.currentVaultEntries(), delivery).delivered
	projectedEntries := vault.EffectiveEntries(entries, c.opts.Workspace.Path)
	projected := resolveEntries(projectedEntries, delivery).delivered
	if !placeholderChangeNeeded(current, projected) {
		return nil
	}
	checker, ok := manager.Driver().(PlaceholderPreflight)
	if !ok {
		return SecretRefusedError{Message: PlaceholderRefusalMessage}
	}
	if err := checker.PreflightPlaceholderChange(ctx, sandbox.Name(c.opts.Workspace.Path), projected); err != nil {
		return refusalFromDriver(err)
	}
	return nil
}

func (c *Control) placeholderPreflightTarget() (*sandbox.Manager, sandbox.Delivery, bool) {
	manager := c.sandboxManager()
	if manager == nil || manager.Problem() != nil {
		return nil, sandbox.DeliveryEnvironment, false
	}
	delivery := manager.SecretDelivery()
	if delivery != sandbox.DeliverySubstitute || manager.SecretProxyInControl() || manager.Driver() == nil {
		return nil, delivery, false
	}
	return manager, delivery, true
}

func (c *Control) currentVaultEntries() []vault.Entry {
	if c.opts.Vault == nil {
		return nil
	}
	entries, err := c.opts.Vault.Resolve(c.opts.Workspace.Path)
	if err != nil {
		return nil
	}
	return entries
}

// placeholderChangeNeeded reports whether the desired set changes an existing secret's
// effective placeholder or adds a new secret with a custom placeholder. A new secret with
// the default literal uses the ordinary add path.
func placeholderChangeNeeded(current, desired []sandbox.Secret) bool {
	byName := make(map[string]string, len(current))
	for _, secret := range current {
		byName[secret.Name] = secretPlaceholderFor(secret)
	}
	for _, secret := range desired {
		placeholder := secretPlaceholderFor(secret)
		if existing, ok := byName[secret.Name]; ok {
			if existing != placeholder {
				return true
			}
			continue
		}
		if placeholder != vault.EffectivePlaceholder(secret.Name, "") {
			return true
		}
	}
	return false
}

// PreflightSecrets checks, for every running workspace the change touches, that a
// placeholder change can be applied before the vault is written.
func (w *Workspaces) PreflightSecrets(ctx context.Context, scope vault.Scope, workspacePath string, entries []vault.Entry) error {
	for _, control := range w.running() {
		if scope == vault.Workspace && control.opts.Workspace.Path != workspacePath {
			continue
		}
		if err := control.preflightSecretChange(ctx, entries); err != nil {
			return err
		}
	}
	return nil
}
