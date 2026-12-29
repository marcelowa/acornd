package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// Doctor used to build its report manager without an engine, so it always exited with
// "sandbox: Driver is required": a diagnosis tool that could not diagnose the tier it exists
// for. This holds reportManager to naming one, and to reporting the host engine's lack of
// isolation rather than claiming a sandbox.
func TestTheDoctorReportNamesAnEngine(t *testing.T) {
	// Doctor reports the host engine, so this test is one of the automated tests that has it.
	t.Setenv(sandbox.TestHostEnv, "1")
	if _, err := reportManager(t.TempDir(), ""); err == nil {
		t.Fatal("doctor must name the engine it reports: which one a machine runs is Tier.Default's answer")
	}
	manager, err := reportManager(t.TempDir(), "microsandbox")
	if err != nil {
		t.Fatalf("reportManager: %v", err)
	}
	report := manager.Report()
	if report.Engine != "microsandbox" || !report.Isolated {
		t.Errorf("the default report should be the isolated microsandbox, got %+v", report)
	}

	host, err := reportManager(t.TempDir(), "host")
	if err != nil {
		t.Fatalf("reportManager(host): %v", err)
	}
	if report := host.Report(); report.Engine != "host" || report.Isolated {
		t.Errorf("the host report should say it is not isolated, got %+v", report)
	}
}

// Nesting is answered in two halves and doctor asks both, without touching anything: an
// engine that is not installed has nothing to offer, and the host engine has no sandbox to
// nest. Both answers are the same on every machine, which is what makes them testable.
func TestDoctorNestingIsRefusedBeforeTheMachineIsChecked(t *testing.T) {
	t.Setenv(sandbox.TestHostEnv, "1")
	if _, err := reportManager(t.TempDir(), ""); err == nil {
		t.Fatal("doctor must name the engine it reports: which one a machine runs is Tier.Default's answer")
	}
	manager, err := reportManager(t.TempDir(), "microsandbox")
	if err != nil {
		t.Fatalf("reportManager: %v", err)
	}
	if support := manager.Nesting(context.Background()); support.Available || support.Reason == "" {
		t.Errorf("an engine that is not installed cannot nest, and the answer has to say why: %+v", support)
	}

	host, err := reportManager(t.TempDir(), "host")
	if err != nil {
		t.Fatalf("reportManager(host): %v", err)
	}
	if support := host.Nesting(context.Background()); support.Available || support.Reason == "" {
		t.Errorf("the host engine is not a sandbox and cannot nest: %+v", support)
	}
}

// Forgetting a room unregisters it and leaves the folder, so a folder nothing owns is a thing an install
// accumulates quietly. Doctor names every one of them (ADR 0034 §6): an orphan is seen once rather than forgotten
// twice, and the folder is usually somebody's repository, so what to do about it is the owner's decision.
func TestDoctorNamesAFolderWithNoRecord(t *testing.T) {
	dataDir := t.TempDir()
	dir := filepath.Join(dataDir, "workspaces")
	kept := filepath.Join(dir, "kept")
	for _, folder := range []string{kept, filepath.Join(dir, "forgotten")} {
		if err := os.MkdirAll(folder, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	seedRegistry(t, dataDir, control.RegistryFile{
		WorkspacesDir: dir,
		Workspaces:    []control.Workspace{{Name: "kept", Path: kept, Kind: control.KindRoom}},
	})

	orphans := workspaceOrphans(dataDir)
	if !slices.Contains(orphans, filepath.Join(dir, "forgotten")) {
		t.Errorf("doctor named %v, want the folder with no record", orphans)
	}
	// A folder a record points at is not an orphan, and a file in the folder is not a folder.
	if slices.Contains(orphans, kept) {
		t.Errorf("doctor named a folder that has a record: %v", orphans)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes.md"), []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := workspaceOrphans(dataDir); len(got) != 1 {
		t.Errorf("a file in the workspaces folder is not an orphan: %v", got)
	}
}

// The engine a machine will use is the first that can carry a network, so an engine that cannot
// must say so under its own row: that line is the difference between "host, for no stated reason"
// and "host, because pasta's profile refuses the supervisor". Issue 26 is the second half of this:
// a probe that ran /bin/true never produced this line at all.
func TestTheDoctorReportSaysWhenAnEngineCannotCarryANetwork(t *testing.T) {
	out := captureStdout(t, func() {
		printEngines([]engineReport{{
			Engine: "bwrap", Installed: true, Isolated: true,
			Egress: "pasta cannot start the supervisor it is given: Failed to start command or shell: Permission denied",
		}}, "host", "")
	})
	if !strings.Contains(out, "network no") || !strings.Contains(out, "Failed to start command or shell") {
		t.Fatalf("the row should say the network cannot run:\n%s", out)
	}
}

// A machine that can run no sandbox says so, and says what the tools will do about it: the
// blank where the default belongs is the one line a person would otherwise have to guess at.
func TestTheDoctorReportSaysWhenThisMachineHasNoSandbox(t *testing.T) {
	out := captureStdout(t, func() {
		printEngines([]engineReport{
			{Engine: "bwrap", Problem: "no user namespace"},
			{Engine: "microsandbox", Problem: "no /dev/kvm"},
		}, "", "no sandbox engine can run on this machine: bwrap: no user namespace; microsandbox: no /dev/kvm")
	})
	if !strings.Contains(out, "no sandbox engine can run on this machine") {
		t.Fatalf("the report should say no engine can run here:\n%s", out)
	}
	if !strings.Contains(out, "tools will refuse") {
		t.Fatalf("the report should say what the tools do about it:\n%s", out)
	}
	if strings.Contains(out, "this machine will use") {
		t.Fatalf("a machine with no sandbox must not name a default:\n%s", out)
	}
}

// The host engine is not a row in the table, so its absence has to be said: it runs commands
// unconfined, and only a process told to have it can use it.
func TestTheDoctorReportSaysWhetherTheHostEngineIsOn(t *testing.T) {
	out := captureStdout(t, func() {
		printEngines([]engineReport{{Engine: "bwrap", Installed: true, Isolated: true}}, "bwrap", "")
	})
	if !strings.Contains(out, "host is off") || !strings.Contains(out, sandbox.TestHostEnv) {
		t.Fatalf("the report should say the host engine is off, and the switch that turns it on:\n%s", out)
	}

	t.Setenv(sandbox.TestHostEnv, "1")
	out = captureStdout(t, func() {
		printEngines([]engineReport{{Engine: "host", Installed: true}}, "host", "")
	})
	if !strings.Contains(out, "host is on") {
		t.Fatalf("with the switch the report should say the host engine is on:\n%s", out)
	}
}

// Doctor reports what a start would: an installed bubblewrap below the version floor is
// unavailable with the reason, not ready with its old version printed.
func TestTheDoctorReportRefusesAnOldBubblewrap(t *testing.T) {
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "bwrap"), []byte("#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'bubblewrap 0.11.2'; exit 0; fi\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	reports := sandboxReports(t.TempDir(), "")
	var bwrapReport *engineReport
	for index := range reports {
		if reports[index].Engine == "bwrap" {
			bwrapReport = &reports[index]
			break
		}
	}
	if bwrapReport == nil {
		t.Fatal("doctor should report bubblewrap")
	}
	if !bwrapReport.Installed || bwrapReport.Version != "0.11.2" {
		t.Fatalf("an installed old bubblewrap should still report its path and version: %+v", bwrapReport)
	}
	if !strings.Contains(bwrapReport.Problem, "0.11.2") || !strings.Contains(bwrapReport.Problem, "0.12.0") {
		t.Fatalf("the problem should name the refused version and the floor: %q", bwrapReport.Problem)
	}
	if got := stateOf(*bwrapReport); got != "unavailable" {
		t.Fatalf("state = %q, want unavailable", got)
	}
}
