//go:build linux

package sandbox

import (
	"fmt"
	"os"
	"os/user"
	"slices"
	"strconv"
	"syscall"
)

// DeviceHint names the fix when a host device node exists but this process cannot open it
// read-write. The kernel's permission error does not say which group owns the node: the stat
// does. A user already in that group needs its permission bits checked instead.
func DeviceHint(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return ""
	}
	// A failed Getgroups means no group matches, so the hint says which one to join.
	groups, _ := os.Getgroups()
	return deviceHint(path, int(stat.Gid), groups, currentUserName(), groupName(int(stat.Gid)))
}

func deviceHint(path string, gid int, groups []int, who, group string) string {
	if slices.Contains(groups, gid) {
		return "; check the permission bits on " + path
	}
	return fmt.Sprintf("; add %s to the %s group and start a new session", who, group)
}

func currentUserName() string {
	current, err := user.Current()
	if err != nil || current == nil || current.Username == "" {
		return "the user"
	}
	return current.Username
}

func groupName(gid int) string {
	group := strconv.Itoa(gid)
	if entry, err := user.LookupGroupId(group); err == nil && entry.Name != "" {
		return entry.Name
	}
	return group
}
