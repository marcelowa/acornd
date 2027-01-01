// removing secrets: what a removal will restart, and vault changes made behind the gateway
//
// Part of the control package. A removal is only ever applied by a confirmed answer; this file
// says beforehand what it will restart, and picks up edits another process made to the vault.
package control

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"slices"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

const (
	restartWorkerKind        = "worker"
	restartSandboxKind       = "sandbox"
	restartWorkerSandboxKind = "worker-sandbox"
)

// SecretEffect is what a change to the stored secrets restarts.
type SecretEffect struct {
	RestartRequired bool   `json:"restartRequired,omitempty"`
	RestartKind     string `json:"restartKind,omitempty"`
}

func restartOf(kind string) SecretEffect {
	return SecretEffect{RestartRequired: kind != "", RestartKind: kind}
}

// restartRank orders the kinds by how much they restart.
func restartRank(kind string) int {
	return slices.Index([]string{"", restartWorkerKind, restartSandboxKind, restartWorkerSandboxKind}, kind)
}

// RemovalEffect is what deleting one stored entry restarts in this workspace. It reads only: a
// workspace with no running worker restarts nothing, because its next start reads the vault.
func (c *Control) RemovalEffect(scope vault.Scope, name string) SecretEffect {
	if c.opts.Vault == nil || !c.WorkerUp() {
		return SecretEffect{}
	}
	manager := c.sandboxManager()
	if manager == nil || manager.Problem() != nil {
		return SecretEffect{}
	}
	desired, err := c.opts.Vault.ResolveWithout(c.opts.Workspace.Path, scope, name)
	if err != nil {
		return SecretEffect{}
	}
	projected := resolveEntries(desired, manager.SecretDelivery())
	if projected.problem != "" {
		return SecretEffect{}
	}
	return restartOf(c.restartKindToDeliver(manager, projected.delivered))
}

// restartKindToDeliver is the restart this engine owes to move from the stored set to another.
func (c *Control) restartKindToDeliver(manager *sandbox.Manager, desired []sandbox.Secret) string {
	delivery := manager.SecretDelivery()
	current := resolveEntries(c.currentVaultEntries(), delivery).delivered
	switch {
	case delivery != sandbox.DeliverySubstitute:
		if manager.SecretEnvInWorker() && envSecretsFingerprint(current) != envSecretsFingerprint(desired) {
			return restartWorkerKind
		}
	case manager.SecretProxyInControl():
		return c.proxyRestartFor(desired)
	case deliveryFingerprint(current) != deliveryFingerprint(desired):
		return restartSandboxKind
	}
	return ""
}

// proxyRestartFor is the restart a proxy engine owes for this delivered set. Starting or
// stopping the listener changes the sandbox's arguments; a changed name or placeholder only
// changes what the worker learned at start.
func (c *Control) proxyRestartFor(delivered []sandbox.Secret) string {
	c.mu.RLock()
	running := c.proxy != nil
	c.mu.RUnlock()
	wanted := len(delivered) > 0 || c.hasOneTimeGrants()
	if running != wanted {
		return restartWorkerSandboxKind
	}
	active := c.baselinePlaceholders()
	if wanted && deliveryFingerprint(delivered) != activePlaceholdersFingerprint(active) {
		return restartWorkerKind
	}
	return ""
}

// GlobalSecretExists reports whether a global entry has this name.
func (c *Control) GlobalSecretExists(name string) bool {
	scope, _, found := c.removeBacking(name)
	return found && scope == string(vault.Global)
}

// RemovalEffect is the largest restart that deleting one entry causes in the running
// workspaces it reaches.
func (w *Workspaces) RemovalEffect(scope vault.Scope, workspacePath, name string) SecretEffect {
	var effect SecretEffect
	for _, control := range w.running() {
		if scope == vault.Workspace && control.opts.Workspace.Path != workspacePath {
			continue
		}
		if next := control.RemovalEffect(scope, name); restartRank(next.RestartKind) > restartRank(effect.RestartKind) {
			effect = next
		}
	}
	return effect
}

// vaultFingerprint is a digest of what the vault gives this workspace, or "" when it cannot be
// read. It is kept in memory only.
func (c *Control) vaultFingerprint() string {
	if c.opts.Vault == nil {
		return ""
	}
	entries, err := c.opts.Vault.Resolve(c.opts.Workspace.Path)
	if err != nil {
		return ""
	}
	encoded, err := json.Marshal(entries)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return string(sum[:])
}

// noteVaultSeen records the vault state about to be applied. It is taken before the entries
// are read for delivery, so a write in between is applied again rather than missed.
func (c *Control) noteVaultSeen() {
	fingerprint := c.vaultFingerprint()
	c.mu.Lock()
	c.vaultSeen = fingerprint
	c.mu.Unlock()
}

// reconcileVault applies an edit another process made to the vault, such as `acornd secrets`.
func (c *Control) reconcileVault(ctx context.Context) {
	fingerprint := c.vaultFingerprint()
	c.mu.RLock()
	unchanged := fingerprint == "" || fingerprint == c.vaultSeen
	c.mu.RUnlock()
	if unchanged || !c.WorkerUp() {
		return
	}
	if err := c.ApplySecrets(ctx, false); err != nil {
		workerpool.Log("secrets for %s: %v", c.opts.Workspace.Name, err)
	}
}

const vaultSweep = 5 * time.Second

func (w *Workspaces) reconcileVaultEdits(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for _, control := range w.running() {
				control.reconcileVault(ctx)
			}
		}
	}
}

// forgetVaultEntries deletes a forgotten workspace's own secrets, unless another workspace
// uses the same folder.
func (w *Workspaces) forgetVaultEntries(removed Workspace) {
	if w.opts.Vault == nil {
		return
	}
	for _, other := range w.List() {
		if other.Name != removed.Name && other.Path == removed.Path {
			return
		}
	}
	if _, err := w.opts.Vault.DeleteWorkspace(removed.Path); err != nil {
		workerpool.Log("removing the secrets of %s: %v", removed.Name, err)
	}
}
