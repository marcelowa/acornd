package youki

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox/sandboxtest"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// The runtime is faked the way bubblewrap's is: the probes read only what it prints, so the
// suite runs the same on a machine with youki and one without.
type fakeYouki struct {
	version   string
	probe     error
	state     string
	createErr error
	startErr  error
	calls     [][]string
	roots     []string
}

func (f *fakeYouki) Run(_ context.Context, args ...string) (string, error) {
	// The records folder comes before the verb; the verb is what a test asks about.
	if len(args) >= 2 && args[0] == "--root" {
		f.roots = append(f.roots, args[1])
		args = args[2:]
	}
	f.calls = append(f.calls, args)
	switch {
	case len(args) == 1 && args[0] == "--version":
		return f.version, nil
	case len(args) >= 1 && args[0] == "spec":
		return "", f.probe
	case len(args) >= 2 && args[0] == "state":
		if f.state == "" {
			return "", errors.New("no such container")
		}
		return `{"status":"` + f.state + `"}`, nil
	case len(args) >= 1 && args[0] == "create":
		return "", f.createErr
	case len(args) >= 1 && args[0] == "start":
		return "", f.startErr
	case len(args) >= 1 && args[0] == "delete":
		return "", nil
	}
	return "", nil
}

// fakeCalls is every call the fake runtime saw with one verb, in order.
func fakeCalls(runner *fakeYouki, verb string) [][]string {
	var calls [][]string
	for _, call := range runner.calls {
		if len(call) > 0 && call[0] == verb {
			calls = append(calls, call)
		}
	}
	return calls
}

// installFakeYouki puts an executable where Installed looks, so a test does not need the 8 MB
// release to ask a question about the record.
func installFakeYouki(t *testing.T, driver *Youki) {
	t.Helper()
	if err := os.MkdirAll(driver.InstallDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(driver.binary(), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
}

func testYouki(t *testing.T, dataDir string) (*Youki, *fakeYouki) {
	t.Helper()
	// The socket's folder is outside the store, and a test must not write into the machine's
	// own runtime folder.
	t.Setenv("XDG_RUNTIME_DIR", filepath.Join(t.TempDir(), "run"))
	runner := &fakeYouki{version: "youki version: " + youkiVersion + "\ncommit: 0.9.0-test\n"}
	driver := NewYouki(dataDir).
		WithRunner(runner).
		WithImageSource(sandboxtest.FakeImage).
		WithDevicePaths("", "").
		WithLookPath(func(name string) (string, error) { return "/usr/bin/" + name, nil })
	driver.pasta = func(string) error { return nil }
	// The cgroup probe is the machine's, and a unit test of the argv must not create one.
	driver.cgroup = func() error { return nil }
	// The unit tests keep the copy root: a test that is about the overlay sets this itself.
	driver.overlay = func() bool { return false }
	installFakeYouki(t, driver)
	return driver, runner
}

func TestYoukiIsAnEngineOfTheSeam(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	if driver.Name() != "youki" {
		t.Fatalf("name = %q", driver.Name())
	}
	if !driver.Isolated() {
		t.Fatal("a youki sandbox separates commands from the host with namespaces")
	}
	if driver.Version() != youkiVersion {
		t.Errorf("version = %q, want the pin %q", driver.Version(), youkiVersion)
	}
	if !strings.Contains(strings.Join(driver.Env(), " "), "ACORND_YOUKI_STATE="+driver.StateDir()) {
		t.Errorf("the worker has to find the records: %v", driver.Env())
	}
	// The seam can build it even though the chooser does not offer it yet: the next change is
	// the lifecycle, and a chooser entry that cannot create is a trap.
	built, err := sandbox.Engine(t.TempDir(), "", "youki")
	if err != nil {
		t.Fatalf("Engine(youki): %v", err)
	}
	if built.Name() != "youki" {
		t.Errorf("Engine built %q", built.Name())
	}
}

// A pin bump must fetch the new release rather than keep an older binary at a shared path.
// The install folder is versioned like the microVM engine's, so a previous release's binary
// does not stand in for the pinned one.
func TestYoukiInstallIsVersionedAndReplacedOnUpgrade(t *testing.T) {
	dataDir := t.TempDir()
	old := filepath.Join(dataDir, "tools", "youki", "youki")
	if err := os.MkdirAll(filepath.Dir(old), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(old, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	driver := NewYouki(dataDir)
	if !strings.Contains(driver.InstallDir(), youkiVersion) {
		t.Errorf("install dir %q does not name the pinned release %s", driver.InstallDir(), youkiVersion)
	}
	if driver.Installed() {
		t.Fatal("a previous release's unversioned binary must not count as the pinned runtime")
	}
}

func TestYoukiPrepareWritesTheRecordAndTheOCIConfiguration(t *testing.T) {
	dataDir := t.TempDir()
	driver, _ := testYouki(t, dataDir)
	workspace := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	skills := filepath.Join(dataDir, "skills")
	if err := os.MkdirAll(skills, 0o700); err != nil {
		t.Fatal(err)
	}
	policy := sandbox.Policy{
		Workspace: workspace,
		Image:     "debian:stable-slim",
		CPUs:      4,
		Memory:    "512M",
		Global:    []string{skills, filepath.Join(dataDir, "absent")},
	}
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}

	path := driver.configPath(sandbox.Name(workspace))
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	var record youkiConfig
	if err := json.Unmarshal(raw, &record); err != nil {
		t.Fatalf("the record is not json: %v", err)
	}
	// The worker's socket client reads this file by key, whichever engine wrote it. A renamed
	// tag here is a client that finds nothing at the other end of a running sandbox.
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(raw, &keys); err != nil {
		t.Fatalf("the record is not an object: %v", err)
	}
	for _, key := range []string{"engine", "workspace", "image", "network", "rootfs", "home", "hidden", "socket", "readOnly"} {
		if _, ok := keys[key]; !ok {
			t.Errorf("the record is missing the %q key the worker reads: %s", key, raw)
		}
	}
	if record.Engine != "youki" || record.Workspace != workspace || record.Image != "debian:stable-slim" {
		t.Fatalf("record names %q on engine %q for %q", record.Workspace, record.Engine, record.Image)
	}
	if record.Network.Mode != sandbox.NetworkOffName {
		t.Errorf("network = %q, want off", record.Network.Mode)
	}
	if record.IdleTimeout != sandbox.DefaultIdleTimeout {
		t.Errorf("idle timeout = %q, want %q", record.IdleTimeout, sandbox.DefaultIdleTimeout)
	}
	if record.GuestSocket != sandbox.GuestSocketPath || record.GuestRun != sandbox.GuestRunDir {
		t.Errorf("the supervisor's guest paths = %q and %q", record.GuestSocket, record.GuestRun)
	}
	// Only folders that exist are mounted: a mount that does not resolve would make every
	// command fail.
	if len(record.ReadOnly) != 1 || record.ReadOnly[0] != skills {
		t.Errorf("read-only mounts = %v, want just %s", record.ReadOnly, skills)
	}
	if !strings.HasPrefix(record.DataDir, driver.StateDir()) {
		t.Errorf("home %q is not inside the engine's store %q", record.DataDir, driver.StateDir())
	}
	if !strings.HasPrefix(record.Rootfs, driver.StateDir()) {
		t.Errorf("rootfs %q is not inside the engine's store", record.Rootfs)
	}
	if info, err := os.Stat(record.Rootfs); err != nil || !info.IsDir() {
		t.Errorf("the workspace's rootfs was not copied from the image: %v", err)
	}
	// One mapped id makes apt's own sandbox user impossible, so the root carries the same
	// workaround bwrap's does.
	if _, err := os.Stat(filepath.Join(record.Rootfs, "etc", "apt", "apt.conf.d", "99-acornd")); err != nil {
		t.Errorf("the apt sandbox line was not written: %v", err)
	}
	if !strings.Contains(record.Beta, "APT::Sandbox::User") {
		t.Errorf("the record should say what the single mapping costs: %q", record.Beta)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the record is %v, and it names paths only this account may read: %v", info, err)
	}

	specRaw, err := os.ReadFile(record.Spec)
	if err != nil {
		t.Fatalf("OCI configuration: %v", err)
	}
	var spec ociSpec
	if err := json.Unmarshal(specRaw, &spec); err != nil {
		t.Fatalf("the OCI configuration is not json: %v", err)
	}
	if spec.Root.Path != record.Rootfs || spec.Root.Readonly {
		t.Errorf("root = %+v, want the workspace's writable copy %q", spec.Root, record.Rootfs)
	}
	// The runtime does not apply resources: its rootless cgroupfs manager cannot load the
	// device BPF filter that comes with them. The record carries the budget for enforceBudget.
	var specJSON map[string]json.RawMessage
	if err := json.Unmarshal(specRaw, &specJSON); err != nil {
		t.Fatalf("the OCI configuration is not an object: %v", err)
	}
	var linuxJSON map[string]json.RawMessage
	if err := json.Unmarshal(specJSON["linux"], &linuxJSON); err != nil {
		t.Fatalf("the OCI configuration's linux field is not an object: %v", err)
	}
	if _, ok := linuxJSON["resources"]; ok {
		t.Errorf("linux.resources must stay out of the OCI configuration: %s", specRaw)
	}
	if record.Memory != "512M" || record.CPUs != 4 {
		t.Errorf("the record should carry the 512M / 4 CPU budget: %q / %d", record.Memory, record.CPUs)
	}
	if !filepath.IsAbs(record.CgroupPath) || spec.Linux.CgroupsPath != record.CgroupPath {
		t.Errorf("cgroup path: record %q, spec %q", record.CgroupPath, spec.Linux.CgroupsPath)
	}
	if info, err := os.Stat(record.Spec); err != nil || info.Mode().Perm() != 0o644 {
		t.Errorf("the OCI configuration is %v, and a person has to be able to read it: %v", info, err)
	}

	// Twice is the same state: the next command finds the same rootfs and the record is
	// rewritten rather than the sandbox remade.
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("second prepare: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("record after two prepares: %v", err)
	}
}

// A workspace that names no limits records none, so the cgroup writer leaves the sandbox
// uncapped instead of inheriting an old 2 CPU / 2 GB default from the gateway.
func TestYoukiPrepareRecordsNoLimitsByDefault(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if err := driver.Prepare(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	config, err := driver.readConfig(sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if config.CPUs != 0 || config.Memory != "" {
		t.Fatalf("unset policy should record no limits, got cpus %d memory %q", config.CPUs, config.Memory)
	}
}

// Limits are baked into the running cgroup, so changing them means the sandbox must restart.
func TestYoukiRestartRequiredWhenLimitsChange(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if err := driver.Prepare(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if restart, err := driver.RestartRequired(context.Background(), sandbox.Policy{Workspace: workspace}); err != nil || restart {
		t.Fatalf("same unlimited policy should not restart: %v %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), sandbox.Policy{Workspace: workspace, Memory: "512M"}); err != nil || !restart {
		t.Fatalf("a new memory limit should restart: %v %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), sandbox.Policy{Workspace: workspace, CPUs: 2}); err != nil || !restart {
		t.Fatalf("a new CPU limit should restart: %v %v", restart, err)
	}
}

func TestYoukiPrepareNamesWhatEgressNeeds(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	driver.look = func(name string) (string, error) {
		if name == "pasta" {
			return "", errors.New("not found")
		}
		return "/usr/bin/" + name, nil
	}
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: t.TempDir(), Egress: true}); err == nil || !strings.Contains(err.Error(), "apt install passt") {
		t.Fatalf("no pasta: %v, want the package that provides it", err)
	}
	// Without egress neither is needed: a sandbox with no network needs no network tools.
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: t.TempDir()}); err != nil {
		t.Fatalf("network off should not need pasta: %v", err)
	}
}

func TestYoukiListsItsOwnRecord(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	instances, err := driver.List(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(instances) != 1 || instances[0].Name != sandbox.Name(workspace) || instances[0].Running() {
		t.Fatalf("a record whose runtime has no container should be listed and stopped: %+v", instances)
	}
	// The record is the truth about what exists; the runtime's state only says whether it is
	// still running, and the supervisor says whether a worker can attach. A runtime that still
	// has the container with no supervisor answering is stopped, not running.
	runner.state = "running"
	driver.ready = func(context.Context, string, time.Duration) error { return nil }
	instances, err = driver.List(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(instances) != 1 || !instances[0].Running() {
		t.Fatalf("a record whose runtime says running and whose supervisor answers should be running: %+v", instances)
	}
	// The runtime keeps the container record after its first process is gone. The socket is the
	// thing that decides whether it is a sandbox a worker can use.
	driver.ready = func(context.Context, string, time.Duration) error { return errors.New("no supervisor") }
	instances, err = driver.List(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(instances) != 1 || instances[0].Running() {
		t.Fatalf("a running container with a dead supervisor should be stopped so Produce starts it: %+v", instances)
	}
}

func TestYoukiRemoveKeepsTheWorkspace(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace})
	if err != nil {
		t.Fatal(err)
	}
	if err := driver.Remove(context.Background(), sandbox.Name(workspace)); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if _, err := os.Stat(driver.configPath(sandbox.Name(workspace))); !os.IsNotExist(err) {
		t.Fatalf("the record survived remove: %v", err)
	}
	// The socket's folder is named only by the record, so it has to be read before the record
	// goes: this is the leftover removal showed on a real install.
	if _, err := os.Stat(config.Run); !os.IsNotExist(err) {
		t.Fatalf("remove left the socket folder behind: %v", err)
	}
	if _, err := os.Stat(config.Spec); !os.IsNotExist(err) {
		t.Fatalf("remove left the OCI configuration behind: %v", err)
	}
	if _, err := os.Stat(driver.workspaceDir(sandbox.Name(workspace))); !os.IsNotExist(err) {
		t.Fatalf("remove left the sandbox's bundle behind: %v", err)
	}
	if _, err := os.Stat(workspace); err != nil {
		t.Fatalf("remove took the workspace with it: %v", err)
	}
	// Removing what is not there is already the wanted state.
	if err := driver.Remove(context.Background(), "acornd-absent"); err != nil {
		t.Fatalf("second remove: %v", err)
	}
}

// Step 2's lifecycle: create writes the record and the OCI configuration, then the runtime's
// create and start make the container. The fake runner is the argv the real one would see.
func TestYoukiCreateCreatesThenStarts(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if err := driver.Create(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatalf("create: %v", err)
	}
	name := sandbox.Name(workspace)
	creates := fakeCalls(runner, "create")
	if len(creates) != 1 {
		t.Fatalf("create was called %d times: %v", len(creates), runner.calls)
	}
	for _, want := range []string{"--bundle", driver.workspaceDir(name), "--pid-file", driver.pidPath(name), name} {
		if !slices.Contains(creates[0], want) {
			t.Errorf("create should carry %q: %v", want, creates[0])
		}
	}
	starts := fakeCalls(runner, "start")
	if len(starts) != 1 || len(starts[0]) != 2 || starts[0][1] != name {
		t.Errorf("start should name the container: %v", starts)
	}
	// The record and the OCI configuration are what the next start reads.
	if _, err := driver.readConfig(name); err != nil {
		t.Fatalf("the record after create: %v", err)
	}
}

func TestYoukiStartAdoptsARunningContainer(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}); err != nil {
		t.Fatal(err)
	}
	runner.state = "running"
	runner.calls = nil
	if err := driver.Start(context.Background(), sandbox.Name(workspace), nil); err != nil {
		t.Fatalf("start: %v", err)
	}
	if len(fakeCalls(runner, "create")) != 0 || len(fakeCalls(runner, "start")) != 0 {
		t.Fatalf("a running container must be adopted, not started again: %v", runner.calls)
	}
}

func TestYoukiStopDeletesTheContainerAndKeepsTheFiles(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if err := driver.Create(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	name := sandbox.Name(workspace)
	runner.calls = nil
	if err := driver.Stop(context.Background(), name); err != nil {
		t.Fatalf("stop: %v", err)
	}
	deletes := fakeCalls(runner, "delete")
	if len(deletes) != 1 || !slices.Contains(deletes[0], "--force") || deletes[0][len(deletes[0])-1] != name {
		t.Errorf("stop should delete the container with --force: %v", deletes)
	}
	// Stop keeps every file: only Remove takes the image copy and the home.
	for _, path := range []string{
		driver.configPath(name),
		filepath.Join(driver.workspaceDir(name), "rootfs"),
		filepath.Join(driver.workspaceDir(name), "home"),
		filepath.Join(driver.workspaceDir(name), "config.json"),
	} {
		if _, err := os.Stat(path); err != nil {
			t.Errorf("stop took %s: %v", path, err)
		}
	}
}

func TestYoukiStartRecreatesAStoppedContainer(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	if err := driver.Create(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	runner.state = "stopped"
	runner.calls = nil
	if err := driver.Start(context.Background(), sandbox.Name(workspace), nil); err != nil {
		t.Fatalf("start after stop: %v", err)
	}
	if len(fakeCalls(runner, "delete")) != 1 || len(fakeCalls(runner, "create")) != 1 || len(fakeCalls(runner, "start")) != 1 {
		t.Fatalf("a stopped container should be deleted and created again: %v", runner.calls)
	}
}

func TestYoukiCreateSaysWhyTheRuntimeRefused(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	runner.createErr = errors.New("cgroup: no delegation")
	workspace := t.TempDir()
	err := driver.Create(context.Background(), sandbox.Policy{Workspace: workspace}, t.TempDir())
	if err == nil || !errors.Is(err, sandbox.ErrUnavailable) || !strings.Contains(err.Error(), "cgroup") {
		t.Fatalf("a create the runtime refused should be a refusal with its reason: %v", err)
	}
	// The record stays: a person can read what was tried, and Remove cleans it.
	if _, err := os.Stat(driver.configPath(sandbox.Name(workspace))); err != nil {
		t.Fatalf("the record after a failed create: %v", err)
	}
}

func TestYoukiProbesNameWhatIsMissing(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("youki is a Linux runtime: the probes this pins are the machine's answers on Linux")
	}
	t.Run("not installed is a download", func(t *testing.T) {
		driver := NewYouki(t.TempDir())
		if driver.Installed() {
			t.Fatal("Installed said yes with no binary")
		}
		// The runtime is fetched on first use, so a report-only probe answers the machine
		// questions without it: the UI must offer the engine and say it downloads.
		driver.cgroup = func() error { return nil }
		if err := driver.Usable(); err != nil {
			t.Fatalf("a machine with a cgroup but no runtime yet should be offered: %v", err)
		}
	})
	t.Run("no user namespace", func(t *testing.T) {
		driver, runner := testYouki(t, t.TempDir())
		runner.probe = errors.New("exit status 1")
		err := driver.Usable()
		if err == nil || !errors.Is(err, sandbox.ErrUnavailable) {
			t.Fatalf("Usable accepted a machine that refuses a user namespace: %v", err)
		}
		for _, want := range []string{"user namespace", "AppArmor", "sysctl -w kernel.apparmor_restrict_unprivileged_userns=0"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("the refusal should mention %q: %v", want, err)
			}
		}
	})
	t.Run("no cgroup", func(t *testing.T) {
		driver, _ := testYouki(t, t.TempDir())
		driver.cgroup = func() error { return errors.New("this machine has no cgroup v2 mount") }
		err := driver.Usable()
		if err == nil || !errors.Is(err, sandbox.ErrUnavailable) || !strings.Contains(err.Error(), "cgroup") {
			t.Fatalf("Usable should refuse a machine without a cgroup, and name it: %v", err)
		}
	})
	t.Run("no pasta", func(t *testing.T) {
		driver := NewYouki(t.TempDir()).WithLookPath(func(string) (string, error) { return "", errors.New("not found") })
		if err := driver.Egress(); err == nil || !strings.Contains(err.Error(), "apt install passt") {
			t.Fatalf("egress without pasta: %v, want the package that provides it", err)
		}
	})
	t.Run("no kvm", func(t *testing.T) {
		driver, _ := testYouki(t, t.TempDir())
		support := driver.Nesting(context.Background())
		if support.Available || !strings.Contains(support.Reason, "/dev/kvm") {
			t.Fatalf("a machine without /dev/kvm cannot nest: %+v", support)
		}
	})
	t.Run("an old runtime", func(t *testing.T) {
		driver, runner := testYouki(t, t.TempDir())
		kvm := filepath.Join(t.TempDir(), "kvm")
		if err := os.WriteFile(kvm, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		driver.WithDevicePaths("", kvm)
		runner.version = "youki version: 0.6.0\ncommit: old\n"
		support := driver.Nesting(context.Background())
		if support.Available {
			t.Fatal("0.6.0 is not the release whose nesting behaviour was measured")
		}
		for _, want := range []string{"0.6.0", youkiVersion} {
			if !strings.Contains(support.Reason, want) {
				t.Errorf("the reason should name %q: %s", want, support.Reason)
			}
		}
	})
	t.Run("a runtime that cannot report its version", func(t *testing.T) {
		driver, runner := testYouki(t, t.TempDir())
		kvm := filepath.Join(t.TempDir(), "kvm")
		if err := os.WriteFile(kvm, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		driver.WithDevicePaths("", kvm)
		runner.version = "not a version"
		support := driver.Nesting(context.Background())
		if support.Available || !strings.Contains(support.Reason, "did not report") {
			t.Fatalf("an unreadable version must not be trusted with nesting: %+v", support)
		}
	})
	t.Run("nesting works", func(t *testing.T) {
		driver, _ := testYouki(t, t.TempDir())
		kvm := filepath.Join(t.TempDir(), "kvm")
		if err := os.WriteFile(kvm, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		driver.WithDevicePaths("", kvm)
		if support := driver.Nesting(context.Background()); !support.Available {
			t.Fatalf("a machine with /dev/kvm and the pinned runtime should nest: %+v", support)
		}
	})
}

// The release is vendored, so the install is the one place a checksum matters: a download that
// is not the file this build pinned is refused before it can run.
func TestYoukiInstallsThePinnedRelease(t *testing.T) {
	archive, digest := youkiReleaseTarball(t)
	artifact := youkiArtifact(runtime.GOOS, runtime.GOARCH)
	if artifact == "" {
		t.Skip("this platform has no youki release")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/"+artifact {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(archive)
	}))
	defer server.Close()
	driver := NewYouki(t.TempDir())
	driver.base = server.URL
	driver.checksum = func(string) string { return digest }
	if err := driver.Install(context.Background(), t.Logf); err != nil {
		t.Fatalf("install: %v", err)
	}
	if !driver.Installed() {
		t.Fatal("the release was unpacked but Installed says no")
	}
	info, err := os.Stat(driver.binary())
	if err != nil {
		t.Fatalf("the binary: %v", err)
	}
	if info.Mode().Perm()&0o111 == 0 {
		t.Errorf("the unpacked binary is not executable: %v", info.Mode())
	}
}

func TestYoukiRefusesAReleaseThatIsNotThePinnedOne(t *testing.T) {
	archive, _ := youkiReleaseTarball(t)
	artifact := youkiArtifact(runtime.GOOS, runtime.GOARCH)
	if artifact == "" {
		t.Skip("this platform has no youki release")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(archive)
	}))
	defer server.Close()
	driver := NewYouki(t.TempDir())
	driver.base = server.URL
	driver.checksum = func(string) string { return strings.Repeat("0", 64) }
	err := driver.Install(context.Background(), nil)
	if err == nil || !errors.Is(err, sandbox.ErrUnavailable) || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("a download that is not the pinned file should be refused: %v", err)
	}
	if driver.Installed() {
		t.Fatal("a refused download left an install behind")
	}
	if _, err := os.Stat(driver.InstallDir() + ".partial"); !os.IsNotExist(err) {
		t.Fatalf("the staging folder survived a failed install: %v", err)
	}
}

func TestYoukiDoesNotShipAnArtifactItCannotRun(t *testing.T) {
	for _, one := range []struct {
		goos, goarch string
		want         string
	}{
		{"linux", "amd64", "youki-" + youkiVersion + "-x86_64-musl.tar.gz"},
		{"linux", "arm64", "youki-" + youkiVersion + "-aarch64-musl.tar.gz"},
		{"darwin", "arm64", ""},
		{"linux", "riscv64", ""},
	} {
		if got := youkiArtifact(one.goos, one.goarch); got != one.want {
			t.Errorf("youkiArtifact(%s, %s) = %q, want %q", one.goos, one.goarch, got, one.want)
		}
	}
	for _, arch := range []string{"amd64", "arm64"} {
		if youkiSHA256(arch) == "" {
			t.Errorf("this build would sandbox.Fetch %s without a checksum", arch)
		}
	}
}

// youkiReleaseTarball is a release in the shape the installer expects: one executable named
// youki at the root. The digest is of the compressed archive, which is what the pin covers.
func youkiReleaseTarball(t *testing.T) ([]byte, string) {
	t.Helper()
	var buffer bytes.Buffer
	gzipWriter := gzip.NewWriter(&buffer)
	tarWriter := tar.NewWriter(gzipWriter)
	body := []byte("#!/bin/sh\nexit 0\n")
	if err := tarWriter.WriteHeader(&tar.Header{Name: "youki", Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
		t.Fatal(err)
	}
	if _, err := tarWriter.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := tarWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(buffer.Bytes())
	return buffer.Bytes(), hex.EncodeToString(digest[:])
}

// The pasta argv is the egress boundary: outbound only, no port forwarding, the gateway address
// not translated to the machine's loopback, and the private ranges refused by the netns helper
// before the container is created. It is an argv because pasta reads nothing else about this
// decision.
func TestYoukiPastaArgvKeepsTheMachinesLoopbackOut(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	config := testYoukiConfig()
	config.Network = sandbox.SandboxNetwork{Mode: "pasta", Address: sandbox.SandboxAddress, Gateway: sandbox.SandboxGateway, Pasta: "/usr/bin/pasta"}
	argv, err := driver.pastaArgv(config, "acornd-ws-12345678")
	if err != nil {
		t.Fatalf("pasta argv: %v", err)
	}
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		// The machine's own loopback is not the workspace's, by either route pasta offers.
		"/usr/bin/pasta -q -t none -u none -T none -U none --no-map-gw",
		"--dns-forward " + sandbox.SandboxDNS,
		// The helper brings up eth0, whatever the machine's own interface is called (issue 87).
		"-I eth0",
		"-a 10.0.2.15 -n 24 -g 10.0.2.2 --",
		"internal netns --address " + sandbox.SandboxAddress + " --gateway " + sandbox.SandboxGateway + " " + sandbox.RefusePrivate,
		driver.binary() + " " + strings.Join(driver.rootArgs("run"), " ") + " --bundle " + driver.workspaceDir("acornd-ws-12345678") + " --pid-file " + driver.pidPath("acornd-ws-12345678") + " acornd-ws-12345678",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("pasta argv should contain %q:\n%s", want, joined)
		}
	}

	// A proxy turns pasta's one forwarding slot on for the proxy's port and nothing else.
	config.SecretProxy = &sandbox.SandboxSecretProxy{Port: 18443}
	argv, err = driver.pastaArgv(config, "acornd-ws-12345678")
	if err != nil {
		t.Fatalf("pasta argv with a proxy: %v", err)
	}
	joined = strings.Join(argv, " ")
	if !strings.Contains(joined, "-T 18443") || strings.Contains(joined, "-T none") {
		t.Errorf("pasta should forward exactly the proxy port:\n%s", joined)
	}
	config.SecretProxy = nil

	// A workspace with the grant reads the machine's resolver and has no refused ranges.
	config.Network.Private = true
	argv, err = driver.pastaArgv(config, "acornd-ws-12345678")
	if err != nil {
		t.Fatalf("pasta argv with the grant: %v", err)
	}
	joined = strings.Join(argv, " ")
	for _, unwanted := range []string{"--refuse-private", "--dns-forward"} {
		if strings.Contains(joined, unwanted) {
			t.Errorf("a granted workspace should not carry %q:\n%s", unwanted, joined)
		}
	}
}

// The sandbox's first process is the gateway that made it. A caller that is not the gateway — this
// suite's end-to-end tests drive the engine from their own binary — names the binary it built, and
// the record says so; without this the sandbox would run the test binary and the socket would
// never appear.
func TestYoukiRunsTheSupervisorItIsGiven(t *testing.T) {
	dataDir := t.TempDir()
	driver, _ := testYouki(t, dataDir)
	workspace := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	policy := sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}
	name := sandbox.Name(workspace)
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	config, err := driver.readConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	thisBinary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if config.Supervisor != thisBinary {
		t.Fatalf("the default supervisor is %q, want this process %q", config.Supervisor, thisBinary)
	}
	driver.WithSupervisor("/opt/acornd")
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("prepare with a named supervisor: %v", err)
	}
	config, err = driver.readConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	if config.Supervisor != "/opt/acornd" {
		t.Fatalf("the supervisor is %q, want the binary this caller named", config.Supervisor)
	}
}

// Substitution is the delivery this engine gets from ADR 0031: the guest holds a placeholder and
// the proxy control runs for the workspace swaps in the value. The worker never receives it.
func TestYoukiSecretsAreDeliveredByTheProxy(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	if got := driver.SecretDelivery(); got != sandbox.DeliverySubstitute {
		t.Errorf("delivery = %v, want substitute", got)
	}
	if driver.SecretEnvInWorker() {
		t.Error("the worker must not hold a value the proxy is supposed to keep")
	}
	if !driver.SecretProxyInControl() {
		t.Error("control has to start the listener this engine forwards into")
	}
	change, err := driver.SecretsChanged(context.Background(), "acornd-ws-12345678", nil)
	if err != nil {
		t.Fatal(err)
	}
	if change.RestartRequired {
		t.Error("a rotation is a grant swap under the running sandbox, not a restart")
	}
}

// The record is what the worker reads, so the proxy's URL and bundle have to be there in the same
// keys a bwrap sandbox uses. The bundle is the image's roots plus this install's CA: binding only
// ours breaks every other TLS connection a command makes.
func TestYoukiRecordCarriesTheSecretsProxy(t *testing.T) {
	dataDir := t.TempDir()
	driver, _ := testYouki(t, dataDir)
	workspace := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	const certificate = "-----BEGIN CERTIFICATE-----\nthe install's CA\n-----END CERTIFICATE-----\n"
	if err := os.WriteFile(ca, []byte(certificate), 0o600); err != nil {
		t.Fatal(err)
	}
	policy := sandbox.Policy{
		Workspace: workspace,
		Image:     "debian:stable-slim",
		Egress:    true,
		SecretProxy: &sandbox.SecretProxy{
			URL:    "http://acornd:token@127.0.0.1:18443",
			CAFile: ca,
		},
	}
	if err := driver.Prepare(context.Background(), policy, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	config, err := driver.readConfig(sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if config.SecretProxy == nil {
		t.Fatal("the record has no secrets proxy")
	}
	if config.SecretProxy.URL != policy.SecretProxy.URL || config.SecretProxy.Port != 18443 {
		t.Errorf("proxy = %+v, want the policy's URL and port", config.SecretProxy)
	}
	if config.SecretProxy.Bundle != sandbox.GuestCABundle {
		t.Errorf("bundle = %q, want %q", config.SecretProxy.Bundle, sandbox.GuestCABundle)
	}
	raw, err := os.ReadFile(config.SecretProxy.BundleFile)
	if err != nil {
		t.Fatalf("the trust bundle: %v", err)
	}
	if !strings.Contains(string(raw), "the install's CA") {
		t.Errorf("the bundle does not carry the install's CA:\n%s", raw)
	}
}

// A sandbox that booted without the forward cannot be given it by refreshing the record: pasta's
// argv already says nothing is forwarded. The same restart is owed when the port moves or the
// last proxy goes away; a rotation at the same port is not.
func TestYoukiRestartsOnlyWhenTheProxyForwardChanges(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	workspace := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatal(err)
	}
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte("-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	policy := func(port int) sandbox.Policy {
		return sandbox.Policy{
			Workspace: workspace,
			Image:     "debian:stable-slim",
			Egress:    true,
			SecretProxy: &sandbox.SecretProxy{
				URL:    "http://acornd:token@127.0.0.1:" + strconv.Itoa(port),
				CAFile: ca,
			},
		}
	}
	if err := driver.Prepare(context.Background(), policy(18443), t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	if restart, err := driver.RestartRequired(context.Background(), policy(18443)); err != nil || restart {
		t.Fatalf("a rotation at the same port restarts: %v %v", restart, err)
	}
	if restart, err := driver.RestartRequired(context.Background(), policy(18444)); err != nil || !restart {
		t.Fatalf("a moved port should restart: %v %v", restart, err)
	}
	without := policy(18443)
	without.SecretProxy = nil
	if restart, err := driver.RestartRequired(context.Background(), without); err != nil || !restart {
		t.Fatalf("removing the proxy should restart: %v %v", restart, err)
	}
}

// The overlay root is not an OCI mount: youki creates its default devices in the rootfs before a
// hook could mount one, so the runtime is run under a private mount namespace that mounts the
// overlay first. The record says which shape it is, and the runtime argv carries the wrapper.
func TestYoukiOverlayRecordAndRuntimeArgv(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	driver.overlay = func() bool { return true }
	workspace := t.TempDir()
	if err := driver.Prepare(context.Background(), sandbox.Policy{Workspace: workspace, Image: "debian:stable-slim"}, t.TempDir()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	config, err := driver.readConfig(sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if config.RootMode != "overlay" || config.Base == "" || config.Upper == "" || config.Work == "" {
		t.Fatalf("the record is not an overlay: %+v", config)
	}
	if config.Rootfs != filepath.Join(driver.workspaceDir(sandbox.Name(workspace)), "rootfs") {
		t.Errorf("root.path = %q, want the empty mountpoint", config.Rootfs)
	}
	spec := mustYoukiSpec(t, config)
	for _, mount := range spec.Mounts {
		if mount.Destination == "/" && mount.Type == "overlay" {
			t.Error("the overlay must be mounted before the runtime, not in the OCI mounts")
		}
	}
	argv := driver.runtimeArgv(config, "create")
	if len(argv) < 3 || argv[0] != config.Supervisor || argv[1] != "internal" || argv[2] != "overlay-run" {
		t.Fatalf("the runtime should run under overlay-run: %v", argv)
	}
	joined := strings.Join(argv, " ")
	for _, want := range []string{"--base " + config.Base, "--upper " + config.Upper, "--work " + config.Work, "--root " + config.Rootfs, "-- " + driver.binary() + " create"} {
		if !strings.Contains(joined, want) {
			t.Errorf("runtime argv is missing %q: %s", want, joined)
		}
	}

	config.RootMode = "copy"
	plain := driver.runtimeArgv(config, "create")
	if len(plain) == 0 || plain[0] != driver.binary() || plain[len(plain)-1] != "create" {
		t.Fatalf("a copy root should run the runtime directly: %v", plain)
	}
}

// The supervisor can stop itself on its idle timer without a delete, and a stop that failed can
// leave the budget's leaf behind. The next start has to clear it: the runtime creates the cgroup
// named by the record, and an existing one is a create that fails on a path that should be empty.
func TestYoukiStartClearsAStaleLeafCgroup(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	driver.cgroupParent = "/acornd.slice"
	name := sandbox.Name(workspace)
	if _, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace}); err != nil {
		t.Fatal(err)
	}
	config, err := driver.readConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	oldMount := cgroupMount
	cgroupMount = t.TempDir()
	t.Cleanup(func() { cgroupMount = oldMount })
	leaf := cgroupDir(config.CgroupPath)
	if err := os.MkdirAll(leaf, 0o755); err != nil {
		t.Fatal(err)
	}
	runner.state = "stopped"
	if err := driver.Start(context.Background(), name, nil); err != nil {
		t.Fatalf("start: %v", err)
	}
	if _, err := os.Stat(leaf); !os.IsNotExist(err) {
		t.Fatalf("the stale leaf cgroup should be gone, stat: %v", err)
	}
}
