package e2e

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// typed is one command line, the exit it should have, and what it should say on either stream.
type typed struct {
	args  []string
	code  int
	want  []string
	stdin string
}

func typeAll(t *testing.T, dir string, steps []typed) {
	t.Helper()
	for _, step := range steps {
		stdout, stderr, code := cli(t, dir, step.stdin, step.args...)
		out := stdout + stderr
		if code != step.code {
			t.Errorf("%v: exit %d, want %d\n%s", step.args, code, step.code, out)
		}
		for _, want := range step.want {
			if !strings.Contains(out, want) {
				t.Errorf("%v should say %q:\n%s", step.args, want, out)
			}
		}
	}
}

// Everything `remote` says before it would reach Cloudflare, and what it reports from the record.
func TestRemoteSaysWhatIsRecordedAndRefusesAnIncompleteApply(t *testing.T) {
	// Not parallel: a token in the developer's own shell would send the last apply to Cloudflare.
	t.Setenv("ACORND_CLOUDFLARE_TOKEN", "")
	notSandbox(t)
	dir := t.TempDir()
	apply := func(args ...string) []string {
		return append([]string{"remote", "apply", "--data-dir", dir}, args...)
	}
	typeAll(t, dir, []typed{
		{args: []string{"remote"}, code: 2, want: []string{"usage: acornd remote"}},
		{args: []string{"remote", "help"}, want: []string{"apply --zone DOMAIN"}},
		{args: []string{"remote", "status", "--data-dir", dir}, want: []string{"no remote access yet"}},
		{args: apply("--hostname", "console"), code: 1, want: []string{"needs --hostname and --zone"}},
		{args: apply("--hostname", "console.other.dev", "--zone", "acornd.app"), code: 1, want: []string{"is not in acornd.app"}},
		// The label is completed before the token is asked for, so the person reads the name first.
		{args: apply("--hostname", "console", "--zone", "acornd.app", "--token", ""), code: 1,
			want: []string{"console.acornd.app", "needs a Cloudflare API token"}},
	})

	// The record as an apply that died after the tunnel leaves it.
	record := `{"desired":{"hostname":"console.acornd.app","zone_id":"zone-1","account_id":"account-1"},
		"state":{"tunnel_id":"tunnel-1"},"updated":"2026-11-01T12:00:00Z"}`
	if err := os.WriteFile(filepath.Join(dir, "remote.json"), []byte(record), 0o600); err != nil {
		t.Fatal(err)
	}
	typeAll(t, dir, []typed{{args: []string{"remote", "status", "--data-dir", dir}, want: []string{
		"console.acornd.app", "zone-1", "account-1", "tunnel-1", "missing", "2026-11-01", "not ready",
	}}})
}

// A support bundle is shared with strangers: the preview writes nothing, and the archive holds no
// secret from the vault even when the run log does.
func TestSupportPreviewsAndWritesARedactedBundle(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	dir := t.TempDir()
	folder := t.TempDir()
	const value = "vault-value-7d1c9a"
	support := func(args ...string) []string {
		return append(append([]string{"support"}, args...), "--data-dir", dir)
	}
	out := filepath.Join(t.TempDir(), "bundle.tar.gz")
	typeAll(t, dir, []typed{
		{args: []string{"workspace", "add", "demo", folder, "--sandbox", "host", "--data-dir", dir}},
		{args: []string{"secret", "add", "TOKEN", "--global", "--description", "x", "--data-dir", dir}, stdin: value + "\n"},
	})
	if err := os.WriteFile(filepath.Join(dir, "acornd.log"), []byte("request failed with "+value+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	typeAll(t, dir, []typed{
		{args: []string{"support"}, code: 2, want: []string{"usage: acornd support"}},
		{args: []string{"support", "send"}, code: 2, want: []string{"usage: acornd support"}},
		{args: support("preview"), code: 1, want: []string{"--workspace is required"}},
		{args: support("preview", "--workspace", "absent"), code: 1, want: []string{`no workspace "absent"`, "demo"}},
		{args: support("preview", "--workspace", "demo"), want: []string{"workspace: demo", "files:", "redactions:", "acornd.log"}},
	})
	if _, err := os.Stat(out); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a preview wrote a bundle: %v", err)
	}
	typeAll(t, dir, []typed{{args: support("bundle", "--workspace", "demo", "--out", out), want: []string{out, "nothing was uploaded"}}})

	contents := untar(t, out)
	if !strings.Contains(contents, "request failed with") {
		t.Fatalf("the bundle does not carry the run log:\n%s", contents)
	}
	if strings.Contains(contents, value) {
		t.Errorf("the bundle carries the secret's value:\n%s", contents)
	}
}

func untar(t *testing.T, path string) string {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	unzipped, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	var contents strings.Builder
	for archive := tar.NewReader(unzipped); ; {
		if _, err := archive.Next(); errors.Is(err, io.EOF) {
			return contents.String()
		} else if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(&contents, archive); err != nil {
			t.Fatal(err)
		}
	}
}

// The admin's verbs for people, from naming somebody to taking their access away.
func TestPeopleCommandsSetModelsAndRevoke(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	dir := t.TempDir()
	people := func(verb string, args ...string) []string {
		return append([]string{"people", verb, "--data-dir", dir}, args...)
	}
	typeAll(t, dir, []typed{
		{args: []string{"people"}, code: 2, want: []string{"usage: acornd people"}},
		{args: []string{"people", "help"}, want: []string{"claim <email>"}},
		{args: people("claim", "me@example.com"), want: []string{"administers this install"}},
		{args: people("add"), code: 2, want: []string{"exactly one email address"}},
		{args: people("add", "ana@example.com"), want: []string{"may sign in from now on"}},
		{args: people("list"), want: []string{"me@example.com", "ana@example.com", "never"}},
		{args: people("models"), code: 2, want: []string{"needs one email address"}},
		{args: people("models", "nobody@example.com"), code: 1, want: []string{"nobody@example.com"}},
		{args: people("models", "ana@example.com"), want: []string{"any model"}},
		{args: people("models", "ana@example.com", "dev/faux-1"), want: []string{"may run", "dev/faux-1"}},
		{args: people("models", "ana@example.com"), want: []string{"dev/faux-1"}},
		{args: people("revoke", "ana@example.com"), want: []string{"may not sign in any more"}},
		{args: people("revoke", "nobody@example.com"), code: 1},
		{args: people("list"), want: []string{"revoked"}},
	})
}

// The install-wide list of what each provider's key may be spent on.
func TestModelAllowLimitsAProviderAndLiftsTheLimit(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	dir := t.TempDir()
	model := func(verb string, args ...string) []string {
		return append([]string{"model", verb, "--data-dir", dir}, args...)
	}
	typeAll(t, dir, []typed{
		{args: []string{"model", "help"}, want: []string{"allow <provider>"}},
		{args: model("allow"), want: []string{"no provider is limited"}},
		{args: model("allow", "anthropic"), code: 1, want: []string{"pass --clear"}},
		{args: model("allow", "anthropic", "claude-a", "claude-b"), want: []string{"anthropic may use claude-a, claude-b"}},
		{args: model("allow"), want: []string{"anthropic", "claude-a, claude-b"}},
		{args: model("allow", "anthropic", "--clear"), want: []string{"may use every model"}},
		{args: []string{"provider", "add", "anthropic", "sk-test", "--data-dir", dir}},
		{args: model("list"), want: []string{"provider key    anthropic (api_key)"}},
	})
}

// Purge is the one command that deletes, so it names what it would delete and waits for --yes.
func TestPurgeNamesBothFoldersBeforeItDeletesThem(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	dir := t.TempDir()
	folder := t.TempDir()
	workspace := func(args ...string) []string {
		return append(append([]string{"workspace"}, args...), "--data-dir", dir)
	}
	add := func(args ...string) []string {
		return workspace(append([]string{"add", "demo", folder}, args...)...)
	}
	typeAll(t, dir, []typed{
		{args: []string{"workspace", "help"}, want: []string{"purge <name> --yes"}},
		{args: add("--egress", "everywhere"), code: 2, want: []string{"--egress is"}},
		{args: add("--sandbox", "nonesuch"), code: 2, want: []string{"--sandbox is one of"}},
		{args: add("--sandbox", "host", "--memory", "lots"), code: 2},
		{args: add("--sandbox", "host", "--egress", "private", "--no-vm-nesting", "--no-devices"), want: []string{"added demo", "private networks"}},
		{args: workspace("list"), want: []string{"demo", "net on, private"}},
		{args: workspace("purge"), code: 2, want: []string{"usage: acornd workspace purge"}},
		{args: workspace("purge", "absent"), code: 1, want: []string{"a forgotten folder is just a folder"}},
		{args: workspace("purge", "demo"), code: 1, want: []string{folder, "nothing was deleted"}},
	})
	if _, err := os.Stat(folder); err != nil {
		t.Fatalf("purge without --yes deleted the folder: %v", err)
	}
	typeAll(t, dir, []typed{{args: workspace("purge", "demo", "--yes"), want: []string{"purged demo"}}})
	if _, err := os.Stat(folder); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the folder is still there: %v", err)
	}
}

// The verbs binaries and scripts call. A typo says so, and setup's probe answers in JSON because
// setup reads it back across a process boundary.
func TestTheCommandsPeopleDoNotTypeRefuseWhatTheyDoNotKnow(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	dir := t.TempDir()
	typeAll(t, dir, []typed{
		{args: nil, code: 2, want: []string{"usage: acornd <command>"}},
		{args: []string{"internal"}, code: 2, want: []string{"usage: acornd internal"}},
		{args: []string{"internal", "nonesuch"}, code: 2, want: []string{"usage: acornd internal"}},
		{args: []string{"provider", "nonesuch", "--data-dir", dir}, code: 2, want: []string{"unknown provider command"}},
		{args: []string{"provider", "list", "--data-dir", dir}, want: []string{"no providers configured"}},
		{args: []string{"provider", "add", "--data-dir", dir}, code: 2, want: []string{"usage: acornd provider add"}},
		{args: []string{"provider", "remove", "--data-dir", dir}, code: 2, want: []string{"usage: acornd provider remove"}},
		{args: []string{"setup", "--probe", "--data-dir", dir}, want: []string{`"packageManager"`, `"installDir"`}},
	})
}

// A stray word stops the flag package, which used to drop every flag after it and act on the default
// install with exit 0 (#221). It is refused instead, and nothing is written.
func TestAStrayWordIsRefusedAndNothingChanges(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	home := t.TempDir()
	dir := t.TempDir()
	// A data folder that cannot be one, so a `start` that gets past the flags cannot stay up.
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var steps []typed
	for _, args := range [][]string{
		{"token", "x", "--rotate"},
		{"setup-code", "x", "--rotate"},
		{"setup", "x"},
		{"status", "x"},
		{"stop", "x"},
		{"restart", "x"},
		{"model", "clear", "x"},
		{"remote", "status", "x"},
		{"remote", "apply", "x", "--zone", "acornd.app", "--hostname", "console"},
	} {
		steps = append(steps, typed{args: append(args, "--data-dir", dir), code: 2, want: []string{`unexpected argument "x"`}})
	}
	steps = append(steps,
		typed{args: []string{"start", "--data-dir", file, "x"}, code: 1, want: []string{`unexpected argument "x"`}},
		typed{args: []string{"internal", "sandbox-supervisor", "x"}, code: 2, want: []string{`unexpected argument "x"`}},
	)
	typeAll(t, home, steps)
	for _, folder := range []string{filepath.Join(home, ".acornd"), dir} {
		if entries, err := os.ReadDir(folder); len(entries) != 0 || (err != nil && !errors.Is(err, os.ErrNotExist)) {
			t.Errorf("a refused command wrote to %s: %v, %v", folder, entries, err)
		}
	}
}

// `people models` takes flags on either side of the email: none of them is a model, and --data-dir
// names the install that is read and written (#221).
func TestPeopleModelsReadsFlagsAfterTheEmail(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	home := t.TempDir()
	dir := t.TempDir()
	typeAll(t, home, []typed{
		{args: []string{"people", "add", "bob@example.com", "--data-dir", dir}},
		{args: []string{"people", "models", "bob@example.com", "a/b", "--data-dir=" + dir}, want: []string{"may run a/b\n"}},
		{args: []string{"people", "models", "bob@example.com", "--data-dir", dir}, want: []string{"may run a/b\n"}},
		{args: []string{"people", "models", "bob@example.com", "c/d", "--bogus=/x", "--data-dir", dir}, code: 2, want: []string{"flag provided but not defined"}},
		{args: []string{"people", "models", "bob@example.com", "--data-dir", dir}, want: []string{"may run a/b\n"}},
		{args: []string{"people", "models", "--data-dir", dir}, code: 2, want: []string{"needs one email address"}},
	})
}
