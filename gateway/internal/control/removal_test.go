package control

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

// removalControl is a pending-queue control whose proxy serves these workspace secrets.
func removalControl(t *testing.T, names ...string) (*Control, *fakeWorker, *vault.Store) {
	t.Helper()
	control, worker, _ := newPendingTestControl(t)
	store, err := vault.Open(filepath.Join(t.TempDir(), "secrets.json"))
	if err != nil {
		t.Fatal(err)
	}
	control.opts.Vault = store
	for _, name := range names {
		hosts := []string{"api.example.com"}
		if _, err := store.Upsert(vault.Upsert{
			Name: name, Scope: vault.Workspace, Workspace: control.opts.Workspace.Path,
			Description: "d", Value: name + "-value", Hosts: &hosts,
		}); err != nil {
			t.Fatal(err)
		}
	}
	manager, err := sandbox.Open(context.Background(), sandbox.Options{DataDir: t.TempDir(), Driver: &stuckProxyDriver{}})
	if err != nil {
		t.Fatal(err)
	}
	control.opts.Sandbox = manager
	t.Cleanup(control.stopSecretsProxy)
	delivered := control.resolveSecrets(sandbox.DeliverySubstitute).delivered
	if _, err := control.startSecretsProxy(sandbox.DeliverySubstitute, delivered); err != nil {
		t.Fatal(err)
	}
	control.setActiveSubstitutes(delivered)
	return control, worker, store
}

func TestARemovalSaysWhatItWillRestart(t *testing.T) {
	two, _, _ := removalControl(t, "ONE", "TWO")
	if effect := two.RemovalEffect(vault.Workspace, "ONE"); effect.RestartKind != "worker" || !effect.RestartRequired {
		t.Errorf("one of two secrets = %+v", effect)
	}
	last, worker, _ := removalControl(t, "ONE")
	if effect := last.RemovalEffect(vault.Workspace, "ONE"); effect.RestartKind != "worker-sandbox" {
		t.Errorf("the last secret = %+v", effect)
	}
	last.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", ToolCallID: "call-1", Action: "remove", Name: "ONE",
	})
	if answer := waitForSecretAnswer(t, worker, "s1"); !answer.Queued || answer.SecretAction != "remove" {
		t.Fatalf("answer = %+v", answer)
	}
	pending := last.StateFor(Caller{}, "7").Pending
	if len(pending) != 1 || pending[0].RestartKind != "worker-sandbox" || pending[0].Scope != "workspace" {
		t.Fatalf("pending = %+v", pending)
	}
}

// Asking to remove never deletes, and a cancelled card stays as Kept.
func TestACancelledRemovalStaysAsKept(t *testing.T) {
	control, worker, store := removalControl(t, "ONE")
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", ToolCallID: "call-1", Action: "remove", Name: "ONE",
	})
	waitForSecretAnswer(t, worker, "s1")
	control.cancelSecrets("7")

	answered := control.answeredSnapshot()
	if len(answered) != 1 || answered[0].Outcome != "kept" {
		t.Fatalf("answered = %+v", answered)
	}
	if entries, err := store.Resolve(control.opts.Workspace.Path); err != nil || len(entries) != 1 {
		t.Fatalf("entries = %+v %v", entries, err)
	}
}

// An edit another process made to the vault reaches the running proxy: a removed last secret
// stops it.
func TestAVaultEditFromOutsideReachesTheRunningWorkspace(t *testing.T) {
	control, _, store := removalControl(t, "ONE", "TWO")
	control.noteVaultSeen()
	control.reconcileVault(context.Background())
	if control.SecretsRestart() {
		t.Fatal("an unchanged vault owes a restart")
	}
	if err := store.Delete(vault.Workspace, control.opts.Workspace.Path, "TWO"); err != nil {
		t.Fatal(err)
	}
	// A run in flight, so the restart is recorded rather than performed on the fake worker.
	control.conversations = []protocol.ConversationInfo{{ID: "7", Running: true}}

	control.reconcileVault(context.Background())

	if !control.SecretsRestart() || control.SecretsRestartKind() != "worker" {
		t.Errorf("restart = %t %q", control.SecretsRestart(), control.SecretsRestartKind())
	}
}

func TestForgettingAWorkspaceDeletesItsSecretsAndNoOthers(t *testing.T) {
	store, err := vault.Open(filepath.Join(t.TempDir(), "secrets.json"))
	if err != nil {
		t.Fatal(err)
	}
	folder := t.TempDir()
	for _, in := range []vault.Upsert{
		{Name: "SHARED", Scope: vault.Global, Description: "d", Value: "g"},
		{Name: "OWN", Scope: vault.Workspace, Workspace: folder, Description: "d", Value: "w"},
	} {
		if _, err := store.Upsert(in); err != nil {
			t.Fatal(err)
		}
	}
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir(), WorkspacesDir: t.TempDir(), Vault: store})
	t.Cleanup(workspaces.Close)
	if err := workspaces.Add(Workspace{Name: "team", Path: folder, Kind: KindRoom}); err != nil {
		t.Fatal(err)
	}

	if err := workspaces.Remove(context.Background(), "team"); err != nil {
		t.Fatal(err)
	}

	left, err := store.List()
	if err != nil || len(left) != 1 || left[0].Name != "SHARED" {
		t.Fatalf("left = %+v %v", left, err)
	}
}

// A change made while the worker is down is not marked as applied, so it is applied later.
func TestAVaultEditWhileTheWorkerIsDownIsNotForgotten(t *testing.T) {
	control, _, store := removalControl(t, "ONE", "TWO")
	control.noteVaultSeen()
	control.conversations = []protocol.ConversationInfo{{ID: "7", Running: true}}
	if err := store.Delete(vault.Workspace, control.opts.Workspace.Path, "TWO"); err != nil {
		t.Fatal(err)
	}
	control.workerUp = false
	if err := control.ApplySecrets(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	control.workerUp = true

	control.reconcileVault(context.Background())

	if !control.SecretsRestart() {
		t.Error("the removal never reached the workspace")
	}
}

// The card asks what is true now, not what was true when the agent asked.
func TestAPendingRemovalSaysWhetherTheGlobalValueStillShowsThrough(t *testing.T) {
	control, worker, store := removalControl(t, "ONE")
	control.handleSecretRequest(protocol.Frame{
		Type: "secret_request", ID: "s1", ConversationID: "7", Action: "remove", Name: "ONE",
	})
	waitForSecretAnswer(t, worker, "s1")
	if _, err := store.Upsert(vault.Upsert{Name: "ONE", Scope: vault.Global, Description: "d", Value: "g"}); err != nil {
		t.Fatal(err)
	}
	if pending := control.pendingSnapshot(); len(pending) != 1 || !pending[0].RevealsGlobal {
		t.Errorf("pending = %+v", pending)
	}
}
