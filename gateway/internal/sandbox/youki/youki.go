package youki

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/supervise"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// Youki is the OCI-runtime engine: user, mount, pid, network, ipc and uts namespaces declared in
// a config.json instead of an argv, with the workspace's own image as the root. It is the engine
// for a machine without a hypervisor, and the only one of the three that can state a policy —
// capabilities, devices, rlimits, read-only and masked paths — rather than only dropping it.
//
// The driver installs the pinned runtime, answers the machine's questions, writes the record and
// the OCI configuration, and boots a container whose first process is the runtime's own version
// in step 2. The supervisor and the worker's socket client are step 3; the engine is not in
// EngineNames until they land, because a workspace whose commands cannot run is not one a
// chooser should offer. See issue #47 and docs/adr/0022-youki-engine.md.
type Youki struct {
	dataDir string
	// state is where one record and one OCI bundle per workspace live.
	state string
	// base is where the pinned release is fetched from. Set in tests to a local server, so the
	// download, the checksum and the unpack are exercised rather than assumed.
	base string
	// checksum answers the release tarball's digest for an architecture. It is a field so a
	// test can pin a fixture's digest without changing the constant the product ships.
	checksum func(goarch string) string
	client   *http.Client
	// runner runs the runtime. It is an interface so the probes can be answered without the
	// binary, the same way bwrap's runner is.
	runner sandbox.Runner
	look   func(string) (string, error)
	// ready answers whether the supervisor at a socket is alive. It is a field so a test can
	// answer without a sandbox, and it is what tells a container the runtime still has from a
	// sandbox whose first process has gone: the runtime says running for both.
	ready func(context.Context, string, time.Duration) error
	// pull fetches an image into a directory. It is a field so a test can answer without a
	// registry.
	pull sandbox.ImageSource
	// resolver is the machine's resolver file and the file its upstream servers are in.
	resolver sandbox.ResolverFiles
	// pasta is the egress probe, a field so a test can answer without running one.
	pasta func(string) error
	// devices are the host paths a sandbox may be given, so a test can answer for a machine
	// that has neither without making the suite depend on this one.
	devices sandbox.HostDevices
	// openDevice answers whether this user can open a host device read-write, which is what the
	// runtime does during rootfs prep. It is a field so a test can answer for a device this
	// machine will not open.
	openDevice func(string) error
	// cgroup answers whether this machine lets a sandbox have a budget. It is a field so a test
	// can answer for a machine that is not this one; the answer records the parent it found.
	cgroup       func() error
	cgroupParent string
	// overlay answers whether this machine can mount an overlay root in the container's user
	// namespace. It is a field so a test can answer without one.
	overlay     func() bool
	overlayOnce sync.Once
	overlayOK   bool
	// supervisor is the program the sandbox runs as its first process. Empty means this binary,
	// which is the gateway; a test that drives the engine from its own binary names the gateway
	// binary it built instead, because the test binary is not the program a sandbox should run.
	supervisor string
}

// youkiVersion is the release this build runs. A newer runtime is a new measurement, not a bump:
// the three rules in youki_spec.go are properties of this release's generated configuration.
const youkiVersion = "0.9.0"

// youkiReleaseBase is where the pinned release's assets live. youki is in no distribution, so
// vendoring the static tarball is the only route (ADR 0022).
const youkiReleaseBase = "https://github.com/youki-dev/youki/releases/download"

// youkiSHA256 is the digest of the release tarball for an architecture, measured from the
// release itself. One value per platform this build can run: a checksum that covers every
// architecture would verify one of them and be a guess for the rest.
func youkiSHA256(goarch string) string {
	switch goarch {
	case "amd64":
		return "5b6b60af78be6b153253c695eab98aa4aa711db80dcc1bc03566a5dad1dbffc2"
	case "arm64":
		return "1cbd7ed6e38af7fd0a132c11ff72762636a31e304cfc6dd3706bda70f2f3b752"
	}
	return ""
}

// youkiArtifact names the release asset for a platform, or "" when the release publishes none.
// The release uses Unix names for both fields, which is why they are mapped rather than passed
// through, and the musl build is the static one a sandbox can run.
func youkiArtifact(goos, goarch string) string {
	if goos != "linux" {
		return ""
	}
	var arch string
	switch goarch {
	case "amd64":
		arch = "x86_64"
	case "arm64":
		arch = "aarch64"
	default:
		return ""
	}
	return "youki-" + youkiVersion + "-" + arch + "-musl.tar.gz"
}

// NewYouki builds the driver. The runtime is installed on first use, as the microVM engine is.
func NewYouki(dataDir string) *Youki {
	driver := &Youki{
		dataDir:      dataDir,
		state:        filepath.Join(dataDir, "sandboxes", "youki"),
		base:         youkiReleaseBase + "/v" + youkiVersion,
		checksum:     youkiSHA256,
		look:         exec.LookPath,
		ready:        supervise.WaitForReady,
		pull:         sandbox.PullImage,
		resolver:     sandbox.ResolverFiles{Host: "/etc/resolv.conf", Upstream: "/run/systemd/resolve/resolv.conf"},
		devices:      sandbox.HostDevices{Tun: "/dev/net/tun", KVM: "/dev/kvm"},
		openDevice:   openHostDevice,
		cgroupParent: path.Join("/", cgroupChild),
	}
	driver.overlay = driver.overlaySupported
	driver.cgroup = driver.probeCgroup
	return driver
}

// WithStateDir moves the engine's folder, as the other engines' drivers do.
func (y *Youki) WithStateDir(state string) *Youki {
	y.state = filepath.Join(state, "youki")
	return y
}

// WithSupervisor runs the sandbox's first process from path. The driver defaults to the process
// that called it, which is the gateway; a caller that is not the gateway names the binary here.
func (y *Youki) WithSupervisor(path string) *Youki {
	y.supervisor = path
	return y
}

// WithRunner replaces the runtime binary, which is how the driver is tested without one.
func (y *Youki) WithRunner(runner sandbox.Runner) *Youki {
	y.runner = runner
	return y
}

// WithLookPath answers "is pasta installed" for a test, which must not depend on this machine.
func (y *Youki) WithLookPath(look func(string) (string, error)) *Youki {
	y.look = look
	return y
}

// WithImageSource replaces the registry with a directory of its own, as bwrap's driver does.
func (y *Youki) WithImageSource(pull sandbox.ImageSource) *Youki {
	y.pull = pull
	return y
}

// WithDevicePaths answers "does this machine have them" for a test, which must not depend on
// the device nodes of the machine running it.
func (y *Youki) WithDevicePaths(tun, kvm string) *Youki {
	y.devices = sandbox.HostDevices{Tun: tun, KVM: kvm}
	return y
}

func (y *Youki) Name() string { return "youki" }

// Version is the pinned release, which is what an install fetches. Installed says whether it is
// here; a version read from a binary somebody replaced would be a claim about a runtime this
// build did not measure.
func (y *Youki) Version() string { return youkiVersion }

// Isolated is true: youki separates what runs from the host with namespaces. It is a weaker
// boundary than a microVM — the kernel is shared — which is why the interface names the engine
// rather than only saying that a workspace is isolated.
func (y *Youki) Isolated() bool { return true }

// InstallDir is the versioned folder the release is unpacked into; binary is the one file it
// holds. A pin bump therefore fetches the new release instead of keeping an older binary that
// happened to sit at an unversioned path.
func (y *Youki) InstallDir() string {
	return filepath.Join(y.dataDir, "tools", "youki", youkiVersion)
}

// binary is where the vendored runtime lives, `<install>/youki/<version>/youki` below the data
// folder.
func (y *Youki) binary() string { return filepath.Join(y.InstallDir(), "youki") }

func (y *Youki) StateDir() string { return y.state }

// Env is where the worker finds the records this engine writes. The worker's client reads
// `<state>/<name>.json`, the same file a person can read.
func (y *Youki) Env() []string { return []string{"ACORND_YOUKI_STATE=" + y.state} }

// Installed reports whether the pinned binary is on disk and executable. A file that is there
// but cannot run is not an installed engine: the probe would fail on every command.
func (y *Youki) Installed() bool {
	info, err := os.Stat(y.binary())
	return err == nil && !info.IsDir() && info.Mode().Perm()&0o111 != 0
}

// Install fetches the pinned release, verifies it against the digest this build carries, and
// unpacks it beside its final name, so a half-downloaded runtime is never mistaken for one. The
// pattern is the microVM engine's (ADR 0012); the checksum is the part youki needs more, because
// it is in no distribution and a package manager is not checking it.
func (y *Youki) Install(ctx context.Context, log func(string, ...any)) error {
	if y.Installed() {
		return nil
	}
	artifact, want, err := y.release(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return err
	}
	if log != nil {
		log("installing the youki runtime %s (%s)", youkiVersion, artifact)
	}
	staging := y.InstallDir() + ".partial"
	// Scratch whether this works or not: a half-unpacked runtime beside the install is a
	// download nobody can resume.
	defer os.RemoveAll(staging)
	if err := y.stage(ctx, artifact, want, staging); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(y.InstallDir()), 0o755); err != nil {
		return err
	}
	if err := os.RemoveAll(y.InstallDir()); err != nil {
		return err
	}
	if err := os.Rename(staging, y.InstallDir()); err != nil {
		return err
	}
	if log != nil {
		log("youki runtime installed at %s", y.InstallDir())
	}
	return nil
}

// release names the asset and its pinned digest for a platform, or refuses with the platform
// the release does not build for.
func (y *Youki) release(goos, goarch string) (artifact, want string, err error) {
	artifact = youkiArtifact(goos, goarch)
	if artifact == "" {
		return "", "", fmt.Errorf("%w: youki has no release for %s/%s", sandbox.ErrUnavailable, goos, goarch)
	}
	want = y.checksum(goarch)
	if want == "" {
		return "", "", fmt.Errorf("%w: this build has no checksum for youki on %s, so the release cannot be verified", sandbox.ErrUnavailable, goarch)
	}
	return artifact, want, nil
}

// stage downloads one release into scratch, verifies it, and leaves the runtime where the
// install can be swapped for it.
func (y *Youki) stage(ctx context.Context, artifact, want, staging string) error {
	client := y.client
	if client == nil {
		client = http.DefaultClient
	}
	body, err := sandbox.Fetch(ctx, client, y.base+"/"+artifact)
	if err != nil {
		return err
	}
	defer body.Close()
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if err := os.MkdirAll(staging, 0o755); err != nil {
		return err
	}
	if err := sandbox.UnpackVerified(body, want, staging); err != nil {
		return err
	}
	binary := filepath.Join(staging, "youki")
	info, err := os.Stat(binary)
	if err != nil || info.IsDir() {
		return fmt.Errorf("%w: %s did not contain a youki binary", sandbox.ErrUnavailable, artifact)
	}
	return os.Chmod(binary, 0o755)
}

// rootArgs puts the folder youki records its containers in before a command. Left to itself youki
// chooses it from the environment and user id it runs with, which are not the same for every call:
// a gateway without XDG_RUNTIME_DIR could not delete what it had started, and `delete --force`
// calls a container it cannot find a success. The boot id keeps a reboot from leaving records behind that name pids
// something else now has.
func (y *Youki) rootArgs(args ...string) []string {
	boot, _ := os.ReadFile(bootIDPath)
	root := filepath.Join(y.state, "runtime", strings.TrimSpace(string(boot)))
	return append([]string{"--root", root}, args...)
}

// run drives the runtime. Nothing is inherited from the gateway's environment: the probes read
// only what youki prints.
func (y *Youki) run(ctx context.Context, args ...string) (string, error) {
	if y.runner != nil {
		return y.runner.Run(ctx, args...)
	}
	if !y.Installed() {
		return "", fmt.Errorf("%w: the youki runtime is not installed at %s", sandbox.ErrUnavailable, y.binary())
	}
	command := exec.CommandContext(ctx, y.binary(), args...)
	// A runtime can leave a child holding the output pipe, and CombinedOutput waits for every
	// writer to close it: the wait is bounded so a probe is a sentence rather than a hang.
	command.WaitDelay = time.Second
	output, err := command.CombinedOutput()
	text := strings.TrimSpace(string(output))
	if err != nil {
		if text == "" {
			text = err.Error()
		}
		return text, fmt.Errorf("youki: %s", sandbox.FirstLine(text))
	}
	return text, nil
}

// Usable is a real probe: a user namespace is the one thing a youki sandbox cannot do without,
// and the runtime's own `spec --rootless` is the cheapest way to ask whether this machine makes
// one. It runs in a child process on purpose — unshare(CLONE_NEWUSER) returns EINVAL from a Go
// process because the kernel requires the caller to be single-threaded, which would read like a
// kernel restriction on every machine.
func (y *Youki) Usable() error {
	if runtime.GOOS != "linux" {
		return fmt.Errorf("%w: youki is a Linux runtime, and this machine is %s", sandbox.ErrUnavailable, runtime.GOOS)
	}
	if !y.Installed() {
		// The runtime is fetched on first use. The machine facts below are what a report-only
		// probe can answer without it; the first workspace installs, then asks again.
		return y.cgroup()
	}
	dir, err := os.MkdirTemp("", "acornd-youki-probe-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := y.run(ctx, "spec", "--rootless", "--bundle", dir)
	if err != nil {
		detail := strings.TrimSpace(out)
		if detail == "" {
			detail = err.Error()
		}
		return fmt.Errorf("%w: youki cannot make a rootless configuration here, which is what a user namespace needs: %s (Ubuntu 23.10 and later restrict them with AppArmor; fix: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0)", sandbox.ErrUnavailable, sandbox.LastLine(detail))
	}
	if err := y.cgroup(); err != nil {
		return fmt.Errorf("%w: %w", sandbox.ErrUnavailable, err)
	}
	return nil
}

// Egress reports whether a workspace with its network on can run here: pasta carries it, and
// pasta does not depend on the engine. A machine without pasta can still run a workspace with
// its network off, which is why this is not Usable.
func (y *Youki) Egress() error { return sandbox.ProbeEgress(y.look, y.pasta) }

// Nesting reports whether a hypervisor can run in a youki sandbox: the machine needs /dev/kvm,
// and the runtime needs to be the release whose nesting behaviour was measured. It is a
// capability, not a policy; whether a workspace asks for it is the policy's business.
func (y *Youki) Nesting(context.Context) sandbox.NestingSupport {
	if _, err := os.Stat(y.devices.KVM); err != nil {
		return sandbox.Unavailable("no /dev/kvm on this machine, so a hypervisor inside a youki sandbox cannot start")
	}
	if err := y.openDevice(y.devices.KVM); err != nil {
		return sandbox.Unavailable("/dev/kvm is not openable by this user (%v)%s, so a hypervisor inside a youki sandbox cannot start", err, sandbox.DeviceHint(y.devices.KVM))
	}
	if !y.Installed() {
		return sandbox.Unavailable("the youki runtime is not installed at %s, so the version whose nesting behaviour is measured cannot be checked", y.binary())
	}
	version := y.runtimeVersion()
	if version == "" {
		return sandbox.Unavailable("the youki runtime at %s did not report its version, and a container that nests needs %s or later", y.binary(), youkiVersion)
	}
	if !versionAtLeast(version, youkiVersion) {
		return sandbox.Unavailable("the youki runtime is %s and a container that nests needs %s or later (that is the release whose CAP_SETFCAP behaviour was measured)", version, youkiVersion)
	}
	return sandbox.NestingSupport{Available: true}
}

// runtimeVersion is the installed binary's own answer, read once per call: it is only asked by
// Nesting, which is a doctor or a state-frame question rather than a command's.
func (y *Youki) runtimeVersion() string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := y.run(ctx, "--version")
	if err != nil {
		return ""
	}
	return youkiVersionFrom(out)
}

// youkiVersionFrom reads the release out of "youki version: 0.9.0" and the lines after it.
func youkiVersionFrom(output string) string {
	for line := range strings.SplitSeq(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[0] == "youki" && fields[1] == "version:" {
			return fields[2]
		}
	}
	return ""
}

// versionAtLeast compares two dotted versions component by component. A version this build
// cannot read is not at least anything: a runtime whose answer is a guess must not be trusted
// with a container that nests.
func versionAtLeast(got, want string) bool {
	have, ok := parseVersion(got)
	if !ok {
		return false
	}
	required, ok := parseVersion(want)
	if !ok {
		return false
	}
	for index := range have {
		if have[index] != required[index] {
			return have[index] > required[index]
		}
	}
	return true
}

// parseVersion reads the three numeric components of a dotted version, stopping each at the
// first character that is not a digit so a release candidate compares as its release.
func parseVersion(value string) ([3]int, bool) {
	var version [3]int
	parts := strings.Split(strings.TrimSpace(value), ".")
	if len(parts) < 3 {
		return version, false
	}
	for index := range version {
		digits := 0
		for digits < len(parts[index]) && parts[index][digits] >= '0' && parts[index][digits] <= '9' {
			digits++
		}
		if digits == 0 {
			return version, false
		}
		number, err := strconv.Atoi(parts[index][:digits])
		if err != nil {
			return version, false
		}
		version[index] = number
	}
	return version, true
}

// youkiConfig is what one workspace's commands run under: the same record shape the bwrap engine
// writes, with the keys the worker's socket client reads, plus the paths this engine needs to
// build its OCI configuration. A person can read it; the runtime never does.
type youkiConfig struct {
	Engine    string                 `json:"engine"`
	Workspace string                 `json:"workspace"`
	Image     string                 `json:"image"`
	Network   sandbox.SandboxNetwork `json:"network"`
	// Nested is whether this sandbox was created inside another sandbox. The worker uses it to
	// decide which engine an inner acornd may pick; the OCI configuration does not change,
	// because a youki container that nests needs the same three rules at every depth.
	Nested bool `json:"nested,omitempty"`
	// Rootfs is the runtime's root.path: the workspace's copy of its image in copy mode, and the
	// empty mountpoint the overlay is mounted on in overlay mode. It is where an install inside
	// the sandbox lands and stays.
	Rootfs string `json:"rootfs,omitempty"`
	// RootMode is "overlay" or "copy"; Base, Upper and Work are the overlay's three paths and are
	// set only in overlay mode. The OCI mounts bind them under /run/acornd-overlay and mount the
	// merged root at /.
	RootMode string `json:"rootMode,omitempty"`
	Base     string `json:"base,omitempty"`
	Upper    string `json:"upper,omitempty"`
	Work     string `json:"work,omitempty"`
	DataDir  string `json:"home"`
	// Hidden is the install folder the worker's record shape names. A youki sandbox's root is
	// its image, so there is nothing of the install folder in it to hide.
	Hidden   string   `json:"hidden"`
	ReadOnly []string `json:"readOnly,omitempty"`
	// ResolvConf is the file bound at /etc/resolv.conf: the machine's own, or a copy of its
	// upstreams when the machine's points at a loopback resolver the sandbox cannot reach.
	ResolvConf string `json:"resolvConf,omitempty"`
	// Youki is the vendored runtime, and Supervisor is this binary bound in at sandbox.GuestSupervisor:
	// the same program bwrap runs, so the worker's client is the same.
	Youki      string `json:"youki"`
	Supervisor string `json:"supervisor"`
	// Spec is the generated OCI configuration. The bundle is the folder it sits in, and the
	// record is the file beside it.
	Spec string `json:"spec"`
	// CgroupPath is the absolute cgroup the runtime creates: /acornd.slice plus this sandbox's
	// name. An absolute path is what selects youki's cgroupfs manager; a relative one would
	// select systemd and need a session bus a sandbox lacks.
	CgroupPath  string `json:"cgroupPath,omitempty"`
	Socket      string `json:"socket"`
	GuestSocket string `json:"guestSocket"`
	Run         string `json:"run"`
	GuestRun    string `json:"guestRun"`
	// IdleTimeout stops a sandbox nothing has run in for a while. It is the same policy value
	// the other engines are given, so every engine answers the question the same way.
	IdleTimeout string `json:"idleTimeout"`
	// SecretProxy is where this sandbox's commands send a placeholder: the URL a command puts in
	// HTTPS_PROXY, the trust bundle it has to trust, and the port pasta forwards. Absent when the
	// workspace has no secrets, or its network is off and there is nothing to substitute.
	SecretProxy *sandbox.SandboxSecretProxy `json:"secretProxy,omitempty"`
	// Devices is whether this sandbox received the host's /dev/net/tun and /dev/kvm, and
	// DeviceNodes is what the runtime creates for them. The numbers come from the host's own
	// nodes, so a machine without one gets no entry rather than a guess.
	Devices     bool        `json:"devices,omitempty"`
	DeviceNodes []ociDevice `json:"deviceNodes,omitempty"`
	// DisableNesting is whether this sandbox must not nest at all. It drops the /proc masks and
	// CAP_SETFCAP from the generated configuration; the record keeps the policy's own word.
	DisableNesting bool `json:"disableNesting,omitempty"`
	// CPUs and Memory are the policy's budget, recorded so enforceBudget writes the same
	// cgroup limits on every start and a person can see what the sandbox may take.
	CPUs   int    `json:"cpus,omitempty"`
	Memory string `json:"memory,omitempty"`
	// Beta notes what this shape does not do yet, so the file does not read as a promise.
	Beta string `json:"beta"`
}

// youkiBeta is what one mapped id costs, in the record a person reads. The rootfs carries the
// workaround (rootfs.go writes APT::Sandbox::User root); this is the rest of the cost.
const youkiBeta = "one user id is mapped (0 ↔ the user): chown to another id fails, and the root carries APT::Sandbox::User root for apt"

// Prepare writes the record and the OCI configuration the next start will read, without starting
// anything. Produce calls it for an existing sandbox so a changed policy is written for the next
// start; the running container keeps the shape it booted with.
func (y *Youki) Prepare(ctx context.Context, policy sandbox.Policy, _ string) error {
	// The cgroup parent is chosen before the record names it: a direct Create does not go
	// through the manager's Usable probe, and a record written with the fallback path is a
	// runtime that later fails to open its cpu.max.
	if y.cgroup != nil {
		if err := y.cgroup(); err != nil {
			return err
		}
	}
	_, err := y.writeConfig(ctx, policy)
	return err
}

// Create resolves the policy into a record and a bundle, then boots it: control's policy is
// "ensure created, then ensure running", and a sandbox that is created but not running is a
// workspace whose tools do not work.
func (y *Youki) Create(ctx context.Context, policy sandbox.Policy, dir string) error {
	if err := y.Prepare(ctx, policy, dir); err != nil {
		return err
	}
	return y.Start(ctx, sandbox.Name(policy.Workspace), policy.Secrets)
}

// Start boots a sandbox that exists and is stopped. A container the runtime still has running
// is adopted: a gateway that restarted finds the sandbox it started before and does not put a
// second one over the same workspace. Anything else is deleted first, because a created but
// never-started container, or one left by a start that failed, owns the id the create below
// needs.
func (y *Youki) Start(ctx context.Context, name string, _ []sandbox.Secret) error {
	config, err := y.readConfig(name)
	if err != nil {
		return err
	}
	if y.adopt(ctx, name, config) {
		y.attachBudget(ctx, name, config)
		return nil
	}
	return y.boot(ctx, name, config)
}

// adopt reports whether the runtime's container is still the sandbox this record names: the
// runtime says running and, for a real driver, the supervisor's socket answers. The fake runner
// has no socket, so a unit test of the argv trusts the state. A container the runtime has no record
// of is adopted on the socket's answer alone.
func (y *Youki) adopt(ctx context.Context, name string, config youkiConfig) bool {
	state := y.runtimeState(ctx, name)
	if state == "" {
		return y.answersUnrecorded(ctx, config, 2*time.Second)
	}
	if state != "running" {
		return false
	}
	if y.runner != nil {
		return true
	}
	if y.ready == nil {
		return false
	}
	return y.ready(ctx, config.Socket, 2*time.Second) == nil
}

// answersUnrecorded reports whether a sandbox the runtime has no record of is still up. One started
// by a release that did not name a records folder is like that, and it must be adopted rather than
// have a second one started over its workspace (ADR 0024).
func (y *Youki) answersUnrecorded(ctx context.Context, config youkiConfig, wait time.Duration) bool {
	if _, err := os.Stat(config.Socket); err != nil || y.ready == nil {
		return false
	}
	return y.ready(ctx, config.Socket, wait) == nil
}

// boot deletes a container that is not the one this record names — created but never started,
// or left by a start that failed — then creates, bounds and starts one, and waits for the
// supervisor. Network off is the runtime's create/start; egress is pasta carrying a `youki run`
// that stays for the container's life. The budget is written right after the supervisor answers,
// before Create or Start returns.
func (y *Youki) boot(ctx context.Context, name string, config youkiConfig) error {
	// Best effort: there is no container in the common case, and a delete that finds nothing
	// says so with an error this path does not need.
	_ = y.delete(ctx, name)
	// A sandbox the delete could not find, because nothing recorded it here, ends with its cgroup.
	y.killCgroup(name, config.CgroupPath)
	// The supervisor can stop itself (its idle timer) without a delete, and a stop that failed
	// can leave the budget's leaf behind. The runtime creates the cgroup named by the record,
	// and an existing one is a create that fails on a path that should have been empty.
	y.removeCgroup(config.CgroupPath)
	// An idle stop can take the parent slice's controller distribution with it. Re-establish it
	// on the record's own parent immediately before the runtime creates the leaf: a leaf created
	// under a parent that no longer distributes memory has no memory.swap.max.
	_ = prepareCgroup(path.Dir(config.CgroupPath))
	if err := y.launch(ctx, name, config); err != nil {
		return err
	}
	if y.runner != nil {
		return nil
	}
	namespacePID, err := y.waitForSupervisor(ctx, name, config)
	if err != nil {
		return err
	}
	pid := y.supervisorHostPID(name, config, namespacePID)
	if pid > 0 {
		_ = os.WriteFile(y.pidPath(name), []byte(strconv.Itoa(pid)), 0o600)
	} else {
		log.Printf("sandbox youki: %s: cannot find the supervisor's host pid", name)
	}
	if err := y.enforceBudget(config, pid); err != nil {
		// A running sandbox without a budget is worse than a broken one, but not as bad as a
		// workspace with no execution environment. Keep it, and make the reason visible.
		log.Printf("sandbox youki: %s: budget not applied: %v", name, err)
	}
	return nil
}

// launch is the create/start pair the network mode decides: the runtime's create and start with
// an empty namespace, or pasta carrying a `youki run` that stays for the container's life.
func (y *Youki) launch(ctx context.Context, name string, config youkiConfig) error {
	if config.Network.Mode == "pasta" {
		return y.startPasta(name, config)
	}
	if err := y.create(ctx, name); err != nil {
		return err
	}
	return y.start(ctx, name)
}

// waitForSupervisor waits for the ready frame, and stops the sandbox it just started when the
// supervisor never answers.
func (y *Youki) waitForSupervisor(ctx context.Context, name string, config youkiConfig) (int, error) {
	pid, err := supervise.WaitForReadyPID(ctx, config.Socket, 15*time.Second)
	if err != nil {
		detail := y.logTail(y.logPath(name))
		_ = y.Stop(context.Background(), name)
		if detail != "" {
			return 0, fmt.Errorf("%w: %w: %s", sandbox.ErrUnavailable, err, detail)
		}
		return 0, fmt.Errorf("%w: %w", sandbox.ErrUnavailable, err)
	}
	return pid, nil
}

// Stop ends the sandbox and keeps every file: the runtime's delete kills the processes, and
// only then is the cgroup empty enough for the kernel to let it go. Removing the cgroup first
// leaves a live container with no budget, which the spike measured as the kernel keeping the
// cgroup sandbox.Alive. The rootfs, the home and the OCI configuration stay for the next start.
func (y *Youki) Stop(ctx context.Context, name string) error {
	// A runtime that is not installed cannot have a container; a delete that fails with the
	// runtime here is a container still holding processes, which the caller has to see. The
	// parent is stopped either way, so a failed delete does not leave pasta forwarding.
	deleteErr := y.delete(ctx, name)
	y.stopRuntime(name)
	cgroupPath := ""
	if config, err := y.readConfig(name); err == nil {
		cgroupPath = config.CgroupPath
	}
	// The delete reports success for a container it has no record of, so whatever is still in this
	// sandbox's own cgroup is killed as well.
	y.killCgroup(name, cgroupPath)
	y.removeCgroup(cgroupPath)
	_ = os.Remove(y.pidPath(name))
	if deleteErr != nil && y.Installed() {
		return deleteErr
	}
	return nil
}

// Remove deletes the record, the bundle — the rootfs, the private home and the OCI configuration
// — and the socket's folder. The workspace folder is the user's and is not touched.
func (y *Youki) Remove(ctx context.Context, name string) error {
	// Removing a running sandbox removes its files but leaves the runtime's process and its
	// commands (ADR 0030). Stop is idempotent, and a stop that cannot end the container stops
	// the removal here rather than deleting the files under a live one.
	if err := y.Stop(ctx, name); err != nil {
		return err
	}
	// Read before removing: the record is what names the socket's folder, and it lives outside
	// everything else this deletes.
	run := ""
	if config, err := y.readConfig(name); err == nil {
		run = config.Run
	}
	if err := os.Remove(y.configPath(name)); err != nil && !os.IsNotExist(err) {
		return err
	}
	if run != "" {
		_ = os.RemoveAll(run)
	}
	return os.RemoveAll(y.workspaceDir(name))
}

// List reports the sandboxes this engine knows, running or stopped: one per record, which is
// what makes a stopped sandbox startable rather than remade. The runtime's state only says
// whether a record's container is still running; the record is what a sandbox is.
func (y *Youki) List(ctx context.Context) ([]sandbox.Instance, error) {
	entries, err := os.ReadDir(y.StateDir())
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	instances := make([]sandbox.Instance, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		name := strings.TrimSuffix(entry.Name(), ".json")
		config, err := y.readConfig(name)
		if err != nil {
			continue
		}
		instances = append(instances, sandbox.Instance{Name: name, Image: config.Image, Status: y.status(ctx, name, config)})
	}
	return instances, nil
}

// status is "running" for a record whose sandbox a worker can attach to, and "stopped" otherwise.
func (y *Youki) status(ctx context.Context, name string, config youkiConfig) string {
	// The record may name a socket under another XDG_RUNTIME_DIR. The start that follows rewrites it
	// with this gateway's path, so only a supervisor answering there is one a worker will reach.
	_, socket, err := sandbox.SandboxSocketPaths(y.dataDir, config.Workspace)
	if err != nil {
		return "stopped"
	}
	config.Socket = socket
	switch y.runtimeState(ctx, name) {
	case "running":
		// The runtime keeps the container record after its first process is gone. A running
		// container with a dead supervisor is not a sandbox a worker can attach to: report it
		// stopped, so Produce starts it instead of handing the worker a socket that is not there.
		if y.ready == nil || y.ready(ctx, config.Socket, 500*time.Millisecond) == nil {
			return "running"
		}
	case "":
		if y.answersUnrecorded(ctx, config, 500*time.Millisecond) {
			return "running"
		}
	}
	return "stopped"
}

// create is the runtime's create: the bundle is this workspace's folder, and the pid file is
// where a person can find the container's init. The output goes to a file rather than a pipe —
// the container's init inherits it, and a CombinedOutput would wait for an EOF that never comes
// (issue #47 §10 trap 2).
func (y *Youki) create(ctx context.Context, name string) error {
	config, err := y.readConfig(name)
	if err != nil {
		return err
	}
	args := y.runtimeArgv(config, y.rootArgs("create", "--bundle", y.workspaceDir(name), "--pid-file", y.pidPath(name), name)...)
	if err := y.runLogged(ctx, y.logPath(name), args...); err != nil {
		return fmt.Errorf("%w: youki create: %w", sandbox.ErrUnavailable, err)
	}
	return nil
}

// attachBudget brings an adopted sandbox's process into the cgroup its record names. A
// gateway restart finds the runtime running; the supervisor is already answering, so there is
// no start to hang the placement on.
func (y *Youki) attachBudget(ctx context.Context, name string, config youkiConfig) {
	if y.runner != nil {
		return
	}
	namespacePID, err := supervise.WaitForReadyPID(ctx, config.Socket, 2*time.Second)
	if err != nil || namespacePID <= 0 {
		log.Printf("sandbox youki: %s: cannot find the supervisor for its budget: %v", name, err)
		return
	}
	pid := y.supervisorHostPID(name, config, namespacePID)
	if pid <= 0 {
		log.Printf("sandbox youki: %s: cannot find the supervisor's host pid", name)
		return
	}
	_ = os.WriteFile(y.pidPath(name), []byte(strconv.Itoa(pid)), 0o600)
	if err := y.enforceBudget(config, pid); err != nil {
		log.Printf("sandbox youki: %s: budget not applied: %v", name, err)
	}
}

// enforceBudget moves the sandbox's supervisor into the cgroup the record names and writes the
// policy's limits there. The OCI config carries no resources, so the runtime leaves the leaf's
// limits unset; and rootless it writes the container's namespace pid to its pid file and does
// not place the process, so the leaf can have no processes in it. The memory limit is the
// budget that has to bind; a sandbox that cannot get one is kept and reported, not stopped.
func (y *Youki) enforceBudget(config youkiConfig, supervisorPID int) error {
	dir := cgroupDir(config.CgroupPath)
	// The leaf may predate the parent's distribution of the memory controller. Ask for it
	// again, then make the leaf if the runtime did not.
	_ = prepareCgroup(path.Dir(config.CgroupPath))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("the sandbox's cgroup %s: %w", dir, err)
	}
	if supervisorPID > 0 {
		procs := filepath.Join(dir, "cgroup.procs")
		if err := writeCgroupPID(procs, supervisorPID); err != nil {
			return fmt.Errorf("moving supervisor %d into %s: %w%s", supervisorPID, dir, err, delegationHint(err))
		}
		raw, err := os.ReadFile(procs)
		if err != nil || !containsPID(raw, supervisorPID) {
			return fmt.Errorf("supervisor %d is not in %s after the move", supervisorPID, dir)
		}
	}
	if err := writeMemoryMax(dir, config.Memory); err != nil {
		return err
	}
	if err := writeCPUMax(dir, config.CPUs); err != nil {
		return err
	}
	return writeSwapMax(dir, config.Memory)
}

// writeSwapMax caps swap at zero when a memory limit is set. With swap available a 400 MB
// allocation in a 256 M workspace can land in swap and survive (ADR 0023 measured it with a
// systemd MemoryMax). Without a memory limit the cgroup keeps the machine's unlimited swap.
func writeSwapMax(dir, memory string) error {
	want := "max"
	if strings.TrimSpace(memory) != "" {
		want = "0"
	}
	path := filepath.Join(dir, "memory.swap.max")
	if current, err := os.ReadFile(path); err == nil && strings.TrimSpace(string(current)) == want {
		return nil
	}
	if err := os.WriteFile(path, []byte(want), 0o644); err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("the sandbox's swap limit at %s: %w", path, err)
		}
		if want != "max" {
			log.Printf("sandbox youki: %s has no memory.swap.max; the memory limit applies without the swap belt", dir)
		}
	}
	return nil
}

// delegationHint is what a refused move means when the kernel says EACCES. cgroup v2's
// "Delegation Containment" lets a process with a non-root euid move another only if the mover
// may write the cgroup.procs of the source's and destination's *common ancestor*; a gateway
// started from a login session is in a session scope systemd does not delegate, so the common
// ancestor with the user manager's app.slice is a slice the user cannot write and every
// candidate is refused. Where acornd starts is the fix, so the error says so instead of
// leaving "permission denied" to be read as a bug in the leaf.
func delegationHint(err error) string {
	if !errors.Is(err, fs.ErrPermission) {
		return ""
	}
	return fmt.Sprintf("; the kernel moves a process only inside a delegated subtree, and the common ancestor of this gateway's cgroup (%s) and the sandbox's is not delegated to this user: start acornd in a delegated cgroup (a user unit, or systemd-run --user --scope) and the budget can bind", currentCgroupPath())
}

// writeCgroupPID writes one pid without O_TRUNC: cgroup.procs is a command file, not a file
// whose contents are replaced.
func writeCgroupPID(path string, pid int) error {
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	_, writeErr := file.WriteString(strconv.Itoa(pid) + "\n")
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func containsPID(raw []byte, pid int) bool {
	return slices.Contains(strings.Fields(string(raw)), strconv.Itoa(pid))
}

// pastaArgv is the boot command for a workspace with egress: pasta makes the network namespace
// and forwards its traffic, acornd's netns helper configures it and refuses the ranges the
// workspace was not granted, and `youki run` creates the container inside it. The container's
// spec omits the network namespace, so the container's init joins pasta's.
func (y *Youki) pastaArgv(config youkiConfig, name string) ([]string, error) {
	if config.Network.Pasta == "" || config.Supervisor == "" {
		return nil, fmt.Errorf("sandbox: this workspace has egress but its record has no pasta or acornd path: recreate the sandbox")
	}
	address, prefix, ok := strings.Cut(config.Network.Address, "/")
	if !ok || address == "" || prefix == "" {
		return nil, fmt.Errorf("sandbox: the record's network address %q is not an address with a prefix", config.Network.Address)
	}
	forwards := sandbox.NoForwarding
	if config.SecretProxy != nil {
		// pasta forwards the sandbox's own loopback to the host proxy on this port; the
		// workspace's loopback is still refused for every other port.
		forwards = strconv.Itoa(config.SecretProxy.Port)
	}
	argv := []string{
		config.Network.Pasta, "-q",
		"-t", "none", "-u", "none", "-T", forwards, "-U", "none",
		"--no-map-gw",
	}
	if !config.Network.Private {
		argv = append(argv, "--dns-forward", sandbox.SandboxDNS)
	}
	argv = append(argv, "-I", sandbox.SandboxInterface, "-a", address, "-n", prefix, "-g", config.Network.Gateway, "--")
	configure := []string{
		config.Supervisor, "internal", "netns",
		"--address", config.Network.Address,
		"--gateway", config.Network.Gateway,
	}
	if !config.Network.Private {
		configure = append(configure, sandbox.RefusePrivate)
	}
	configure = append(configure, y.runtimeArgv(config, y.rootArgs("run", "--bundle", y.workspaceDir(name), "--pid-file", y.pidPath(name), name)...)...)
	return append(argv, configure...), nil
}

// startPasta runs the boot command in its own session: pasta and the runtime must outlive the
// gateway that started them, and `youki run` stays for the container's life, which is what
// keeps pasta forwarding. Its output goes to the same log the runtime writes.
func (y *Youki) startPasta(name string, config youkiConfig) error {
	argv, err := y.pastaArgv(config, name)
	if err != nil {
		return err
	}
	log, err := os.OpenFile(y.logPath(name), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = log.Close() }()
	command := exec.Command(argv[0], argv[1:]...)
	command.Stdout = log
	command.Stderr = log
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	command.WaitDelay = time.Second
	if err := command.Start(); err != nil {
		return fmt.Errorf("%w: starting pasta: %w", sandbox.ErrUnavailable, err)
	}
	if err := os.WriteFile(y.runtimePidPath(name), []byte(strconv.Itoa(command.Process.Pid)), 0o600); err != nil {
		_ = command.Process.Kill()
		return err
	}
	go func() { _ = command.Wait() }()
	return nil
}

// stopRuntime ends the pasta/runtime process a start left behind. `youki delete --force` has
// already killed the container; this is the parent that keeps pasta's namespace sandbox.Alive, and it
// must not outlive the sandbox.
func (y *Youki) stopRuntime(name string) {
	raw, err := os.ReadFile(y.runtimePidPath(name))
	if err != nil {
		return
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || pid <= 0 {
		_ = os.Remove(y.runtimePidPath(name))
		return
	}
	process, err := os.FindProcess(pid)
	if err == nil {
		_ = process.Signal(syscall.SIGTERM)
		for range 100 {
			if !sandbox.Alive(pid) {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if sandbox.Alive(pid) {
			_ = process.Kill()
		}
	}
	_ = os.Remove(y.runtimePidPath(name))
}

// runtimePidPath is the pasta/runtime process, which is not the container's init: the init pid
// is the runtime's own file, and this one is what a stop signals.
func (y *Youki) runtimePidPath(name string) string {
	return filepath.Join(y.workspaceDir(name), "runtime.pid")
}

// start is the runtime's start: the init was created by create, and this tells it to go.
func (y *Youki) start(ctx context.Context, name string) error {
	if err := y.runLogged(ctx, y.logPath(name), append([]string{y.binary()}, y.rootArgs("start", name)...)...); err != nil {
		return fmt.Errorf("%w: youki start: %w", sandbox.ErrUnavailable, err)
	}
	return nil
}

// delete is the runtime's delete with --force, so a stopped sandbox does not depend on being
// down first. A container the runtime does not have is an error the caller decides about.
func (y *Youki) delete(ctx context.Context, name string) error {
	_, err := y.run(ctx, y.rootArgs("delete", "--force", name)...)
	return err
}

// runLogged runs the runtime with its output going to a file. The file is the point: a pipe
// would keep CombinedOutput waiting for an EOF that only the container's exit closes. WaitDelay
// is the belt for a runtime that leaves a child behind.
func (y *Youki) runLogged(ctx context.Context, logPath string, argv ...string) error {
	if len(argv) == 0 {
		return errors.New("sandbox: no runtime command")
	}
	if y.runner != nil {
		// A fake runner is the runtime, not the wrapper: it is given the runtime's own args.
		_, err := y.runner.Run(ctx, argv[1:]...)
		return err
	}
	if !y.Installed() {
		return fmt.Errorf("the youki runtime is not installed at %s", y.binary())
	}
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = log.Close() }()
	command := exec.CommandContext(ctx, argv[0], argv[1:]...)
	command.Stdout = log
	command.Stderr = log
	command.WaitDelay = time.Second
	if err := command.Run(); err != nil {
		if detail := y.logTail(logPath); detail != "" {
			return fmt.Errorf("%w: %s", err, detail)
		}
		return err
	}
	return nil
}

// removeCgroup removes the leaf the runtime created, at the absolute path the record names. It
// is best effort: a cgroup that is not there is the wanted state, and Remove, not RemoveAll,
// keeps a cgroup with a live process in it.
func (y *Youki) removeCgroup(cgroupPath string) {
	if cgroupPath == "" {
		return
	}
	_ = os.Remove(cgroupDir(cgroupPath))
}

// killCgroup kills every process in one sandbox's own cgroup and waits for them to go, so that the
// leaf can be removed. A path that is not named after the sandbox is left alone: its parent holds
// every other sandbox. A kernel older than 5.14 has no cgroup.kill, and nothing happens.
func (y *Youki) killCgroup(name, cgroupPath string) {
	if path.Base(cgroupPath) != name {
		return
	}
	dir := cgroupDir(cgroupPath)
	file, err := os.OpenFile(filepath.Join(dir, "cgroup.kill"), os.O_WRONLY, 0)
	if err != nil {
		return
	}
	_, err = file.WriteString("1")
	if closeErr := file.Close(); err != nil || closeErr != nil {
		log.Printf("sandbox youki: %s: cannot kill what is left in %s: %v", name, dir, errors.Join(err, closeErr))
		return
	}
	for range 100 {
		events, err := os.ReadFile(filepath.Join(dir, "cgroup.events"))
		if err != nil || !strings.Contains(string(events), "populated 1") {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// logPath is the runtime's own output for one workspace, beside the bundle.
func (y *Youki) logPath(name string) string { return filepath.Join(y.workspaceDir(name), "youki.log") }

// pidPath is where the runtime writes the container's init pid. It is for a person and for a
// delete that has to find a process; the record and `youki state` are what the lifecycle reads.
func (y *Youki) pidPath(name string) string {
	return filepath.Join(y.workspaceDir(name), "container.pid")
}

// logTail is the last few lines of a runtime log, for an error that would otherwise be a bare
// exit status.
func (y *Youki) logTail(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) > 3 {
		lines = lines[len(lines)-3:]
	}
	return strings.Join(lines, "; ")
}

// runtimeState is what the runtime says about one container, or "" when it has none. It is read
// for the status only: rootless youki's `list` was unreliable in the spike, so the record stays
// the source of what exists (ADR 0022 §4).
func (y *Youki) runtimeState(ctx context.Context, name string) string {
	out, err := y.run(ctx, y.rootArgs("state", name)...)
	if err != nil {
		return ""
	}
	var state struct {
		Status string `json:"status"`
	}
	if json.Unmarshal([]byte(out), &state) != nil {
		return ""
	}
	return state.Status
}

// SecretDelivery is substitution: the guest holds a placeholder, and the proxy this install runs
// for the workspace swaps in the value for the hosts the secret names. See ADR 0031.
func (y *Youki) SecretDelivery() sandbox.Delivery { return sandbox.DeliverySubstitute }

// SecretProxyInControl is true: the proxy control starts for this workspace is the thing that
// substitutes, so the policy carries its address and its CA.
func (y *Youki) SecretProxyInControl() bool { return true }

// SecretEnvInWorker is false: the worker never receives a value, so nothing it spawns — a command,
// a hook, a crash report — can inherit one.
func (y *Youki) SecretEnvInWorker() bool { return false }

// SecretsChanged needs no restart. The grants live in the proxy control started for this
// workspace, and it swaps them under the running sandbox; a workspace with no proxy has no values
// to change either.
func (y *Youki) SecretsChanged(context.Context, string, []sandbox.Secret) (sandbox.SecretChange, error) {
	return sandbox.SecretChange{}, nil
}

// RestartRequired reports whether the running sandbox's boot or cgroup already has what this
// policy needs. pasta's forward and the CA bundle are baked into the container's boot, and the
// cgroup limits are written when the sandbox starts; a running sandbox keeps the limits it
// booted with until it is stopped and started again.
func (y *Youki) RestartRequired(_ context.Context, policy sandbox.Policy) (bool, error) {
	running, err := y.readConfig(sandbox.Name(policy.Workspace))
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	if strings.TrimSpace(running.Memory) != strings.TrimSpace(policy.Memory) || running.CPUs != policy.CPUs {
		return true, nil
	}
	return sandbox.ProxyNeedsRestart(running.SecretProxy, policy.SecretProxy), nil
}

// writeConfig is the record and the OCI configuration, both written for a person to read and for
// the next start to use. The record is written last: it is the marker that a sandbox exists.
func (y *Youki) writeConfig(ctx context.Context, policy sandbox.Policy) (youkiConfig, error) {
	config, name, err := y.record(ctx, policy)
	if err != nil {
		return youkiConfig{}, err
	}
	spec, err := youkiSpec(config, name)
	if err != nil {
		return youkiConfig{}, err
	}
	specData, err := json.MarshalIndent(spec, "", "  ")
	if err != nil {
		return youkiConfig{}, err
	}
	if err := os.WriteFile(config.Spec, append(specData, '\n'), 0o644); err != nil {
		return youkiConfig{}, err
	}
	recordData, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return youkiConfig{}, err
	}
	if err := os.WriteFile(y.configPath(name), append(recordData, '\n'), 0o600); err != nil {
		return youkiConfig{}, err
	}
	return config, nil
}

// overlayEnabled is the probe's answer, taken once: the kernel either mounts an overlay in the
// container's user namespace or it does not.
func (y *Youki) overlayEnabled() bool {
	if y.overlay == nil {
		return false
	}
	y.overlayOnce.Do(func() { y.overlayOK = y.overlay() })
	return y.overlayOK
}

// supervisorPath is the binary the sandbox runs as its first process: the one a caller named, or
// this binary, which is the gateway.
func (y *Youki) supervisorPath() (string, error) {
	if y.supervisor != "" {
		return y.supervisor, nil
	}
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("sandbox: cannot find this binary to run the sandbox's supervisor: %w", err)
	}
	return executable, nil
}

// recordPaths is the three paths the record and the OCI configuration share: this workspace's
// folder, the resolver it can reach, and the proxy bundle it trusts.
func (y *Youki) recordPaths(policy *sandbox.Policy, name, rootfs string, network sandbox.SandboxNetwork) (workspaceDir, resolvConf string, proxy *sandbox.SandboxSecretProxy, err error) {
	workspaceDir = y.workspaceDir(name)
	resolvConf, err = sandbox.ResolveResolvFor(workspaceDir, y.resolver, network.Mode, network.Private)
	if err != nil {
		return "", "", nil, err
	}
	proxy, err = sandbox.SecretProxyFor(policy, workspaceDir, rootfs)
	if err != nil {
		return "", "", nil, err
	}
	return workspaceDir, resolvConf, proxy, nil
}

// record resolves the policy into everything the configuration needs, without writing either
// file: the paths, the network, the resolver, the socket and the supervisor.
func (y *Youki) record(ctx context.Context, policy sandbox.Policy) (youkiConfig, string, error) {
	policy = policy.WithDefaults()
	if err := sandbox.ValidateWorkspace(policy); err != nil {
		return youkiConfig{}, "", err
	}
	name := sandbox.Name(policy.Workspace)
	if err := y.stateDirs(name); err != nil {
		return youkiConfig{}, "", err
	}
	rootfs, root, err := y.workspaceRoot(ctx, policy, name)
	if err != nil {
		return youkiConfig{}, "", err
	}
	network, err := y.networkFor(policy)
	if err != nil {
		return youkiConfig{}, "", err
	}
	workspaceDir, resolvConf, secretProxy, err := y.recordPaths(&policy, name, root.ImageRootsPath(), network)
	if err != nil {
		return youkiConfig{}, "", err
	}
	run, socket, err := sandbox.SandboxSocketPaths(y.dataDir, policy.Workspace)
	if err != nil {
		return youkiConfig{}, "", err
	}
	supervisor, err := y.supervisorPath()
	if err != nil {
		return youkiConfig{}, "", err
	}
	return youkiConfig{
		Engine:         y.Name(),
		Workspace:      policy.Workspace,
		Image:          policy.Image,
		Network:        network,
		Nested:         sandbox.NestedFromProcess(),
		Rootfs:         rootfs,
		RootMode:       root.Mode,
		Base:           root.Base,
		Upper:          root.Upper,
		Work:           root.Work,
		DataDir:        filepath.Join(workspaceDir, "home"),
		Hidden:         y.dataDir,
		ReadOnly:       sandbox.ReadonlyGlobals(policy),
		ResolvConf:     resolvConf,
		Youki:          y.binary(),
		Supervisor:     supervisor,
		Spec:           filepath.Join(workspaceDir, "config.json"),
		CgroupPath:     y.cgroupPathFor(name),
		Socket:         socket,
		GuestSocket:    sandbox.GuestSocketPath,
		Run:            run,
		GuestRun:       sandbox.GuestRunDir,
		IdleTimeout:    sandbox.IdleTimeoutOrDefault(policy.IdleTimeout),
		SecretProxy:    secretProxy,
		Devices:        policy.Devices,
		DeviceNodes:    y.deviceNodes(policy.Devices),
		DisableNesting: policy.DisableVMNesting,
		CPUs:           policy.CPUs,
		Memory:         policy.Memory,
		Beta:           youkiBeta,
	}, name, nil
}

// stateDirs makes the folders every youki sandbox needs: the store, this workspace's bundle,
// and the private home inside it.
func (y *Youki) stateDirs(name string) error {
	if err := os.MkdirAll(y.state, 0o700); err != nil {
		return err
	}
	if err := os.MkdirAll(y.workspaceDir(name), 0o700); err != nil {
		return err
	}
	return os.MkdirAll(filepath.Join(y.workspaceDir(name), "home"), 0o700)
}

// networkFor is the namespace's networking: off, or pasta carrying it. Egress without pasta is
// an install that needs one `apt install passt` and would otherwise be a sandbox that cannot
// reach anything while claiming it can.
func (y *Youki) networkFor(policy sandbox.Policy) (sandbox.SandboxNetwork, error) {
	if !policy.Egress {
		return sandbox.SandboxNetwork{Mode: sandbox.NetworkOffName}, nil
	}
	pasta, err := y.look("pasta")
	if err != nil {
		return sandbox.SandboxNetwork{}, fmt.Errorf("%w: egress in a youki workspace is carried by pasta (install it: apt install passt)", sandbox.ErrUnavailable)
	}
	return sandbox.SandboxNetwork{
		Mode: "pasta", Address: sandbox.SandboxAddress, Gateway: sandbox.SandboxGateway, Pasta: pasta,
		Private: policy.PrivateEgress,
	}, nil
}

// openHostDevice checks a host device read-write as this process, the account the sandbox runs
// as. The runtime opens every configured device during rootfs prep, so one this user cannot
// open would make the whole sandbox fail even when the engine does not need it.
func openHostDevice(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	// Opening it answered the question; the close only gives the descriptor back.
	_ = file.Close()
	return nil
}

// deviceNodes is the OCI's description of the host devices a workspace was granted. A path that
// is missing, is not a character device, or cannot be opened by this user is skipped, not
// refused: youki needs no /dev/kvm, and a device the runtime cannot open would fail the boot.
// The device that is skipped is named with the reason and the fix, and an accessible one is
// described as before.
func (y *Youki) deviceNodes(granted bool) []ociDevice {
	if !granted {
		return nil
	}
	var nodes []ociDevice
	for _, path := range []string{y.devices.Tun, y.devices.KVM} {
		if path == "" {
			continue
		}
		node, ok := hostDeviceEntry(path)
		if !ok {
			continue
		}
		if err := y.openDevice(path); err != nil {
			log.Printf("sandbox youki: skipping device %s: cannot open it read-write as this user (%v)%s; the sandbox still starts without it", path, err, sandbox.DeviceHint(path))
			continue
		}
		nodes = append(nodes, node)
	}
	return nodes
}

// configPath is where one workspace's record lives, named as the engine names sandboxes so a
// reader can match one to the other.
func (y *Youki) configPath(name string) string {
	return filepath.Join(y.state, name+".json")
}

// workspaceDir is this workspace's bundle: the rootfs, the private home, and config.json.
func (y *Youki) workspaceDir(name string) string {
	return filepath.Join(y.StateDir(), name)
}

// readConfig is the record control wrote, which is also what a person can read.
func (y *Youki) readConfig(name string) (youkiConfig, error) {
	raw, err := os.ReadFile(y.configPath(name))
	if err != nil {
		return youkiConfig{}, err
	}
	var config youkiConfig
	if err := json.Unmarshal(raw, &config); err != nil {
		return youkiConfig{}, fmt.Errorf("sandbox: the youki record for %s is not readable: %w", name, err)
	}
	return config, nil
}

// runtimeArgv is the command that runs the runtime. An overlay root is mounted by the overlay-run
// helper before the runtime creates the container: youki creates the default devices in the rootfs
// during create, so the overlay has to be there first, not in a hook after those devices exist.
func (y *Youki) runtimeArgv(config youkiConfig, args ...string) []string {
	if config.RootMode != "overlay" {
		return append([]string{y.binary()}, args...)
	}
	return append([]string{
		config.Supervisor, "internal", "overlay-run",
		"--base", config.Base,
		"--upper", config.Upper,
		"--work", config.Work,
		"--root", config.Rootfs,
		"--", y.binary(),
	}, args...)
}

// workspaceRoot is the root a workspace runs on: the copy, or the empty mountpoint the overlay-run
// wrapper mounts the merge on before youki creates the container's default devices.
func (y *Youki) workspaceRoot(ctx context.Context, policy sandbox.Policy, name string) (string, sandbox.Root, error) {
	root, err := sandbox.WorkspaceRoot(ctx, policy, y.StateDir(), name, policy.Image, y.pull, y.overlayEnabled())
	if err != nil {
		return "", sandbox.Root{}, err
	}
	if root.Mode != "overlay" {
		return root.Rootfs, root, nil
	}
	rootfs := filepath.Join(y.workspaceDir(name), "rootfs")
	if err := os.MkdirAll(rootfs, 0o755); err != nil {
		return "", sandbox.Root{}, err
	}
	return rootfs, root, nil
}

// supervisorHostPID finds the host pid of the process inside the sandbox. The runtime's own
// pid file is the container's namespace pid, which no host cgroup accepts. The supervisor is a
// descendant of pasta, or — when there is no pasta — a host process whose NSpid ends in the
// namespace pid the supervisor reported.
func (y *Youki) supervisorHostPID(name string, config youkiConfig, namespacePID int) int {
	if pid := y.supervisorFromRuntime(name); pid > 0 {
		return pid
	}
	if namespacePID <= 0 {
		return 0
	}
	return hostPIDForNamespace(namespacePID, config.Socket)
}

func (y *Youki) supervisorFromRuntime(name string) int {
	raw, err := os.ReadFile(y.runtimePidPath(name))
	if err != nil {
		return 0
	}
	root, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || root <= 0 || !sandbox.Alive(root) {
		return 0
	}
	return findSupervisor(root, map[int]bool{}, 0)
}

func findSupervisor(pid int, seen map[int]bool, depth int) int {
	if depth >= 6 || seen[pid] {
		return 0
	}
	seen[pid] = true
	children, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "task", strconv.Itoa(pid), "children"))
	if err != nil {
		return 0
	}
	for field := range strings.FieldsSeq(string(children)) {
		child, err := strconv.Atoi(field)
		if err != nil || child <= 0 {
			continue
		}
		cmdline, _ := os.ReadFile(filepath.Join("/proc", strconv.Itoa(child), "cmdline"))
		if bytes.Contains(cmdline, []byte("sandbox-supervisor")) {
			return child
		}
		if found := findSupervisor(child, seen, depth+1); found > 0 {
			return found
		}
	}
	return 0
}

// hostPIDForNamespace scans the host's proc for the process whose NSpid ends in the
// container's pid. The supervisor is the one whose command line says so; the socket filter
// keeps two sandboxes with the same namespace pid apart.
func hostPIDForNamespace(namespacePID int, socket string) int {
	want := strconv.Itoa(namespacePID)
	socketLink := socketInode(socket)
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return 0
	}
	fallback := 0
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 || !isSupervisorPID(pid, want) {
			continue
		}
		if socketLink != "" && hasSocket(pid, socketLink) {
			return pid
		}
		if fallback == 0 {
			fallback = pid
		}
	}
	return fallback
}

func isSupervisorPID(pid int, want string) bool {
	status, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "status"))
	if err != nil || !nsPIDEndsIn(status, want) {
		return false
	}
	cmdline, _ := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline"))
	return bytes.Contains(cmdline, []byte("sandbox-supervisor"))
}

func nsPIDEndsIn(status []byte, want string) bool {
	for line := range strings.SplitSeq(string(status), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[0] == "NSpid:" {
			return fields[len(fields)-1] == want
		}
	}
	return false
}

func socketInode(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return ""
	}
	return "socket:[" + strconv.FormatUint(stat.Ino, 10) + "]"
}

func hasSocket(pid int, link string) bool {
	entries, err := os.ReadDir(filepath.Join("/proc", strconv.Itoa(pid), "fd"))
	if err != nil {
		return false
	}
	for _, entry := range entries {
		target, err := os.Readlink(filepath.Join("/proc", strconv.Itoa(pid), "fd", entry.Name()))
		if err == nil && target == link {
			return true
		}
	}
	return false
}

// writeMemoryMax writes the policy's memory limit, or "max" when the workspace has none. The
// runtime does not write it on create, and a leaf created by an idle stop or an adopted
// container can be missing it or still carry an earlier limit.
func writeMemoryMax(dir, value string) error {
	limit, err := sandbox.ParseMemoryBytes(value)
	if err != nil {
		return fmt.Errorf("the sandbox's memory limit %q: %w", value, err)
	}
	want := "max"
	if limit > 0 {
		want = strconv.FormatInt(limit, 10)
	}
	path := filepath.Join(dir, "memory.max")
	current, _ := os.ReadFile(path)
	if strings.TrimSpace(string(current)) == want {
		return nil
	}
	if err := os.WriteFile(path, []byte(want+"\n"), 0o644); err != nil {
		return fmt.Errorf("the sandbox's memory limit at %s: %w", path, err)
	}
	return nil
}

// writeCPUMax writes the policy's CPU quota, in the cgroup's quota/period form, or "max" when
// the workspace has no CPU limit.
func writeCPUMax(dir string, cpus int) error {
	want := "max"
	if cpus > 0 {
		want = fmt.Sprintf("%d %d", cpus*100000, 100000)
	}
	path := filepath.Join(dir, "cpu.max")
	current, _ := os.ReadFile(path)
	if strings.TrimSpace(string(current)) == want {
		return nil
	}
	if err := os.WriteFile(path, []byte(want+"\n"), 0o644); err != nil {
		return fmt.Errorf("the sandbox's cpu limit at %s: %w", path, err)
	}
	return nil
}
