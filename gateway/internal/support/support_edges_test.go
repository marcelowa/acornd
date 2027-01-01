package support

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func fileNamed(b *Bundle, name string) (string, bool) {
	for _, file := range b.Files {
		if file.Name == name {
			return string(file.Data), true
		}
	}
	return "", false
}

func warns(t *testing.T, b *Bundle, want string) {
	t.Helper()
	if !slices.ContainsFunc(b.Warnings, func(warning string) bool { return strings.Contains(warning, want) }) {
		t.Errorf("no warning says %q: %v", want, b.Warnings)
	}
}

func TestCollectRefusesAnUnnamedInstallOrWorkspace(t *testing.T) {
	for _, opts := range []Options{{}, {DataDir: "/data"}, {DataDir: "/data", Workspace: "room"}} {
		if _, err := Collect(opts); err == nil {
			t.Errorf("collected %+v", opts)
		}
	}
}

// The times a diagnosis is wanted are the times the machine is wrong: a bare install still makes a
// bundle, and says what it could not find.
func TestABareInstallStillMakesABundle(t *testing.T) {
	dir := t.TempDir()
	opts := Options{DataDir: dir, Workspace: "room", WorkspacePath: "/work/room"}
	b, err := Collect(opts)
	if err != nil {
		t.Fatal(err)
	}
	if version, _ := fileNamed(b, "system/acornd-version.txt"); version != "unknown\n" {
		t.Errorf("version = %q", version)
	}
	if b.Created.IsZero() {
		t.Error("the bundle has no time")
	}
	warns(t, b, "workspaces.json")
	warns(t, b, "no sandbox record")
	warns(t, b, "no gateway log")

	write(t, filepath.Join(dir, "workspaces.json"), "{broken")
	if b, err = Collect(opts); err != nil {
		t.Fatal(err)
	}
	warns(t, b, "invalid character")

	write(t, filepath.Join(dir, "workspaces.json"), `{"workspaces":[{"name":"other","path":"/work/other"}]}`)
	if b, err = Collect(opts); err != nil {
		t.Fatal(err)
	}
	if record, _ := fileNamed(b, "workspace/record.txt"); !strings.Contains(record, "not in") {
		t.Errorf("record = %q", record)
	}
}

func TestSandboxRecordsThatCannotBeReadBecomeWarnings(t *testing.T) {
	dir := t.TempDir()
	name := sandbox.Name("/work/room")
	records := filepath.Join(dir, "sandboxes")
	// A record that is a folder, one that is not JSON, and one with no folder beside it.
	if err := os.MkdirAll(filepath.Join(records, "folder", name+".json"), 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(records, "broken", name+".json"), "{broken")
	write(t, filepath.Join(records, "alone", name+".json"), `{}`)
	// One with more beside it than a bundle may copy.
	full := filepath.Join(records, "full", name)
	write(t, full+".json", `{"list":["kept"]}`)
	write(t, filepath.Join(full, "config.json"), strings.Repeat("x", maxFile+1))
	write(t, filepath.Join(full, "supervisor.log"), "first line\nlast line\n")
	write(t, filepath.Join(full, "rootfs", "secret"), "never copied")

	b, err := Collect(Options{DataDir: dir, Workspace: "room", WorkspacePath: "/work/room", LogTail: 10})
	if err != nil {
		t.Fatal(err)
	}
	warns(t, b, filepath.Join("folder", name+".json"))
	warns(t, b, filepath.Join("broken", name+".json"))
	warns(t, b, filepath.Join("alone", name)+":")
	if _, ok := fileNamed(b, "sandbox/full/config.json"); ok {
		t.Error("an oversized config was copied")
	}
	if log, _ := fileNamed(b, "sandbox/full/supervisor.log"); !strings.HasSuffix(log, "last line\n") || !strings.Contains(log, "bytes cut") {
		t.Errorf("log = %q, want only its tail and a note", log)
	}
	if listing, _ := fileNamed(b, "sandbox/full/listing.txt"); !strings.Contains(listing, "rootfs") {
		t.Errorf("listing = %q", listing)
	}
}

// A pid file can be garbage, its process gone, or its cgroup gone; each is a fact in the bundle.
func TestProcessesThatCannotBeFollowedAreStillReported(t *testing.T) {
	dir, proc, cgroups := t.TempDir(), t.TempDir(), t.TempDir()
	sandboxDir := func(engine string) string {
		return filepath.Join(dir, "sandboxes", engine, sandbox.Name("/work/room"))
	}
	write(t, filepath.Join(sandboxDir("garbage"), "container.pid"), "not a pid")
	write(t, filepath.Join(sandboxDir("gone"), "container.pid"), "11")
	write(t, filepath.Join(sandboxDir("live"), "container.pid"), "22")
	write(t, sandboxDir("live")+".json", `{"cgroupPath":"/slice/removed"}`)
	write(t, sandboxDir("garbage")+".json", `{broken`)
	// A line with no cgroup v2 part, an empty one, the root, and one that is not on this machine.
	write(t, filepath.Join(proc, "22", "cgroup"), "1:name=old\n0::\n0::/\n0::/slice/elsewhere\n")
	write(t, filepath.Join(proc, "22", "cmdline"), strings.Repeat("a", maxFile+1))
	// Itself, junk, and a child with no files of its own.
	write(t, filepath.Join(proc, "22", "task", "22", "children"), "22 junk 33\n")

	b, err := Collect(Options{DataDir: dir, Workspace: "room", WorkspacePath: "/work/room", ProcRoot: proc, CgroupRoot: cgroups,
		State: map[string]any{"cannot": make(chan int)}})
	if err != nil {
		t.Fatal(err)
	}
	warns(t, b, "workspace/state.json")
	warns(t, b, "container.pid ("+sandboxDir("gone"))
	warns(t, b, "proc/22/cmdline is larger")
	warns(t, b, "process tree")
	for _, missing := range []string{"cgroup/expected/slice/removed/missing.txt", "cgroup/actual/slice/elsewhere/missing.txt"} {
		if _, ok := fileNamed(b, missing); !ok {
			t.Errorf("no %s in the bundle", missing)
		}
	}
}

func TestTheRedactorKeepsShortWordsAndReplacesOneTimeValues(t *testing.T) {
	r := NewRedactor([]string{"abc", "longer-secret"}, "", "x9", "")
	got := r.Value(map[string]any{"list": []any{"abc longer-secret x9", 3}}).(map[string]any)["list"].([]any)
	if got[0] != "abc [redacted] [redacted]" || got[1] != 3 {
		t.Errorf("redacted = %v", got)
	}
}

// The install's log names every room. A line that names another one, or all of them, must not leave.
func TestLogLinesAboutTheWholeInstallAreDropped(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "workspaces.json"), `{"workspacesDir":"/work","workspaces":[
		{"name":"room","path":"/work/room"},{"name":"twin","path":"/work/room"}]}`)
	opts := Options{DataDir: dir, Workspace: "room", WorkspacePath: "/work/room"}
	got := workspaceLogLines(strings.Join([]string{
		"migrated room to the new layout",
		"workspaces: room and more",
		"sandbox for classroom: started",
		"sandbox for classroom and room: started",
		"listening",
		"opened /work/unknown",
	}, "\n"), opts)
	if want := "sandbox for classroom and room: started\nlistening"; got != want {
		t.Errorf("kept %q, want %q", got, want)
	}
	if containsToken("anything", "") {
		t.Error("an empty name was found")
	}
}

// A runtime's children are followed a few levels down, not for as long as a tree goes.
func TestTheProcessTreeIsFollowedOnlySoFar(t *testing.T) {
	dir, proc := t.TempDir(), t.TempDir()
	write(t, filepath.Join(dir, "sandboxes", "youki", sandbox.Name("/work/room"), "container.pid"), "1")
	for pid := 1; pid <= 8; pid++ {
		at := filepath.Join(proc, strconv.Itoa(pid))
		write(t, filepath.Join(at, "task", strconv.Itoa(pid), "children"), strconv.Itoa(pid+1))
		write(t, filepath.Join(at, "cgroup"), "0::/\n")
	}
	b, err := Collect(Options{DataDir: dir, Workspace: "room", WorkspacePath: "/work/room", ProcRoot: proc})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := fileNamed(b, "proc/6/cgroup"); !ok {
		t.Error("the fifth child is missing")
	}
	if _, ok := fileNamed(b, "proc/7/cgroup"); ok {
		t.Error("the tree was followed past its limit")
	}
}

// An install folder whose name reads as a broken pattern cannot be searched, and the bundle says so.
func TestAnInstallFolderThatCannotBeSearchedIsAWarning(t *testing.T) {
	b, err := Collect(Options{DataDir: filepath.Join(t.TempDir(), "data["), Workspace: "room", WorkspacePath: "/work/room"})
	if err != nil {
		t.Fatal(err)
	}
	warns(t, b, "syntax error in pattern")
}
