//go:build linux

package supervise

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

const (
	reapHelperEnv    = "ACORND_SUPERVISE_REAP_HELPER"
	reapHelperSocket = "ACORND_SUPERVISE_REAP_SOCKET"
)

// TestSupervisorReapHelper is the child process the orphan tests run as. A helper process is
// used on purpose: PR_SET_CHILD_SUBREAPER is process-wide, and the production supervisor must
// reap orphans even when it is not PID 1, so the test needs a process of its own to mark as the
// subreaper without changing the shared test binary.
func TestSupervisorReapHelper(t *testing.T) {
	mode := os.Getenv(reapHelperEnv)
	if mode == "" {
		return
	}
	socket := os.Getenv(reapHelperSocket)
	if socket == "" {
		t.Fatal("the helper has no socket")
	}
	switch mode {
	case "reap":
		// Set the attribute before Serve so the old code fails too: without it the orphan would
		// go to the host's init and the test would pass before the fix.
		if err := setChildSubreaper(1); err != nil {
			t.Fatalf("become child subreaper: %v", err)
		}
		if err := New(socket, "test", 0).Serve(context.Background()); err != nil {
			t.Fatalf("serve: %v", err)
		}
	case "check":
		if err := setChildSubreaper(0); err != nil {
			t.Fatalf("clear child subreaper: %v", err)
		}
		server := New(socket, "test", 0)
		done := make(chan error, 1)
		go func() { done <- server.Serve(context.Background()) }()
		if err := WaitForReady(context.Background(), socket, 3*time.Second); err != nil {
			t.Fatalf("serve: %v", err)
		}
		value, err := childSubreaper()
		server.Shutdown()
		select {
		case serveErr := <-done:
			if serveErr != nil {
				t.Fatalf("serve: %v", serveErr)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("the helper server did not stop")
		}
		if err != nil {
			t.Fatalf("read child subreaper: %v", err)
		}
		if value != 1 {
			t.Fatalf("Serve left the process a child subreaper value of %d, want 1", value)
		}
	default:
		t.Fatalf("unknown helper mode %q", mode)
	}
}

func childSubreaper() (int, error) {
	var value int32
	_, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prGetChildSubreaper, uintptr(unsafe.Pointer(&value)), 0, 0, 0, 0)
	if errno != 0 {
		return 0, errno
	}
	return int(value), nil
}

type helperProcess struct {
	cmd     *exec.Cmd
	log     *os.File
	done    chan struct{}
	waitErr error
}

func startHelper(t *testing.T, mode, socket string) *helperProcess {
	t.Helper()
	logPath := filepath.Join(t.TempDir(), "helper.log")
	logFile, err := os.Create(logPath)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestSupervisorReapHelper$")
	cmd.Env = append(os.Environ(), reapHelperEnv+"="+mode, reapHelperSocket+"="+socket)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		_ = logFile.Close()
		t.Fatalf("start helper: %v", err)
	}
	helper := &helperProcess{cmd: cmd, log: logFile, done: make(chan struct{})}
	go func() {
		helper.waitErr = cmd.Wait()
		close(helper.done)
	}()
	t.Cleanup(func() {
		select {
		case <-helper.done:
		default:
			_ = cmd.Process.Kill()
			<-helper.done
		}
		_ = logFile.Close()
	})
	return helper
}

func (h *helperProcess) output(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(h.log.Name())
	if err != nil {
		return fmt.Sprintf("cannot read helper log: %v", err)
	}
	return string(data)
}

// An orphaned grandchild of a run must be reaped while the supervisor is still alive. The
// helper is the subreaper, so the sleep comes to the helper as a zombie until the supervisor
// reaps it; before the fix it stayed a zombie for the life of the helper.
func TestAnOrphanedGrandchildLeavesNoZombie(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "supervisor.sock")
	helper := startHelper(t, "reap", socket)
	if err := WaitForReady(context.Background(), socket, 5*time.Second); err != nil {
		t.Fatalf("helper not ready: %v\n%s", err, helper.output(t))
	}
	c := dial(t, socket)
	c.send(t, Request{
		Type: "run",
		ID:   "orphan",
		Argv: []string{"/bin/sh", "-c", "/bin/sleep 0.2 & echo $!"},
		Env:  map[string]string{"PATH": "/usr/bin:/bin"},
		Dir:  "/",
	})
	output, exit := c.collect(t, "orphan")
	if exit.Type != "exit" || exit.Code != 0 {
		t.Fatalf("the run did not finish cleanly: %+v %q", exit, output)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(output))
	if err != nil || pid <= 0 {
		t.Fatalf("the run printed no orphan pid: %q (%v)", output, err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for {
		data, readErr := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
		if errors.Is(readErr, os.ErrNotExist) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("orphan %d is still in /proc after 3s: %v\n%s\n%s", pid, readErr, data, helper.output(t))
		}
		time.Sleep(25 * time.Millisecond)
	}

	c.send(t, Request{Type: "shutdown"})
	select {
	case <-helper.done:
		if helper.waitErr != nil {
			t.Fatalf("helper failed: %v\n%s", helper.waitErr, helper.output(t))
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("helper did not stop\n%s", helper.output(t))
	}
}

// Serve must mark the process as a child subreaper, or an in-process test (and a supervisor
// that is not PID 1) never receives the orphans it is meant to reap.
func TestServeMakesTheProcessAChildSubreaper(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "supervisor.sock")
	helper := startHelper(t, "check", socket)
	select {
	case <-helper.done:
		if helper.waitErr != nil {
			t.Fatalf("helper failed: %v\n%s", helper.waitErr, helper.output(t))
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("helper did not finish\n%s", helper.output(t))
	}
}
