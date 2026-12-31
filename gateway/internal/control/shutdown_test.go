package control

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// bootingDriver is an engine whose sandbox takes until release to start, or until the start is
// cancelled when it listens for that.
type bootingDriver struct {
	*sandbox.Host
	deaf    bool
	booting chan struct{}
	release chan struct{}
	stops   atomic.Int32
}

func (d *bootingDriver) List(context.Context) ([]sandbox.Instance, error) { return nil, nil }

func (d *bootingDriver) Create(ctx context.Context, _ sandbox.Policy, _ string) error {
	d.booting <- struct{}{}
	cancelled := ctx.Done()
	if d.deaf {
		cancelled = nil
	}
	select {
	case <-cancelled:
		return ctx.Err()
	case <-d.release:
		return nil
	}
}

func (d *bootingDriver) Stop(context.Context, string) error {
	d.stops.Add(1)
	return nil
}

func bootingWorkspaces(t *testing.T, deaf bool) (*Workspaces, *bootingDriver) {
	t.Helper()
	driver := &bootingDriver{deaf: deaf, booting: make(chan struct{}, 1), release: make(chan struct{})}
	manager, err := sandbox.Open(t.Context(), sandbox.Options{DataDir: t.TempDir(), Driver: driver})
	if err != nil {
		t.Fatal(err)
	}
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir(), WorkspacesDir: t.TempDir(), Sandbox: manager})
	workspaces.registry["slow"] = Workspace{Name: "slow", Path: t.TempDir()}
	return workspaces, driver
}

func ensureSlow(workspaces *Workspaces) <-chan error {
	opened := make(chan error, 1)
	go func() {
		// The caller keeps waiting: only the shutdown may end this opening.
		_, err := workspaces.Ensure(context.Background(), "slow")
		opened <- err
	}()
	return opened
}

func await[T any](t *testing.T, from <-chan T, what string) T {
	t.Helper()
	select {
	case value := <-from:
		return value
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
		panic("unreachable")
	}
}

// A workspace is listed only once it has opened, so a shutdown that looked only at the list left
// the sandbox of an opening one running (#196).
func TestClosingCancelsAnOpeningAndStopsItsSandbox(t *testing.T) {
	workspaces, driver := bootingWorkspaces(t, false)
	opened := ensureSlow(workspaces)
	await(t, driver.booting, "the sandbox to start booting")

	workspaces.Close()

	if driver.stops.Load() == 0 {
		t.Error("Close returned with the opening's sandbox not stopped")
	}
	if err := await(t, opened, "the opening to end"); !errors.Is(err, errClosed) {
		t.Errorf("the opening ended with %v, want %v", err, errClosed)
	}
}

// The first workspace opens inside Open, before anything can call Close: the run's own
// cancellation has to reach it.
func TestAStopDuringTheFirstOpeningCancelsIt(t *testing.T) {
	workspaces, driver := bootingWorkspaces(t, false)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	workspaces.shutdown, workspaces.cancel = context.WithCancel(ctx)
	opened := ensureSlow(workspaces)
	await(t, driver.booting, "the sandbox to start booting")

	stop()

	if err := await(t, opened, "the opening to end"); !errors.Is(err, errClosed) {
		t.Errorf("the opening ended with %v, want %v", err, errClosed)
	}
	if driver.stops.Load() == 0 {
		t.Error("the cancelled opening left its sandbox")
	}
}

func TestClosingStopsTheSandboxOfAnOpeningThatIgnoresTheCancel(t *testing.T) {
	workspaces, driver := bootingWorkspaces(t, true)
	workspaces.openingsWait = 50 * time.Millisecond
	opened := ensureSlow(workspaces)
	await(t, driver.booting, "the sandbox to start booting")

	workspaces.Close()

	if driver.stops.Load() == 0 {
		t.Error("Close gave up on the opening without stopping its sandbox")
	}
	close(driver.release)
	await(t, opened, "the opening to end")
}
