//go:build linux

package youki

import (
	"bytes"
	"context"
	"log"
	"os"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// A dev_t is not a raw integer: the major is split across bits 8..19 and 32.., and the minor
// across bits 0..7 and 12... The masks must recover both without letting the unused high bits
// leak in, which is what the conversion guard is about.
func TestYoukiSplitsLinuxDeviceNumbers(t *testing.T) {
	const major, minor = 0x123, 0xabcde
	dev := uint64(major)<<8 | uint64(minor)&0xff | (uint64(minor)&^0xff)<<12
	if got := deviceMajor(dev); got != major {
		t.Errorf("major = %#x, want %#x", got, major)
	}
	if got := deviceMinor(dev); got != minor {
		t.Errorf("minor = %#x, want %#x", got, minor)
	}
}

// A device that exists but this user cannot open must not reach the OCI configuration: youki
// opens every configured device during rootfs prep, so an inaccessible optional device would
// turn a permission problem into a sandbox that never starts. The warning names the device and
// the fix.
func TestYoukiSkipsAnInaccessibleDeviceWithAWarning(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	driver.WithDevicePaths("", "/dev/null")
	driver.openDevice = func(string) error { return os.ErrPermission }
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(previous) })
	if nodes := driver.deviceNodes(true); len(nodes) != 0 {
		t.Fatalf("an unopenable device must not be in the OCI configuration, got %+v", nodes)
	}
	warning := logged.String()
	for _, want := range []string{"skipping device /dev/null", "permission denied", sandbox.DeviceHint("/dev/null")} {
		if !strings.Contains(warning, want) {
			t.Errorf("the warning should contain %q: %s", want, warning)
		}
	}
	support := driver.Nesting(context.Background())
	if support.Available || !strings.Contains(support.Reason, "not openable") || !strings.Contains(support.Reason, sandbox.DeviceHint("/dev/null")) {
		t.Fatalf("nesting should refuse with the device's fix: %+v", support)
	}
}

// The normal path stays the same: an accessible character device is described with the host's
// numbers and mode and included without a warning. /dev/null is always present and needs no root
// or hypervisor.
func TestYoukiIncludesAnAccessibleDevice(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	driver.WithDevicePaths("", "/dev/null")
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(previous) })
	nodes := driver.deviceNodes(true)
	if len(nodes) != 1 {
		t.Fatalf("an accessible device should be included, got %+v", nodes)
	}
	node := nodes[0]
	if node.Path != "/dev/null" || node.Type != "c" || node.Major != 1 || node.Minor != 3 || node.FileMode == nil {
		t.Errorf("the accessible device should keep the host node's description, got %+v", node)
	}
	if logged.Len() != 0 {
		t.Errorf("an accessible device should not warn: %s", logged.String())
	}
}
