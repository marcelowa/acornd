//go:build linux

package supervise

import (
	"context"
	"errors"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
)

// These two prctl options are in linux/prctl.h; Go's syscall package does not carry them on
// every Linux architecture.
const (
	prSetChildSubreaper = 0x24 // PR_SET_CHILD_SUBREAPER
	prGetChildSubreaper = 0x25 // PR_GET_CHILD_SUBREAPER
)

// becomeSubreaper makes this process the nearest reaper for its orphaned descendants. PID 1
// always gets them; a supervisor running under an older PID 1 needs this so test processes and
// nested sandboxes still reap what their commands leave behind.
func becomeSubreaper() error {
	return setChildSubreaper(1)
}

func setChildSubreaper(value uintptr) error {
	_, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prSetChildSubreaper, value, 0, 0, 0, 0)
	if errno != 0 {
		return errno
	}
	return nil
}

// reapLoop reaps orphaned children whenever a child exits, and wakes once more after a command
// has registered its pid. SIGCHLD is coalesced, so one wake drains every unknown child with a
// non-blocking wait.
func (s *Server) reapLoop(ctx context.Context) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGCHLD)
	defer signal.Stop(signals)
	s.reapOrphans()
	for {
		select {
		case <-ctx.Done():
			return
		case <-signals:
		case <-s.startSettled:
		}
		s.reapOrphans()
	}
}

// reapOrphans waits on children that are not commands. It takes the child list only when no
// start is in flight both before and after the list: a child forked after the snapshot cannot
// be in it, and a child in it was already a child before the start, so no command's exit status
// can be taken from exec.Cmd.Wait.
func (s *Server) reapOrphans() {
	if s.starting.Load() != 0 {
		return
	}
	children := childPIDs()
	if len(children) == 0 || s.starting.Load() != 0 {
		return
	}
	s.mu.Lock()
	unknown := make([]int, 0, len(children))
	for _, pid := range children {
		if _, known := s.commands[pid]; !known {
			unknown = append(unknown, pid)
		}
	}
	s.mu.Unlock()
	for _, pid := range unknown {
		var status syscall.WaitStatus
		for {
			_, err := syscall.Wait4(pid, &status, syscall.WNOHANG, nil)
			if errors.Is(err, syscall.EINTR) {
				continue
			}
			break
		}
	}
}

// childPIDs lists this process's direct children, thread by thread. /proc/<pid>/task/<tid>/children
// is the kernel's own list of children of each thread, including zombies, and is much smaller
// than scanning every process in /proc.
func childPIDs() []int {
	tasks, err := os.ReadDir("/proc/self/task")
	if err != nil {
		return nil
	}
	seen := map[int]struct{}{}
	var pids []int
	for _, task := range tasks {
		data, err := os.ReadFile("/proc/self/task/" + task.Name() + "/children")
		if err != nil {
			continue
		}
		for _, field := range strings.Fields(string(data)) {
			pid, err := strconv.Atoi(field)
			if err != nil || pid <= 0 {
				continue
			}
			if _, ok := seen[pid]; ok {
				continue
			}
			seen[pid] = struct{}{}
			pids = append(pids, pid)
		}
	}
	return pids
}
