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
	"maps"
	"net"
	"net/netip"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"weak"

	"github.com/marcelowa/acornd/gateway/internal/netns"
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

// SecretPrompt is a durable pending request as the HTTP layer needs it. The value is never
// here.
type SecretPrompt struct {
	RequestID      string
	ConversationID string
	Action         string
	Name           string
	Description    string
	Hosts          []string
	Substitution   *protocol.Substitution
	Placeholder    string
	Format         string
	Existing       bool
	OneTime        bool
	Scope          string
	RevealsGlobal  bool
	Queued         bool
	// ClaimToken links this answer to the claim ClaimSecretRequest took. It is an in-memory
	// guard between concurrent answer attempts and is never written anywhere.
	ClaimToken string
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
	maps.Copy(out, r.activePlaceholders)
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

// startSecretsProxy makes sure this workspace has a proxy, and answers nil when it has no use for
// one: an engine that substitutes nothing, or a network that is off. A workspace with no secrets
// has one too, so a one-time value works on first use without a restart. A
// proxy that is already listening is given the new grants instead of a second listener, which is
// what makes a rotation live rather than a restart.
func (c *Control) startSecretsProxy(delivery sandbox.Delivery, delivered []sandbox.Secret) (*secretsproxy.Proxy, error) {
	c.proxyMu.Lock()
	defer c.proxyMu.Unlock()
	proxy, _, err := c.ensureSecretsProxy(delivery, delivered)
	return proxy, err
}

// ensureSecretsProxy is startSecretsProxy with the fact its caller needs: whether the workspace's
// proxy topology changed. Starting the first proxy or stopping the last one is a change the guest
// and the worker cannot absorb, because both learned the old topology when they started; a grant
// swap under the same listener is not. The caller holds proxyMu.
func (c *Control) ensureSecretsProxy(delivery sandbox.Delivery, delivered []sandbox.Secret) (*secretsproxy.Proxy, bool, error) {
	c.mu.Lock()
	running := c.proxy
	c.mu.Unlock()
	policy := c.opts.Workspace.SandboxPolicy(c.opts.DataDir, c.opts.UserHome)
	if delivery != sandbox.DeliverySubstitute || !policy.Egress {
		if running != nil {
			c.stopSecretsProxy()
			return nil, true, nil
		}
		return nil, false, nil
	}
	if running != nil {
		c.setProxyGrants(running, delivered)
		return running, false, nil
	}
	grants := grantsForActive(delivered, c.activeSubstitutes())
	dir := filepath.Join(c.opts.DataDir, "proxy")
	name := c.opts.Workspace.Name
	var refused []netip.Prefix
	if !policy.PrivateEgress {
		addresses, err := net.InterfaceAddrs()
		if err != nil {
			return nil, false, fmt.Errorf("reading the machine's networks: %w", err)
		}
		refused = append(netns.Refused(), ipv6Networks(addresses)...)
	}
	proxy, err := secretsproxy.New(dir, secretsproxy.Config{
		Refused: refused,
		Grants:  grants,
		Used:    c.oneTimeUsed,
		Addr:    fmt.Sprintf("127.0.0.1:%d", proxyPort(c.opts.Workspace.Path)),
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
	c.setProxyGrants(proxy, delivered)
	go func() {
		// A proxy that stops is the control's own shutdown, not a failure to report here. Forget
		// it afterwards, so the next change starts a listener instead of handing out a dead one.
		_ = proxy.Serve(serve)
		c.forgetSecretsProxy(proxy)
	}()
	return proxy, true, nil
}

// ipv6Networks is the machine's own public IPv6 networks. Its LAN neighbours have addresses there
// that no private range names, and a sandbox's own network, IPv4 only, never reaches them.
func ipv6Networks(addresses []net.Addr) []netip.Prefix {
	var networks []netip.Prefix
	for _, address := range addresses {
		prefix, err := netip.ParsePrefix(address.String())
		// A prefix shorter than a site's is a tunnel's routing, not a network the machine is on.
		if err != nil || !prefix.Addr().Is6() || !prefix.Addr().IsGlobalUnicast() ||
			prefix.Addr().IsPrivate() || prefix.Bits() < 48 {
			continue
		}
		if network := prefix.Masked(); !slices.Contains(networks, network) {
			networks = append(networks, network)
		}
	}
	return networks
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
func (c *Control) baselinePlaceholders() map[string]string {
	active, set := secretRuntimeOf(c).activeSubstitutes()
	if set {
		return active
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
	return active
}

// refreshProxyGrants gives a running proxy the placeholders the new worker actually holds.
func (c *Control) refreshProxyGrants(delivered []sandbox.Secret) {
	c.mu.RLock()
	proxy := c.proxy
	c.mu.RUnlock()
	if proxy != nil {
		c.setProxyGrants(proxy, delivered)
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
	// Taken before the entries are read, so a write in between is applied again.
	fingerprint := c.vaultFingerprint()
	manager, resolved, delivery, ok, err := c.secretsTarget()
	if err != nil || !ok {
		return err
	}
	if err := c.applyResolved(ctx, manager, resolved, delivery, deferRestart); err != nil {
		return err
	}
	c.setVaultSeen(fingerprint)
	return nil
}

func (c *Control) applyResolved(
	ctx context.Context,
	manager *sandbox.Manager,
	resolved sandboxSecrets,
	delivery sandbox.Delivery,
	deferRestart bool,
) error {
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
	// Held until the owed restart is recorded: a one-time answer must not see the new proxy
	// without it.
	c.proxyMu.Lock()
	_, changed, err := c.ensureSecretsProxy(sandbox.DeliverySubstitute, resolved.delivered)
	if err != nil {
		c.proxyMu.Unlock()
		c.recordSecrets(resolved.state, err.Error(), nil)
		return err
	}
	active := c.baselinePlaceholders()
	restart := changed || deliveryFingerprint(resolved.delivered) != activePlaceholdersFingerprint(active)
	// A sandbox restart still owed is not forgotten because a later change needs less.
	kind := restartWorkerKind
	if changed || c.SecretsRestartKind() == restartWorkerSandboxKind {
		kind = restartWorkerSandboxKind
	}
	c.recordSecretsWithKind(resolved.state, "", &restart, kind)
	c.proxyMu.Unlock()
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
	// A worker restart reports success even when the sandbox behind it could not restart and
	// the change is still owed. Resuming then would restart again, without end.
	applied := c.applyRestart(ctx, manager) && !c.SecretsRestart()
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
	ctx, done, err := c.beginStart(ctx)
	if err != nil {
		return false
	}
	defer done()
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
	c.secretRestart.Store(true)
	err := c.RestartWorker(ctx)
	c.secretRestart.Store(false)
	if err != nil {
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

// resumeAfterSecrets starts the automatic turns owed once no run is active and any owed
// restart has landed. Durable continuations survive the process; the prompt text names
// whether a secret is available, removed, or one-time and fail-closed.
func (c *Control) resumeAfterSecrets(ctx context.Context) {
	c.dispatchPendingContinuations(ctx)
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

// handleSecretRequest turns a tool's request into a durable pending record. The record is
// written before the tool is told it is queued; invalid, hidden, subagent or unwritable
// requests are refused immediately and never become a card.
func (c *Control) handleSecretRequest(frame protocol.Frame) {
	if frame.ID == "" || frame.ConversationID == "" {
		return
	}
	worker := c.currentWorkerConn()
	if worker == nil {
		return
	}
	action, refusal := secretActionOfFrame(frame.Action)
	oneTime := frame.OneTime && action == "request"
	if refusal == "" {
		refusal = c.refuseSecretRequest(frame.ConversationID)
	}
	if refusal == "" && oneTime {
		refusal = c.refuseOneTimeRequest(frame)
	}
	var pending pendingRequest
	if refusal == "" {
		pending, refusal = c.persistPendingRequest(frame, action, oneTime)
	}
	if refusal != "" {
		c.answerSecretCancelled(worker, frame.ID, action, oneTime, refusal)
		return
	}
	c.answerSecretQueued(worker, frame.ID, action, oneTime)
	c.publish(c.announcedRequest(pending))
	c.publish(protocol.Frame{Type: "state"})
}

// announcedRequest is the card's event; a removal also says what it will restart.
func (c *Control) announcedRequest(pending pendingRequest) protocol.Frame {
	event := secretRequestFrame(pending)
	if actionOfRequest(pending) == "remove" {
		effect := c.RemovalEffect(vault.Scope(pending.Scope), pending.Name)
		event.Secret.RestartRequired, event.Secret.RestartKind = effect.RestartRequired, effect.RestartKind
	}
	return event
}

func (c *Control) currentWorkerConn() workerConn {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.worker
}

func (c *Control) persistPendingRequest(frame protocol.Frame, action string, oneTime bool) (pendingRequest, string) {
	pending, refusal := c.pendingRequestForFrame(frame, action, oneTime)
	if refusal != "" {
		return pending, refusal
	}
	id, err := newPendingID()
	if err != nil {
		return pending, "could not create a secret request id"
	}
	pending.ID = id
	pending.CreatedAt = pendingTimestamp()
	pending.workerRequestID = frame.ID
	pending, err = c.putPendingRequest(pending)
	if err != nil {
		return pending, "could not save the secret request: " + err.Error()
	}
	return pending, ""
}

func (c *Control) pendingRequestForFrame(frame protocol.Frame, action string, oneTime bool) (pendingRequest, string) {
	request, refusal := c.resolveSecretRequest(frame)
	if refusal != "" {
		return pendingRequest{}, refusal
	}
	scope := ""
	revealsGlobal := false
	if action == "remove" {
		backingScope, reveals, found := c.removeBacking(frame.Name)
		if !found {
			return pendingRequest{}, "no secret named " + strings.TrimSpace(frame.Name) + " is set in this workspace"
		}
		scope = backingScope
		revealsGlobal = reveals
	}
	return pendingRequest{
		ConversationID: frame.ConversationID,
		ToolCallID:     frame.ToolCallID,
		Action:         action,
		Name:           request.name,
		Description:    request.description,
		Hosts:          append([]string(nil), request.hosts...),
		Substitution:   copyWireSubstitution(request.substitution),
		Placeholder:    request.placeholder,
		Format:         request.format,
		Existing:       request.existing,
		OneTime:        oneTime,
		Scope:          scope,
		RevealsGlobal:  revealsGlobal,
	}, ""
}

// removeBacking resolves which effective entry an approved remove targets without reading any
// value: a workspace override says whether a global entry will show through afterward.
func (c *Control) removeBacking(name string) (string, bool, bool) {
	name = strings.TrimSpace(name)
	if c.opts.Vault == nil || name == "" {
		return "", false, false
	}
	resolved, err := c.opts.Vault.ForWorkspace(c.opts.Workspace.Path)
	if err != nil {
		return "", false, false
	}
	for _, meta := range resolved.Workspace {
		if meta.Name == name {
			return string(vault.Workspace), meta.Overrides, true
		}
	}
	for _, meta := range resolved.Global {
		if meta.Name == name {
			return string(vault.Global), false, true
		}
	}
	return "", false, false
}

func secretActionOfFrame(action string) (string, string) {
	switch action {
	case "", "request":
		return "request", ""
	case "remove":
		return "remove", ""
	default:
		return "request", "a secret request action must be request or remove"
	}
}

func (c *Control) refuseSecretRequest(conversationID string) string {
	if c.isSubagent(conversationID) {
		return "secret requests are not available in subagent conversations"
	}
	if info, found := c.conversationInfo(conversationID); found && info.Hidden {
		return "secret requests are not available in hidden conversations"
	}
	return ""
}

func secretRequestFrame(request pendingRequest) protocol.Frame {
	action := actionOfRequest(request)
	eventScope := "workspace"
	if action == "remove" {
		eventScope = request.Scope
	}
	return protocol.Frame{
		Type:           "secret",
		ConversationID: request.ConversationID,
		Secret: &protocol.SecretEvent{
			Kind:           "request",
			RequestID:      request.ID,
			ConversationID: request.ConversationID,
			ToolCallID:     request.ToolCallID,
			Action:         action,
			Name:           request.Name,
			Description:    request.Description,
			Hosts:          append([]string(nil), request.Hosts...),
			Scope:          eventScope,
			RevealsGlobal:  request.RevealsGlobal,
			Queued:         true,
			OneTime:        request.OneTime,
			Substitution:   copyWireSubstitution(request.Substitution),
			Placeholder:    request.Placeholder,
			Format:         request.Format,
			Existing:       request.Existing,
		},
	}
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

// SecretPrompt returns an open request by id, for the answer endpoint. A claimed request is
// no longer offered to another answer; callers that need the claim use ClaimSecretRequest.
func (c *Control) SecretPrompt(requestID string) (SecretPrompt, bool) {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	pending, ok := findPendingLocked(c.pendingRequests, requestID)
	if !ok || pending.claimed {
		return SecretPrompt{}, false
	}
	return promptOfPending(*pending), true
}

// SecretResolution is the outcome the edge records after writing the vault or creating a
// one-time grant. Meta is the final stored entry for a stored secret; the fields beside it
// carry one-time or remove metadata without a value.
type SecretResolution struct {
	Cancelled       bool
	Action          string
	OneTime         bool
	Active          bool
	Removed         bool
	RevealsGlobal   bool
	Scope           string
	RestartRequired bool
	RestartKind     string
	Reason          string
	Meta            *vault.Meta
	Placeholder     string
	Hosts           []string
	Substitution    *protocol.Substitution
	Format          string

	// admit installs a one-time grant before the answer is put on file, or refuses. The returned
	// function takes it back when the answer cannot be recorded.
	admit func() (func(), error)
}

// ResolveSecretClaim records the outcome for a request the caller already claimed through
// ClaimSecretRequest: it atomically removes the pending request and appends its continuation
// intent, publishes the outcome, and dispatches the continuation. The tool was already told
// queued and is not called again. A caller without the claim token cannot commit another answer.
func (c *Control) ResolveSecretClaim(prompt SecretPrompt, outcome SecretResolution) bool {
	recorded, err := c.resolveClaim(prompt, outcome)
	return recorded && err == nil
}

// resolveClaim is ResolveSecretClaim with the reason an answer was refused before anything was
// recorded. A refused claim is still held: the caller releases it.
func (c *Control) resolveClaim(prompt SecretPrompt, outcome SecretResolution) (bool, error) {
	request, ok := c.claimedPending(prompt.RequestID, prompt.ClaimToken)
	if !ok {
		return false, nil
	}
	action := actionOfRequest(request)
	if outcome.Action != "" {
		action = outcome.Action
	}
	oneTime := request.OneTime && action == "request"
	if outcome.Cancelled {
		err := c.commitPendingResolution(request.ID, nil)
		if err != nil {
			c.ReleaseSecretRequest(request.ID)
			workerpool.Log("cancel secret request: %v", err)
			return false, nil
		}
		c.publish(protocol.Frame{Type: "secret", ConversationID: request.ConversationID, Secret: cancelledEvent(request, action, oneTime, outcome)})
		c.publish(protocol.Frame{Type: "state"})
		return true, nil
	}
	continuation := c.continuationFor(request, action, oneTime, outcome)
	refused, err := c.commitAnswer(request.ID, continuation, outcome.admit)
	if refused != nil {
		return false, refused
	}
	if err != nil {
		c.ReleaseSecretRequest(request.ID)
		workerpool.Log("resolve secret request: %v", err)
		return false, nil
	}
	restartKind := c.restartKindFor(outcome.RestartKind, outcome.RestartRequired)
	c.publish(protocol.Frame{Type: "secret", ConversationID: request.ConversationID, Secret: resolvedEvent(request, action, oneTime, outcome, continuation, restartKind)})
	c.publish(protocol.Frame{Type: "state"})
	// Both kinds: the tool has ended its run, so no later run end would apply an owed restart.
	if continuation != nil {
		c.dispatchPendingContinuations(context.Background())
	}
	return true, nil
}

func cancelledEvent(request pendingRequest, action string, oneTime bool, outcome SecretResolution) *protocol.SecretEvent {
	scope := request.Scope
	if outcome.Scope != "" {
		scope = outcome.Scope
	}
	return &protocol.SecretEvent{
		Kind:           "cancelled",
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		ToolCallID:     request.ToolCallID,
		Action:         action,
		Name:           request.Name,
		Hosts:          append([]string(nil), request.Hosts...),
		Scope:          scope,
		RevealsGlobal:  request.RevealsGlobal || outcome.RevealsGlobal,
		Queued:         true,
		OneTime:        oneTime,
		Substitution:   copyWireSubstitution(request.Substitution),
		Placeholder:    request.Placeholder,
		Format:         request.Format,
		Existing:       request.Existing,
		Reason:         outcome.Reason,
	}
}

func (c *Control) restartKindFor(kind string, required bool) string {
	if !required {
		return ""
	}
	switch kind {
	case "worker", "sandbox", "worker-sandbox":
		return kind
	}
	kind = c.SecretsRestartKind()
	if kind == "" {
		kind = c.defaultRestartKind()
	}
	return kind
}

func (c *Control) continuationFor(request pendingRequest, action string, oneTime bool, outcome SecretResolution) *pendingContinuation {
	if oneTime {
		return oneTimeContinuation(request, outcome)
	}
	if action == "remove" {
		return removeContinuation(request, outcome)
	}
	return setContinuation(request, outcome, c.SecretDelivery() == sandbox.DeliverySubstitute)
}

func newContinuation(request pendingRequest, action, kind string) *pendingContinuation {
	return &pendingContinuation{
		ID:               request.ID,
		ConversationID:   request.ConversationID,
		Action:           action,
		ContinuationKind: kind,
		Name:             request.Name,
		Scope:            request.Scope,
		CreatedAt:        pendingTimestamp(),
	}
}

func continuationKindFor(restart bool) string {
	if restart {
		return "restart"
	}
	return "queue"
}

func oneTimeContinuation(request pendingRequest, outcome SecretResolution) *pendingContinuation {
	continuation := newContinuation(request, "request", "queue")
	continuation.OneTime = true
	continuation.Placeholder = request.Placeholder
	continuation.Format = request.Format
	continuation.Hosts = append([]string(nil), request.Hosts...)
	continuation.Substitution = copyWireSubstitution(request.Substitution)
	applyOneTimeMeta(continuation, outcome)
	continuation.active = outcome.Active
	return continuation
}

func applyOneTimeMeta(continuation *pendingContinuation, outcome SecretResolution) {
	if outcome.Placeholder != "" {
		continuation.Placeholder = outcome.Placeholder
	}
	if outcome.Format != "" {
		continuation.Format = outcome.Format
	}
	if len(outcome.Hosts) > 0 {
		continuation.Hosts = append([]string(nil), outcome.Hosts...)
	}
	if outcome.Substitution != nil {
		continuation.Substitution = copyWireSubstitution(outcome.Substitution)
	}
	if outcome.Meta == nil {
		return
	}
	if outcome.Meta.Placeholder != "" {
		continuation.Placeholder = outcome.Meta.Placeholder
	}
	if outcome.Meta.Format != "" {
		continuation.Format = outcome.Meta.Format
	}
	if len(outcome.Meta.Hosts) > 0 {
		continuation.Hosts = append([]string(nil), outcome.Meta.Hosts...)
	}
	continuation.Substitution = &protocol.Substitution{
		Headers: outcome.Meta.Substitution.Headers,
		Query:   outcome.Meta.Substitution.Query,
		Body:    outcome.Meta.Substitution.Body,
	}
}

func removeContinuation(request pendingRequest, outcome SecretResolution) *pendingContinuation {
	continuation := newContinuation(request, "remove", continuationKindFor(outcome.RestartRequired))
	if outcome.Scope != "" {
		continuation.Scope = outcome.Scope
	}
	// What shows through now, which may differ from when the card was made.
	continuation.RevealsGlobal = outcome.RevealsGlobal
	return continuation
}

func setContinuation(request pendingRequest, outcome SecretResolution, substitute bool) *pendingContinuation {
	continuation := newContinuation(request, "request", continuationKindFor(outcome.RestartRequired))
	continuation.Placeholder = request.Placeholder
	continuation.Format = request.Format
	continuation.Hosts = append([]string(nil), request.Hosts...)
	continuation.Substitution = copyWireSubstitution(request.Substitution)
	if outcome.Scope != "" {
		continuation.Scope = outcome.Scope
	}
	if outcome.Substitution != nil {
		continuation.Substitution = copyWireSubstitution(outcome.Substitution)
	}
	if outcome.Placeholder != "" {
		continuation.Placeholder = outcome.Placeholder
	}
	if outcome.Format != "" {
		continuation.Format = outcome.Format
	}
	if len(outcome.Hosts) > 0 {
		continuation.Hosts = append([]string(nil), outcome.Hosts...)
	}
	if outcome.Meta != nil {
		applyMetaToContinuation(continuation, outcome.Meta, outcome.Scope, substitute)
	}
	return continuation
}

func applyMetaToContinuation(continuation *pendingContinuation, meta *vault.Meta, explicitScope string, substitute bool) {
	if explicitScope == "" {
		continuation.Scope = string(meta.Scope)
	}
	continuation.Hosts = append([]string(nil), meta.Hosts...)
	if !substitute {
		continuation.Substitution = nil
		continuation.Placeholder = ""
		continuation.Format = ""
		return
	}
	continuation.Substitution = &protocol.Substitution{
		Headers: meta.Substitution.Headers,
		Query:   meta.Substitution.Query,
		Body:    meta.Substitution.Body,
	}
	continuation.Placeholder = meta.Placeholder
	continuation.Format = meta.Format
}

func resolvedEvent(request pendingRequest, action string, oneTime bool, outcome SecretResolution, continuation *pendingContinuation, restartKind string) *protocol.SecretEvent {
	event := &protocol.SecretEvent{
		Kind:           "resolved",
		RequestID:      request.ID,
		ConversationID: request.ConversationID,
		ToolCallID:     request.ToolCallID,
		Action:         action,
		Name:           request.Name,
		Description:    request.Description,
		Hosts:          append([]string(nil), request.Hosts...),
		Existing:       request.Existing,
		Reason:         outcome.Reason,
	}
	if oneTime {
		event.OneTime = true
		event.Active = outcome.Active
		event.Hosts = append([]string(nil), continuation.Hosts...)
		event.Substitution = copyWireSubstitution(continuation.Substitution)
		event.Placeholder = continuation.Placeholder
		event.Format = continuation.Format
		return event
	}
	event.Scope = continuation.Scope
	event.RevealsGlobal = continuation.RevealsGlobal
	event.RestartRequired = outcome.RestartRequired
	event.RestartKind = restartKind
	if action == "remove" {
		event.Removed = true
	} else {
		event.Substitution = copyWireSubstitution(continuation.Substitution)
		event.Placeholder = continuation.Placeholder
		event.Format = continuation.Format
		if len(continuation.Hosts) > 0 {
			event.Hosts = append([]string(nil), continuation.Hosts...)
		}
	}
	return event
}

// commitAnswer records an answer. A one-time grant is admitted first, and under the lock
// continuations are sent under, so none can be sent between the value and its record.
func (c *Control) commitAnswer(
	requestID string,
	continuation *pendingContinuation,
	admit func() (func(), error),
) (refused, failed error) {
	if admit == nil {
		return nil, c.commitPendingResolution(requestID, continuation)
	}
	c.lifecycle.Lock()
	defer c.lifecycle.Unlock()
	undo, err := admit()
	if err != nil {
		return err, nil
	}
	if err := c.commitPendingResolution(requestID, continuation); err != nil {
		undo()
		return nil, err
	}
	return nil, nil
}

// cancelSecrets cancels pending requests for one conversation when its run is stopped,
// including any continuation the conversation had waiting.
func (c *Control) cancelSecrets(conversationID string) {
	c.cancelPendingForConversation(conversationID, "the run was stopped before the secret was set")
}

func (c *Control) sendSecretAnswer(worker workerConn, command protocol.Command) {
	if worker == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = worker.CallInto(ctx, command, nil)
}

func (c *Control) answerSecretQueued(worker workerConn, requestID, action string, oneTime bool) {
	go c.sendSecretAnswer(worker, protocol.Command{
		Type:            "secret_answer",
		SecretRequestID: requestID,
		SecretAction:    action,
		Queued:          true,
		OneTime:         oneTime,
	})
}

func (c *Control) answerSecretCancelled(worker workerConn, requestID, action string, oneTime bool, reason string) {
	go c.sendSecretAnswer(worker, protocol.Command{
		Type:            "secret_answer",
		SecretRequestID: requestID,
		SecretAction:    action,
		OneTime:         oneTime,
		Cancelled:       true,
		Reason:          reason,
	})
}

// SecretsRestart reports whether the last applied change waits for the next sandbox start.
func (c *Control) SecretsRestart() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.sandbox.SecretsRestart
}

// SecretsRestartKind reports which kind of restart is owed: "worker", "sandbox" or
// "worker-sandbox", empty when no restart is pending.
func (c *Control) SecretsRestartKind() string {
	if !c.SecretsRestart() {
		return ""
	}
	kind := secretRuntimeOf(c).restartKindValue()
	if restartRank(kind) > 0 {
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
