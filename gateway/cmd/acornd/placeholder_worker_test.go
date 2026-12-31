package main

import "testing"

func TestPlaceholderScriptsComeOnlyFromANamedOrManagedWorker(t *testing.T) {
	t.Setenv("ACORND_WORKER", "")
	if got := placeholderWorkerDir("/cwd/worker", false); got != "" {
		t.Errorf("a searched folder was trusted: %q", got)
	}
	if got := placeholderWorkerDir("/install/worker", true); got != "/install/worker" {
		t.Errorf("managed = %q", got)
	}
	t.Setenv("ACORND_WORKER", "/named/worker")
	if got := placeholderWorkerDir("/cwd/worker", false); got != "/named/worker" {
		t.Errorf("named = %q", got)
	}
}
