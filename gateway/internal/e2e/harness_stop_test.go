package e2e

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// These two tests are the harness testing itself, not the gateway: stopWithin is exercised
// directly, against a small shell fixture instead of a built binary, so they run in well under a
// second and need nothing beyond a POSIX shell. They do not call start() and so are not skipped
// when bun or the worker dependencies are missing.

// waitForFile polls for a file to exist, with a deadline rather than a fixed sleep (G12): both
// fixtures below write one once their background job has actually been forked, so the test
// signals the fixture rather than guessing how long that takes.
func waitForFile(path string, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return false
}

// readPID reads a pid a fixture wrote, waiting for the write with the same deadline discipline.
func readPID(path string, timeout time.Duration) (int, bool) {
	if !waitForFile(path, timeout) {
		return 0, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		return 0, false
	}
	return pid, true
}

// TestStopKillsTheWholeProcessGroup is the common leak: a child that stays in the gateway's own
// process group (the default for anything a shell backgrounds without setsid or job control)
// outlives a kill aimed at only the one tracked pid, and keeps a dup of stdout/stderr open, so
// cmd.Wait never sees EOF. Reverting stopWithin's group kill to `s.cmd.Process.Kill()` alone, as
// it did before, makes this test fail: the grandchild survives that kill, stopWithin's bounded
// wait expires, and it returns ok=false where this test expects ok=true.
func TestStopKillsTheWholeProcessGroup(t *testing.T) {
	t.Parallel()
	s := &system{t: t, logs: &syncBuffer{}}
	ready := filepath.Join(t.TempDir(), "ready")
	// "sh -c script" is the tracked process; it backgrounds a sleep with plain `&`, no setsid,
	// so the sleep keeps the parent's pgid and inherits its stdout/stderr unchanged. The ready
	// file is touched after the background job is forked, so the test knows it exists before it
	// asks stopWithin to act.
	script := fmt.Sprintf("(sleep 50 &); touch %s; sleep 50", ready)
	cmd := exec.Command("sh", "-c", script)
	cmd.Stdout = s.logs
	cmd.Stderr = s.logs
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start the fixture: %v", err)
	}
	s.cmd = cmd
	s.pipeInode = pipeInode(cmd.Process.Pid, 1)
	t.Cleanup(func() { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) })

	if !waitForFile(ready, 2*time.Second) {
		t.Fatal("the fixture never reached its ready file")
	}

	ok, diagnosis := s.stopWithin(50*time.Millisecond, time.Second)
	if !ok {
		t.Fatalf("stopWithin should have killed the whole process group within its bound, but did not:\n%s", diagnosis)
	}
}

// TestStopNamesAChildThatLeftTheProcessGroup is the case a group kill cannot reach at all: a
// child that moved itself into its own session with setsid before anything signalled it, the
// same move gateway/internal/sandbox/bwrap/bwrap.go's Bwrap.Start and
// gateway/internal/sandbox/youki/youki.go's startPasta make on purpose, with
// SysProcAttr{Setsid: true}, so a workspace's sandbox outlives a gateway restart. Nothing in
// this harness can un-escape that; what stopWithin owes the caller instead is failing within its
// bound and naming the survivor, rather than blocking until something else's timeout does.
func TestStopNamesAChildThatLeftTheProcessGroup(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("setsid"); err != nil {
		t.Skip("no setsid on this machine (apt install util-linux)")
	}
	s := &system{t: t, logs: &syncBuffer{}}
	pidFile := filepath.Join(t.TempDir(), "escaped.pid")
	// The escaped child writes its own pid before it execs into the long sleep, so the test
	// knows it is there before acting, and can clean it up precisely afterwards instead of
	// guessing at a pattern to pkill.
	script := fmt.Sprintf("setsid sh -c 'echo $$ >%s; exec sleep 50' & sleep 50", pidFile)
	cmd := exec.Command("sh", "-c", script)
	cmd.Stdout = s.logs
	cmd.Stderr = s.logs
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start the fixture: %v", err)
	}
	s.cmd = cmd
	s.pipeInode = pipeInode(cmd.Process.Pid, 1)
	escaped, ok := readPID(pidFile, 2*time.Second)
	if !ok {
		t.Fatal("the escaped child never wrote its pid")
	}
	t.Cleanup(func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		_ = syscall.Kill(escaped, syscall.SIGKILL)
	})

	ok, diagnosis := s.stopWithin(50*time.Millisecond, 500*time.Millisecond)
	if ok {
		t.Fatal("stopWithin should have failed: a child left the process group before the kill, and nothing reaped it")
	}
	if !strings.Contains(diagnosis, "left the killed group") {
		t.Fatalf("the diagnosis should name the escaped survivor:\n%s", diagnosis)
	}
	if !strings.Contains(diagnosis, strconv.Itoa(escaped)) {
		t.Fatalf("the diagnosis should name the escaped pid %d:\n%s", escaped, diagnosis)
	}
}
