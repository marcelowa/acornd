package e2e

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// A cleanup only runs while the test binary lives. Go's -timeout panics past every t.Cleanup, and
// Ctrl-C kills the binary outright; the gateway, in its own process group, hears neither. So each
// group has a watchdog outside the test binary: a shell reading a pipe that this process writes to.
// The first line names the group. A second means the gateway was stopped here. End of file in its
// place means this process died first, and the shell asks the group to stop, as Ctrl-C would, then
// kills what is left after $1 tenths of a second.
const watchdogScript = `read -r pgid || exit 0
read -r _ && exit 0
kill -s INT -- "-$pgid" 2>/dev/null
i=0
while [ "$i" -lt "$1" ] && kill -s 0 -- "-$pgid" 2>/dev/null; do sleep 0.1; i=$((i+1)); done
kill -s KILL -- "-$pgid" 2>/dev/null`

// announceScript runs in the child before the command it was given: it names its own group to the
// watchdog on fd 3, then becomes the command. This process cannot do that in time, since it may die
// as soon as the command runs.
const announceScript = `echo $$ >&3; exec "$@" 3>&-`

// started runs once the command is running, before startInOwnGroup returns. A test sets it to hold
// the caller there.
var started = func() {}

// startInOwnGroup starts cmd as the leader of a new process group with its watchdog armed. release
// disarms it, and is for the caller that has seen the process end.
func startInOwnGroup(cmd *exec.Cmd, grace time.Duration) (release func(), err error) {
	read, write, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("the watchdog's pipe: %w", err)
	}
	watchdog := exec.Command("sh", "-c", watchdogScript, "watchdog", fmt.Sprint(grace.Milliseconds()/100))
	watchdog.Stdin = read
	// A group of its own, or the Ctrl-C it is there to survive would take it too.
	watchdog.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	err = watchdog.Start()
	_ = read.Close()
	if err != nil {
		_ = write.Close()
		return nil, fmt.Errorf("start the watchdog: %w", err)
	}
	announce := exec.Command("sh", "-c", announceScript, "announce", cmd.Path)
	cmd.Path, cmd.Args = announce.Path, append(announce.Args, cmd.Args[1:]...)
	cmd.ExtraFiles = []*os.File{write}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		_ = write.Close()
		_ = watchdog.Wait()
		return nil, err
	}
	started()
	return sync.OnceFunc(func() {
		_, _ = io.WriteString(write, "\n")
		_ = write.Close()
		_ = watchdog.Wait()
	}), nil
}
