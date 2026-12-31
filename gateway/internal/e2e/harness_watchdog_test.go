package e2e

import (
	"fmt"
	"io"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// A cleanup only runs while the test binary lives. Go's -timeout panics past every t.Cleanup, and
// Ctrl-C kills the binary outright; the gateway, in its own process group, hears neither. So each
// group has a watchdog outside the test binary: a shell reading a pipe only this process writes.
// A line means the gateway was stopped here. End of file means this process died first, and the
// shell asks the group to stop, as Ctrl-C would, then kills what is left after $2 tenths of a
// second.
const watchdogScript = `read -r _ && exit 0
kill -s INT -- "-$1" 2>/dev/null
i=0
while [ "$i" -lt "$2" ] && kill -s 0 -- "-$1" 2>/dev/null; do sleep 0.1; i=$((i+1)); done
kill -s KILL -- "-$1" 2>/dev/null`

// startInOwnGroup starts cmd as the leader of a new process group and arms its watchdog. release
// disarms it, and is for the caller that has seen the process end.
func startInOwnGroup(cmd *exec.Cmd, grace time.Duration) (release func(), err error) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	pgid := cmd.Process.Pid
	watchdog := exec.Command("sh", "-c", watchdogScript, "watchdog",
		fmt.Sprint(pgid), fmt.Sprint(grace.Milliseconds()/100))
	// A group of its own, or the Ctrl-C it is there to survive would take it too.
	watchdog.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	pipe, err := watchdog.StdinPipe()
	if err == nil {
		err = watchdog.Start()
	}
	if err != nil {
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
		return nil, fmt.Errorf("start the watchdog: %w", err)
	}
	return sync.OnceFunc(func() {
		_, _ = io.WriteString(pipe, "\n")
		_ = pipe.Close()
		_ = watchdog.Wait()
	}), nil
}
