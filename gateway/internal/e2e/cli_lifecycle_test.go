package e2e

import (
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// The verbs that start and stop a run (ADR 0036 §2), driven against a real detached gateway: what a
// person types, and the sentence they get back at each step.

// detached is an install folder whose runs this test starts. A detached run leaves the process group
// the suite watches, so the cleanup kills whatever the record still names.
type detached struct {
	t   *testing.T
	dir string
}

func newDetached(t *testing.T) detached {
	t.Helper()
	d := detached{t: t, dir: t.TempDir()}
	t.Cleanup(func() {
		if pid := d.recordedPID(); pid > 0 {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	})
	return d
}

func (d detached) recordedPID() int {
	var record struct {
		PID int `json:"pid"`
	}
	payload, err := os.ReadFile(filepath.Join(d.dir, "run.json"))
	if err != nil || json.Unmarshal(payload, &record) != nil {
		return 0
	}
	return record.PID
}

// expect types one command against this install, and checks how it exited and what it said.
func (d detached) expect(wantCode int, args []string, want ...string) {
	d.t.Helper()
	env := []string{"ACORND_WORKER=" + filepath.Join(repoRoot, "worker"), "ACORND_DEV_PROVIDER=1", "ACORND_MODEL=faux/faux-1"}
	stdout, stderr, code := cliWith(d.t, d.dir, env, "", append(args, "--data-dir", d.dir)...)
	out := stdout + stderr
	if code != wantCode {
		d.t.Fatalf("%v: exit %d, want %d\n%s", args, code, wantCode, out)
	}
	for _, text := range want {
		if !strings.Contains(out, text) {
			d.t.Fatalf("%v should say %q:\n%s", args, text, out)
		}
	}
}

func freePort(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	return strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)
}

func TestADetachedRunIsStartedSeenRestartedAndStopped(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	d := newDetached(t)
	port := freePort(t)
	start := []string{"start", "-d", "--host", "127.0.0.1", "--port", port}

	d.expect(0, []string{"status"}, "down (nothing running from")
	d.expect(1, []string{"restart"}, "nothing is running from this folder")

	d.expect(0, start, "started pid", "up at http://127.0.0.1:"+port, "setup code", "acornd.log")
	first := d.recordedPID()
	d.expect(0, []string{"status"}, "up, pid "+strconv.Itoa(first), "127.0.0.1:"+port, "ago", "acornd: log ")
	d.expect(1, start, "already running")

	d.expect(0, []string{"restart"}, "stopped pid "+strconv.Itoa(first), "started pid", "up at http://127.0.0.1:"+port)
	second := d.recordedPID()
	if second == first || second == 0 {
		t.Fatalf("restart kept pid %d", second)
	}

	d.expect(0, []string{"stop"}, "stopped pid "+strconv.Itoa(second))
	d.expect(0, []string{"status"}, "down (nothing running from", "last line:")
	d.expect(0, []string{"stop"}, "not running")
}

// A record outlives its process after a crash or a reboot, and each verb has to say which it found.
func TestARecordWhoseProcessIsGoneIsCalledStale(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	// No cleanup that kills by record: these records name processes this test did not start.
	d := detached{t: t, dir: t.TempDir()}
	gone := exec.Command("true")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	record := func(pid int) {
		payload, err := json.Marshal(map[string]any{"pid": pid, "detached": true})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(d.dir, "run.json"), payload, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	record(gone.Process.Pid)
	d.expect(0, []string{"status"}, "is gone", "at an unrecorded time", "acornd.log")
	d.expect(0, []string{"stop"}, "was stale")
	// A live process that is somebody else: the test binary.
	record(os.Getpid())
	d.expect(0, []string{"status"}, "is something else now")
	d.expect(1, []string{"stop"}, "is not acornd")
	if pid := d.recordedPID(); pid != 0 {
		t.Fatalf("stop kept a stranger's record: pid %d", pid)
	}

	if err := os.WriteFile(filepath.Join(d.dir, "run.json"), []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, verb := range []string{"status", "stop", "restart"} {
		d.expect(1, []string{verb}, "not a run record")
	}
}

// `start -d` answers for its child: a port it cannot have, and a boot that dies into the log.
func TestADetachedStartSaysWhyItDidNotComeUp(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	d := newDetached(t)

	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = taken.Close() }()
	_, port, err := net.SplitHostPort(taken.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	d.expect(1, []string{"start", "-d", "--host", "127.0.0.1", "--port", port}, "cannot listen on")

	if err := os.WriteFile(filepath.Join(d.dir, "people.json"), []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.expect(0, []string{"start", "-d", "--host", "127.0.0.1", "--port", freePort(t)},
		"it exited during boot", "exit status 1", "last line:")
}
