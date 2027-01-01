package e2e

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// These tests are the harness testing itself, not the gateway: its stop and its watchdog are
// exercised directly, against a small shell fixture instead of a built binary, so they run in
// seconds and need nothing beyond a POSIX shell. They do not call start() and so are not skipped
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

// readPID waits for a fixture to write its pid. The file existing is not enough: the shell creates
// it before it writes into it.
func readPID(path string, timeout time.Duration) (int, bool) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if raw, err := os.ReadFile(path); err == nil {
			if pid, err := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil && pid > 0 {
				return pid, true
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	return 0, false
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

// abandonEnv names the file the helper's fixture writes its pids to. Set, it turns this binary
// into the test run that dies with a gateway still up.
const abandonEnv = "ACORND_E2E_ABANDON"

// TestAbandonedGatewayHelper is not a test of its own: the two below run it in a second copy of
// this binary and kill that copy. The fixture's shell is the gateway, and the sleep it
// backgrounds is the worker; a background job ignores SIGINT, so only the SIGKILL ends it.
// The helper is held inside startInOwnGroup, so it dies at the earliest point a signal can find the
// fixture running.
func TestAbandonedGatewayHelper(t *testing.T) {
	pidFile := os.Getenv(abandonEnv)
	if pidFile == "" {
		t.Skip("run by the watchdog tests")
	}
	script := fmt.Sprintf("sleep 50 & echo $$ $! >%[1]s.tmp; mv %[1]s.tmp %[1]s; sleep 50", pidFile)
	started = func() { time.Sleep(time.Minute) }
	if _, err := startInOwnGroup(exec.Command("sh", "-c", script), 200*time.Millisecond); err != nil {
		t.Fatalf("start the fixture: %v", err)
	}
}

// abandon is the helper, ready to start.
func abandon(t *testing.T, timeout string) (helper *exec.Cmd, output *syncBuffer, pidFile string) {
	t.Helper()
	pidFile = filepath.Join(t.TempDir(), "pids")
	helper = exec.Command(os.Args[0], "-test.run=^TestAbandonedGatewayHelper$", "-test.timeout="+timeout)
	helper.Env = append(os.Environ(), abandonEnv+"="+pidFile)
	output = &syncBuffer{}
	helper.Stdout, helper.Stderr = output, output
	helper.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return helper, output, pidFile
}

// requireGone waits for every process the fixture named to end.
func requireGone(t *testing.T, pidFile string) {
	t.Helper()
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("the fixture never wrote its pids: %v", err)
	}
	var pids []int
	for field := range strings.FieldsSeq(string(raw)) {
		pid, err := strconv.Atoi(field)
		if err != nil {
			t.Fatalf("a pid from the fixture: %v", err)
		}
		pids = append(pids, pid)
	}
	deadline := time.Now().Add(10 * time.Second)
	for _, pid := range pids {
		for syscall.Kill(pid, 0) == nil {
			if time.Now().After(deadline) {
				for _, left := range pids {
					_ = syscall.Kill(left, syscall.SIGKILL)
				}
				t.Fatalf("pid %d outlived the test binary that started it", pid)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}

// Go's own -timeout panics without running any cleanup.
func TestATestTimeoutLeavesNoGateway(t *testing.T) {
	t.Parallel()
	helper, output, pidFile := abandon(t, "3s")
	if err := helper.Run(); err == nil || !strings.Contains(output.String(), "test timed out") {
		t.Fatalf("the helper should have timed out: %v\n%s", err, output.String())
	}
	requireGone(t, pidFile)
}

// Ctrl-C signals the terminal's whole foreground group, which the helper leads here and the
// gateway is not in.
func TestAnInterruptedRunLeavesNoGateway(t *testing.T) {
	t.Parallel()
	if signal.Ignored(os.Interrupt) {
		t.Skip("SIGINT is ignored in this run, so the helper would not die of it")
	}
	helper, output, pidFile := abandon(t, "1m")
	if err := helper.Start(); err != nil {
		t.Fatalf("start the helper: %v", err)
	}
	ready := waitForFile(pidFile, 30*time.Second)
	_ = syscall.Kill(-helper.Process.Pid, syscall.SIGINT)
	err := helper.Wait()
	if !ready {
		t.Fatalf("the fixture never started: %v\n%s", err, output.String())
	}
	requireGone(t, pidFile)
}
