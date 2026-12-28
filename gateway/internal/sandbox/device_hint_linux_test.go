//go:build linux

package sandbox

import (
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestDeviceHintNamesTheFix(t *testing.T) {
	if hint := DeviceHint(filepath.Join(t.TempDir(), "absent")); hint != "" {
		t.Errorf("a missing path has no hint to give: %q", hint)
	}
	file := filepath.Join(t.TempDir(), "device")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if hint := DeviceHint(file); !strings.HasPrefix(hint, "; ") {
		t.Errorf("an existing device should explain its fix: %q", hint)
	}
}

func TestDeviceHintChoosesBetweenGroupAndPermissionBits(t *testing.T) {
	cases := []struct {
		name   string
		groups []int
		want   string
	}{
		{"a user outside the group is told which one to join", []int{1000, 27}, "; add marcelo to the kvm group and start a new session"},
		{"a user in the group is told to check the bits", []int{1000, 104}, "; check the permission bits on /dev/kvm"},
	}
	for _, test := range cases {
		if got := deviceHint("/dev/kvm", 104, test.groups, "marcelo", "kvm"); got != test.want {
			t.Errorf("%s: deviceHint = %q, want %q", test.name, got, test.want)
		}
	}
}

func TestDeviceHintNamesTheRealUserAndGroup(t *testing.T) {
	if current, err := user.Current(); err == nil && current.Username != "" {
		if got := currentUserName(); got != current.Username {
			t.Errorf("currentUserName = %q, want %q", got, current.Username)
		}
	}
	gid := os.Getgid()
	if entry, err := user.LookupGroupId(strconv.Itoa(gid)); err == nil && entry.Name != "" {
		if got := groupName(gid); got != entry.Name {
			t.Errorf("groupName(%d) = %q, want %q", gid, got, entry.Name)
		}
	}
	if got := groupName(999999999); got != "999999999" {
		t.Errorf("an unknown group should stay numeric: %q", got)
	}
}
