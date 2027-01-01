package youki

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// Every command that looks a container up has to name the same records folder, whatever the
// gateway's environment says.
func TestYoukiNamesOneRecordsFolderOnEveryCall(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	if err := driver.Create(t.Context(), sandbox.Policy{Workspace: workspace}, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_RUNTIME_DIR", "")
	if err := driver.Stop(t.Context(), sandbox.Name(workspace)); err != nil {
		t.Fatal(err)
	}
	var verbs []string
	for _, call := range runner.calls {
		verbs = append(verbs, call[0])
	}
	if len(runner.roots) != len(verbs) {
		t.Fatalf("%d of the calls %v named a records folder", len(runner.roots), verbs)
	}
	for _, root := range runner.roots {
		if root != runner.roots[0] || !strings.HasPrefix(root, filepath.Join(driver.StateDir(), "runtime")) {
			t.Errorf("records folders differ or are outside the store: %v", runner.roots)
		}
	}
	config, err := driver.readConfig(sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	config.Network = sandbox.SandboxNetwork{Mode: "pasta", Address: sandbox.SandboxAddress, Gateway: sandbox.SandboxGateway, Pasta: "/usr/bin/pasta"}
	argv, err := driver.pastaArgv(config, sandbox.Name(workspace))
	if err != nil {
		t.Fatal(err)
	}
	if want := driver.binary() + " --root " + runner.roots[0] + " run "; !strings.Contains(strings.Join(argv, " "), want) {
		t.Errorf("pasta's command should carry %q: %v", want, argv)
	}
}

// A sandbox recorded in another folder is one the runtime cannot tell us about. Its supervisor
// answering is what says it is there.
func TestYoukiAdoptsAnUnrecordedSandboxThatAnswers(t *testing.T) {
	for _, test := range []struct {
		name    string
		answer  error
		adopted bool
	}{
		{"it answers", nil, true},
		{"nothing answers", errors.New("refused"), false},
	} {
		t.Run(test.name, func(t *testing.T) {
			driver, runner := testYouki(t, t.TempDir())
			driver.ready = func(context.Context, string, time.Duration) error { return test.answer }
			workspace := t.TempDir()
			name := sandbox.Name(workspace)
			config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(config.Socket, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			instances, err := driver.List(t.Context())
			if err != nil || len(instances) != 1 || (instances[0].Status == "running") != test.adopted {
				t.Fatalf("list: %+v, %v", instances, err)
			}
			runner.calls = nil
			if err := driver.Start(t.Context(), name, nil); err != nil {
				t.Fatal(err)
			}
			if adopted := len(fakeCalls(runner, "create")) == 0; adopted != test.adopted {
				t.Fatalf("adopted = %v, calls %v", adopted, runner.calls)
			}
		})
	}
}

// A record written under another XDG_RUNTIME_DIR names a socket the next start will not use, so the
// sandbox there is not one a worker can reach.
func TestYoukiReportsASandboxOnAnotherSocketPathStopped(t *testing.T) {
	driver, runner := testYouki(t, t.TempDir())
	driver.ready = func(context.Context, string, time.Duration) error { return nil }
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(config.Socket, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	for _, state := range []string{"running", ""} {
		runner.state = state
		var asked []string
		driver.ready = func(_ context.Context, socket string, _ time.Duration) error {
			asked = append(asked, socket)
			return nil
		}
		instances, err := driver.List(t.Context())
		if err != nil || len(instances) != 1 {
			t.Fatalf("list: %+v, %v", instances, err)
		}
		if slices.Contains(asked, config.Socket) || (state == "" && instances[0].Running()) {
			t.Errorf("state %q: the old socket answered for the sandbox: %+v, asked %v", state, instances, asked)
		}
	}
}

// Stop and a replacing start kill what the runtime's delete did not, and only in the sandbox's own
// cgroup.
func TestYoukiKillsOnlyTheSandboxsOwnCgroup(t *testing.T) {
	oldMount := cgroupMount
	cgroupMount = t.TempDir()
	t.Cleanup(func() { cgroupMount = oldMount })
	driver, _ := testYouki(t, t.TempDir())
	workspace := t.TempDir()
	name := sandbox.Name(workspace)
	config, err := driver.writeConfig(t.Context(), sandbox.Policy{Workspace: workspace})
	if err != nil {
		t.Fatal(err)
	}
	leaf := cgroupDir(config.CgroupPath)
	kills := []string{
		filepath.Join(leaf, "cgroup.kill"),
		filepath.Join(filepath.Dir(leaf), "cgroup.kill"),
		filepath.Join(filepath.Dir(leaf), "acornd-other", "cgroup.kill"),
	}
	reset := func() {
		t.Helper()
		for _, path := range kills {
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, step := range []struct {
		name string
		do   func(context.Context) error
	}{
		{"stop", func(ctx context.Context) error { return driver.Stop(ctx, name) }},
		{"start", func(ctx context.Context) error { return driver.Start(ctx, name, nil) }},
	} {
		reset()
		if err := step.do(t.Context()); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		for index, path := range kills {
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if killed := string(raw) == "1"; killed != (index == 0) {
				t.Errorf("%s: %s holds %q", step.name, path, raw)
			}
		}
	}
	reset()
	driver.killCgroup(name, filepath.Dir(config.CgroupPath))
	if raw, _ := os.ReadFile(kills[1]); string(raw) != "" {
		t.Errorf("a record naming the parent killed every sandbox: %q", raw)
	}
}
