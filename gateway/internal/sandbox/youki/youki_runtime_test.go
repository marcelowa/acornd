package youki

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

// Without a fake runner the driver runs the installed binary. A script stands in for it here, so
// what a person reads when the runtime refuses is checked end to end.
func TestYoukiSaysWhatTheRuntimePrintedWhenItFails(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	driver.runner = nil
	script := func(body string) {
		t.Helper()
		if err := os.WriteFile(driver.binary(), []byte("#!/bin/sh\n"+body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()

	script("echo 'no such container'\necho 'second line'\nexit 1\n")
	if _, err := driver.run(ctx, "state", "x"); err == nil || !strings.Contains(err.Error(), "youki: no such container") {
		t.Errorf("run = %v, want the first line it printed", err)
	}
	script("exit 3\n")
	if _, err := driver.run(ctx, "state", "x"); err == nil || !strings.Contains(err.Error(), "exit status 3") {
		t.Errorf("a silent failure = %v", err)
	}
	script("echo ' ok '\n")
	if out, err := driver.run(ctx, "state", "x"); err != nil || out != "ok" {
		t.Errorf("run = %q, %v", out, err)
	}

	// A logged call keeps the output in a file, and an error carries its last three lines.
	script("printf 'one\\ntwo\\nthree\\nfour\\n'\nexit 1\n")
	log := t.TempDir() + "/youki.log"
	err := driver.runLogged(ctx, log, driver.binary(), "create")
	if err == nil || !strings.Contains(err.Error(), "two; three; four") || strings.Contains(err.Error(), "one;") {
		t.Errorf("runLogged = %v, want the log's tail", err)
	}
	script("exit 4\n")
	if err := driver.runLogged(ctx, t.TempDir()+"/youki.log", driver.binary()); err == nil || !strings.Contains(err.Error(), "exit status 4") {
		t.Errorf("a silent logged failure = %v", err)
	}
	script("exit 0\n")
	if err := driver.runLogged(ctx, log, driver.binary()); err != nil {
		t.Errorf("runLogged: %v", err)
	}
	if err := driver.runLogged(ctx, t.TempDir(), driver.binary()); err == nil {
		t.Error("logged into a folder")
	}
	if err := driver.runLogged(ctx, log); err == nil {
		t.Error("ran no command")
	}

	if err := os.Remove(driver.binary()); err != nil {
		t.Fatal(err)
	}
	if _, err := driver.run(ctx, "state"); err == nil || !strings.Contains(err.Error(), "not installed") {
		t.Errorf("run with no runtime = %v", err)
	}
	if err := driver.runLogged(ctx, log, driver.binary()); err == nil || !strings.Contains(err.Error(), "not installed") {
		t.Errorf("runLogged with no runtime = %v", err)
	}
}

// The pasta process a start left behind is ended with its sandbox, and its record goes with it.
func TestYoukiStopsTheRuntimeProcessItRecorded(t *testing.T) {
	driver, _ := testYouki(t, t.TempDir())
	const name = "room"
	if err := os.MkdirAll(driver.workspaceDir(name), 0o700); err != nil {
		t.Fatal(err)
	}
	record := func(content string) {
		t.Helper()
		if err := os.WriteFile(driver.runtimePidPath(name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	recorded := func() bool {
		_, err := os.Stat(driver.runtimePidPath(name))
		return err == nil
	}

	// A process that ignores the polite request is killed.
	command := exec.Command("sh", "-c", "trap '' TERM; echo ready; exec sleep 30")
	stdout, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := stdout.Read(make([]byte, 6)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	record(strconv.Itoa(command.Process.Pid) + "\n")
	driver.stopRuntime(name)
	if err := <-done; err == nil || !strings.Contains(err.Error(), "killed") {
		t.Errorf("the process ended with %v, want a kill", err)
	}
	if recorded() {
		t.Error("the pid file is still there")
	}

	record("not a pid")
	driver.stopRuntime(name)
	if recorded() {
		t.Error("a garbage pid file is still there")
	}
}
