package control

import (
	"context"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// stoppingDriver is an engine whose first stop takes until release.
type stoppingDriver struct {
	*sandbox.Host
	stopping chan struct{}
	release  chan struct{}
	first    atomic.Bool

	mu      sync.Mutex
	stopped []string
}

func (d *stoppingDriver) List(context.Context) ([]sandbox.Instance, error) { return nil, nil }

func (d *stoppingDriver) Stop(_ context.Context, name string) error {
	// Not a sync.Once: that would hold every later stop behind the first.
	if d.first.CompareAndSwap(false, true) {
		close(d.stopping)
		<-d.release
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.stopped = append(d.stopped, name)
	return nil
}

// sandboxes is how many different sandboxes have finished stopping.
func (d *stoppingDriver) sandboxes() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	names := slices.Clone(d.stopped)
	slices.Sort(names)
	return len(slices.Compact(names))
}

// evictingWorkspaces is an install with two idle workspaces and a sweep stuck in the first stop.
func evictingWorkspaces(t *testing.T) (*Workspaces, *stoppingDriver, <-chan struct{}) {
	t.Helper()
	driver := &stoppingDriver{stopping: make(chan struct{}), release: make(chan struct{})}
	manager, err := sandbox.Open(t.Context(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir(), Sandbox: manager})
	for _, name := range []string{"one", "two"} {
		workspace := Workspace{Name: name, Path: t.TempDir()}
		workspaces.registry[name] = workspace
		workspaces.controls[name] = New(Options{Workspace: workspace, Registry: workspaces.List, Sandbox: manager})
	}
	swept := make(chan struct{})
	go func() {
		defer close(swept)
		workspaces.evict()
	}()
	await(t, driver.stopping, "the eviction to stop a sandbox")
	return workspaces, driver, swept
}

// An evicted workspace has left the started set, so a shutdown that looked only there returned
// with its sandbox still running (#220).
func TestClosingWaitsForAnIdleEviction(t *testing.T) {
	workspaces, driver, swept := evictingWorkspaces(t)
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		workspaces.Close()
	}()

	select {
	case <-closed:
		t.Error("Close returned with an eviction in progress")
	case <-time.After(100 * time.Millisecond):
	}
	close(driver.release)
	await(t, closed, "Close")

	if got := driver.sandboxes(); got != 2 {
		t.Errorf("Close returned with %d of 2 sandboxes stopped", got)
	}
	await(t, swept, "the sweep to end")
}

func TestClosingStopsTheSandboxesOfAnEvictionThatHangs(t *testing.T) {
	workspaces, driver, swept := evictingWorkspaces(t)
	workspaces.openingsWait = 50 * time.Millisecond

	workspaces.Close()

	if got := driver.sandboxes(); got != 2 {
		t.Errorf("Close gave up with %d of 2 sandboxes stopped", got)
	}
	close(driver.release)
	await(t, swept, "the sweep to end")
}

func TestAClosedInstallEvictsNothing(t *testing.T) {
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir()})
	workspace := Workspace{Name: "idle", Path: t.TempDir()}
	workspaces.controls["idle"] = New(Options{Workspace: workspace, Registry: workspaces.List})
	// As Close leaves it while it waits: closing, with the controls not yet taken.
	workspaces.closed = true

	if stopped := workspaces.evictCandidates(); len(stopped) != 0 {
		t.Errorf("a closing install evicted %d workspace(s)", len(stopped))
	}
}
