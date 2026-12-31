package update

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// versionScript is a runnable stand-in for a staged binary: the exec gate
// runs it and it names its tag. Real binaries are proven in the drills.
func versionScript(tag string) string {
	return "#!/bin/sh\necho " + tag + "\n"
}

func releaseJSON(tag string, assets string) string {
	return fmt.Sprintf(`{"tag_name":%q,"name":%q,"body":"notes for %s","published_at":"2026-10-10T00:00:00Z","assets":[%s]}`,
		tag, tag, tag, assets)
}

// releaseEntry is one row of the releases list answer. A plain tag is a
// production release; prerelease and draft are GitHub's own fields.
func releaseEntry(tag string, prerelease, draft bool) string {
	return fmt.Sprintf(`{"tag_name":%q,"name":%q,"body":"notes for %s","published_at":"2026-10-13T00:00:00Z","draft":%t,"prerelease":%t,"assets":[]}`,
		tag, tag, tag, draft, prerelease)
}

func testTags(releases []Release) string {
	names := make([]string, 0, len(releases))
	for _, release := range releases {
		names = append(names, release.Tag)
	}
	return strings.Join(names, ",")
}

func testManager(t *testing.T) (*Manager, string) {
	t.Helper()
	dataDir := t.TempDir()
	bin := filepath.Join(t.TempDir(), "acornd")
	if err := os.WriteFile(bin, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	manager := New(dataDir, bin)
	manager.migrateDir = t.TempDir()
	manager.client = &http.Client{}
	if err := manager.SetCurrentVersion("v0.8.0"); err != nil {
		t.Fatal(err)
	}
	return manager, dataDir
}

func TestCheckFindsNewRelease(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL
	manager.client = server.Client()

	release, err := manager.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if release.Tag != "v0.9.0" {
		t.Fatalf("got tag %q", release.Tag)
	}
	status := manager.Status()
	if !status.Available {
		t.Fatal("v0.9.0 over v0.8.0 should be available")
	}
	if status.Latest != "v0.9.0" || status.Notes != "notes for v0.9.0" {
		t.Fatalf("bad status %+v", status)
	}
}

func TestListHidesPrereleasesAndSortsByVersion(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/o/r/releases" {
			t.Errorf("wrong list path %q", r.URL.Path)
		}
		if perPage := r.URL.Query().Get("per_page"); perPage != "20" {
			t.Errorf("per_page = %q", perPage)
		}
		rows := []string{
			releaseEntry("v0.9.9", false, false),
			releaseEntry("v0.9.34-rc.1", true, false),
			releaseEntry("v0.9.34", false, false),
			releaseEntry("v0.9.33", false, false),
			releaseEntry("v0.10.0", false, true),
		}
		_, _ = w.Write([]byte("[" + strings.Join(rows, ",") + "]"))
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	ga, err := manager.List(context.Background(), 20, false)
	if err != nil {
		t.Fatal(err)
	}
	// Version order, not text: v0.9.33 sits above v0.9.9.
	if got := testTags(ga); got != "v0.9.34,v0.9.33,v0.9.9" {
		t.Fatalf("GA list = %s", got)
	}
	all, err := manager.List(context.Background(), 20, true)
	if err != nil {
		t.Fatal(err)
	}
	// The rc sits below its own base release, and above the older GA.
	if got := testTags(all); got != "v0.9.34,v0.9.34-rc.1,v0.9.33,v0.9.9" {
		t.Fatalf("all list = %s", got)
	}
}

func TestCompareTagsOrdersVersionsNotText(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"v0.9.33", "v0.9.9", 1},
		{"v0.9.9", "v0.9.33", -1},
		{"v0.9.4", "v0.9.4", 0},
		{"v0.10.0", "v0.9.33", 1},
		{"v0.9.34", "v0.9.34-rc.1", 1},
		{"v0.9.34-rc.1", "v0.9.34-rc.2", -1},
		{"v0.9.34-rc.1", "v0.9.34-rc.1.1", -1},
		// A tag outside vX.Y.Z falls back to text instead of breaking the list.
		{"v0.9", "v0.9.33", -1},
	}
	for _, testCase := range cases {
		if got := compareTags(testCase.a, testCase.b); got != testCase.want {
			t.Errorf("compareTags(%q, %q) = %d, want %d", testCase.a, testCase.b, got, testCase.want)
		}
		if got := compareTags(testCase.b, testCase.a); got != -testCase.want {
			t.Errorf("compareTags(%q, %q) = %d, want %d", testCase.b, testCase.a, got, -testCase.want)
		}
	}
}

func TestApplyInstallsPickedTag(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The picked tag is fetched by name: latest is never consulted.
		if r.URL.Path != "/o/r/releases/tags/v0.7.0" {
			t.Errorf("wrong release path %q", r.URL.Path)
		}
		_, _ = w.Write([]byte(releaseJSON("v0.7.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	// The picked release publishes no binary, so Apply stops at the asset
	// lookup and names the tag it was asked for.
	err := manager.Apply(context.Background(), ApplyOptions{Tag: "v0.7.0"})
	if err == nil || !strings.Contains(err.Error(), "v0.7.0") {
		t.Fatalf("picked tag must reach the asset lookup: %v", err)
	}
}

func TestApplyNamesMissingPickedTag(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	err := manager.Apply(context.Background(), ApplyOptions{Tag: "v9.9.9"})
	if !errors.Is(err, ErrReleaseNotFound) {
		t.Fatalf("missing tag must answer ErrReleaseNotFound: %v", err)
	}
}

func TestAvailableMeansNewerNotDifferent(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL
	manager.client = server.Client()

	if _, err := manager.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	// Running v0.8.0, newest v0.9.0: newer, so the mark is there.
	if status := manager.Status(); !status.Available {
		t.Fatal("a newer release must prompt")
	}
	// An rc that is above the newest GA must not leave the bar pointing at
	// an older release: available means newer, not merely different.
	if err := manager.SetCurrentVersion("v0.9.1-rc.1"); err != nil {
		t.Fatal(err)
	}
	if status := manager.Status(); status.Available {
		t.Fatal("an rc above the newest GA must not prompt at it")
	}
	// A dev build never knows its tag, so it never prompts.
	if err := manager.SetCurrentVersion("dev"); err != nil {
		t.Fatal(err)
	}
	if status := manager.Status(); status.Available {
		t.Fatal("a dev build must not prompt")
	}
}

func TestNotesComeFromTheTagAnnotation(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/o/r/releases/tags/v0.9.0":
			// The release body is null, as every release cut so far answers.
			_, _ = w.Write([]byte(`{"tag_name":"v0.9.0","name":"v0.9.0","body":null,"assets":[]}`))
		case "/o/r/git/ref/tags/v0.9.0":
			_, _ = w.Write([]byte(`{"object":{"sha":"abc123","type":"tag"}}`))
		case "/o/r/git/tags/abc123":
			_, _ = w.Write([]byte(`{"message":"The tag message is the notes.\n"}`))
		default:
			t.Errorf("unexpected path %q", r.URL.Path)
		}
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	release, err := manager.Release(context.Background(), "v0.9.0")
	if err != nil {
		t.Fatal(err)
	}
	if release.Notes != "The tag message is the notes." {
		t.Fatalf("notes = %q", release.Notes)
	}
}

func TestRelationNamesWhatAReleaseIs(t *testing.T) {
	cases := []struct {
		current, tag, want string
	}{
		{"v0.9.28", "v0.9.28", "running"},
		{"v0.9.28", "v0.9.33", "newer"},
		{"v0.9.33", "v0.9.20", "older"},
		{"v0.9.34-rc.1", "v0.9.33", "older"},
		{"dev", "v0.9.33", "unknown"},
		{"v0.9.28", "nightly", "unknown"},
	}
	for _, testCase := range cases {
		if got := Relation(testCase.current, testCase.tag); got != testCase.want {
			t.Errorf("Relation(%q, %q) = %q, want %q", testCase.current, testCase.tag, got, testCase.want)
		}
	}
}

func TestCheckResolvesNotesFromTheTagAnnotation(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/o/r/releases/latest":
			_, _ = w.Write([]byte(`{"tag_name":"v0.9.0","name":"v0.9.0","body":null,"assets":[]}`))
		case "/o/r/git/ref/tags/v0.9.0":
			_, _ = w.Write([]byte(`{"object":{"sha":"abc123","type":"tag"}}`))
		case "/o/r/git/tags/abc123":
			_, _ = w.Write([]byte(`{"message":"The tag message is the notes.\n"}`))
		default:
			t.Errorf("unexpected path %q", r.URL.Path)
		}
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	if _, err := manager.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if status := manager.Status(); status.Notes != "The tag message is the notes." {
		t.Fatalf("status notes = %q", status.Notes)
	}
}

func TestApplyFailedDownloadLeavesRunsAlone(t *testing.T) {
	manager, _ := testManager(t)
	stopped := false
	manager.RunsActive = func() bool { return true }
	manager.StopRuns = func(context.Context) error {
		stopped = true
		return nil
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/o/r/releases/tags/v0.9.0":
			_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
		case "/o/r/releases/assets/0":
			http.Error(w, "nope", http.StatusInternalServerError)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	// The release names no binary at all, so Apply refuses before stopping
	// anything: a failed download must not cost runs.
	err := manager.Apply(context.Background(), ApplyOptions{Tag: "v0.9.0", Drain: "stop"})
	if err == nil {
		t.Fatal("a release with no binary must refuse")
	}
	if stopped {
		t.Fatal("runs must not be stopped before the download is known good")
	}
}

func TestBuildVersionStampsFreshInstall(t *testing.T) {
	old := BuildVersion
	BuildVersion = "v0.9.0"
	defer func() { BuildVersion = old }()
	dataDir := t.TempDir()
	bin := filepath.Join(t.TempDir(), "acornd")
	if err := os.WriteFile(bin, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	manager := New(dataDir, bin)
	if err := manager.Open(); err != nil {
		t.Fatal(err)
	}
	// No version file: the stamp names the build, so it is not "dev".
	if status := manager.Status(); status.Current != "v0.9.0" {
		t.Fatalf("current = %q, want the stamp", status.Current)
	}
}

func TestDevBuildNeverPrompts(t *testing.T) {
	dataDir := t.TempDir()
	bin := filepath.Join(t.TempDir(), "acornd")
	if err := os.WriteFile(bin, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	manager := New(dataDir, bin)
	manager.client = &http.Client{}
	// No version file: current stays "dev".
	if err := manager.Open(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL
	manager.client = server.Client()
	if _, err := manager.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if status := manager.Status(); status.Available {
		t.Fatal("a dev build cannot name itself, so it must not prompt")
	}
}

func TestBackupKeepsLastThree(t *testing.T) {
	manager, dataDir := testManager(t)
	if err := os.WriteFile(filepath.Join(dataDir, "workspaces.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "state", "personal"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "state", "personal", "session.sqlite"), []byte("db"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 5 {
		if _, err := manager.Backup(); err != nil {
			t.Fatal(err)
		}
	}
	backups := manager.Backups()
	if len(backups) != MaxBackups {
		t.Fatalf("got %d backups, want %d", len(backups), MaxBackups)
	}
}

func TestBackupSkipsSecrets(t *testing.T) {
	manager, dataDir := testManager(t)
	for _, name := range []string{"credentials.json", "secrets.json"} {
		if err := os.WriteFile(filepath.Join(dataDir, name), []byte("secret"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dir, err := manager.Backup()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"credentials.json", "secrets.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("backup must not hold %s", name)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	manager.scrubSecrets()
	for _, name := range []string{"credentials.json", "secrets.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("scrub must remove old %s copies", name)
		}
	}
}

func TestBackupSkipsPending(t *testing.T) {
	manager, dataDir := testManager(t)
	workspaceState := filepath.Join(dataDir, "state", "personal")
	if err := os.MkdirAll(workspaceState, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspaceState, "pending.json"), []byte(`{"version":1,"requests":[{"name":"OPENAI_API_KEY"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	dir, err := manager.Backup()
	if err != nil {
		t.Fatal(err)
	}
	backedUpPending := filepath.Join(dir, "state", "personal", "pending.json")
	if _, err := os.Stat(backedUpPending); !os.IsNotExist(err) {
		t.Fatalf("backup must not hold pending.json")
	}
	// A backup from before this rule existed may still hold one; scrub removes it too.
	if err := os.WriteFile(backedUpPending, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager.scrubSecrets()
	if _, err := os.Stat(backedUpPending); !os.IsNotExist(err) {
		t.Fatalf("scrub must remove an old pending.json copy")
	}
}

func TestMigrateEmbeddedScriptRuns(t *testing.T) {
	manager, _ := testManager(t)
	manager.migrateDir = ""
	// v0.0.0-test.sh is baked into the binary: the embedded path runs it.
	// Underscore names do not embed, so the fixture wears a version tag.
	if err := manager.Migrate(context.Background(), "v0.0.0-test"); err != nil {
		t.Fatalf("embedded script should pass, got %v", err)
	}
}

func TestMigrateEmbeddedMissingIsNothingToDo(t *testing.T) {
	manager, _ := testManager(t)
	manager.migrateDir = ""
	if err := manager.Migrate(context.Background(), "vno-such-tag"); err != nil {
		t.Fatalf("missing embedded script should pass, got %v", err)
	}
}

// workerTar builds a gzipped sources tarball from name->body.
func workerTar(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var plain bytes.Buffer
	writer := tar.NewWriter(&plain)
	for name, body := range files {
		if err := writer.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := writer.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	var zipped bytes.Buffer
	zippedWriter := gzip.NewWriter(&zipped)
	if _, err := zippedWriter.Write(plain.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := zippedWriter.Close(); err != nil {
		t.Fatal(err)
	}
	return zipped.Bytes()
}

func workerFiles(tag string) map[string]string {
	return map[string]string{
		"package.json": "{\"name\":\"worker\"}\n",
		"bun.lock":     "lock-for-" + tag + "\n",
		"src/main.ts":  "// " + tag + "\n",
	}
}

func zipWriter(t *testing.T, out *bytes.Buffer) *zip.Writer {
	t.Helper()
	return zip.NewWriter(out)
}

func writeZipFile(t *testing.T, writer *zip.Writer, name, body string) {
	t.Helper()
	file, err := writer.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}
}

func TestApplyStagesWorkerTarball(t *testing.T) {
	manager, _ := testManager(t)
	tarball := workerTar(t, workerFiles("v0.9.0"))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/worker.tgz" {
			_, _ = w.Write(tarball)
			return
		}
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
		{Name: WorkerTarball, URL: server.URL + "/worker.tgz"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	// Staged, not activated: the new gateway unpacks and installs at boot.
	staged, err := os.ReadFile(manager.workerPending())
	if err != nil || !bytes.Equal(staged, tarball) {
		t.Fatal("worker tarball must be staged byte-exact")
	}
	if _, err := os.Stat(manager.workerDir()); !os.IsNotExist(err) {
		t.Fatal("live sources must be untouched until boot")
	}
}

func TestApplySkipsWorkerWhenReleasePredatesIt(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	// No worker asset: nothing staged, live sources untouched.
	if _, err := os.Stat(manager.workerPending()); !os.IsNotExist(err) {
		t.Fatal("no worker tarball, nothing to stage")
	}
}

func TestMigrateMissingScriptIsNothingToDo(t *testing.T) {
	manager, _ := testManager(t)
	if err := manager.Migrate(context.Background(), "v0.9.0"); err != nil {
		t.Fatalf("missing script should pass, got %v", err)
	}
}

func TestMigrateFailureStopsBoot(t *testing.T) {
	manager, _ := testManager(t)
	script := filepath.Join(manager.migrateDir, "v0.9.0.sh")
	if err := os.WriteFile(script, []byte("echo boom\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := manager.Migrate(context.Background(), "v0.9.0"); err == nil {
		t.Fatal("a failing script must stop boot")
	}
}

func TestApplyRefusesWhileRunsActive(t *testing.T) {
	manager, _ := testManager(t)
	manager.RunsActive = func() bool { return true }
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL
	manager.client = server.Client()

	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "wait"}); err == nil {
		t.Fatal("active runs with drain=wait must refuse")
	} else if !errors.As(err, new(ErrRunsActive)) {
		t.Fatalf("want ErrRunsActive, got %T %v", err, err)
	}
}

func TestVerifyChecksChecksumFile(t *testing.T) {
	manager, _ := testManager(t)
	binary := []byte(versionScript("v0.9.0"))
	sum := sha256.Sum256(binary)
	good := hex.EncodeToString(sum[:]) + "  acornd-bin\n"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x.bin":
			_, _ = w.Write(binary)
		case "/sums.txt":
			_, _ = w.Write([]byte(good))
		default:
			_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
		}
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/x.bin"},
		{Name: "sha256sums.txt", URL: server.URL + "/sums.txt"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatalf("matching checksum must pass, got %v", err)
	}
}

func TestVerifyRefusesMismatch(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/x.bin":
			_, _ = w.Write([]byte("evil-binary"))
		case "/sums.txt":
			_, _ = w.Write([]byte(strings.Repeat("0", 64) + "  acornd-bin\n"))
		default:
			_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
		}
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/x.bin"},
		{Name: "sha256sums.txt", URL: server.URL + "/sums.txt"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err == nil {
		t.Fatal("mismatched checksum must stop the update")
	} else if !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("want checksum mismatch, got %v", err)
	}
	got, _ := os.ReadFile(manager.binPath)
	if string(got) != "old-binary" {
		t.Fatalf("failed verify must not touch the binary, got %q", got)
	}
}

func TestDownloadUsesAssetAPI(t *testing.T) {
	manager, _ := testManager(t)
	binary := []byte(versionScript("v0.9.0"))
	var gotAccept string
	mux := http.NewServeMux()
	mux.HandleFunc("/o/r/releases/latest", func(w http.ResponseWriter, r *http.Request) {
		name := "acornd-" + runtime.GOOS + "-" + runtime.GOARCH
		assets := fmt.Sprintf(`{"id":7,"name":%q,"browser_download_url":%q,"size":10}`,
			name, "http://"+r.Host+"/o/r/download/x.bin")
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", assets)))
	})
	mux.HandleFunc("/o/r/download/x.bin", func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "browser URLs 404 on private repos with a token", http.StatusNotFound)
	})
	mux.HandleFunc("/o/r/releases/assets/7", func(w http.ResponseWriter, r *http.Request) {
		gotAccept = r.Header.Get("Accept")
		_, _ = w.Write(binary)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()
	if _, err := manager.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	if gotAccept != "application/octet-stream" {
		t.Fatalf("asset API needs the octet accept, got %q", gotAccept)
	}
	got, _ := os.ReadFile(manager.binPath)
	if string(got) != versionScript("v0.9.0") {
		t.Fatalf("binary not swapped, got %q", got)
	}
}

func TestApplySwapsAndRollbackRestores(t *testing.T) {
	manager, _ := testManager(t)
	binary := []byte(versionScript("v0.9.0"))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".bin") {
			_, _ = w.Write(binary)
			return
		}
		assets := fmt.Sprintf(`{"name":"acornd-test-test","browser_download_url":%q,"size":10}`,
			"http://"+r.Host+"/x.bin")
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", assets)))
	}))
	defer server.Close()
	// Point the platform-named asset at this test: AssetFor uses runtime
	// GOOS/GOARCH, so serve the release through a rewrite instead. The
	// manager downloads whatever AssetFor picks, so seed latest directly.
	manager.latestURL = server.URL
	manager.client = server.Client()
	release, err := manager.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_ = release
	// Seed a matching asset by hand: the test server names it per platform.
	manager.mu.Lock()
	manager.latest.Assets = []Asset{{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/x.bin", Size: 10}}
	manager.mu.Unlock()

	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(manager.binPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != versionScript("v0.9.0") {
		t.Fatalf("binary not swapped, got %q", got)
	}
	if status := manager.Status(); !status.RestartRequired {
		t.Fatal("swapped files with an old process must ask for restart")
	}
	if tag, ok := manager.PendingMigrate(); !ok || tag != "v0.9.0" {
		t.Fatalf("pending migrate = %q, %v", tag, ok)
	}
	if err := manager.Rollback(fmt.Errorf("health never passed")); err != nil {
		t.Fatal(err)
	}
	got, _ = os.ReadFile(manager.binPath)
	if string(got) != "old-binary" {
		t.Fatalf("rollback did not restore, got %q", got)
	}
	if status := manager.Status(); status.Failed == "" {
		t.Fatal("the screen must show the rollback cause")
	}
}

// TestRollbackCancelsTheScheduledSelfRestart is the regression for issue #188: Apply schedules a
// self-restart RestartDelay later, and a Rollback landing before that delay elapses must cancel
// it, not merely tend to win a race against a timer. It drives ScheduleRestart's two halves
// directly — beginRestart, then fireRestart — instead of waiting on the real delay, so the test
// is exact about ordering rather than hoping to land inside a window: without the fix, fireRestart
// has no way to learn that a Rollback happened and execs regardless.
func TestRollbackCancelsTheScheduledSelfRestart(t *testing.T) {
	manager, _ := testManager(t)
	if err := os.WriteFile(manager.backupBinPath(), []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	var execed bool
	manager.execFn = func(string, []string, []string) error {
		execed = true
		return nil
	}

	// What the apply handler does right after a successful swap: schedule a self-restart and
	// capture the epoch it is bound to.
	epoch := manager.beginRestart()

	// The rollback that lands before the delay elapses.
	if err := manager.Rollback(fmt.Errorf("health never passed")); err != nil {
		t.Fatal(err)
	}

	// The goroutine ScheduleRestart would have spawned, waking up after the rollback already
	// ran: it must find its epoch stale and do nothing.
	if err := manager.fireRestart(epoch); err != nil {
		t.Fatal(err)
	}
	if execed {
		t.Fatal("rollback must cancel the self-restart apply scheduled, not race it")
	}
}

// TestARefusedSecondApplyDoesNotCancelThePendingRestart is the other half of the same fix: a
// second Apply refused with ErrRestartPending (409 at the HTTP layer) must leave the first
// Apply's scheduled self-restart alone. The handler never calls ScheduleRestart for a refused
// Apply — it returns before reaching that line — so this also guards against a future change
// that wires the refusal path through ScheduleRestart by mistake.
func TestARefusedSecondApplyDoesNotCancelThePendingRestart(t *testing.T) {
	manager, _ := testManager(t)
	epoch := manager.beginRestart()

	// The second Apply never reaches ScheduleRestart: applyGate refuses it while a restart is
	// pending, same gate the HTTP handler's 409 path reads.
	manager.mu.Lock()
	manager.restart = true
	manager.mu.Unlock()
	if err := manager.applyGate(ApplyOptions{Drain: "stop"}); !errors.As(err, new(ErrRestartPending)) {
		t.Fatalf("want ErrRestartPending, got %T %v", err, err)
	}

	var execed bool
	manager.execFn = func(string, []string, []string) error {
		execed = true
		return nil
	}
	if err := manager.fireRestart(epoch); err != nil {
		t.Fatal(err)
	}
	if !execed {
		t.Fatal("a refused second apply must not cancel the first apply's scheduled restart")
	}
}

// fakeBun installs a script answering --version and accepting install.
func fakeBun(t *testing.T, manager *Manager) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(manager.BunPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo " + BunVersion + "; exit 0; fi\ncase \" $* \" in *\" --production \"*) exit 0;; *) exit 3;; esac\n"
	if err := os.WriteFile(manager.BunPath(), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestEnsureWorkerUnpacksAndStamps(t *testing.T) {
	manager, _ := testManager(t)
	fakeBun(t, manager)
	tarball := workerTar(t, workerFiles("v0.9.0"))
	if err := os.WriteFile(manager.workerPending(), tarball, 0o600); err != nil {
		t.Fatal(err)
	}
	live := manager.workerDir()
	if err := os.MkdirAll(live, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(live, "VERSION"), []byte("v0.8.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := manager.EnsureWorker(context.Background(), "v0.9.0"); err != nil {
		t.Fatal(err)
	}
	if got := manager.WorkerVersion(); got != "v0.9.0" {
		t.Fatalf("VERSION = %q", got)
	}
	main, err := os.ReadFile(filepath.Join(live, "src", "main.ts"))
	if err != nil || string(main) != "// v0.9.0\n" {
		t.Fatalf("sources not unpacked: %q, %v", main, err)
	}
	if _, err := os.Stat(live + ".bak"); err != nil {
		t.Fatal("old sources must be kept as .bak")
	}
	if _, err := os.Stat(manager.workerPending()); !os.IsNotExist(err) {
		t.Fatal("staged tarball must be consumed")
	}
}

func TestEnsureWorkerSkipsWhenCurrent(t *testing.T) {
	manager, _ := testManager(t)
	live := manager.workerDir()
	if err := os.MkdirAll(filepath.Join(live, "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(live, "VERSION"), []byte("v0.9.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lock := []byte("lock\n")
	if err := os.WriteFile(filepath.Join(live, "bun.lock"), lock, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(lock)
	if err := os.WriteFile(manager.workerMark(), []byte(hex.EncodeToString(sum[:])+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Lock matches the marker: unpack skipped, install skipped, no bun needed.
	if err := manager.EnsureWorker(context.Background(), "v0.9.0"); err != nil {
		t.Fatalf("current worker must pass untouched: %v", err)
	}
}

func TestRollbackRestoresWorkerSources(t *testing.T) {
	manager, _ := testManager(t)
	if err := os.WriteFile(manager.backupBinPath(), []byte("old-gateway"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(manager.workerDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(manager.workerDir(), "src.ts"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(manager.workerBak(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(manager.workerBak(), "src.ts"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := manager.Rollback(fmt.Errorf("boom")); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(manager.workerDir(), "src.ts"))
	if err != nil || string(got) != "old" {
		t.Fatalf("worker sources not restored: %q, %v", got, err)
	}
}

func TestUntarRefusesEscape(t *testing.T) {
	manager, _ := testManager(t)
	tarball := workerTar(t, map[string]string{"../evil.sh": "x\n", "package.json": "{}\n"})
	if err := untarWorker(tarball, manager.workerDir()); err == nil {
		t.Fatal("a tarball escaping the dir must refuse")
	}
}

func TestEnsureBunDownloads(t *testing.T) {
	manager, _ := testManager(t)
	var hits int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		var zipped bytes.Buffer
		writer := zipWriter(t, &zipped)
		writeZipFile(t, writer, "bun-linux-x64/bun", "#!/bin/sh\necho "+BunVersion+"\n")
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write(zipped.Bytes())
	}))
	defer server.Close()
	manager.bunBaseURL = server.URL
	manager.client = server.Client()
	// The test carries its own deadline. A change that loses the base URL falls back to github's
	// real 35 MB runtime, and without a bound here that fetch outlives the mutation run's allowance:
	// three seconds of a slow link is enough to say the base URL was not used.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	path, err := manager.EnsureBun(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("bun not installed: %v", err)
	}
	if _, err := manager.EnsureBun(ctx); err != nil {
		t.Fatal(err)
	}
	if hits != 1 {
		t.Fatalf("installed bun must be reused, downloads = %d", hits)
	}
}

func TestApplyRefusesWhileRestartPending(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err == nil {
		t.Fatal("a second apply before restart must refuse")
	} else if !errors.As(err, new(ErrRestartPending)) {
		t.Fatalf("want ErrRestartPending, got %T %v", err, err)
	}
}

func TestPreflightNamesRelease(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(releaseJSON("v0.9.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL
	manager.client = server.Client()
	preflight := manager.Preflight(context.Background())
	if preflight.Version != "v0.8.0" || preflight.Latest != "v0.9.0" {
		t.Fatalf("preflight = %+v", preflight)
	}
	if preflight.Worker == "" || preflight.Bun == "" || preflight.Releases == "" {
		t.Fatalf("preflight must name every piece: %+v", preflight)
	}
}

func TestPreflightDegradesOffline(t *testing.T) {
	manager, _ := testManager(t)
	manager.latestURL = "http://127.0.0.1:1/releases/latest"
	manager.client = &http.Client{Timeout: 2 * time.Second}
	preflight := manager.Preflight(context.Background())
	if preflight.Latest != "" {
		t.Fatal("offline must leave latest empty")
	}
	if !strings.Contains(preflight.Releases, "unreachable") {
		t.Fatalf("offline must say unreachable: %q", preflight.Releases)
	}
	if preflight.Version != "v0.8.0" {
		t.Fatal("local answers survive a dead network")
	}
}

func TestApplyStopsRunsOnDrainStop(t *testing.T) {
	manager, _ := testManager(t)
	manager.RunsActive = func() bool { return true }
	var stopped int
	manager.StopRuns = func(context.Context) error { stopped++; return nil }
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	if stopped != 1 {
		t.Fatal("drain stop must stop runs before anything moves")
	}
}

func TestApplyNeedsStopperOnDrainStop(t *testing.T) {
	manager, _ := testManager(t)
	manager.RunsActive = func() bool { return true }
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err == nil {
		t.Fatal("active runs with no stopper must refuse")
	}
}

func TestApplyWipesSandboxesOnClean(t *testing.T) {
	manager, _ := testManager(t)
	var wiped []string
	manager.CleanVMs = func(ctx context.Context) error {
		wiped = append(wiped, "cleaned")
		return nil
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{CleanVMs: true, Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
	if len(wiped) != 1 {
		t.Fatal("clean VMs must wipe")
	}
}

func TestApplyKeepsSandboxesByDefault(t *testing.T) {
	manager, _ := testManager(t)
	manager.CleanVMs = func(context.Context) error {
		t.Fatal("keep must not wipe")
		return nil
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
}

func TestCleanSandboxesRemovesAndEmpties(t *testing.T) {
	state := t.TempDir()
	if err := os.MkdirAll(filepath.Join(state, "ws1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(state, "img.bin"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	called := map[string]bool{}
	err := CleanSandboxes(context.Background(), []string{"a", "b"}, func(_ context.Context, name string) error {
		called[name] = true
		return nil
	}, state)
	if err != nil {
		t.Fatal(err)
	}
	if !called["a"] || !called["b"] {
		t.Fatal("every named sandbox must be removed through the engine")
	}
	if entries, _ := os.ReadDir(state); len(entries) != 0 {
		t.Fatal("state dir must be emptied, not deleted")
	}
}

func TestCleanSandboxesMissingStateIsClean(t *testing.T) {
	if err := CleanSandboxes(context.Background(), nil, nil, filepath.Join(t.TempDir(), "absent")); err != nil {
		t.Fatalf("missing state dir must pass: %v", err)
	}
}

func TestCheckExecRunsStagedBinary(t *testing.T) {
	staged := filepath.Join(t.TempDir(), "fakebin")
	if err := os.WriteFile(staged, []byte(versionScript("v0.9.0")), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := checkExec(context.Background(), staged, "v0.9.0"); err != nil {
		t.Fatalf("runnable staged binary must pass: %v", err)
	}
	if err := checkExec(context.Background(), staged, "v9.9.9"); err == nil {
		t.Fatal("wrong tag must fail")
	}
	garbage := filepath.Join(t.TempDir(), "garbage")
	if err := os.WriteFile(garbage, []byte("not-a-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := checkExec(context.Background(), garbage, "v0.9.0"); err == nil {
		t.Fatal("garbage must fail")
	}
}

func TestRuntimeTagPrefersStamp(t *testing.T) {
	old := BuildVersion
	BuildVersion = "v0.9.9"
	defer func() { BuildVersion = old }()
	manager, _ := testManager(t)
	if err := manager.SetCurrentVersion("v0.8.0"); err != nil {
		t.Fatal(err)
	}
	if got := manager.RuntimeTag(); got != "v0.9.9" {
		t.Fatalf("execution must match the binary, got %q", got)
	}
}

func TestReleaseForFetchesByTag(t *testing.T) {
	manager, _ := testManager(t)
	var hits int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.URL.Path != "/o/r/releases/tags/v0.8.0" {
			t.Errorf("wrong release path %q", r.URL.Path)
		}
		_, _ = w.Write([]byte(releaseJSON("v0.8.0", "")))
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()
	release, err := manager.releaseFor(context.Background(), "v0.8.0")
	if err != nil || release.Tag != "v0.8.0" {
		t.Fatalf("release = %+v, %v", release, err)
	}
	if hits != 1 {
		t.Fatalf("one fetch, got %d", hits)
	}
	// Cached latest answers without the network.
	manager.mu.Lock()
	manager.latest = release
	manager.mu.Unlock()
	if _, err := manager.releaseFor(context.Background(), "v0.8.0"); err != nil {
		t.Fatal(err)
	}
	if hits != 1 {
		t.Fatal("cached tag must not refetch")
	}
	// The check state is untouched: latest stays what the check found.
	if status := manager.Status(); status.Latest != "v0.8.0" {
		t.Fatalf("latest = %q", status.Latest)
	}
}

func TestReleaseForNamesMissingTag(t *testing.T) {
	manager, _ := testManager(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()
	if _, err := manager.releaseFor(context.Background(), "vnope"); err == nil {
		t.Fatal("missing tag must fail plainly")
	} else if !strings.Contains(err.Error(), "vnope") {
		t.Fatalf("error must name the tag: %v", err)
	}
}

func TestApplyStopsWorkersBeforeWipe(t *testing.T) {
	manager, _ := testManager(t)
	order := []string{}
	manager.StopWorkers = func() { order = append(order, "stop") }
	manager.CleanVMs = func(context.Context) error {
		order = append(order, "wipe")
		if len(order) != 2 || order[0] != "stop" {
			t.Errorf("workers must stop before the wipe: %v", order)
		}
		return nil
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(versionScript("v0.9.0")))
	}))
	defer server.Close()
	manager.client = server.Client()
	manager.mu.Lock()
	manager.latest = Release{Tag: "v0.9.0", Assets: []Asset{
		{Name: "acornd-" + runtime.GOOS + "-" + runtime.GOARCH, URL: server.URL + "/gw"},
	}}
	manager.mu.Unlock()
	if err := manager.Apply(context.Background(), ApplyOptions{CleanVMs: true, Drain: "stop"}); err != nil {
		t.Fatal(err)
	}
}

func TestNotesResolvesSeveralTagsAndCachesThem(t *testing.T) {
	manager, _ := testManager(t)
	// Eight lanes mean concurrent handlers, so the counter needs its own lock:
	// the race detector caught the bare map here, not in the code under test.
	var hitsMu sync.Mutex
	hits := map[string]int{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsMu.Lock()
		hits[r.URL.Path]++
		hitsMu.Unlock()
		switch r.URL.Path {
		case "/o/r/releases/tags/v0.9.0", "/o/r/releases/tags/v0.9.1":
			tag := strings.TrimPrefix(r.URL.Path, "/o/r/releases/tags/")
			_, _ = w.Write([]byte(`{"tag_name":"` + tag + `","body":null,"assets":[]}`))
		case "/o/r/git/ref/tags/v0.9.0", "/o/r/git/ref/tags/v0.9.1":
			tag := strings.TrimPrefix(r.URL.Path, "/o/r/git/ref/tags/")
			sha := "sha-" + tag
			_, _ = w.Write([]byte(`{"object":{"sha":"` + sha + `","type":"tag"}}`))
		case "/o/r/git/tags/sha-v0.9.0", "/o/r/git/tags/sha-v0.9.1":
			tag := strings.TrimPrefix(r.URL.Path, "/o/r/git/tags/sha-")
			_, _ = w.Write([]byte(`{"message":"notes for ` + tag + `"}`))
		case "/o/r/releases/tags/vnope":
			http.Error(w, "not found", http.StatusNotFound)
		default:
			t.Errorf("unexpected path %q", r.URL.Path)
		}
	}))
	defer server.Close()
	manager.latestURL = server.URL + "/o/r/releases/latest"
	manager.client = server.Client()

	notes := manager.Notes(context.Background(), []string{"v0.9.0", "v0.9.1"})
	if notes["v0.9.0"] != "notes for v0.9.0" || notes["v0.9.1"] != "notes for v0.9.1" {
		t.Fatalf("notes = %v", notes)
	}
	// The second visit is answered from the cache: a tag's notes never change.
	hitsMu.Lock()
	before := len(hits)
	hitsMu.Unlock()
	again := manager.Notes(context.Background(), []string{"v0.9.0", "v0.9.1"})
	hitsMu.Lock()
	after := len(hits)
	hitsMu.Unlock()
	if after != before {
		t.Fatalf("the cache must answer, hits went from %d to %d", before, after)
	}
	if again["v0.9.0"] != "notes for v0.9.0" {
		t.Fatalf("notes = %v", again)
	}
	// A tag the source does not have is absent, not empty: the page can say so.
	tags := manager.Notes(context.Background(), []string{"vnope"})
	if _, ok := tags["vnope"]; ok {
		t.Fatalf("an unread tag must be absent, got %v", tags)
	}
}

// An update writes next to the running binary. When that folder belongs to root it refuses
// before it downloads anything, and the sentence names the fix — a permission error at swap time
// arrives after the download and explains nothing.
func TestApplyRefusesAnInstallFolderItCannotWrite(t *testing.T) {
	manager, _ := testManager(t)
	dir := filepath.Dir(manager.binPath)
	if err := os.Chmod(dir, 0o555); err != nil {
		t.Skipf("this file system will not take a read-only folder: %v", err)
	}
	defer func() { _ = os.Chmod(dir, 0o755) }()
	if os.Geteuid() == 0 {
		t.Skip("root writes anywhere, so the refusal cannot be demonstrated as root")
	}
	err := manager.Apply(context.Background(), ApplyOptions{Drain: "stop"})
	if err == nil {
		t.Fatal("an update into a read-only folder should be refused")
	}
	if !strings.Contains(err.Error(), "not writable by this user") {
		t.Fatalf("the refusal should say what is wrong: %v", err)
	}
	if !strings.Contains(err.Error(), "install.sh --dir ~/.acornd/bin") {
		t.Fatalf("the refusal should name the fix: %v", err)
	}
}

// The staged-binary check runs a build that may be older or newer than this one, so it names the
// install folder every way the binary could ask: a v0.15 binary cannot read the v0.14 environment
// and would otherwise answer about the live folder and be refused as the wrong version.
func TestTheVersionGateSpeaksEveryFolderName(t *testing.T) {
	seen := filepath.Join(t.TempDir(), "seen.txt")
	script := filepath.Join(t.TempDir(), "staged")
	body := "#!/bin/sh\n" +
		`printf '%s|%s|%s' "$ACORND_DATA_DIR" "$ACORND_HOME" "$ACORND_DATA" > ` + seen + "\n" +
		"echo v9.9.9\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := checkExec(context.Background(), script, "v9.9.9"); err != nil {
		t.Fatalf("the gate should accept the tag the staged build printed: %v", err)
	}
	payload, err := os.ReadFile(seen)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(string(payload), "|")
	if len(parts) != 3 {
		t.Fatalf("wanted three folder names, got %q", payload)
	}
	for _, part := range parts {
		if part == "" {
			t.Fatalf("one of the folder names was empty: %q", payload)
		}
		if part != parts[0] {
			t.Fatalf("the three names should point at one folder: %q", payload)
		}
	}
}
