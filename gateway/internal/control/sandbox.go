// the sandbox engine this workspace runs on, and the steps that bring one up
//
// Part of the control package. The file is named after the job, not the layer: this is the
// one thing it does, and everything it needs from its siblings is a call, not a comment.
package control

import (
	"context"
	"path/filepath"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

// SandboxState says what the agent's tools can reach here. When Tools is false the tools
// refuse rather than running on the host, and Problem says why, because a silent fallback
// would be worse than a refusal. Isolated says whether the engine separates a command from
// the host: false is the host engine, and the interface has to be able to say so.
type SandboxState struct {
	Engine   string `json:"engine,omitempty"`
	Version  string `json:"version,omitempty"`
	Status   string `json:"status,omitempty"`
	Tools    bool   `json:"tools"`
	Isolated bool   `json:"isolated"`
	Problem  string `json:"problem,omitempty"`
	// Nested says the next sandbox will nest: nesting was not disabled and the machine can
	// grant it — like an image change, nesting applies when a sandbox is created.
	// NestedReason says why not when a workspace that allows nesting cannot get it, so it
	// is visible rather than a surprise. A workspace that disables nesting carries neither.
	Nested       bool   `json:"nested,omitempty"`
	NestedReason string `json:"nestedReason,omitempty"`
	// Secrets is the workspace's effective set as the engine delivers it. Blocked entries
	// stay in the list with the reason, so the interface never hides a secret someone set.
	// SecretsRestart is true when the engine could not put the change into the running
	// sandbox; the next start will. SecretsProblem is why the vault could not be read.
	Secrets        []SandboxSecret `json:"secrets,omitempty"`
	SecretsRestart bool            `json:"secretsRestart,omitempty"`
	SecretsProblem string          `json:"secretsProblem,omitempty"`
}

// sandbox is the manager for this workspace's engine: the workspace's own choice when its
// record names one, the install's default when it does not. An engine this build does not
// implement is a problem the state reports, never a fallback to another engine — a workspace
// that asked for a sandbox must not quietly be handed a different one.
func (c *Control) sandboxManager() *sandbox.Manager {
	c.engineMu.Lock()
	defer c.engineMu.Unlock()
	if c.engineDone {
		return c.engineManager
	}
	c.engineDone = true
	// Read the record under the record's own lock: SetWorkspace may be rewriting it.
	c.mu.RLock()
	engine := c.opts.Workspace.Engine
	c.mu.RUnlock()
	if c.opts.Sandboxes != nil && strings.TrimSpace(engine) != "" {
		manager, err := c.opts.Sandboxes.For(engine)
		if err != nil {
			c.engineProblem = err
			return nil
		}
		c.engineManager = manager
		return manager
	}
	c.engineManager = c.opts.Sandbox
	return c.engineManager
}

// engineList is what a new workspace may run on. Nil when this install has no tier: an empty
// list and "no sandbox at all" are different states, and the interface shows them differently.
func (c *Control) engineList() []EngineInfo {
	if c.opts.Engines == nil {
		return nil
	}
	return c.opts.Engines()
}

// sandboxDriver is the engine behind this workspace, or nil.
func (c *Control) sandboxDriver() sandbox.Driver {
	if manager := c.sandboxManager(); manager != nil {
		return manager.Driver()
	}
	return nil
}

// sandboxProblem is why this workspace has no manager, when it named an engine this build
// does not implement. Nil is the ordinary answer.
func (c *Control) sandboxProblem() error {
	c.engineMu.Lock()
	defer c.engineMu.Unlock()
	return c.engineProblem
}

// sandboxEnv is what the worker needs to reach the engine's sandboxes, or nothing when there
// is no sandbox tier at all.
func sandboxEnv(manager *sandbox.Manager) []string {
	if manager == nil || manager.Driver() == nil {
		return nil
	}
	return manager.Driver().Env()
}

// stage reports what this workspace's start is doing, to whoever is watching. Nil-safe: a
// Control built by a command or a test has nobody to tell.
func (c *Control) stage(step string) {
	if c.opts.OnStage != nil {
		c.opts.OnStage(step)
	}
}

// provisionSandbox makes sure this workspace has a sandbox and reports what the tools may
// reach. It never fails the worker: a machine without a hypervisor is a supported state, and
// the tools refuse rather than running unconfined.
func (c *Control) provisionSandbox(ctx context.Context) SandboxState {
	manager := c.sandboxManager()
	if manager == nil {
		return c.sandboxRefusal()
	}
	report := manager.Report()
	state := SandboxState{Engine: report.Engine, Version: report.Version, Isolated: report.Isolated}
	// The manager's remembered problem is not a verdict until Produce has asked the machine
	// again. It may be a probe that met a busy cgroup or a user manager that was restarting;
	// the retry inside Produce is what turns that from a dead workspace into one more attempt.
	delivery := manager.SecretDelivery()
	resolved := c.resolveSecrets(delivery)
	policy := c.provisionPolicy(manager, delivery, &resolved)
	if _, err := manager.Produce(ctx, policy, filepath.Dir(c.opts.StoragePath)); err != nil {
		state.Problem = err.Error()
		workerpool.Log("sandbox for %s: %v", c.opts.Workspace.Name, err)
		return state
	}
	c.recordProvisionedSecrets(ctx, manager, policy, delivery, resolved, &state)
	// Whether the sandbox that is running nests is what it was created with; this says what
	// the next one gets, and why it cannot when it cannot. A workspace that disables nesting
	// carries neither: its own setting, visible beside this state, is the reason.
	if !policy.DisableVMNesting && (state.Engine != "bwrap" || policy.Devices) {
		state.Nested, state.NestedReason = nestingFor(ctx, manager)
	}
	if status, err := manager.Status(ctx, c.opts.Workspace.Path); err == nil {
		state.Status = status
	}
	state.Tools = true
	return state
}

func (c *Control) provisionPolicy(manager *sandbox.Manager, delivery sandbox.Delivery, resolved *sandboxSecrets) sandbox.Policy {
	policy := c.opts.Workspace.SandboxPolicy(c.opts.DataDir, c.opts.UserHome)
	policy.OnStage = c.stage
	policy.Secrets = resolved.delivered
	// The proxy starts before the sandbox: pasta's forward is part of the sandbox's argv, so a
	// proxy that arrived afterwards would need a new sandbox to be reachable at all.
	c.applyProxyToPolicy(&policy, manager, delivery, resolved)
	return policy
}

func (c *Control) recordProvisionedSecrets(ctx context.Context, manager *sandbox.Manager, policy sandbox.Policy, delivery sandbox.Delivery, resolved sandboxSecrets, state *SandboxState) {
	state.Secrets = resolved.state
	state.SecretsProblem = resolved.problem
	if delivery == sandbox.DeliverySubstitute && resolved.problem == "" {
		c.reconcileStoredSecrets(ctx, manager, policy, resolved, state)
	}
	if resolved.problem == "" && state.SecretsProblem == "" && !state.SecretsRestart {
		c.setAppliedSecrets(resolved.delivered)
		if delivery == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
			c.setActiveSubstitutes(resolved.delivered)
		}
	}
}

// sandboxWakeTimeout is how long a tool call waits for control to bring a stopped sandbox
// back. It covers a start, not an install: a worker only exists after the first provision.
const sandboxWakeTimeout = 2 * time.Minute

// beginStart admits one sandbox start, which Close cancels and waits for. The returned
// function ends it. A closing control admits none.
func (c *Control) beginStart(ctx context.Context) (context.Context, func(), error) {
	c.startsMu.Lock()
	defer c.startsMu.Unlock()
	if c.closing.Err() != nil {
		return nil, nil, errClosed
	}
	c.starts.Add(1)
	ctx, cancel := context.WithCancel(ctx)
	unhook := context.AfterFunc(c.closing, cancel)
	return ctx, func() {
		unhook()
		cancel()
		c.starts.Done()
	}, nil
}

// endStarts refuses new sandbox starts and waits for those in progress, for no longer than
// startsWait.
func (c *Control) endStarts() {
	c.startsMu.Lock()
	c.beginClosing()
	c.startsMu.Unlock()
	done := make(chan struct{})
	go func() {
		c.starts.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(c.startsWait):
		workerpool.Log("a sandbox was still starting for %s after %s: stopping it", c.opts.Workspace.Name, c.startsWait)
	}
}

// answerSandboxWake starts a sandbox the engine stopped for being idle, then tells the
// worker to attach. The worker cannot start it itself: a substitute secret's stored config
// names a host variable whose value lives in this process's vault, and a start from the
// worker would resolve it from an environment that never had it (issue #13).
func (c *Control) answerSandboxWake(frame protocol.Frame) {
	ctx, cancel := context.WithTimeout(context.Background(), sandboxWakeTimeout)
	defer cancel()
	state := c.provisionForWake(ctx)

	c.mu.Lock()
	c.sandbox = state
	c.mu.Unlock()
	c.publish(protocol.Frame{Type: "state"})

	worker, err := c.currentWorker()
	if err != nil {
		workerpool.Log("answer sandbox wake: %v", err)
		return
	}
	if _, err := worker.Call(ctx, protocol.Command{
		Type:    "sandbox_wake",
		ReplyTo: frame.ID,
		Error:   state.Problem,
	}); err != nil {
		workerpool.Log("answer sandbox wake: %v", err)
	}
}

// provisionForWake waits out a secret restart, except a worker restart: that one holds
// lifecycle until its new worker has answered, and the worker may be waiting for this wake.
func (c *Control) provisionForWake(ctx context.Context) SandboxState {
	if !c.secretRestart.Load() {
		c.lifecycle.Lock()
		defer c.lifecycle.Unlock()
	}
	c.wakeMu.Lock()
	defer c.wakeMu.Unlock()
	// After the locks: a wake still waiting for one has started nothing for Close to wait for.
	ctx, done, err := c.beginStart(ctx)
	if err != nil {
		return SandboxState{Problem: err.Error()}
	}
	defer done()
	return c.provisionSandbox(ctx)
}

// sandboxRefusal is why there is no sandbox, when there is not one: an engine this build has
// and cannot use is a different answer from a machine that has none to give, and both are a
// different answer from a run that was told to go without.
func (c *Control) sandboxRefusal() SandboxState {
	if problem := c.sandboxProblem(); problem != nil {
		return SandboxState{Problem: problem.Error()}
	}
	if c.opts.SandboxProblem != nil {
		return SandboxState{Problem: c.opts.SandboxProblem.Error() + "; commands and file tools refuse"}
	}
	return SandboxState{Problem: "no sandbox is configured: tool execution is disabled"}
}

// applyProxyToPolicy starts this workspace's proxy and puts it in the policy the engine is about to
// read. A proxy that cannot start is a workspace whose secrets cannot be used: saying so beats a
// placeholder that nothing substitutes.
func (c *Control) applyProxyToPolicy(policy *sandbox.Policy, manager *sandbox.Manager, delivery sandbox.Delivery, resolved *sandboxSecrets) {
	if resolved.problem != "" || !manager.SecretProxyInControl() {
		return
	}
	if !policy.Egress {
		// The proxy is reached through pasta, and a workspace with no network has no pasta. A
		// placeholder with nothing behind it is a command that fails with "connection refused"
		// for a reason nothing in the transcript explains, so the secrets are not delivered and
		// the state says why.
		resolved.problem = "not delivered: a workspace with its network off has no proxy to reach"
		policy.Secrets = nil
		return
	}
	proxy, err := c.startSecretsProxy(delivery, resolved.delivered)
	if err != nil {
		resolved.problem = err.Error()
		policy.Secrets = nil
		return
	}
	if proxy != nil {
		policy.SecretProxy = c.secretProxyPolicy(proxy)
	}
}

// reconcileStoredSecrets brings a sandbox that was here before a secret changed up to date. No
// worker is attached yet, so this is the safe moment to restart it: the first turn should not
// begin with an environment that predates the vault.
func (c *Control) reconcileStoredSecrets(
	ctx context.Context,
	manager *sandbox.Manager,
	policy sandbox.Policy,
	resolved sandboxSecrets,
	state *SandboxState,
) {
	change, err := manager.SecretsChanged(ctx, policy.Workspace, resolved.delivered)
	if err != nil {
		state.SecretsProblem = err.Error()
		return
	}
	if !change.RestartRequired {
		c.setAppliedSecrets(resolved.delivered)
		if manager.SecretDelivery() == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
			c.setActiveSubstitutes(resolved.delivered)
		}
		return
	}
	if err := manager.Stop(ctx, policy.Workspace); err != nil {
		state.SecretsRestart = true
		return
	}
	if _, err := manager.Produce(ctx, policy, filepath.Dir(c.opts.StoragePath)); err != nil {
		state.SecretsRestart = true
		workerpool.Log("apply stored secrets to %s: %v", c.opts.Workspace.Name, err)
		return
	}
	c.setAppliedSecrets(resolved.delivered)
	if manager.SecretDelivery() == sandbox.DeliverySubstitute && !manager.SecretProxyInControl() {
		c.setActiveSubstitutes(resolved.delivered)
	}
	if status, err := manager.Status(ctx, policy.Workspace); err == nil {
		state.Status = status
	}
}

// nestingFor is what the next sandbox gets, and the reason when the machine cannot do it.
func nestingFor(ctx context.Context, manager *sandbox.Manager) (nested bool, reason string) {
	support := manager.Nesting(ctx)
	if support.Available {
		return true, ""
	}
	return false, support.Reason
}
