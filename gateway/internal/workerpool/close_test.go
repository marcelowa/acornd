package workerpool

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// Whoever closes a worker is done with it. An exit observer still running after Close returns
// acts, and logs, on behalf of a worker its owner has already let go of.
func TestCloseReturnsAfterTheExitObserver(t *testing.T) {
	worker := New(Config{Command: "cat"})
	var observed atomic.Bool
	worker.OnExit(func(error) {
		// Long enough that a Close which does not wait returns first every time.
		time.Sleep(50 * time.Millisecond)
		observed.Store(true)
	})
	if err := worker.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	worker.Close()
	if !observed.Load() {
		t.Error("Close returned while the exit observer was still running")
	}
}
