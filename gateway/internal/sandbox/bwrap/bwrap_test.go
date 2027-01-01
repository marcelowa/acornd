package bwrap

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/netns"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/sandboxtest"
	"github.com/marcelowa/acornd/gateway/internal/supervise"
)

// TestMain lets this binary be the sandbox's supervisor, which is what a started sandbox runs.
// The driver binds this executable into the sandbox and runs it with the supervisor's arguments;
// a test binary that ignored them would start a second test run inside the sandbox instead.
func TestMain(m *testing.M) {
	Register()
	// The pasta probe asks this binary to run `help`: it must exit without starting the suite,
	// or the probe recurses into the tests it is meant to gate.
	if len(os.Args) > 1 && os.Args[1] == "help" {
		os.Exit(0)
	}
	// A live egress test runs this binary as the sandbox's netns helper, exactly as the product
	// runs acornd; the configuration is the same netns.Command.
	if len(os.Args) > 2 && os.Args[1] == "internal" && os.Args[2] == "netns" {
		command, err := netns.Command(os.Args[3:])
		if err != nil {
			fmt.Fprintln(os.Stderr, "acornd test binary: netns:", err)
			os.Exit(2)
		}
		if err := syscall.Exec(command[0], command, os.Environ()); err != nil {
			fmt.Fprintln(os.Stderr, "acornd test binary: netns:", err)
			os.Exit(2)
		}
	}
	if len(os.Args) > 2 && os.Args[1] == "internal" && os.Args[2] == "sandbox-supervisor" {
		socket := ""
		for index, argument := range os.Args {
			if argument == "--socket" && index+1 < len(os.Args) {
				socket = os.Args[index+1]
			}
		}
		if socket != "" {
			_ = supervise.New(socket, "test", 0).Serve(context.Background())
			os.Exit(0)
		}
	}
	os.Exit(m.Run())
}

// fakeBwrap answers the two calls the driver makes — the version and the probe — so the suite
// runs the same on a machine with bubblewrap and one without.
type fakeBwrap struct {
	version string
	probe   error
	calls   [][]string
}

func (f *fakeBwrap) Run(_ context.Context, args ...string) (string, error) {
	f.calls = append(f.calls, args)
	if len(args) == 1 && args[0] == "--version" {
		return f.version, nil
	}
	if f.probe != nil {
		return "bwrap: setting up uid map: Permission denied", f.probe
	}
	return "", nil
}

func testBwrap(t *testing.T, dataDir string) (*Bwrap, *fakeBwrap) {
	t.Helper()
	runner := &fakeBwrap{version: "bubblewrap 0.13.1"}
	driver := NewBwrap(dataDir).
		WithRunner(runner).
		WithImageSource(sandboxtest.FakeImage).
		WithDevicePaths("", "").
		WithLookPath(func(name string) (string, error) { return "/usr/bin/" + name, nil })
	driver.pasta = func(string) error { return nil }
	// The unit tests run on machines whose bubblewrap may not overlay; a test that is about
	// the overlay sets this itself.
	driver.overlay = func(context.Context, string) bool { return false }
	return driver, runner
}

func TestBwrapVersionIsBubblewrapsOwn(t *testing.T) {
	driver, runner := testBwrap(t, t.TempDir())
	if got := driver.Version(); got != "0.13.1" {
		t.Fatalf("version: %q, want 0.13.1", got)
	}
	// Read fresh: a package upgrade can replace the binary under a running gateway.
	runner.version = "bubblewrap 0.12.0"
	if got := driver.Version(); got != "0.12.0" {
		t.Fatalf("version after binary change: %q, want 0.12.0", got)
	}
}

func TestBwrapRecoversWhenTheBinaryIsInstalledOrUpgraded(t *testing.T) {
	driver, runner := testBwrap(t, t.TempDir())
	for _, one := range []struct{ before, after string }{
		{"", "bubblewrap 0.13.1"},
		{"bubblewrap 0.11.2", "bubblewrap 0.12.0"},
	} {
		runner.version = one.before
		if err := driver.Usable(); err == nil {
			t.Fatalf("Usable accepted %q before recovery", one.before)
		}
		runner.version = one.after
		if err := driver.Usable(); err != nil {
			t.Fatalf("Usable kept refusing after changing %q to %q: %v", one.before, one.after, err)
		}
		if got := driver.Version(); got != strings.TrimPrefix(one.after, "bubblewrap ") {
			t.Fatalf("Version after change = %q, want %q", got, strings.TrimPrefix(one.after, "bubblewrap "))
		}
	}
}

func TestBwrapPinsTheReleaseAndItsSecurityFloor(t *testing.T) {
	if bwrapVersion != "0.13.1" {
		t.Fatalf("pinned release: %q, want 0.13.1", bwrapVersion)
	}
	if bwrapMinVersion != "0.12.0" {
		t.Fatalf("security floor: %q, want 0.12.0", bwrapMinVersion)
	}
}

func TestBwrapRefusesABubblewrapOlderThanTheSecurityFloor(t *testing.T) {
	cases := []struct {
		version string
		want    []string
		notWant []string
	}{
		{"bubblewrap 0.11.2", []string{"0.11.2", bwrapMinVersion, bwrapVersion, "upgrade bubblewrap"}, nil},
		{"bubblewrap 0.10.0", []string{"0.10.0", bwrapMinVersion, bwrapVersion}, nil},
		{"", []string{"did not report its version", bwrapVersion, bwrapMinVersion}, []string{"unreadable version", "older than"}},
		{"bubblewrap unknown", []string{"unreadable version", "unknown", bwrapVersion, bwrapMinVersion}, []string{"older than"}},
	}
	for _, one := range cases {
		driver, runner := testBwrap(t, t.TempDir())
		runner.version = one.version
		err := driver.Usable()
		if err == nil {
			t.Fatalf("Usable accepted %q", one.version)
		}
		if !errors.Is(err, sandbox.ErrUnavailable) {
			t.Fatalf("%q: error is not a refusal: %v", one.version, err)
		}
		if !errors.Is(err, ErrVersion) {
			t.Fatalf("%q: error is not marked as a version refusal: %v", one.version, err)
		}
		for _, want := range one.want {
			if !strings.Contains(err.Error(), want) {
				t.Fatalf("%q: error %q does not mention %q", one.version, err, want)
			}
		}
		for _, unwanted := range one.notWant {
			if strings.Contains(err.Error(), unwanted) {
				t.Fatalf("%q: error %q should not mention %q", one.version, err, unwanted)
			}
		}
	}
}

func TestTheBuildScriptPinsTheSameReleaseAndChecksum(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "scripts", "build-bwrap.sh"))
	if err != nil {
		t.Fatalf("read build script: %v", err)
	}
	script := string(raw)
	for _, want := range []string{"version=" + bwrapVersion, "sha256=" + bwrapSourceSHA256} {
		if !strings.Contains(script, want) {
			t.Errorf("build script does not contain %q", want)
		}
	}
}

func TestBwrapAcceptsTheSecurityFloorAndThePinnedRelease(t *testing.T) {
	for _, version := range []string{"bubblewrap 0.12.0", "bubblewrap 0.13.1", "bubblewrap 0.13.1-rc1"} {
		driver, runner := testBwrap(t, t.TempDir())
		runner.version = version
		if err := driver.Usable(); err != nil {
			t.Fatalf("Usable refused %q: %v", version, err)
		}
	}
}

func TestBwrapVersionComparisonReadsThreeNumericParts(t *testing.T) {
	cases := []struct {
		got, want string
		atLeast   bool
	}{
		{"0.13.1", "0.12.0", true},
		{"0.12.0", "0.13.1", false},
		{"0.13.1", "0.13.1", true},
		{"0.13.0", "0.13.1", false},
		{"0.14.0", "0.13.9", true},
		{"1.0.0", "0.99.99", true},
		{"0.19.9", "0.13.1", true},
		{" 0.13.1 ", "0.12.0", true},
		{"0.13.1-rc1", "0.13.1", true},
		{"0.12", "0.12.0", false},
		{"0.12.0", "0.12", false},
		{"x.12.0", "0.12.0", false},
		{"0.12.x", "0.12.0", false},
		{"0.12.0", "x.12.0", false},
		{"999999999999999999999999.0.0", "0.0.0", false},
	}
	for _, one := range cases {
		if got := versionAtLeast(one.got, one.want); got != one.atLeast {
			t.Errorf("versionAtLeast(%q, %q) = %v, want %v", one.got, one.want, got, one.atLeast)
		}
	}
}

func TestBwrapRefusesWhenTheMachineWillNotMakeAUserNamespace(t *testing.T) {
	dataDir := t.TempDir()
	driver, runner := testBwrap(t, dataDir)
	runner.probe = errors.New("exit status 1")
	err := driver.Usable()
	if err == nil {
		t.Fatal("Usable accepted a machine that refuses a user namespace")
	}
	if !errors.Is(err, sandbox.ErrUnavailable) {
		t.Fatalf("error is not a refusal: %v", err)
	}
	// The sentence names the reason and the fix, because "sandbox sandbox.Unavailable" is not one.
	for _, want := range []string{"user namespace", "AppArmor", "sysctl -w kernel.apparmor_restrict_unprivileged_userns=0"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not mention %q", err, want)
		}
	}
}

func TestBwrapInstallNamesTheCommand(t *testing.T) {
	driver := NewBwrap(t.TempDir()).
		WithRunner(&fakeBwrap{}).
		WithLookPath(func(string) (string, error) { return "", errors.New("not found") })
	if driver.Installed() {
		t.Fatal("Installed said yes with no binary")
	}
	err := driver.Install(context.Background(), nil)
	if err == nil || !strings.Contains(err.Error(), "apt install bubblewrap") {
		t.Fatalf("install error: %v, want the command that fixes it", err)
	}
}

func TestBwrapCreateWritesWhatTheWorkspaceRunsUnder(t *testing.T) {
	dataDir := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(filepath.Join(dataDir, "skills"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	driver, _ := testBwrap(t, dataDir)
	policy := sandbox.Policy{
		Workspace: workspace,
		Image:     "debian:stable-slim",
		Egress:    false,
		Global:    []string{filepath.Join(dataDir, "skills"), filepath.Join(dataDir, "absent")},
	}
	if _, err := driver.writeConfig(t.Context(), policy, t.TempDir()); err != nil {
		t.Fatalf("create: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(driver.StateDir(), sandbox.Name(workspace)+".json"))
	if err != nil {
		t.Fatalf("config: %v", err)
	}
	var config bwrapConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatalf("config is not json: %v", err)
	}
	if config.Workspace != workspace || config.Engine != "bwrap" {
		t.Fatalf("config names %q on engine %q", config.Workspace, config.Engine)
	}
	if config.Network.Mode != sandbox.NetworkOffName {
		t.Fatalf("network: %q, want off", config.Network.Mode)
	}
	// A policy that names no idle timeout gets the default one: a sandbox nobody told about the
	// timer would keep running after a gateway died.
	if config.IdleTimeout != sandbox.DefaultIdleTimeout {
		t.Fatalf("idle timeout: %q, want %q", config.IdleTimeout, sandbox.DefaultIdleTimeout)
	}
	// Only folders that exist are mounted: a mount that does not resolve would make every
	// command fail, and a later-created folder is the next command's business.
	if len(config.ReadOnly) != 1 || config.ReadOnly[0] != filepath.Join(dataDir, "skills") {
		t.Fatalf("read-only mounts: %v", config.ReadOnly)
	}
	// The private home is inside the engine's folder, so removing the sandbox removes it.
	if !strings.HasPrefix(config.DataDir, driver.StateDir()) {
		t.Fatalf("home %q is not inside %q", config.DataDir, driver.StateDir())
	}
	// The workspace's own copy of its image, and the apt line that makes a container root
	// usable under a single-mapping user namespace.
	if _, err := os.Stat(filepath.Join(config.Rootfs, "etc", "os-release")); err != nil {
		t.Fatalf("the rootfs was not copied from the image: %v", err)
	}
	if _, err := os.Stat(filepath.Join(config.Rootfs, "etc", "apt", "apt.conf.d", "99-acornd")); err != nil {
		t.Fatalf("the apt sandbox line was not written: %v", err)
	}
	info, err := os.Stat(config.DataDir)
	if err != nil || !info.IsDir() {
		t.Fatalf("home was not created: %v", err)
	}
}

// A pasta that leaves a process behind holding its output must be a refusal, not a hang. The
// probe runs before a sandbox starts, and a CombinedOutput that waits for every writer is a
// workspace that never opens — the two minutes a dev workspace spent on this were the same bug as
// a killed run that never ends, one layer down.
func TestAPastaThatLeavesAProcessBehindIsRefusedNotHung(t *testing.T) {
	script := filepath.Join(t.TempDir(), "pasta")
	// It holds stdout open in another session and ignores the kill, like a pasta waiting for a
	// device that is not there.
	body := "#!/bin/sh\nsetsid sh -c 'sleep 6' &\nwait\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatalf("write the fake pasta: %v", err)
	}
	start := time.Now()
	if err := sandbox.ProbePastaWithin(script, 200*time.Millisecond); err == nil {
		t.Fatal("a pasta that never answers should be refused")
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("the probe waited %s; it should bound the wait", elapsed)
	}
}

// Egress is carried by pasta: the sandbox gets an address inside a namespace of its own, and the
// host's own stack is not what a command is on.
func TestBwrapCreateCarriesEgressWithPasta(t *testing.T) {
	dataDir := t.TempDir()
	workspace := t.TempDir()
	driver, _ := testBwrap(t, dataDir)
	driver = driver.WithLookPath(func(name string) (string, error) {
		return "/usr/bin/" + name, nil
	})
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Egress: true}, t.TempDir()); err != nil {
		t.Fatalf("create: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(driver.StateDir(), sandbox.Name(workspace)+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var config bwrapConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatal(err)
	}
	if config.Network.Mode != "pasta" {
		t.Fatalf("mode: %q, want pasta", config.Network.Mode)
	}
	// The tools are resolved now, so a missing one is a sentence at create rather than a mystery
	// in the middle of a turn.
	if config.Network.Pasta != "/usr/bin/pasta" {
		t.Fatalf("tool paths: %+v", config.Network)
	}
	if config.Network.Address != sandbox.SandboxAddress || config.Network.Gateway != sandbox.SandboxGateway {
		t.Fatalf("address: %+v", config.Network)
	}
}

// A machine without pasta cannot carry egress, and saying which package provides it is the
// difference between a refusal somebody can act on and one they cannot. Nothing else is needed:
// the network namespace is configured over netlink by this binary (ADR 0026).
func TestBwrapCreateNamesWhatEgressNeeds(t *testing.T) {
	workspace := t.TempDir()
	withOnly := func(available string) *Bwrap {
		return NewBwrap(t.TempDir()).
			WithRunner(&fakeBwrap{version: "bubblewrap 0.13.1"}).
			WithImageSource(sandboxtest.FakeImage).
			WithLookPath(func(name string) (string, error) {
				if name == available || name == "bwrap" {
					return "/usr/bin/" + name, nil
				}
				return "", errors.New("not found")
			})
	}
	_, err := withOnly("bwrap").writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Egress: true}, t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "apt install passt") {
		t.Fatalf("no pasta: %v, want the package that provides it", err)
	}
	// Egress with pasta and nothing else is a complete network: no iproute2 to install.
	if _, err := withOnly("pasta").writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Egress: true}, t.TempDir()); err != nil {
		t.Fatalf("pasta alone should be enough for egress: %v", err)
	}
	// Without egress neither is needed: a sandbox with no network needs no network tools.
	if _, err := withOnly("bwrap").writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatalf("network off should not need pasta: %v", err)
	}
}

func TestBwrapCreateIsIdempotent(t *testing.T) {
	dataDir := t.TempDir()
	workspace := t.TempDir()
	driver, _ := testBwrap(t, dataDir)
	policy := sandbox.Policy{Workspace: workspace}
	for i := range 2 {
		if _, err := driver.writeConfig(t.Context(), policy, t.TempDir()); err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
	}
	// Twice is the same state, which is what makes a changed policy apply to the next
	// command rather than to a stored copy nobody updates.
	if _, err := os.Stat(filepath.Join(driver.StateDir(), sandbox.Name(workspace)+".json")); err != nil {
		t.Fatalf("config after two creates: %v", err)
	}
}

func TestBwrapRemoveDeletesTheHomeAndNotTheWorkspace(t *testing.T) {
	dataDir := t.TempDir()
	workspace := t.TempDir()
	// The socket's folder is outside the store, so the test picks where it goes rather than
	// writing into the machine's own runtime folder.
	t.Setenv("XDG_RUNTIME_DIR", filepath.Join(t.TempDir(), "run"))
	driver, _ := testBwrap(t, dataDir)
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(driver.StateDir(), sandbox.Name(workspace)+".json")
	if err := driver.Remove(context.Background(), sandbox.Name(workspace)); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if _, err := os.Stat(configPath); !os.IsNotExist(err) {
		t.Fatalf("config survived remove: %v", err)
	}
	// The socket's folder is named only by the config, so it has to be read before the config
	// goes: this is the leftover that removal showed on a real install.
	if _, err := os.Stat(config.Run); !os.IsNotExist(err) {
		t.Fatalf("remove left the socket folder behind: %v", err)
	}
	if _, err := os.Stat(workspace); err != nil {
		t.Fatalf("remove took the workspace with it: %v", err)
	}
	if _, err := os.Stat(filepath.Join(driver.StateDir(), sandbox.Name(workspace))); !os.IsNotExist(err) {
		t.Fatalf("remove left the sandbox's own folder behind: %v", err)
	}
	// Removing what is not there is already the wanted state.
	if err := driver.Remove(context.Background(), "acornd-absent"); err != nil {
		t.Fatalf("second remove: %v", err)
	}
}

// The sandbox's argv is one command that holds the workspace's view for as long as the sandbox
// lives: the mounts are decided once, and commands run inside it.
func TestBwrapSandboxArgvIsOneSandboxPerWorkspace(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Engine:      "bwrap",
		Workspace:   "/work/ws",
		Image:       "debian:stable-slim",
		Rootfs:      "/state/ws/rootfs",
		DataDir:     "/state/ws/home",
		Hidden:      "/home/me/.acornd",
		ReadOnly:    []string{"/home/me/.agents"},
		Bwrap:       "/usr/bin/bwrap",
		Supervisor:  "/install/acornd",
		Run:         "/state/ws/run",
		GuestRun:    sandbox.GuestRunDir,
		GuestSocket: sandbox.GuestSocketPath,
		Network:     sandbox.SandboxNetwork{Mode: "off"},
		IdleTimeout: sandbox.DefaultIdleTimeout,
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if argv[0] != "/usr/bin/bwrap" {
		t.Fatalf("argv starts with %q", argv[0])
	}
	for _, want := range []string{
		// The workspace's own image as `/`, as root inside a single mapping.
		"--bind /state/ws/rootfs /",
		"--uid 0 --gid 0",
		// A root still needs the machine's resolver, read-only.
		"--ro-bind /etc/resolv.conf /etc/resolv.conf",
		// The private home, the workspace at its own path, and the socket's folder on both sides.
		"--bind /state/ws/home /root",
		"--bind /work/ws /work/ws",
		"--bind /state/ws/run /run/acornd",
		"--ro-bind /home/me/.agents /home/me/.agents",
		// The supervisor is this binary, bound in, and it is what the sandbox runs.
		"--ro-bind /install/acornd /usr/local/bin/acornd",
		"-- /usr/local/bin/acornd internal sandbox-supervisor --socket /run/acornd/s.sock",
		// The same policy value the microVM engine is given: both engines answer "stop when idle"
		// the same way, and a kept-sandbox.Alive workspace asks for a timeout that never fires.
		"--idle-timeout 30m",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("argv should contain %q:\n%s", want, joined)
		}
	}
	// No egress: a namespace with no interfaces, and nothing of the machine's stack.
	if strings.Contains(joined, "--share-net") {
		t.Errorf("network off must not share a network namespace:\n%s", joined)
	}
}

// With egress the sandbox still gets a namespace of its own; pasta is what carries it, so the
// bubblewrap process shares pasta's namespace rather than the machine's.
func TestBwrapSandboxArgvSharesPastaForEgress(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Workspace:   "/work/ws",
		Rootfs:      "/state/ws/rootfs",
		DataDir:     "/state/ws/home",
		Bwrap:       "/usr/bin/bwrap",
		Supervisor:  "/install/acornd",
		Run:         "/state/ws/run",
		GuestRun:    sandbox.GuestRunDir,
		GuestSocket: sandbox.GuestSocketPath,
		Network: sandbox.SandboxNetwork{
			Mode: "pasta", Address: "10.0.2.15/24", Gateway: "10.0.2.2",
			Pasta: "/usr/bin/pasta",
		},
	}
	argv, err := driver.bootArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if argv[0] != "/usr/bin/pasta" {
		t.Fatalf("the boot argv starts with %q, want pasta", argv[0])
	}
	for _, want := range []string{
		// The machine's own loopback is not the workspace's, by either route pasta offers: the
		// automatic port forwarding mirrors every host listener into the sandbox, and the gateway
		// translation maps 10.0.2.2 onto the same loopback. A sandbox that reached 127.0.0.1:7777
		// would be talking to the acornd that runs it.
		"-t none -u none -T none -U none", "--no-map-gw",
		// The helper brings up eth0; without -I, pasta names the interface after the
		// machine's default one, which is not always eth0 (issue 87).
		"-I eth0",
		"-a 10.0.2.15 -n 24 -g 10.0.2.2",
		// pasta configures neither the address nor the route, so the sandbox does it from inside
		// the namespace pasta made: this binary over netlink, not a shell and not iproute2.
		"/install/acornd internal netns --address 10.0.2.15/24 --gateway 10.0.2.2",
		"/usr/bin/bwrap",
		"--share-net",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("boot argv should contain %q:\n%s", want, joined)
		}
	}
}

// A workspace limit is passed to systemd-run as a user scope around pasta, bubblewrap and the
// supervisor. No limit keeps the old direct argv with no wrapper and no cap.
func TestBwrapResourceLimitsWrapTheBootInASystemdScope(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Workspace:   "/work/ws",
		Rootfs:      "/state/ws/rootfs",
		DataDir:     "/state/ws/home",
		Bwrap:       "/usr/bin/bwrap",
		Supervisor:  "/install/acornd",
		Run:         "/state/ws/run",
		GuestRun:    sandbox.GuestRunDir,
		GuestSocket: sandbox.GuestSocketPath,
		Network:     sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName},
	}
	plain, err := driver.bootArgv(config)
	if err != nil {
		t.Fatalf("unlimited argv: %v", err)
	}
	if plain[0] != "/usr/bin/bwrap" || strings.Contains(strings.Join(plain, " "), "systemd-run") {
		t.Fatalf("an unlimited workspace must not be wrapped in a scope: %v", plain)
	}

	config.Memory = "512M"
	config.CPUs = 2
	argv, err := driver.bootArgv(config)
	if err != nil {
		t.Fatalf("limited argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if argv[0] != "/usr/bin/systemd-run" {
		t.Fatalf("a limited workspace should boot through systemd-run: %v", argv)
	}
	for _, want := range []string{
		"--user --scope", "--quiet", "--collect",
		"--property MemoryMax=536870912", "--property MemorySwapMax=0",
		"--property CPUQuota=200%",
		"-- /usr/bin/bwrap",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("boot argv should contain %q: %s", want, joined)
		}
	}

	// A CPU-only limit does not impose a memory cap or a swap belt.
	onlyCPU := config
	onlyCPU.Memory = ""
	argv, err = driver.bootArgv(onlyCPU)
	if err != nil {
		t.Fatalf("cpu-only argv: %v", err)
	}
	joined = strings.Join(argv, " ")
	if strings.Contains(joined, "MemoryMax") || strings.Contains(joined, "MemorySwapMax") {
		t.Errorf("a CPU-only limit must not add memory properties: %s", joined)
	}
	if !strings.Contains(joined, "CPUQuota=200%") {
		t.Errorf("CPU limit missing: %s", joined)
	}
}

func TestBwrapResourceLimitWithoutSystemdRunIsRefused(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	driver.look = func(name string) (string, error) {
		if name == "systemd-run" {
			return "", errors.New("not found")
		}
		return "/usr/bin/" + name, nil
	}
	config := bwrapConfig{
		Bwrap:       "/usr/bin/bwrap",
		Supervisor:  "/install/acornd",
		GuestRun:    sandbox.GuestRunDir,
		GuestSocket: sandbox.GuestSocketPath,
		Memory:      "512M",
	}
	_, err := driver.bootArgv(config)
	if !errors.Is(err, sandbox.ErrUnavailable) || !strings.Contains(err.Error(), "systemd-run") {
		t.Fatalf("a limit without systemd-run should be refused by name: %v", err)
	}
}

// The config records the two limits so the worker and a reader see what the sandbox may use,
// and changing either one requires the running sandbox to restart with a new scope.
func TestBwrapConfigRecordsLimitsAndRequiresARestartWhenTheyChange(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	workspace := t.TempDir()
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Memory: "512M", CPUs: 3}, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if config.Memory != "512M" || config.CPUs != 3 {
		t.Fatalf("config limits = %q / %d, want 512M / 3", config.Memory, config.CPUs)
	}
	same := sandbox.Policy{Workspace: workspace, Memory: "512M", CPUs: 3}
	if restart, err := driver.RestartRequired(context.Background(), same); err != nil || restart {
		t.Fatalf("same limits should not restart: %v %v", restart, err)
	}
	moreMemory := same
	moreMemory.Memory = "1G"
	if restart, err := driver.RestartRequired(context.Background(), moreMemory); err != nil || !restart {
		t.Fatalf("a new memory limit should restart: %v %v", restart, err)
	}
	moreCPU := same
	moreCPU.CPUs = 4
	if restart, err := driver.RestartRequired(context.Background(), moreCPU); err != nil || !restart {
		t.Fatalf("a new CPU limit should restart: %v %v", restart, err)
	}
	unlimited := sandbox.Policy{Workspace: workspace}
	if restart, err := driver.RestartRequired(context.Background(), unlimited); err != nil || !restart {
		t.Fatalf("clearing limits should restart: %v %v", restart, err)
	}
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Memory: "not-a-size"}, t.TempDir()); err == nil || !strings.Contains(err.Error(), "memory") {
		t.Fatalf("invalid memory should be refused before writing: %v", err)
	}
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, CPUs: -1}, t.TempDir()); err == nil || !strings.Contains(err.Error(), "cpus") {
		t.Fatalf("negative CPUs should be refused before writing: %v", err)
	}
}

// A socket path has a length limit, and the host side carries the workspace's name. That is a
// refusal with a sentence, not a kernel error passed through.
func TestBwrapRefusesASocketPathThatIsTooLong(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), strings.Repeat("very-long-folder-name/", 4))
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	driver, _ := testBwrap(t, dataDir)
	_, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}, t.TempDir())
	if err == nil {
		t.Skip("this machine's temp folder is short enough that the path fits")
	}
	if !strings.Contains(err.Error(), "too long") || !strings.Contains(err.Error(), "--state") {
		t.Fatalf("the refusal should name the limit and the way out: %v", err)
	}
}

// A created sandbox is a running sandbox: control's policy is "ensure created, then ensure
// running", so Create boots it and the engine reports it. A stopped one is listed as stopped, so
// the next attempt starts it instead of remaking it.
func TestBwrapHasALifecycleLikeEveryOtherEngine(t *testing.T) {
	// The bwrap tier runs this: it boots a real sandbox, and the mutation sweep runs the
	// package's tests once per mutant. A boot there is a job measured in minutes.
	if os.Getenv("ACORND_BWRAP_ONLY") == "" {
		t.Skip("the bwrap tier runs this: it boots a real sandbox")
	}
	if _, err := exec.LookPath("bwrap"); err != nil {
		t.Skip("no bubblewrap on this machine")
	}
	dataDir := t.TempDir()
	workspace := t.TempDir()
	driver := NewBwrap(dataDir).
		WithImageSource(sandboxtest.FakeImage).
		WithLookPath(func(name string) (string, error) {
			if path, err := exec.LookPath(name); err == nil {
				return path, nil
			}
			return "/usr/bin/" + name, nil
		})
	t.Cleanup(func() { _ = driver.Remove(context.Background(), sandbox.Name(workspace)) })
	if err := driver.Create(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		if strings.Contains(err.Error(), "user namespace") {
			t.Skipf("this machine will not make a user namespace: %v", err)
		}
		t.Fatalf("create: %v", err)
	}
	instances, err := driver.List(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(instances) != 1 || !instances[0].Running() {
		t.Fatalf("a created sandbox should be listed and running: %+v", instances)
	}
	if err := driver.Stop(context.Background(), sandbox.Name(workspace)); err != nil {
		t.Fatalf("stop: %v", err)
	}
	instances, _ = driver.List(context.Background())
	if len(instances) != 1 || instances[0].Running() {
		t.Fatalf("a stopped sandbox should be listed and not running: %+v", instances)
	}
	// The files are the point of stopping rather than removing.
	if _, err := os.Stat(filepath.Join(driver.StateDir(), sandbox.Name(workspace), "rootfs")); err != nil {
		t.Fatalf("stop took the workspace's root with it: %v", err)
	}
	if err := driver.Start(context.Background(), sandbox.Name(workspace), nil); err != nil {
		t.Fatalf("start after stop: %v", err)
	}
	instances, _ = driver.List(context.Background())
	if len(instances) != 1 || !instances[0].Running() {
		t.Fatalf("a restarted sandbox should be running: %+v", instances)
	}
	pid := driver.pid(sandbox.Name(workspace))
	if err := driver.Remove(context.Background(), sandbox.Name(workspace)); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if instances, _ := driver.List(context.Background()); len(instances) != 0 {
		t.Fatalf("a removed sandbox is gone: %+v", instances)
	}
	if pid > 0 && sandbox.Alive(pid) {
		t.Fatalf("remove left the sandbox process %d running", pid)
	}
}

func TestBwrapSubstitutesSecretsThroughItsProxy(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	if driver.SecretDelivery() != sandbox.DeliverySubstitute {
		t.Fatalf("delivery: %v, want substitute", driver.SecretDelivery())
	}
	// The values stay in the proxy control runs for this workspace. A worker that held them would
	// hand them to every command it spawned, a hook, and a crash report.
	if driver.SecretEnvInWorker() {
		t.Fatal("the worker must not carry a secret's value")
	}
	change, err := driver.SecretsChanged(context.Background(), "x", []sandbox.Secret{{Name: "K", Value: "v", Hosts: []string{"api.example.com"}}})
	if err != nil {
		t.Fatalf("change: %v", err)
	}
	if change.RestartRequired {
		t.Fatal("a grant swap under a running proxy should not need a restart")
	}
}

// A workspace with a proxy gets one port into its own loopback and a bundle it trusts. The two
// cases are asserted as arguments, because pasta and bubblewrap read the arguments and nothing
// else about this decision reaches them.
func TestABwrapWorkspaceWithASecretsProxyCarriesOnePortAndItsCA(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	base := bwrapConfig{
		Workspace:   "/work/ws",
		Rootfs:      "/state/ws/rootfs",
		DataDir:     "/state/ws/home",
		Bwrap:       "/usr/bin/bwrap",
		Supervisor:  "/install/acornd",
		Run:         "/state/ws/run",
		GuestRun:    sandbox.GuestRunDir,
		GuestSocket: sandbox.GuestSocketPath,
		Network: sandbox.SandboxNetwork{
			Mode: "pasta", Address: "10.0.2.15/24", Gateway: "10.0.2.2",
			Pasta: "/usr/bin/pasta",
		},
	}

	withProxy := base
	withProxy.SecretProxy = &sandbox.SandboxSecretProxy{
		URL: "http://acornd:a-token@127.0.0.1:41234", BundleFile: "/state/ws/ca-bundle.pem",
		Bundle: sandbox.GuestCABundle, CertFile: "/state/ws/proxy-ca.crt", Port: 41234,
	}
	withProxy.RootMode = "overlay"
	argv, err := driver.bootArgv(withProxy)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if !strings.Contains(joined, "-t none -u none -T 41234 -U none") {
		t.Errorf("pasta should carry exactly the proxy's port:\n%s", joined)
	}
	for _, bind := range []string{
		"--ro-bind /state/ws/proxy-ca.crt " + sandbox.GuestCACert,
		"--ro-bind /state/ws/ca-bundle.pem " + sandbox.GuestCASeed,
	} {
		if !strings.Contains(joined, bind) {
			t.Errorf("missing %q:\n%s", bind, joined)
		}
	}
	// A bind on the system bundle would make update-ca-certificates fail.
	if strings.Contains(joined, sandbox.GuestCABundle) {
		t.Errorf("the system bundle should be a real file:\n%s", joined)
	}

	// The machine's own root is read-only, so there the bundle is bound whole.
	onHostRoot := withProxy
	onHostRoot.RootMode, onHostRoot.Rootfs = "", ""
	argv, err = driver.bootArgv(onHostRoot)
	if err != nil || !strings.Contains(strings.Join(argv, " "), "--ro-bind /state/ws/ca-bundle.pem "+sandbox.GuestCABundle) {
		t.Errorf("host root: %v %v", argv, err)
	}

	without, err := driver.bootArgv(base)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	plain := strings.Join(without, " ")
	if !strings.Contains(plain, "-t none -u none -T none -U none") {
		t.Errorf("a workspace with no proxy should forward nothing:\n%s", plain)
	}
	if strings.Contains(plain, "ca-bundle.pem") {
		t.Errorf("a workspace with no proxy has no bundle to bind:\n%s", plain)
	}
}

// The trust bundle is the image's own roots and this install's CA, in that order: a client that
// trusted only the proxy would lose every other TLS connection a command makes.
func TestTheTrustBundleIsTheImagesRootsAndThisInstallsCA(t *testing.T) {
	rootfs := t.TempDir()
	if err := os.MkdirAll(filepath.Join(rootfs, "etc/ssl/certs"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(rootfs, sandbox.GuestCABundle), []byte("-- an image root --"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	path := filepath.Join(t.TempDir(), "bundle.pem")
	if err := sandbox.WriteTrustBundle(path, sandbox.ImageRoots(rootfs), []byte("-- this install's CA --")); err != nil {
		t.Fatalf("bundle: %v", err)
	}
	bundle, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	want := "-- an image root --\n-- this install's CA --\n"
	if string(bundle) != want {
		t.Errorf("bundle is %q, want %q", bundle, want)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o644 {
		t.Errorf("the bundle is %v, and a client inside has to read it: %v", info, err)
	}
}

// The nested microVM tier: the host's engine, the host's store, and a real microVM inside a
// bwrap sandbox with the devices and caps a workspace gets by default. It is in the sandbox
// tier because it boots a real microVM; the fast suite skips it with -short.
//
// The switch is the one the rest of the live suite already asks for, and this test has a reason
// they do not: the mutation sweep runs this package once per mutant, so a boot here is a boot in
// every one of several hundred passes. It used to ask the machine instead of the caller — "is
// bubblewrap installed" — which was right for as long as the runner image shipped none. The
// 26.04 image ships one, the sweep started booting microVMs, and the boot aborted on a /dev/kvm
// the job had no reason to make readable; the abort reached the report as a mutation survivor.
func TestBwrapDoesNotClaimNestingWithoutKVM(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	support := driver.Nesting(context.Background())
	if support.Available {
		t.Fatal("bwrap claims a hypervisor can start without a /dev/kvm to bind")
	}
	if !strings.Contains(support.Reason, "/dev/kvm") {
		t.Fatalf("reason %q does not say what is missing", support.Reason)
	}
}

func TestBwrapConfigRecordsNestedFromTheParent(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	t.Setenv(sandbox.NestedEnv, "1")
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: t.TempDir()}, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if !config.Nested {
		t.Fatal("a bwrap engine inside a parent sandbox must record that it is nested")
	}
}

func TestBwrapConfigRecordsAWorkspaceThatMustNotNest(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: t.TempDir(), DisableVMNesting: true}, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if !config.DisableNesting {
		t.Fatal("a workspace that disables nesting wrote a config that allows it")
	}
}

func TestBwrapClaimsNestingWhenKVMIsBound(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	kvm := filepath.Join(t.TempDir(), "kvm")
	if err := os.WriteFile(kvm, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	driver.WithDevicePaths("", kvm)
	if support := driver.Nesting(context.Background()); !support.Available {
		t.Fatalf("a machine with /dev/kvm should be able to nest: %+v", support)
	}
}

func TestBwrapPrepareWritesTheCurrentConfig(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	policy := sandbox.Policy{Workspace: t.TempDir(), Devices: true}
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	config, err := driver.readConfig(sandbox.Name(policy.Workspace))
	if err != nil {
		t.Fatalf("read the config Prepare wrote: %v", err)
	}
	if !config.Devices {
		t.Fatal("Prepare wrote a config without the device grant")
	}
}

// pasta's forward and the trust bundle are argv at boot. A sandbox that started before its proxy
// existed cannot be repaired by rewriting the file; adding the first proxy, removing the last, or
// moving its port has to restart the sandbox. A rotation keeps the same listener and port.
func TestBwrapRestartsOnlyWhenTheProxyForwardChanges(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	workspace := t.TempDir()
	name := sandbox.Name(workspace)
	write := func(proxy *sandbox.SandboxSecretProxy) {
		t.Helper()
		raw, err := json.Marshal(bwrapConfig{Workspace: workspace, SecretProxy: proxy})
		if err != nil {
			t.Fatal(err)
		}
		path := driver.configPath(name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte("-----BEGIN CERTIFICATE-----\ndGhlIENB\n-----END CERTIFICATE-----\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	policy := func(port int) sandbox.Policy {
		return sandbox.Policy{Workspace: workspace, SecretProxy: &sandbox.SecretProxy{
			URL: fmt.Sprintf("http://acornd:token@127.0.0.1:%d", port), CAFile: ca,
		}}
	}

	write(nil)
	if restart, err := driver.RestartRequired(context.Background(), sandbox.Policy{Workspace: workspace}); err != nil || restart {
		t.Fatalf("no proxy on either side is not a restart: %v, %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), policy(21606)); err != nil || !restart {
		t.Fatalf("the first proxy needs the sandbox started again: %v, %v", restart, err)
	}

	booted := policy(21606)
	record, err := sandbox.SecretProxyFor(&booted, t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	write(record)
	if restart, err := driver.RestartRequired(context.Background(), policy(21606)); err != nil || restart {
		t.Fatalf("the same forward is a live rotation: %v, %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), policy(21607)); err != nil || !restart {
		t.Fatalf("a moved forward needs a new sandbox: %v, %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), sandbox.Policy{Workspace: workspace}); err != nil || !restart {
		t.Fatalf("removing the last proxy needs the forward taken away: %v, %v", restart, err)
	}
}

func TestBwrapBindsDevicesAndGrantsNestedEnginesTheCaps(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	tun := filepath.Join(t.TempDir(), "tun")
	kvm := filepath.Join(t.TempDir(), "kvm")
	for _, path := range []string{tun, kvm} {
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	driver.WithDevicePaths(tun, kvm)
	policy := sandbox.Policy{Workspace: t.TempDir(), Devices: true}
	config, err := driver.writeConfig(t.Context(), policy, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if !config.Devices {
		t.Fatal("the config forgot the device grant")
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		"--dev-bind " + tun + " " + tun,
		"--dev-bind " + kvm + " " + kvm,
		"--cap-add ALL",
		"--setenv " + sandbox.NestedEnv + " 1",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("argv does not contain %q: %v", want, argv)
		}
	}
}

func TestBwrapNestedEgressReusesPastaUserNamespace(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Bwrap:       "/usr/bin/bwrap",
		Rootfs:      "/rootfs",
		Network:     sandbox.SandboxNetwork{Mode: "pasta", Address: sandbox.SandboxAddress, Gateway: sandbox.SandboxGateway, Pasta: "/usr/bin/pasta"},
		Nested:      true,
		DataDir:     "/home",
		Workspace:   "/work",
		Run:         "/run",
		GuestRun:    sandbox.GuestRunDir,
		Supervisor:  "/usr/local/bin/acornd",
		GuestSocket: sandbox.GuestSocketPath,
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if strings.Contains(joined, "--unshare-all") {
		t.Error("a nested sandbox with egress must not unshare a user namespace of its own")
	}
	if strings.Contains(joined, "--uid 0") || strings.Contains(joined, "--gid 0") {
		t.Error("a nested sandbox with egress runs in pasta's root, so it must not remap the uid")
	}
	for _, want := range []string{"--unshare-pid", "--unshare-uts", "--unshare-ipc", "--unshare-cgroup", "--share-net"} {
		if !strings.Contains(joined, want) {
			t.Errorf("argv does not contain %q: %v", want, argv)
		}
	}
}

// The same question as above, with the network off: a nested sandbox still runs in the user
// namespace its parent made, because asking for one of its own is refused at the uid map when the
// parent holds CAP_SYS_ADMIN and no CAP_SETUID. "Off" is an empty network namespace, not the
// parent's, or the policy would say off and the sandbox would still have the workspace's egress.
func TestBwrapNestedWithoutEgressReusesTheUserNamespace(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Bwrap:       "/usr/bin/bwrap",
		Rootfs:      "/rootfs",
		Network:     sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName},
		Nested:      true,
		DataDir:     "/home",
		Workspace:   "/work",
		Run:         "/run",
		GuestRun:    sandbox.GuestRunDir,
		Supervisor:  "/usr/local/bin/acornd",
		GuestSocket: sandbox.GuestSocketPath,
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if strings.Contains(joined, "--unshare-all") {
		t.Error("a nested sandbox must not unshare a user namespace of its own")
	}
	if strings.Contains(joined, "--uid 0") || strings.Contains(joined, "--gid 0") {
		t.Error("a nested sandbox runs in its parent's root, so it must not remap the uid")
	}
	for _, want := range []string{"--unshare-pid", "--unshare-uts", "--unshare-ipc", "--unshare-cgroup", "--unshare-net"} {
		if !strings.Contains(joined, want) {
			t.Errorf("argv does not contain %q: %v", want, argv)
		}
	}
	if strings.Contains(joined, "--share-net") {
		t.Error("a sandbox with no egress must not share its parent's network")
	}
}

// The unit test above pins the argv; this runs it against the parent a nested acornd actually has.
// Measured inside pasta on Debian 13, bubblewrap 0.12.0: the process is uid 0 with CAP_SYS_ADMIN,
// CAP_NET_ADMIN and CAP_NET_BIND_SERVICE and no CAP_SETUID. `--unshare-all --uid 0` therefore dies
// with "setting up uid map: Operation not permitted", while the reuse path starts and leaves the
// sandbox a network namespace with nothing in it but loopback.
func TestANestedSandboxWithNoEgressStartsInsidePasta(t *testing.T) {
	if os.Getenv("ACORND_BWRAP_ONLY") == "" {
		// Not a capability of this package's suite: pasta nests one user namespace inside another,
		// which a machine that restricts unprivileged user namespaces refuses, so this runs where
		// the bwrap tier has set the host up for it (make test-bwrap).
		t.Skip("the bwrap tier runs this: it needs the machine's user-namespace switch")
	}
	bwrap, err := exec.LookPath("bwrap")
	if err != nil {
		t.Skip("no bubblewrap on this machine")
	}
	pasta, err := exec.LookPath("pasta")
	if err != nil {
		t.Skip("no pasta on this machine")
	}
	if _, err := os.Stat("/dev/net/tun"); err != nil {
		t.Skip("no /dev/net/tun to hand pasta")
	}
	if err := NewBwrap(t.TempDir()).Usable(); err != nil {
		t.Skipf("this machine will not make a user namespace: %v", err)
	}

	config := bwrapConfig{Nested: true, Network: sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName}}
	inner := append([]string{bwrap, "--ro-bind", "/", "/", "--proc", "/proc"}, isolationArgs(config)...)
	inner = append(inner, "--", "/bin/sh", "-c",
		`test "$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ')" = lo`)

	// pasta is the parent the fix is about: it makes the user namespace a nested acornd lives in,
	// and its sandbox holds the capabilities named above. Running it directly is also what a
	// gateway does, so this needs no outer bubblewrap of its own.
	argv := append([]string{
		"-q", "-t", "none", "-u", "none", "-T", "none", "-U", "none", "--no-map-gw", "--",
	}, inner...)
	if output, err := exec.Command(pasta, argv...).CombinedOutput(); err != nil {
		t.Fatalf("a nested sandbox with no egress did not start: %v\n%s\nargv: %q", err, output, argv)
	}
}

// A workspace that disables nesting is a leaf: its sandbox has a user namespace of its own, and the
// kernel is told to refuse another one inside it. --disable-userns is refused without an explicit
// --unshare-user — it checks the flag, not the --unshare-all bundle — and
// --assert-userns-disabled makes a kernel that cannot install the filter fail the boot.
func TestBwrapLeafSandboxRefusesAnotherUserNamespace(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Bwrap:          "/usr/bin/bwrap",
		Rootfs:         "/rootfs",
		Network:        sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName},
		DisableNesting: true,
		DataDir:        "/home",
		Workspace:      "/work",
		Run:            "/run",
		GuestRun:       sandbox.GuestRunDir,
		Supervisor:     "/usr/local/bin/acornd",
		GuestSocket:    sandbox.GuestSocketPath,
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		"--unshare-all",
		"--unshare-user", "--disable-userns", "--assert-userns-disabled",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("argv does not contain %q: %v", want, argv)
		}
	}
}

// A nested sandbox cannot carry the flag: bubblewrap refuses --disable-userns without
// --unshare-user, and a nested sandbox must not unshare one (ADR 0030). Its parent's policy
// decided, and a parent that is a leaf never starts a nested sandbox at all.
func TestBwrapNestedSandboxIsNotToldToDisableUserns(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Bwrap:          "/usr/bin/bwrap",
		Rootfs:         "/rootfs",
		Network:        sandbox.SandboxNetwork{Mode: "pasta"},
		Nested:         true,
		DisableNesting: true,
		DataDir:        "/home",
		Workspace:      "/work",
		Run:            "/run",
		GuestRun:       sandbox.GuestRunDir,
		Supervisor:     "/usr/local/bin/acornd",
		GuestSocket:    sandbox.GuestSocketPath,
	}
	argv, err := driver.sandboxArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	for _, unwanted := range []string{"--unshare-user", "--disable-userns", "--assert-userns-disabled"} {
		if strings.Contains(joined, unwanted) {
			t.Errorf("a nested sandbox was given %q: %v", unwanted, argv)
		}
	}
}

// The unit tests above pin the argv; this checks the kernel agrees. The control is the same
// sandbox without the flag: where that one already refuses a nested namespace, the machine has
// nothing to prove and the test skips.
func TestALeafSandboxRefusesAUserNamespaceInsideIt(t *testing.T) {
	if os.Getenv("ACORND_BWRAP_ONLY") == "" {
		t.Skip("the bwrap tier runs this: it needs the machine's user-namespace switch")
	}
	bwrap, err := exec.LookPath("bwrap")
	if err != nil {
		t.Skip("no bubblewrap on this machine")
	}
	if _, err := exec.LookPath("unshare"); err != nil {
		t.Skip("no unshare on this machine")
	}
	if err := NewBwrap(t.TempDir()).Usable(); err != nil {
		t.Skipf("this machine will not make a user namespace: %v", err)
	}
	run := func(disable bool) ([]byte, error) {
		config := bwrapConfig{DisableNesting: disable, Network: sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName}}
		argv := append([]string{"--ro-bind", "/", "/", "--proc", "/proc"}, isolationArgs(config)...)
		argv = append(argv, "--", "/bin/sh", "-c", "unshare -Ur true")
		return exec.Command(bwrap, argv...).CombinedOutput()
	}
	if output, err := run(false); err != nil {
		t.Skipf("this machine will not make a nested user namespace anyway: %v\n%s", err, output)
	}
	if output, err := run(true); err == nil {
		t.Fatalf("a leaf sandbox let a user namespace in: %s", output)
	}
}

func TestAPastaThatCannotMapItsUserNamespaceIsRefused(t *testing.T) {
	script := filepath.Join(t.TempDir(), "pasta")
	body := "#!/bin/sh\necho \"Couldn't configure user mappings\" >&2\nexit 0\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := sandbox.ProbePastaWithin(script, time.Second); err == nil {
		t.Fatal("pasta exited 0 but never made its user namespace; the probe must refuse it")
	}
}

// The program the probe hands pasta is the point of the probe: `/bin/true` is exactly what an
// AppArmor profile for pasta allows, so a probe that ran it said the network worked while every
// sandbox with one refused to start the supervisor. This asks for the same binary a sandbox does.
func TestThePastaProbeHandsPastaThisBinaryAndNotBinTrue(t *testing.T) {
	args := probePastaArgs(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// The separator, then the program and its one argument.
	if len(args) < 3 {
		t.Fatalf("pasta was given %v", args)
	}
	if args[len(args)-2] != executable || args[len(args)-1] != "help" {
		t.Errorf("the probe should run %s help, got %v", executable, args[len(args)-2:])
	}
	for _, argument := range args {
		if argument == "/bin/true" {
			t.Fatalf("the probe still runs /bin/true, which an AppArmor profile for pasta allows: %v", args)
		}
	}
}

// pasta names the interface and the netns helper brings it up by name, from two constants in two
// packages that may not import each other. A difference fails every sandbox with a network, and
// only in the bwrap tier (issue 87), so it fails here instead.
func TestPastaNamesTheInterfaceTheNetnsHelperBringsUp(t *testing.T) {
	if sandbox.SandboxInterface != netns.Interface {
		t.Fatalf("pasta is given -I %q but the netns helper brings up %q", sandbox.SandboxInterface, netns.Interface)
	}
}

// The probe makes the same interface a sandbox does. On a machine whose default interface is not
// eth0, a probe without -I would pass while every sandbox failed to find eth0 (issue 87).
func TestThePastaProbeNamesTheInterfaceEth0(t *testing.T) {
	if joined := strings.Join(probePastaArgs(t), " "); !strings.Contains(joined, "-I eth0 ") {
		t.Errorf("the probe should name pasta's interface eth0: %s", joined)
	}
}

// probePastaArgs runs the probe against a pasta that only writes down what it was given.
func probePastaArgs(t *testing.T) []string {
	t.Helper()
	dir := t.TempDir()
	record := filepath.Join(dir, "argv")
	script := filepath.Join(dir, "pasta")
	body := "#!/bin/sh\nprintf '%s\\n' \"$@\" > " + record + "\nexit 0\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := sandbox.ProbePastaWithin(script, time.Second); err != nil {
		t.Fatalf("the probe: %v", err)
	}
	raw, err := os.ReadFile(record)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(raw)), "\n")
}

// pasta refusing to start the program it was given is its own sentence, and exit 0 does not make
// it a working network: the narrowed AppArmor profile is the cause a person needs named.
func TestAPastaThatCannotStartTheProgramItIsGivenIsRefused(t *testing.T) {
	script := filepath.Join(t.TempDir(), "pasta")
	body := "#!/bin/sh\necho \"Failed to start command or shell: Permission denied\" >&2\nexit 0\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	err := sandbox.ProbePastaWithin(script, time.Second)
	if err == nil {
		t.Fatal("pasta could not start the supervisor; the probe must refuse it")
	}
	if !strings.Contains(err.Error(), "/usr/bin") || !strings.Contains(err.Error(), "acornd setup") {
		t.Errorf("the refusal should name the profile and the fix: %v", err)
	}
}

func TestBwrapIsARealEngineOfTheSeam(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	if !driver.Isolated() {
		t.Fatal("bwrap reported unisolated")
	}
	if driver.Name() != "bwrap" {
		t.Fatalf("name %q", driver.Name())
	}
	if !strings.Contains(strings.Join(driver.Env(), " "), "ACORND_BWRAP_STATE="+driver.StateDir()) {
		t.Fatalf("env does not point the worker at the configs: %v", driver.Env())
	}
	// The seam's own list has to offer it, or a workspace cannot choose it.
	if !sandbox.ValidEngine("bwrap") {
		t.Fatal("bwrap is not a named engine")
	}
	if _, err := sandbox.Engine(t.TempDir(), "", "bwrap"); err != nil {
		t.Fatalf("sandbox.Engine(bwrap): %v", err)
	}
}

// The real binary, when this machine has one. It is a sliver of the worker's suite: it proves
// the probe and the version read a real bubblewrap, which the fake cannot.
func TestBwrapRealBinary(t *testing.T) {
	if _, err := exec.LookPath("bwrap"); err != nil {
		t.Skip("no bubblewrap on this machine")
	}
	driver := NewBwrap(t.TempDir())
	if version := driver.Version(); version == "" {
		t.Fatal("no version from a real binary")
	}
	if err := driver.Usable(); err != nil {
		t.Skipf("this machine will not make a user namespace: %v", err)
	}
}

// A machine that resolves through a loopback address cannot hand that address to a sandbox:
// 127.0.0.1 in there is the sandbox's own loopback. The measured symptom is an `apt-get update`
// that works on the host and fails inside.
func TestBwrapBindsUpstreamResolversWhenTheMachineUsesALoopbackOne(t *testing.T) {
	dir := t.TempDir()
	host := filepath.Join(dir, "host-resolv.conf")
	upstream := filepath.Join(dir, "upstream-resolv.conf")
	if err := os.WriteFile(host, []byte("nameserver 127.0.0.53\nsearch example.test\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(upstream, []byte("nameserver 100.100.100.100\nnameserver 1.1.1.1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	driver := NewBwrap(t.TempDir())
	driver.resolver = sandbox.ResolverFiles{Host: host, Upstream: upstream}
	workspace := filepath.Join(dir, "state", "acornd-test")
	got, err := sandbox.ResolverFileFor(driver.resolver, workspace)
	if err != nil {
		t.Fatalf("resolver: %v", err)
	}
	if got == "" || got == host {
		t.Fatalf("the machine's loopback resolver was bound: %q", got)
	}
	bound, err := os.ReadFile(got)
	if err != nil {
		t.Fatalf("the file to bind: %v", err)
	}
	if !strings.Contains(string(bound), "100.100.100.100") {
		t.Fatalf("the bound file should carry the machine's upstreams, got %q", bound)
	}
}

func TestBwrapBindsTheMachinesOwnResolverWhenItIsUsable(t *testing.T) {
	dir := t.TempDir()
	host := filepath.Join(dir, "host-resolv.conf")
	if err := os.WriteFile(host, []byte("nameserver 192.0.2.53\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	driver := NewBwrap(t.TempDir())
	driver.resolver = sandbox.ResolverFiles{Host: host, Upstream: filepath.Join(dir, "absent")}
	got, err := sandbox.ResolverFileFor(driver.resolver, filepath.Join(dir, "state", "acornd-test"))
	if err != nil {
		t.Fatalf("resolver: %v", err)
	}
	if got != "" {
		t.Fatalf("a usable resolver needs no copy, got %q", got)
	}
	// And the argv falls back to the machine's own file.
	if resolverOrHost(bwrapConfig{}) != "/etc/resolv.conf" {
		t.Fatal("the fallback is the machine's own resolver file")
	}
}

// A workspace that asked to be kept sandbox.Alive keeps the value that says so: the default is only for a
// policy that named nothing.
func TestBwrapKeepsTheIdleTimeoutAPolicyNames(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	workspace := t.TempDir()
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, IdleTimeout: sandbox.KeptAliveIdleTimeout}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	config, err := driver.readConfig(sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if config.IdleTimeout != sandbox.KeptAliveIdleTimeout {
		t.Fatalf("idle timeout: %q, want %q", config.IdleTimeout, sandbox.KeptAliveIdleTimeout)
	}
}

// A workspace with no private-networks grant is given routes that refuse them, and pasta carries
// its DNS, so nothing about the machine's own networks is reachable from inside.
func TestBwrapRefusesPrivateNetworksWithoutAGrant(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Workspace: "/work/ws", Rootfs: "/state/ws/rootfs", DataDir: "/state/ws/home",
		Bwrap: "/usr/bin/bwrap", Supervisor: "/install/acornd",
		Run: "/state/ws/run", GuestRun: sandbox.GuestRunDir, GuestSocket: sandbox.GuestSocketPath,
		Network: sandbox.SandboxNetwork{
			Mode: "pasta", Address: "10.0.2.15/24", Gateway: "10.0.2.2",
			Pasta: "/usr/bin/pasta",
		},
	}
	argv, err := driver.bootArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		// The flag asks for the routes; the list itself lives where the routes are installed, so
		// this asserts the request rather than repeating the list in a second place.
		"acornd internal netns --address 10.0.2.15/24 --gateway 10.0.2.2 --refuse-private",
		"--dns-forward 10.0.2.3",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("a sandbox without a grant should carry %q:\n%s", want, joined)
		}
	}
}

// A workspace that asked for private networks gets the machine's networks and the machine's
// resolver: the grant is the difference, and it is visible in the argv.
func TestBwrapAGrantReachesPrivateNetworks(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	config := bwrapConfig{
		Workspace: "/work/ws", Rootfs: "/state/ws/rootfs", DataDir: "/state/ws/home",
		Bwrap: "/usr/bin/bwrap", Supervisor: "/install/acornd",
		Run: "/state/ws/run", GuestRun: sandbox.GuestRunDir, GuestSocket: sandbox.GuestSocketPath,
		Network: sandbox.SandboxNetwork{
			Mode: "pasta", Address: "10.0.2.15/24", Gateway: "10.0.2.2",
			Pasta: "/usr/bin/pasta", Private: true,
		},
	}
	argv, err := driver.bootArgv(config)
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	if strings.Contains(joined, "--refuse-private") {
		t.Errorf("a granted workspace should have no refused ranges:\n%s", joined)
	}
	if strings.Contains(joined, "--dns-forward") {
		t.Errorf("a granted workspace reads the machine's resolver, not pasta's:\n%s", joined)
	}
}

// The sandbox's resolver file is written by acornd when the machine's is unreachable from
// inside: pasta's address, forwarded to the machine's own resolver.
func TestBwrapWritesTheResolverItsNetworkCanReach(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	workspace := t.TempDir()
	name := sandbox.Name(workspace)
	path, err := sandbox.ResolveResolvFor(driver.workspaceDir(name), driver.resolver, "pasta", false)
	if err != nil {
		t.Fatalf("resolver: %v", err)
	}
	if path == "" {
		t.Fatal("a sandbox without a grant should read a file of its own")
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(content), "nameserver "+sandbox.SandboxDNS) {
		t.Fatalf("the resolver should name pasta's forwarder, got %q", content)
	}
}

// The egress probe answers the question a start will ask: can pasta make a namespace here. It is
// not a version check, and its refusal names the fix the way every other refusal does.
func TestBwrapEgressProbeSaysWhatToDo(t *testing.T) {
	// No pasta at all: the package is the fix.
	driver := NewBwrap(t.TempDir()).
		WithLookPath(func(string) (string, error) { return "", errors.New("not found") })
	if err := driver.Egress(); err == nil || !strings.Contains(err.Error(), "apt install passt") {
		t.Fatalf("no pasta: %v, want the package that provides it", err)
	}
	// pasta present but unable to make a namespace: the kernel policy is the fix, so the probe
	// has to fail rather than ask for a version.
	driver = NewBwrap(t.TempDir()).
		WithLookPath(func(string) (string, error) { return "/usr/bin/pasta", nil })
	driver.pasta = func(string) error { return errors.New("setting up user namespace: Operation not permitted") }
	if err := driver.Egress(); err == nil || !strings.Contains(err.Error(), "Operation not permitted") {
		t.Fatalf("a refused namespace should be passed through with its reason: %v", err)
	}
}

// The sandbox's own processes are started with three variables, not with the gateway's environment.
// What they inherited instead was everything acornd was started with, and a command inside could
// read it at /proc/<pid>/environ: a workspace is not where the machine's credentials live.
func TestTheSandboxProcessGetsItsOwnEnvironment(t *testing.T) {
	t.Parallel()
	env := sandboxProcessEnv(bwrapConfig{DataDir: "/state/ws/home"})
	want := []string{"PATH=" + sandbox.ProcessPath, "HOME=/state/ws/home", "LANG=C.UTF-8"}
	if !slices.Equal(env, want) {
		t.Errorf("the sandbox's environment is %q, want %q", env, want)
	}
	if strings.Contains(strings.Join(env, " "), "ACORND") {
		t.Errorf("nothing of this install should reach the sandbox's own environment: %q", env)
	}
	if empty := sandboxProcessEnv(bwrapConfig{}); empty[1] != "HOME=/" {
		t.Errorf("a config with no home still needs one: %q", empty)
	}
}

// --clearenv comes first. bubblewrap applies its flags in order, and the devices a sandbox was
// granted add --setenv flags of their own — a clear after them would clear what they set.
func TestTheSandboxArgvClearsTheEnvironmentFirst(t *testing.T) {
	t.Parallel()
	driver, _ := testBwrap(t, t.TempDir())
	argv, err := driver.sandboxArgv(bwrapConfig{
		Bwrap: "/usr/bin/bwrap", Workspace: "/work/ws", DataDir: "/state/ws/home",
		Run: "/state/ws/run", GuestRun: sandbox.GuestRunDir, GuestSocket: sandbox.GuestSocketPath,
		Supervisor: "/install/acornd",
	})
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	if len(argv) < 2 || argv[1] != "--clearenv" {
		t.Fatalf("the sandbox's argv should clear the environment before anything sets one: %q", argv)
	}
}

// A youki container is nested but cannot make namespaces: it holds CAP_SETFCAP for the uid map and
// no CAP_SYS_ADMIN for anything else. The sandbox still records itself as nested (the worker reads
// that), but bubblewrap asks for a user namespace of its own, which is the one thing that
// capability makes possible. Without this a nested acornd in a youki workspace dies at
// "Creating new namespace failed: Operation not permitted".
func TestANestedSandboxWithoutSysAdminKeepsAUserNamespaceOfItsOwn(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	for _, network := range []sandbox.SandboxNetwork{
		{Mode: sandbox.NetworkOffName},
		{Mode: "pasta", Address: sandbox.SandboxAddress, Gateway: sandbox.SandboxGateway, Pasta: "/usr/bin/pasta"},
	} {
		config := bwrapConfig{
			Bwrap:            "/usr/bin/bwrap",
			Rootfs:           "/rootfs",
			Network:          network,
			Nested:           true,
			OwnUserNamespace: true,
			DataDir:          "/home",
			Workspace:        "/work",
			Run:              "/run",
			GuestRun:         sandbox.GuestRunDir,
			Supervisor:       "/usr/local/bin/acornd",
			GuestSocket:      sandbox.GuestSocketPath,
		}
		argv, err := driver.sandboxArgv(config)
		if err != nil {
			t.Fatalf("argv: %v", err)
		}
		joined := strings.Join(argv, " ")
		for _, want := range []string{"--unshare-all", "--uid 0", "--gid 0"} {
			if !strings.Contains(joined, want) {
				t.Errorf("a nested sandbox without CAP_SYS_ADMIN needs %q: %v", want, argv)
			}
		}
		if network.Mode == sandbox.NetworkOffName && strings.Contains(joined, "--share-net") {
			t.Errorf("a sandbox with no egress must not share its parent's network: %v", argv)
		}
		if network.Mode != sandbox.NetworkOffName && !strings.Contains(joined, "--share-net") {
			t.Errorf("a sandbox with egress must share pasta's network: %v", argv)
		}
	}
}

// bwrap substitutes through the proxy control runs for it: the placeholder is in the command's
// environment, and control owns the listener the forward points at.
func TestBwrapSubstitutesThroughAControlProxy(t *testing.T) {
	if !NewBwrap(t.TempDir()).SecretProxyInControl() {
		t.Error("bwrap substitutes through the proxy control runs for it")
	}
}

// The overlay root is one mount over the shared base and this workspace's upper. The argv has to
// name the lower, the upper and the work dir, and must not also bind a copied tree.
func TestBwrapOverlayRootMountsTheBaseAndUpper(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	driver.overlay = func(context.Context, string) bool { return true }
	workspace := t.TempDir()
	policy := sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}
	config, err := driver.writeConfig(t.Context(), policy, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if config.RootMode != "overlay" || config.Rootfs != "" {
		t.Fatalf("root = %q / %q, want an overlay", config.RootMode, config.Rootfs)
	}
	if config.Base == "" || config.Upper == "" || config.Work == "" {
		t.Fatalf("the overlay names %q / %q / %q", config.Base, config.Upper, config.Work)
	}
	joined := strings.Join(driver.mountArgs(config), " ")
	want := "--overlay-src " + config.Base + " --overlay " + config.Upper + " " + config.Work + " /"
	if !strings.Contains(joined, want) {
		t.Errorf("mount args do not carry %q:\n%s", want, joined)
	}
	if strings.Contains(joined, "--bind "+config.Rootfs+" /") {
		t.Errorf("an overlay root must not also bind a copy:\n%s", joined)
	}
}

// A machine whose probe says no keeps the copy: the same argv a workspace had before the overlay.
func TestBwrapWithoutOverlayBindsTheCopy(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	driver.overlay = func(context.Context, string) bool { return false }
	workspace := t.TempDir()
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if config.RootMode != "copy" || config.Base != "" || config.Rootfs == "" {
		t.Fatalf("root = %+v, want a copy", config)
	}
	joined := strings.Join(driver.mountArgs(config), " ")
	if !strings.Contains(joined, "--bind "+config.Rootfs+" /") {
		t.Errorf("the copy is not bound at /:\n%s", joined)
	}
	if strings.Contains(joined, "--overlay") {
		t.Errorf("a copy must not ask for an overlay:\n%s", joined)
	}
}

// The probe is the same mount the sandbox will use, with a throwaway upper and the machine's root
// as the lower. A fake runner records it, so the argv is pinned without a kernel.
func TestBwrapOverlayProbeRunsTheEngine(t *testing.T) {
	driver, runner := testBwrap(t, t.TempDir())
	driver.overlay = driver.overlaySupported
	if !driver.overlayEnabled(t.Context(), "debian:stable-slim") {
		t.Fatal("a probe that exits 0 should say the machine can overlay")
	}
	found := false
	for _, call := range runner.calls {
		joined := strings.Join(call, " ")
		if strings.Contains(joined, "--overlay-src /") && strings.Contains(joined, "--overlay ") {
			found = true
		}
	}
	if !found {
		t.Fatalf("the probe did not mount an overlay: %v", runner.calls)
	}
}

// Removing an overlay sandbox takes the delta and leaves the shared base for the next workspace.
func TestBwrapRemoveTakesTheUpperAndLeavesTheBase(t *testing.T) {
	driver, _ := testBwrap(t, t.TempDir())
	driver.overlay = func(context.Context, string) bool { return true }
	workspace := t.TempDir()
	policy := sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}
	config, err := driver.writeConfig(t.Context(), policy, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	name := sandbox.Name(workspace)
	if err := driver.Remove(context.Background(), name); err != nil {
		t.Fatalf("remove: %v", err)
	}
	for _, path := range []string{config.Upper, config.Work} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Errorf("remove left %s: %v", path, err)
		}
	}
	if info, err := os.Stat(config.Base); err != nil || !info.IsDir() {
		t.Errorf("remove took the shared base %s: %v", config.Base, err)
	}
}

// The real probe, on the machine that runs the tier: the image base and bubblewrap either mount
// an overlay or they do not. A machine without the capability skips with its reason; the copy
// fallback is the other shape and is tested above.
func TestBwrapOverlaysOnThisMachine(t *testing.T) {
	if os.Getenv("ACORND_BWRAP_ONLY") == "" {
		t.Skip("the bwrap tier runs this: it needs a real bubblewrap and an image")
	}
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	dataDir := t.TempDir()
	driver := NewBwrap(dataDir)
	if state := os.Getenv("ACORND_SANDBOX_STATE"); state != "" {
		driver = driver.WithStateDir(state)
	}
	if err := driver.Usable(); err != nil {
		t.Skipf("this machine will not make a user namespace: %v", err)
	}
	workspace := t.TempDir()
	policy := sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}
	config, err := driver.writeConfig(t.Context(), policy, t.TempDir())
	if err != nil {
		t.Fatalf("write config: %v", err)
	}
	if !driver.overlayEnabled(t.Context(), policy.Image) {
		t.Skip("this machine cannot mount an overlay inside a user namespace; the copy fallback is its shape")
	}
	if config.RootMode != "overlay" {
		t.Fatalf("the probe can overlay but the config is %q", config.RootMode)
	}
	if config.Base == "" || config.Upper == "" || config.Work == "" {
		t.Fatalf("the overlay record is incomplete: %+v", config)
	}
	if info, err := os.Stat(config.Base); err != nil || !info.IsDir() {
		t.Fatalf("the shared base is not there: %v", err)
	}
}

// A probe cut short by a shutdown says nothing about the machine, so the next one asks again.
func TestACancelledOverlayProbeIsAskedAgain(t *testing.T) {
	asked := 0
	driver := NewBwrap(t.TempDir())
	driver.overlay = func(ctx context.Context, _ string) bool {
		asked++
		return ctx.Err() == nil
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if driver.overlayEnabled(cancelled, "debian:stable-slim") {
		t.Fatal("a cancelled probe cannot have found an overlay")
	}
	if !driver.overlayEnabled(t.Context(), "debian:stable-slim") || asked != 2 {
		t.Fatalf("the cancelled answer was kept: asked %d time(s)", asked)
	}
}
