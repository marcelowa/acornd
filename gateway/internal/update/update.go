// Package update is the self-update tier: version file, release check,
// backup set, migrate runner, health-gated switch, rollback.
//
// v1 reads GitHub releases only. The gateway checks once per hour and on
// demand; the update screen shows one dot, one screen, one click. A failed
// update returns to the last good build. See docs/adr/0019-self-update.md.
package update

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
)

// LatestURL is the v1 release source: GitHub releases only.
const LatestURL = "https://api.github.com/repos/marcelowa/acornd/releases/latest"

// CheckInterval is how often the gateway checks on its own.
const CheckInterval = time.Hour

// MaxBackups is how many backup sets are kept.
const MaxBackups = 3

// migrateFS is the release migrate scripts, baked into the binary: an
// update never depends on a checkout being beside it. --migrate-dir
// overrides it for script authors.
//
//go:embed migrate
var migrateFS embed.FS

// BuildVersion is the release tag stamped at build time. A fresh install
// from a release therefore knows its tag without a version file. The file
// wins when both exist: an update writes it, and what ran is what it says.
var BuildVersion string

// Release is one GitHub release, kept to the fields the screen reads.
type Release struct {
	Tag         string
	Name        string
	Notes       string
	PublishedAt string
	// Prerelease is GitHub's own flag: a build marked -rc, -testing, -pre
	// or the like is not production ready, and the picker hides it unless
	// someone asks for it.
	Prerelease bool
	Assets     []Asset
}

// Asset is one release file. ID is the API asset id: downloads go through
// the asset API, not the browser URL, because browser URLs 404 on private
// repos with a Bearer token while the asset API answers with a signed redirect.
type Asset struct {
	ID   int64
	Name string
	URL  string
	Size int64
}

// Settings are the install-wide settings page: channel and auto-check.
// There is no pin: the indicator follows the newest production release
// with nothing able to silence it, and a pick installs once.
type Settings struct {
	Channel   string `json:"channel"`
	AutoCheck bool   `json:"autoCheck"`
}

// DefaultSettings is what a fresh install gets.
func DefaultSettings() Settings {
	return Settings{Channel: "releases", AutoCheck: true}
}

// Running is one started workspace with runs, for the install dialog: it
// says what "stop runs" would stop. Counted by the control plane and handed
// in through Running, so this tier still knows nothing about conversations.
type Running struct {
	Workspace string `json:"workspace"`
	Runs      int    `json:"runs"`
}

// Status is what GET /api/update/status answers.
type Status struct {
	Current  string `json:"current"`
	Latest   string `json:"latest"`
	Notes    string `json:"notes"`
	Channel  string `json:"channel"`
	Checking bool   `json:"checking"`
	// Download sizes in bytes, for the screen's size line. Zero when the
	// release names no file for this platform.
	DownloadSize int64 `json:"downloadSize"`
	WorkerSize   int64 `json:"workerSize"`
	// Available means the newest production release is newer than the
	// running build — newer, not merely different: an rc installed from the
	// picker must not leave the bar pointing at an older GA.
	Available bool `json:"available"`
	// Failed carries the last rollback cause, so the screen can say it.
	Failed string `json:"failed,omitempty"`
	// RestartRequired is set after files are swapped but the process is old.
	RestartRequired bool `json:"restartRequired,omitempty"`
}

// Preflight is doctor's update section: what runs, what the worker is,
// whether the toolchain is here, and whether releases answer. Missing
// pieces say "first boot fetches": an install is complete before its
// first run, and doctor must not demand a network to say the rest.
type Preflight struct {
	Version  string `json:"version"`
	Worker   string `json:"worker"`
	Bun      string `json:"bun"`
	Latest   string `json:"latest,omitempty"`
	Releases string `json:"releases"`
}

// Preflight builds the update section. The release check degrades to a
// sentence offline: everything local is still answered.
func (m *Manager) Preflight(ctx context.Context) Preflight {
	status := m.Status()
	preflight := Preflight{Version: status.Current}
	if worker := m.WorkerVersion(); worker != "" {
		preflight.Worker = worker
	} else if status.Current == "dev" {
		preflight.Worker = "dev (repo sources)"
	} else {
		preflight.Worker = "missing (first boot fetches)"
	}
	if path, ok := m.bunReady(); ok {
		preflight.Bun = BunVersion + " (" + path + ")"
	} else {
		preflight.Bun = "missing (first boot fetches)"
	}
	release, err := m.Check(ctx)
	if err != nil {
		preflight.Releases = releaseProblem(err)
	} else {
		preflight.Latest = release.Tag
		preflight.Releases = "reachable"
	}
	return preflight
}

func releaseProblem(err error) string {
	if os.Getenv("ACORND_GITHUB_TOKEN") == "" && strings.Contains(err.Error(), "404") {
		return "not found: a private repo needs ACORND_GITHUB_TOKEN, or no releases exist yet"
	}
	return "unreachable: " + err.Error()
}

// ApplyOptions are POST /api/update/apply.
type ApplyOptions struct {
	CleanVMs bool
	Drain    string
	// Tag picks the release to install. Empty means the release the last
	// check found: the top-bar indicator's one-click path. A tag here is
	// the update screen's picker: any listed release, not only latest.
	Tag string
}

// ErrRunsActive is the refusal when runs are active and drain is "wait".
type ErrRunsActive struct{}

func (ErrRunsActive) Error() string {
	return "runs are active: wait for drain, stop runs and update, or cancel"
}

// ErrRestartPending is the refusal when files are swapped but the process
// is still the old build: restart first, update after.
type ErrRestartPending struct{}

func (ErrRestartPending) Error() string {
	return "restart pending: restart the gateway to finish the update, then update again"
}

// ErrReleaseNotFound names a tag the release source does not have, so a
// picker typo or a stale list answers 404 rather than a server error.
var ErrReleaseNotFound = errors.New("release not found")

// Manager owns the update state for one install.
type Manager struct {
	dataDir    string
	binPath    string
	migrateDir string
	latestURL  string
	bunBaseURL string
	// client answers the metadata calls: the reply is small and a slow one is a broken one, so
	// it keeps a short total deadline.
	client *http.Client
	// assetClient moves release assets, which are tens of megabytes on links that are not fast.
	// It bounds the wait for the first byte and never the whole transfer: a total deadline here
	// is what made every update below ~700 KB/s time out with "context deadline exceeded".
	assetClient *http.Client
	// transferTimeout is the outer bound on one asset transfer. It is a safety net for a
	// connection that dies mid-file, not a speed limit.
	transferTimeout time.Duration

	mu       sync.Mutex
	settings Settings
	current  string
	latest   Release
	checking bool

	// notesMu guards the notes cache: a tag's notes never change, so one read
	// per process is enough, and the page's "what changed in between" asks
	// once for several tags instead of one read each (the owner: five
	// seconds of nothing while the list filled in).
	// now is the clock the backup stamp is taken from. It is a field for one reason: two
	// backups in the same nanosecond have to share a stamp for the numbering rule to be
	// testable at all, and that rule exists because rotation counts folders.
	now func() time.Time

	notesMu    sync.Mutex
	notesCache map[string]string
	failed     string
	restart    bool

	// restartEpoch pairs a scheduled self-restart with whichever ScheduleRestart call made it:
	// Rollback bumps it, so a goroutine still asleep (or still waiting for restartMu) when a
	// rollback lands finds the epoch it captured stale and returns without touching anything. A
	// refused Apply never calls ScheduleRestart at all, so it never bumps this and never cancels
	// a restart someone else is waiting on. Atomic, not m.mu: beginRestart can run concurrently
	// with Rollback or fireRestart holding restartMu, and a plain counter needs its own guard
	// either way.
	restartEpoch atomic.Int64
	// restartMu serializes fireRestart against Rollback: whichever of the two reaches it first
	// runs to completion before the other is let in, so a Rollback that wins never has its
	// renames read mid-swap by the exec, and a restart that wins is never interrupted mid-exec by
	// a Rollback that was already too late to matter.
	restartMu sync.Mutex
	// restartDelay is how long ScheduleRestart waits before it checks restartEpoch and, if it is
	// still current, restarts. ACORND_UPDATE_RESTART_DELAY overrides it: a test proving the
	// cancellation needs this to never fire during the run, not to win a race against it.
	restartDelay time.Duration
	// execFn is what Restart calls to become the new binary: syscall.Exec by default, replaced in
	// tests, because a test process that actually exec'd would replace the test binary itself.
	execFn func(argv0 string, argv []string, envv []string) error

	// RunsActive reports whether any conversation is running. Injected so
	// tests need no control plane.
	RunsActive func() bool
	// StopRuns aborts every running conversation. Apply calls it when
	// drain is "stop": the dialog promises it, so the gateway does it.
	StopRuns func(ctx context.Context) error
	// CleanVMs wipes the sandbox tier for a Start-clean update. Injected
	// for the same reason as RunsActive.
	CleanVMs func(ctx context.Context) error
	// StopWorkers terminates worker processes without touching sandboxes.
	// Apply calls it before wiping (so no orphan resurrects the VMs) and
	// Restart calls it before exec (so no orphan serves old code).
	StopWorkers func()
	// IsAdmin decides POST /api/update/apply. Default allow: single user
	// now, admin later. Return false to get the 403 path today.
	IsAdmin func(r *http.Request) bool
	// Running names the started workspaces with runs, for the install dialog:
	// it says what stopping runs would stop. Injected, so this tier stays
	// free of the control plane.
	Running func() []Running
}

// New builds a Manager. Empty binPath means the current executable.
// migrateDir is where a development build keeps release scripts; empty means the ones baked into
// the binary. Tests set it directly, which is the only caller that wants a directory.
// explicitly in production; empty disables the migrate step in tests.
// envOr is the value of an environment variable, or the default when it is empty.
func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

// envDuration is the duration named by the variable, or fallback when it is unset or does not
// parse: a malformed override must behave as if nothing were set, not panic the gateway.
func envDuration(name string, fallback time.Duration) time.Duration {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback
	}
	parsed, err := time.ParseDuration(raw)
	if err != nil {
		return fallback
	}
	return parsed
}

// RestartDelay is how long the apply and manual-restart handlers wait before a self-restart
// fires: the answer goes out first, so the client sees the result before the stream drops and
// reconnects.
const RestartDelay = 500 * time.Millisecond

func New(dataDir, binPath string) *Manager {
	if binPath == "" {
		if executable, err := os.Executable(); err == nil {
			binPath = executable
		}
	}
	// ACORND_UPDATE_URL points the release lookups at a mirror. It is the same kind of
	// decision as ACORND_GITHUB_TOKEN, which is already an environment variable for the same
	// reason — a private mirror or a rate-limited API — and it is what lets the update screen be
	// tested against a server instead of against github.
	return &Manager{
		dataDir:         dataDir,
		binPath:         binPath,
		latestURL:       envOr("ACORND_UPDATE_URL", LatestURL),
		client:          &http.Client{Timeout: 30 * time.Second},
		assetClient:     newAssetClient(),
		transferTimeout: defaultTransferTimeout,
		restartDelay:    envDuration("ACORND_UPDATE_RESTART_DELAY", RestartDelay),
		execFn:          syscall.Exec,
		settings:        DefaultSettings(),
		IsAdmin:         func(*http.Request) bool { return true },
	}
}

// defaultTransferTimeout bounds one asset transfer. The linux/amd64 binary is 21 MB and took 266 s
// on an 81 KB/s link; fifteen minutes leaves room for a link far slower than that and still ends a
// connection that stops delivering bytes.
const defaultTransferTimeout = 15 * time.Minute

// assetHeaderTimeout is how long an asset request waits for the response headers before giving up: a
// server that never answers is not a slow download.
const assetHeaderTimeout = 30 * time.Second

// newAssetClient is the client for release assets: the same transport as the rest of the process
// (proxy, TLS, HTTP/2) with the total deadline taken off and the header wait bounded instead.
func newAssetClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = assetHeaderTimeout
	return &http.Client{Transport: transport}
}

func (m *Manager) versionPath() string       { return filepath.Join(m.dataDir, "version") }
func (m *Manager) settingsPath() string      { return layout.Update(m.dataDir) }
func (m *Manager) backupsDir() string        { return filepath.Join(m.dataDir, "backups") }
func (m *Manager) pendingPath() string       { return filepath.Join(m.dataDir, "update.pending") }
func (m *Manager) failedPath() string        { return filepath.Join(m.dataDir, "update.failed") }
func (m *Manager) backupBinPath() string     { return m.binPath + ".bak" }
func (m *Manager) backupVersionPath() string { return m.binPath + ".bak.version" }

// writeAtomic publishes the file at source at path through a temp file and a rename:
// a worker restarting mid-swap execs the old file or the new one, never a
// half-written one. The copy happens beside the destination, so a source on
// another file system (a data folder under /var, a binary in ~/bin) still
// publishes with one rename.
func writeAtomic(path, source string) error {
	payload, err := os.Open(source)
	if err != nil {
		return fmt.Errorf("update: cannot read the download: %w", err)
	}
	defer func() { _ = payload.Close() }()
	temp, err := os.CreateTemp(filepath.Dir(path), ".new-*")
	if err != nil {
		return fmt.Errorf("update: cannot stage %s: %w", path, err)
	}
	tempPath := temp.Name()
	defer func() { _ = os.Remove(tempPath) }()
	if _, err := io.Copy(temp, payload); err != nil {
		_ = temp.Close()
		return fmt.Errorf("update: cannot write %s: %w", path, err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("update: cannot write %s: %w", path, err)
	}
	if err := os.Chmod(tempPath, 0o755); err != nil {
		return fmt.Errorf("update: cannot write %s: %w", path, err)
	}
	if err := os.Rename(tempPath, path); err != nil {
		return fmt.Errorf("update: cannot publish %s: %w", path, err)
	}
	return nil
}

// Open loads settings, version, and the last failure marker.
func (m *Manager) Open() error {
	if payload, err := os.ReadFile(m.settingsPath()); err == nil {
		var settings Settings
		if err := json.Unmarshal(payload, &settings); err == nil {
			if settings.Channel == "" {
				settings.Channel = "releases"
			}
			m.settings = settings
		}
	}
	if payload, err := os.ReadFile(m.versionPath()); err == nil {
		m.current = strings.TrimSpace(string(payload))
	}
	if m.current == "" {
		m.current = BuildVersion
	}
	if m.current == "" {
		m.current = "dev"
	}
	if payload, err := os.ReadFile(m.failedPath()); err == nil {
		m.failed = strings.TrimSpace(string(payload))
	}
	return nil
}

// SaveSettings writes the Updates tab.
func (m *Manager) SaveSettings(settings Settings) error {
	if settings.Channel == "" {
		settings.Channel = "releases"
	}
	m.mu.Lock()
	m.settings = settings
	m.mu.Unlock()
	payload, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(m.settingsPath(), append(payload, '\n'), 0o600)
}

// Settings reads the install-wide settings page.
func (m *Manager) Settings() Settings {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings
}

// Runs answers what a drain-stop would stop: the started workspaces with
// running conversations, and how many in each. Nil means nothing can
// answer, which reads as none.
func (m *Manager) Runs() []Running {
	if m.Running == nil {
		return nil
	}
	return m.Running()
}

// SetCurrentVersion records the running tag.
func (m *Manager) SetCurrentVersion(tag string) error {
	m.mu.Lock()
	m.current = tag
	m.mu.Unlock()
	return os.WriteFile(m.versionPath(), []byte(tag+"\n"), 0o644)
}

// Status builds the screen's answer.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return Status{
		Current:         m.current,
		Latest:          m.latest.Tag,
		Notes:           m.latest.Notes,
		Channel:         m.settings.Channel,
		Checking:        m.checking,
		Available:       newerThan(m.latest.Tag, m.current),
		Failed:          m.failed,
		RestartRequired: m.restart,
		DownloadSize:    AssetFor(m.latest).Size,
		WorkerSize:      WorkerTarballAsset(m.latest).Size,
	}
}

// Check forces a release check now.
func (m *Manager) Check(ctx context.Context) (Release, error) {
	m.mu.Lock()
	m.checking = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		m.checking = false
		m.mu.Unlock()
	}()
	release, err := m.fetch(ctx)
	if err != nil {
		return Release{}, err
	}
	m.mu.Lock()
	m.latest = release
	m.mu.Unlock()
	return release, nil
}

// StartLoop checks on demand plus once per hour when auto-check is on.
func (m *Manager) StartLoop(ctx context.Context) {
	ticker := time.NewTicker(CheckInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if m.Settings().AutoCheck {
				_, _ = m.Check(ctx)
			}
		}
	}
}

// get asks GitHub, with the install's token when it has one. Every
// release read goes through here, so the private-repo header cannot be
// forgotten on one path and present on another.
func (m *Manager) get(ctx context.Context, url string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if token := os.Getenv("ACORND_GITHUB_TOKEN"); token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	return m.client.Do(request)
}

func (m *Manager) fetch(ctx context.Context) (Release, error) {
	url := m.latestURL
	if url == "" {
		url = LatestURL
	}
	response, err := m.get(ctx, url)
	if err != nil {
		return Release{}, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return Release{}, fmt.Errorf("releases: github answered %s", response.Status)
	}
	release, err := parseRelease(response.Body)
	if err != nil {
		return Release{}, err
	}
	// The check's own release gets its notes resolved too: the status carries
	// them, and the page should not need a second read to say what changed.
	m.resolveNotes(ctx, &release)
	return release, nil
}

// Release answers one release by tag, notes resolved: the update page's
// read for a version outside the list and for the running row. A tag the
// source does not have answers ErrReleaseNotFound.
func (m *Manager) Release(ctx context.Context, tag string) (Release, error) {
	release, err := m.releaseFor(ctx, tag)
	if err != nil {
		return Release{}, err
	}
	m.resolveNotes(ctx, &release)
	return release, nil
}

// NotesConcurrency is how many releases the notes read resolves at once: a picker
// open must not burst the API flat, and three calls per tag is the cost here.
const NotesConcurrency = 8

// Notes resolves the notes of several releases at once, by tag. The page's
// "what changed in between" needs a handful of them, and one read per release
// over three API calls each was the five seconds the owner waited through.
// Each tag is resolved at most once per process — notes never change — and a
// tag that cannot be read is simply absent from the answer, while a tag with
// no notes at all answers with an empty string.
func (m *Manager) Notes(ctx context.Context, tags []string) map[string]string {
	notes := make(map[string]string, len(tags))
	var missing []string
	m.notesMu.Lock()
	if m.notesCache == nil {
		m.notesCache = make(map[string]string, len(tags))
	}
	for _, tag := range tags {
		if cached, ok := m.notesCache[tag]; ok {
			notes[tag] = cached
			continue
		}
		missing = append(missing, tag)
	}
	m.notesMu.Unlock()

	resolved := make([]string, len(missing))
	read := make([]bool, len(missing))
	var wait sync.WaitGroup
	lanes := make(chan struct{}, NotesConcurrency)
	for index, tag := range missing {
		wait.Go(func() {
			lanes <- struct{}{}
			defer func() { <-lanes }()
			release, err := m.Release(ctx, tag)
			if err != nil {
				return
			}
			resolved[index] = release.Notes
			read[index] = true
		})
	}
	wait.Wait()

	m.notesMu.Lock()
	if len(m.notesCache) > 200 {
		// A tag's notes never change, so the cache only grows; a cap keeps a
		// long-lived process honest rather than clever.
		m.notesCache = make(map[string]string, len(tags))
	}
	for index, tag := range missing {
		// A read that happened is cached even when it found no notes: the
		// answer says "no notes", not "could not read", and it says it once.
		// A read that failed is not cached, so the next visit tries again.
		if !read[index] {
			continue
		}
		m.notesCache[tag] = resolved[index]
		notes[tag] = resolved[index]
	}
	m.notesMu.Unlock()
	return notes
}

// resolveNotes fills an empty body from the tag annotation. GitHub release
// bodies are null for every release cut before the workflow started filling
// them, and the notes live in the tag message (`git tag -a`) — which is why
// the page's "what changed" had no source until this read. Best effort: a
// release whose notes cannot be read still installs, it just says there are
// none.
func (m *Manager) resolveNotes(ctx context.Context, release *Release) {
	if release.Notes != "" {
		return
	}
	response, err := m.get(ctx, m.apiBase()+"/git/ref/tags/"+release.Tag)
	if err != nil {
		return
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return
	}
	var ref struct {
		Object struct {
			SHA  string `json:"sha"`
			Type string `json:"type"`
		} `json:"object"`
	}
	if err := json.NewDecoder(response.Body).Decode(&ref); err != nil {
		return
	}
	// A lightweight tag has no annotation to read: the object is the commit.
	if ref.Object.Type != "tag" || ref.Object.SHA == "" {
		return
	}
	tagged, err := m.get(ctx, m.apiBase()+"/git/tags/"+ref.Object.SHA)
	if err != nil {
		return
	}
	defer func() { _ = tagged.Body.Close() }()
	if tagged.StatusCode != http.StatusOK {
		return
	}
	var object struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(tagged.Body).Decode(&object); err != nil {
		return
	}
	release.Notes = strings.TrimSpace(object.Message)
	m.cacheNotes(release.Tag, release.Notes)
}

// cacheNotes remembers a tag's notes: they never change, so one read per tag is
// enough, and the page's batch read can answer from here.
func (m *Manager) cacheNotes(tag, notes string) {
	if tag == "" {
		return
	}
	m.notesMu.Lock()
	defer m.notesMu.Unlock()
	if m.notesCache == nil {
		m.notesCache = make(map[string]string)
	}
	m.notesCache[tag] = notes
}

// githubRelease is one release as GitHub answers it, the shape the single
// release, the tag, and the list endpoints all share.
type githubRelease struct {
	TagName     string `json:"tag_name"`
	Name        string `json:"name"`
	Body        string `json:"body"`
	PublishedAt string `json:"published_at"`
	Draft       bool   `json:"draft"`
	Prerelease  bool   `json:"prerelease"`
	Assets      []struct {
		ID   int64  `json:"id"`
		Name string `json:"name"`
		URL  string `json:"browser_download_url"`
		Size int64  `json:"size"`
	} `json:"assets"`
}

// release keeps the fields the screen reads, and refuses an answer with
// no tag: an untagged release cannot be installed or named.
func (payload githubRelease) release() (Release, error) {
	if payload.TagName == "" {
		return Release{}, fmt.Errorf("releases: answer has no tag_name")
	}
	release := Release{
		Tag:         payload.TagName,
		Name:        payload.Name,
		Notes:       payload.Body,
		PublishedAt: payload.PublishedAt,
		Prerelease:  payload.Prerelease,
	}
	for _, asset := range payload.Assets {
		release.Assets = append(release.Assets, Asset{ID: asset.ID, Name: asset.Name, URL: asset.URL, Size: asset.Size})
	}
	return release, nil
}

func parseRelease(body io.Reader) (Release, error) {
	var payload githubRelease
	if err := json.NewDecoder(body).Decode(&payload); err != nil {
		return Release{}, fmt.Errorf("releases: cannot read answer: %w", err)
	}
	return payload.release()
}

// parseReleaseList reads the list endpoint. A draft stays out — a draft is
// not a release yet — and an entry with no tag is skipped rather than
// failing the whole list: one bad row must not blank the picker.
func parseReleaseList(body io.Reader) ([]Release, error) {
	var payload []githubRelease
	if err := json.NewDecoder(body).Decode(&payload); err != nil {
		return nil, fmt.Errorf("releases: cannot read answer: %w", err)
	}
	releases := make([]Release, 0, len(payload))
	for _, item := range payload {
		if item.Draft || item.TagName == "" {
			continue
		}
		release, err := item.release()
		if err != nil {
			return nil, err
		}
		releases = append(releases, release)
	}
	return releases, nil
}

// DefaultListLimit is what the update screen asks for: the last twenty
// releases, as the owner chose.
const DefaultListLimit = 20

// MaxListLimit is GitHub's page cap.
const MaxListLimit = 100

// List answers the update screen's picker: the newest releases, newest
// first by tag. Pre-releases are hidden unless includePrerelease, because
// GA is the default channel. The fetch is on demand — the picker is a
// place someone visits, not a poll — and there is no cache: a picker that
// shows a stale list is worse than one that waits a moment.
func (m *Manager) List(ctx context.Context, limit int, includePrerelease bool) ([]Release, error) {
	if limit <= 0 {
		limit = DefaultListLimit
	}
	if limit > MaxListLimit {
		limit = MaxListLimit
	}
	response, err := m.get(ctx, fmt.Sprintf("%s/releases?per_page=%d", m.apiBase(), limit))
	if err != nil {
		return nil, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("releases: github answered %s", response.Status)
	}
	releases, err := parseReleaseList(response.Body)
	if err != nil {
		return nil, err
	}
	visible := make([]Release, 0, len(releases))
	for _, release := range releases {
		if release.Prerelease && !includePrerelease {
			continue
		}
		visible = append(visible, release)
	}
	sort.SliceStable(visible, func(i, j int) bool { return compareTags(visible[i].Tag, visible[j].Tag) > 0 })
	return visible, nil
}

// compareTags orders release tags as versions, not as text: v0.9.33 is
// newer than v0.9.9, and an -rc suffix sits below its own base release.
// A tag that does not parse falls back to text, so a stray tag still
// sorts somewhere instead of breaking the list.
func compareTags(a, b string) int {
	aNumbers, aPre, aOK := tagParts(a)
	bNumbers, bPre, bOK := tagParts(b)
	if !aOK || !bOK {
		return strings.Compare(a, b)
	}
	return compareParsed(aNumbers, aPre, bNumbers, bPre)
}

// newerThan reports whether a is a release newer than b. Two tags that do
// not parse are never "newer": a mark that cannot say what it compares is a
// lie, and the update page still lists every release by name.
func newerThan(a, b string) bool {
	aNumbers, aPre, aOK := tagParts(a)
	bNumbers, bPre, bOK := tagParts(b)
	if !aOK || !bOK {
		return false
	}
	return compareParsed(aNumbers, aPre, bNumbers, bPre) > 0
}

// Relation says what a release is next to the running build, in the words the
// page shows: "running", "newer", "older", or "unknown" when one of the two
// tags does not parse (a dev build, a stray tag). It is answered here so the
// interface never derives a second version truth of its own.
func Relation(current, tag string) string {
	switch {
	case tag == current:
		return "running"
	case newerThan(tag, current):
		return "newer"
	case newerThan(current, tag):
		return "older"
	default:
		return "unknown"
	}
}

// compareParsed compares two parsed tags: the numbers first, then the
// suffix, where a plain tag is the production build.
func compareParsed(aNumbers []int, aPre string, bNumbers []int, bPre string) int {
	for i := range aNumbers {
		if aNumbers[i] != bNumbers[i] {
			return sign(aNumbers[i] - bNumbers[i])
		}
	}
	if aPre == "" && bPre != "" {
		return 1
	}
	if aPre != "" && bPre == "" {
		return -1
	}
	return comparePrerelease(aPre, bPre)
}

// tagParts splits v<major>.<minor>.<patch>[-suffix] into its numbers and
// its suffix. A tag missing the shape says so, and compareTags falls back.
func tagParts(tag string) ([]int, string, bool) {
	tag = strings.TrimPrefix(tag, "v")
	pre := ""
	if at := strings.Index(tag, "-"); at >= 0 {
		pre = tag[at+1:]
		tag = tag[:at]
	}
	segments := strings.Split(tag, ".")
	if len(segments) != 3 {
		return nil, "", false
	}
	numbers := make([]int, 0, len(segments))
	for _, segment := range segments {
		number, err := strconv.Atoi(segment)
		if err != nil {
			return nil, "", false
		}
		numbers = append(numbers, number)
	}
	return numbers, pre, true
}

// comparePrerelease orders two suffixes of the same base: rc.1 below rc.2,
// and rc.1 below rc.1.1, as semver does. Empty beats nothing: the plain
// tag was already handled by the caller.
func comparePrerelease(a, b string) int {
	aParts := strings.FieldsFunc(a, func(r rune) bool { return r == '.' || r == '-' })
	bParts := strings.FieldsFunc(b, func(r rune) bool { return r == '.' || r == '-' })
	for i := 0; i < len(aParts) && i < len(bParts); i++ {
		aNumber, aErr := strconv.Atoi(aParts[i])
		bNumber, bErr := strconv.Atoi(bParts[i])
		if aErr == nil && bErr == nil {
			if aNumber != bNumber {
				return sign(aNumber - bNumber)
			}
			continue
		}
		if compared := strings.Compare(aParts[i], bParts[i]); compared != 0 {
			return compared
		}
	}
	return sign(len(aParts) - len(bParts))
}

// sign keeps a comparison to -1, 0, or 1.
func sign(delta int) int {
	switch {
	case delta < 0:
		return -1
	case delta > 0:
		return 1
	default:
		return 0
	}
}

// AssetFor picks the release file for this platform, or "" when the
// release publishes none. Names follow `acornd-<goos>-<goarch>`.
func AssetFor(release Release) Asset {
	return assetNamed(release, "acornd-"+runtime.GOOS+"-"+runtime.GOARCH)
}

// WorkerTarballAsset picks the worker sources tarball, or "" when the
// release predates it: then the worker step is skipped and the live
// sources keep running.
func WorkerTarballAsset(release Release) Asset {
	return assetNamed(release, WorkerTarball)
}

func assetNamed(release Release, name string) Asset {
	for _, asset := range release.Assets {
		if asset.Name == name {
			return asset
		}
	}
	return Asset{}
}

// Backup copies config, state DB, and workspace list into
// <data-dir>/backups/<timestamp>/ and keeps the last 3. Secrets and pending secret requests
// are never backed up: credentials.json, secrets.json, and every workspace's pending.json stay
// out, and old copies are scrubbed. Update stops when backup fails.
func (m *Manager) Backup() (string, error) {
	clock := m.now
	if clock == nil {
		clock = time.Now
	}
	stamp := clock().UTC().Format("20060102-150405.000000000")
	dir := filepath.Join(m.backupsDir(), stamp)
	// Same-nanosecond backups must not share a folder: rotation counts
	// folders, and two backups in one would silently be one.
	for i := 1; ; i++ {
		if _, err := os.Stat(dir); os.IsNotExist(err) {
			break
		}
		dir = filepath.Join(m.backupsDir(), fmt.Sprintf("%s-%d", stamp, i))
	}
	files := []string{layout.Config(m.dataDir), layout.Settings(m.dataDir), layout.Registry(m.dataDir), m.versionPath(), m.settingsPath()}
	for _, source := range files {
		payload, err := os.ReadFile(source)
		if err != nil {
			continue
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return "", err
		}
		if err := os.WriteFile(filepath.Join(dir, filepath.Base(source)), payload, 0o600); err != nil {
			return "", err
		}
	}
	if err := copyDir(filepath.Join(m.dataDir, "state"), filepath.Join(dir, "state")); err != nil {
		return "", err
	}
	if err := m.pruneBackups(); err != nil {
		return "", err
	}
	m.scrubSecrets()
	return dir, nil
}

// Backups lists kept backup sets, newest last.
func (m *Manager) Backups() []string {
	entries, err := os.ReadDir(m.backupsDir())
	if err != nil {
		return nil
	}
	var names []string
	for _, entry := range entries {
		if entry.IsDir() {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	return names
}

// scrubSecrets removes the secret stores and pending secret requests from kept backup sets:
// old backups may hold them, new ones never do.
func (m *Manager) scrubSecrets() {
	pendingBase := filepath.Base(layout.Pending(""))
	for _, name := range m.Backups() {
		set := filepath.Join(m.backupsDir(), name)
		for _, secret := range []string{filepath.Join(set, "credentials.json"), layout.Secrets(set)} {
			_ = os.Remove(secret)
		}
		scrubPending(filepath.Join(set, "state"), pendingBase)
	}
}

// scrubPending removes every workspace's pending-request file under a backup's state tree: a
// copy should never have made one, and a backup from before this rule did.
func scrubPending(stateDir, pendingBase string) {
	entries, err := os.ReadDir(stateDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		_ = os.Remove(filepath.Join(stateDir, entry.Name(), pendingBase))
	}
}

func (m *Manager) pruneBackups() error {
	names := m.Backups()
	for len(names) > MaxBackups {
		oldest := filepath.Join(m.backupsDir(), names[0])
		if err := os.RemoveAll(oldest); err != nil {
			return err
		}
		names = names[1:]
	}
	return nil
}

// copyDir copies the resources a workspace keeps: absent or empty is nothing to do, because a
// folder nobody has written to is a workspace that has none yet.
func copyDir(source, target string) error {
	info, err := os.Stat(source)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		return nil
	}
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return nil
	}
	if err := os.MkdirAll(target, 0o700); err != nil {
		return err
	}
	for _, entry := range entries {
		if err := copyEntry(source, target, entry); err != nil {
			return err
		}
	}
	return nil
}

// copyEntry is one member: a folder is the same walk again, and a file is read and written whole.
// These are configuration files, not a database, so a whole file is the right unit. A workspace's
// pending secret requests are excluded here, the same way credentials.json and secrets.json never
// reach this tree in the first place.
func copyEntry(source, target string, entry os.DirEntry) error {
	from := filepath.Join(source, entry.Name())
	to := filepath.Join(target, entry.Name())
	if entry.IsDir() {
		return copyDir(from, to)
	}
	if entry.Name() == filepath.Base(layout.Pending("")) {
		return nil
	}
	payload, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	return os.WriteFile(to, payload, 0o600)
}

// Migrate runs the <tag>.sh release script: from --migrate-dir when set,
// else from the scripts baked into the binary. Missing script means
// nothing to do. Non-zero exit is the error the boot refuses on: boot
// stops and rollback starts. No silent fix-ups live anywhere else.
func (m *Manager) Migrate(ctx context.Context, tag string) error {
	if m.migrateDir != "" {
		script := filepath.Join(m.migrateDir, tag+".sh")
		if _, err := os.Stat(script); err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		return runScript(ctx, script, m.dataDir, tag)
	}
	body, err := migrateFS.ReadFile("migrate/" + tag + ".sh")
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	temp, err := os.CreateTemp("", "acornd-migrate-*.sh")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer func() { _ = os.Remove(tempPath) }()
	if _, err := temp.Write(body); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tempPath, 0o700); err != nil {
		return err
	}
	return runScript(ctx, tempPath, m.dataDir, tag)
}

func runScript(ctx context.Context, script, dataDir, tag string) error {
	command := exec.CommandContext(ctx, "sh", script, dataDir)
	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("migrate %s: %w: %s", tag, err, strings.TrimSpace(string(output)))
	}
	return nil
}

// Apply backs up, downloads, verifies, swaps, and stages the migrate.
// It answers ErrRunsActive when runs are active and drain is not "stop".
// The process is still the old build when Apply returns: restart it, and
// the new binary migrates at boot before serving.
func (m *Manager) Apply(ctx context.Context, options ApplyOptions) error {
	if options.Drain == "" {
		options.Drain = "wait"
	}
	if err := m.applyGate(options); err != nil {
		return err
	}
	release, err := m.pickRelease(ctx, options)
	if err != nil {
		return err
	}
	staged, err := m.stage(ctx, release)
	if err != nil {
		return err
	}
	// The staged file is a copy source from here on: swap writes its own file beside the binary
	// and renames it, so the download is dropped either way.
	defer func() { _ = os.Remove(staged) }()
	if err := m.drainRuns(ctx, options); err != nil {
		return err
	}
	if err := m.cleanVMs(ctx, options); err != nil {
		return err
	}
	return m.swap(staged, release.Tag)
}

// applyGate refuses an update that cannot start: runs in flight it has not been told to stop, a
// restart already pending, and a folder this user cannot write. The folder is asked before any byte
// moves, because the swap is where an unwritable install fails otherwise — after the download, half
// way through, as a permission error with no fix in it.
func (m *Manager) applyGate(options ApplyOptions) error {
	if m.RunsActive != nil && m.RunsActive() && options.Drain != "stop" {
		return ErrRunsActive{}
	}
	m.mu.Lock()
	pending := m.restart
	m.mu.Unlock()
	// A second apply would move the new build aside as .bak and strand the rollback: one update
	// per restart.
	if pending {
		return ErrRestartPending{}
	}
	return m.checkInstallFolder()
}

// pickRelease is which release this update installs: the tag that was asked for, else the cached
// latest, else a fresh check.
func (m *Manager) pickRelease(ctx context.Context, options ApplyOptions) (Release, error) {
	m.mu.Lock()
	release := m.latest
	m.mu.Unlock()
	if options.Tag != "" {
		// The picker's path: install the tag that was chosen, which need not be latest.
		// releaseFor reuses the cached latest when it already answers.
		return m.releaseFor(ctx, options.Tag)
	}
	if release.Tag == "" {
		return m.Check(ctx)
	}
	return release, nil
}

// stage downloads and proves the new build, and stages the worker's tarball beside it. Nothing is
// moved: every failure in here leaves the running gateway and its backup exactly as they were.
// What it returns is the verified binary on disk, which swap copies into place.
func (m *Manager) stage(ctx context.Context, release Release) (string, error) {
	asset := AssetFor(release)
	if asset.URL == "" {
		return "", fmt.Errorf("releases: no binary for %s/%s in %s", runtime.GOOS, runtime.GOARCH, release.Tag)
	}
	worker := WorkerTarballAsset(release)
	if _, err := m.Backup(); err != nil {
		return "", fmt.Errorf("backup failed, update stopped: %w", err)
	}
	// The checksum list comes first: a release this build cannot verify should cost no bytes.
	// One fetch covers every file, so the worker tarball reuses it.
	list, err := m.checksumList(ctx, release)
	if err != nil {
		return "", err
	}
	staged, err := m.verifiedAsset(ctx, asset, list, release.Tag)
	if err != nil {
		return "", err
	}
	// The staged binary must execute and name its tag before it may replace the running one:
	// checksums prove intact, execution proves runnable.
	if err := checkExec(ctx, staged, release.Tag); err != nil {
		_ = os.Remove(staged)
		return "", err
	}
	if err := m.stageWorkerTarball(ctx, release, worker, list); err != nil {
		_ = os.Remove(staged)
		return "", err
	}
	return staged, nil
}

// stageWorkerTarball downloads and verifies the worker's tarball. It stages rather than activates: the new
// gateway unpacks and installs it at boot, when bun is ensured and a failure refuses loudly instead
// of bricking.
func (m *Manager) stageWorkerTarball(ctx context.Context, release Release, worker Asset, list string) error {
	if worker.URL == "" {
		return nil
	}
	staged, err := m.verifiedAsset(ctx, worker, list, release.Tag)
	if err != nil {
		return err
	}
	// The download already sits in the install folder, so staging is a rename, and the pending
	// tarball a reader could open is never half-written.
	return os.Rename(staged, m.workerPending())
}

// drainRuns stops what is running, at the moment it matters rather than when Apply was asked: a
// failed download must not cost runs, and a run that started during the download must not be
// swapped under.
func (m *Manager) drainRuns(ctx context.Context, options ApplyOptions) error {
	if m.RunsActive == nil || !m.RunsActive() {
		return nil
	}
	if options.Drain != "stop" {
		return ErrRunsActive{}
	}
	if m.StopRuns == nil {
		return fmt.Errorf("update: runs are active and nothing can stop them")
	}
	if err := m.StopRuns(ctx); err != nil {
		return fmt.Errorf("update: cannot stop runs: %w", err)
	}
	return nil
}

// cleanVMs wipes the sandboxes last, after everything verified: a failed download must never cost
// them. The screen warns that images and the engine reinstall on next use.
func (m *Manager) cleanVMs(ctx context.Context, options ApplyOptions) error {
	if !options.CleanVMs {
		return nil
	}
	if m.CleanVMs == nil {
		return fmt.Errorf("update: clean VMs asked and nothing can wipe them")
	}
	if m.StopWorkers != nil {
		m.StopWorkers()
	}
	if err := m.CleanVMs(ctx); err != nil {
		return fmt.Errorf("update: cannot wipe sandboxes: %w", err)
	}
	return nil
}

// checkExec proves a staged binary runs and names its tag: `version` is
// pure Go with no flags, so this works on every platform the binary does.
// It runs the staged download under an empty data folder, never the live
// path: the version file would answer for the binary, and a failure must
// leave the running build and its backup exactly alone.
func checkExec(ctx context.Context, staged, tag string) error {
	if err := os.Chmod(staged, 0o755); err != nil {
		return err
	}
	emptyDataDir, err := os.MkdirTemp("", "acornd-check-data-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(emptyDataDir) }()
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, staged, "version")
	// Every name the folder has had, because the staged binary may be older or newer than this
	// one: the check exists to learn what the *staged* build is, so it must speak its dialect.
	command.Env = append(os.Environ(),
		"ACORND_DATA_DIR="+emptyDataDir,
		"ACORND_HOME="+emptyDataDir,
		"ACORND_DATA="+emptyDataDir,
	)
	output, err := command.Output()
	if err != nil {
		return fmt.Errorf("update: staged %s does not run: %w", tag, err)
	}
	if got := strings.TrimSpace(string(output)); got != tag {
		return fmt.Errorf("update: staged binary says %q, want %q", got, tag)
	}
	return nil
}

// CleanSandboxes removes every workspace sandbox through the engine and
// then empties the engine's state dir (images, snapshots). The engine
// install itself stays: reinstalling it is slow and never required by a
// format change. Names and remove come from the caller so tests need no
// engine; stateDir missing is clean already.
func CleanSandboxes(ctx context.Context, names []string, remove func(context.Context, string) error, stateDir string) error {
	for _, name := range names {
		if err := remove(ctx, name); err != nil {
			return fmt.Errorf("update: cannot remove sandbox %q: %w", name, err)
		}
	}
	entries, err := os.ReadDir(stateDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, entry := range entries {
		if err := os.RemoveAll(filepath.Join(stateDir, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}

// apiBase is scheme://host/repos/owner/repo, derived from the check URL.
const defaultAPIBase = "https://api.github.com/repos/marcelowa/acornd"

func (m *Manager) apiBase() string {
	url := m.latestURL
	if url == "" {
		url = LatestURL
	}
	if before, _, ok := strings.Cut(url, "/releases/"); ok {
		return before
	}
	return defaultAPIBase
}

// download streams the asset into dest instead of returning its bytes: the binary is 21 MB and
// the worker tarball a few hundred KB, and on a link slow enough to matter neither belongs in
// memory while it arrives. It is the request the metadata calls make, sent on the client that
// bounds the wait for headers and the transfer rather than the whole exchange.
func (m *Manager) download(ctx context.Context, asset Asset, dest io.Writer) error {
	url := asset.URL
	accept := ""
	if asset.ID != 0 {
		url = m.apiBase() + fmt.Sprintf("/releases/assets/%d", asset.ID)
		accept = "application/octet-stream"
	}
	// The transfer gets its own bound, generous and not per-read: the asset is 21 MB and a link
	// that needs minutes for it is slow, not broken. One that stops delivering bytes still ends
	// here instead of holding the update screen in "downloading" forever. It goes on the request
	// itself: a context derived after the request would leave the body read with no deadline.
	ctx, cancel := m.boundedTransfer(ctx)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	if token := os.Getenv("ACORND_GITHUB_TOKEN"); token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := m.assetClient.Do(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("releases: download answered %s", response.Status)
	}
	// Streamed, never buffered whole: the body goes to the caller's file one piece at a time, so
	// a slow link costs patience instead of memory. One that starts and stops is caught by the
	// bound, and one that never ends with bytes still missing by the checksum.
	_, err = copyAsset(asset.Name, dest, response.Body)
	return err
}

// maxAsset caps one release asset. The binary is 21 MB; 256 MB is eight times a generous future
// one and small enough that a misdirected download cannot fill the disk.
const maxAsset = 256 << 20

// boundedTransfer is the context for one asset transfer: the caller's, plus the outer bound that
// ends a connection which goes quiet mid-file.
func (m *Manager) boundedTransfer(ctx context.Context) (context.Context, context.CancelFunc) {
	timeout := m.transferTimeout
	if timeout <= 0 {
		timeout = defaultTransferTimeout
	}
	return context.WithTimeout(ctx, timeout)
}

// copyAsset streams a response body into dest one piece at a time, capped at maxAsset, and names a
// body that hits the cap instead of returning a truncated file that looks complete.
func copyAsset(name string, dest io.Writer, body io.Reader) (int64, error) {
	written, err := io.Copy(dest, io.LimitReader(body, maxAsset))
	if err != nil {
		return written, err
	}
	if written >= maxAsset {
		return written, fmt.Errorf("releases: %s is larger than %d bytes", name, int64(maxAsset))
	}
	return written, nil
}

// downloadFile is download into a temp file in the install folder, for a payload the caller either
// renames into place (the worker tarball) or copies through a rename (the binary). The file is on
// disk so the checksum verifies it from there, and so a 256 MB cap no longer means 256 MB of RAM.
func (m *Manager) downloadFile(ctx context.Context, asset Asset) (string, error) {
	if err := os.MkdirAll(m.dataDir, 0o755); err != nil {
		return "", fmt.Errorf("update: cannot stage the download: %w", err)
	}
	temp, err := os.CreateTemp(m.dataDir, ".asset-*")
	if err != nil {
		return "", fmt.Errorf("update: cannot stage the download: %w", err)
	}
	path := temp.Name()
	if err := m.download(ctx, asset, temp); err != nil {
		_ = temp.Close()
		_ = os.Remove(path)
		return "", err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("update: cannot write the download: %w", err)
	}
	return path, nil
}

// verifiedAsset downloads one asset and checks it against the release's checksum list, returning
// the path of the file on disk. It drops the file when either step fails: a refused download leaves
// no bytes behind.
func (m *Manager) verifiedAsset(ctx context.Context, asset Asset, list, tag string) (string, error) {
	path, err := m.downloadFile(ctx, asset)
	if err != nil {
		return "", err
	}
	if err := verifyFile(list, path, tag); err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

// checksumList fetches the release's checksum file (sha256sums.txt or
// checksums.txt), or "" when the release publishes none. One fetch covers
// every file: the gateway and the worker are both checked against it.
// Without one it passes: the transport is TLS to github — see ADR 0019.
func (m *Manager) checksumList(ctx context.Context, release Release) (string, error) {
	checksum, found := checksumAsset(release)
	if !found {
		// A release without a checksum list is one this build cannot verify, and an unverified
		// update is not an update: the caller decides what that means, here it is "nothing to
		// check against".
		return "", nil
	}
	checksumURL, accept := m.checksumSource(checksum)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, checksumURL, nil)
	if err != nil {
		return "", err
	}
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	// A token is for a private mirror or a rate-limited API, and comes from the environment so it
	// never sits in a file this install writes.
	if token := os.Getenv("ACORND_GITHUB_TOKEN"); token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := m.client.Do(request)
	if err != nil {
		return "", fmt.Errorf("releases: cannot fetch checksums: %w", err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("releases: cannot fetch checksums: %s", response.Status)
	}
	list, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", err
	}
	return string(list), nil
}

// checksumAsset is the release's list of sums, under either name the tooling has used.
func checksumAsset(release Release) (Asset, bool) {
	for _, asset := range release.Assets {
		if asset.Name == "sha256sums.txt" || asset.Name == "checksums.txt" {
			return asset, true
		}
	}
	return Asset{}, false
}

// checksumSource is where the list actually lives: an asset with an ID comes through the API with
// the accept header that asks for its bytes, and one without is a plain download.
func (m *Manager) checksumSource(checksum Asset) (address, accept string) {
	if checksum.ID == 0 {
		return checksum.URL, ""
	}
	return m.apiBase() + fmt.Sprintf("/releases/assets/%d", checksum.ID), "application/octet-stream"
}

// verifyFile checks one payload against a fetched checksum list. An empty list
// passes: no checksum file, TLS only. The payload is hashed from disk, so a
// verified download never had to be held in memory to be checked.
func verifyFile(list, path, tag string) error {
	if list == "" {
		return nil
	}
	payload, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = payload.Close() }()
	sum := sha256.New()
	if _, err := io.Copy(sum, payload); err != nil {
		return err
	}
	return matchChecksum(hex.EncodeToString(sum.Sum(nil)), list, tag)
}

func matchChecksum(want, list, tag string) error {
	for line := range strings.SplitSeq(list, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[0] == want {
			return nil
		}
	}
	return fmt.Errorf("releases: checksum mismatch for %s", tag)
}

// checkInstallFolder proves the running binary can be replaced by writing a temporary file in its
// folder. It is the same operation the swap does, done while nothing has been downloaded yet.
func (m *Manager) checkInstallFolder() error {
	if m.binPath == "" {
		return nil
	}
	dir := filepath.Dir(m.binPath)
	probe, err := os.CreateTemp(dir, ".acornd-update-*")
	if err != nil {
		return fmt.Errorf("update: %s is not writable by this user, so the update cannot replace the binary: install acornd into a folder you own (sh scripts/install.sh --dir ~/.acornd/bin) or run acornd as the user who owns %s", dir, dir)
	}
	name := probe.Name()
	_ = probe.Close()
	_ = os.Remove(name)
	return nil
}

// swap keeps the last good binary as .bak, writes the new one, records the
// version, and stages the pending migrate. The swap renames rather than
// overwrites: a running binary cannot be overwritten (ETXTBSY) but it can
// be renamed aside — the process keeps its inode — and the new file takes
// its path. Linux and macOS allow this; Windows does not, and this product
// does not run there.
func (m *Manager) swap(staged, tag string) error {
	if m.binPath == "" {
		return fmt.Errorf("update: no binary path")
	}
	if err := os.Rename(m.binPath, m.backupBinPath()); err != nil {
		return fmt.Errorf("update: cannot move running binary aside: %w", err)
	}
	if err := writeAtomic(m.binPath, staged); err != nil {
		// The new file failed: put the old one back, so the path still runs.
		_ = os.Rename(m.backupBinPath(), m.binPath)
		return err
	}
	m.mu.Lock()
	previous := m.current
	m.mu.Unlock()
	if err := os.WriteFile(m.backupVersionPath(), []byte(previous+"\n"), 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(m.pendingPath(), []byte(tag+"\n"), 0o644); err != nil {
		return err
	}
	if err := m.SetCurrentVersion(tag); err != nil {
		return err
	}
	m.mu.Lock()
	m.restart = true
	m.failed = ""
	m.mu.Unlock()
	_ = os.Remove(m.failedPath())
	return nil
}

// Rollback restores the last good binary and version. The caller restarts.
// Rename-based like the swap: the failed binary may still be running, and a
// running binary cannot be overwritten, only moved aside.
func (m *Manager) Rollback(cause error) error {
	// restartMu first, before anything else: a self-restart that is between its epoch check and
	// its exec holds the same lock, so this waits for it to finish (or to find itself cancelled)
	// before a single file here moves. Bumping the epoch cancels whatever ScheduleRestart call is
	// still asleep — the restart Apply scheduled, or a later manual one — so it wakes to a stale
	// epoch and skips the exec instead of replacing this rollback a moment after it runs.
	m.restartMu.Lock()
	defer m.restartMu.Unlock()
	m.restartEpoch.Add(1)
	if m.binPath == "" {
		return fmt.Errorf("rollback: no binary path")
	}
	if _, err := os.Stat(m.backupBinPath()); err != nil {
		return fmt.Errorf("rollback: no backup binary: %w", err)
	}
	if err := os.Rename(m.binPath, m.binPath+".bad"); err != nil {
		return fmt.Errorf("rollback: cannot move failed binary aside: %w", err)
	}
	if err := os.Rename(m.backupBinPath(), m.binPath); err != nil {
		return fmt.Errorf("rollback: cannot restore backup: %w", err)
	}
	// The worker sources roll back with the gateway, and a staged tarball
	// from the failed update is dropped so boot does not activate it.
	_ = os.Remove(m.workerPending())
	if err := m.rollbackWorker(); err != nil {
		return err
	}
	previous := "unknown"
	if payload, err := os.ReadFile(m.backupVersionPath()); err == nil {
		previous = strings.TrimSpace(string(payload))
	}
	_ = m.SetCurrentVersion(previous)
	_ = os.Remove(m.pendingPath())
	message := "unknown cause"
	if cause != nil {
		message = cause.Error()
	}
	m.mu.Lock()
	m.failed = message
	m.restart = false
	m.mu.Unlock()
	_ = os.WriteFile(m.failedPath(), []byte(message+"\n"), 0o644)
	return nil
}

// Restart replaces the running process with the binary on disk: same
// args, same environment, new build. The caller just swapped it there.
// Only the apply path calls this, right after answering, so the client
// learns restartRequired and then the stream drops and reconnects on
// its own. A failure keeps the old process: the screen still says
// restartRequired and a human restarts instead.
//
// It always execs, with no cancellation check of its own: that check belongs to ScheduleRestart,
// the path every caller outside this package uses. Restart stays the plain, unconditional
// operation so fireRestart's epoch check and Rollback's cancellation are the only places that
// decide whether one happens, not a second copy of that decision hiding in here too.
func (m *Manager) Restart() error {
	// Workers die first: an orphan would keep serving old code past the
	// exec, and resurrect sandboxes a clean update just wiped.
	if m.StopWorkers != nil {
		m.StopWorkers()
	}
	bin, err := filepath.Abs(m.binPath)
	if err != nil {
		return err
	}
	return m.execFn(bin, os.Args, os.Environ())
}

// ScheduleRestart waits RestartDelay and then restarts, unless a Rollback runs first and cancels
// it. Apply and the manual restart endpoint call this instead of sleeping and exec'ing inline:
// the cancellation has to live beside the epoch it reads, or a Rollback running in another
// request has no way to see the goroutine it needs to stop. onError, when not nil, hears a
// restart that ran but failed to exec; the caller logs it its own way.
func (m *Manager) ScheduleRestart(onError func(error)) {
	epoch := m.beginRestart()
	go func() {
		time.Sleep(m.restartDelay)
		if err := m.fireRestart(epoch); err != nil && onError != nil {
			onError(err)
		}
	}()
}

// beginRestart starts a new self-restart epoch and returns it: the goroutine ScheduleRestart
// spawns carries this value through its sleep and presents it back to fireRestart, which only
// acts when it is still the current one.
func (m *Manager) beginRestart() int64 {
	return m.restartEpoch.Add(1)
}

// fireRestart restarts unless epoch has gone stale, meaning a Rollback (or a newer
// ScheduleRestart) ran first and cancelled it. The check and the restart share restartMu with
// Rollback: whichever of the two reaches it first finishes before the other is let in, so a
// Rollback already running when this wakes up is guaranteed to either finish first (this then
// sees its own cancellation) or not have started yet (this proceeds, and Rollback — still
// waiting for the lock — has touched nothing).
func (m *Manager) fireRestart(epoch int64) error {
	m.restartMu.Lock()
	defer m.restartMu.Unlock()
	if m.restartEpoch.Load() != epoch {
		return nil
	}
	return m.Restart()
}

// PendingMigrate reports the staged tag, if any.
func (m *Manager) PendingMigrate() (string, bool) {
	payload, err := os.ReadFile(m.pendingPath())
	if err != nil {
		return "", false
	}
	if tag := strings.TrimSpace(string(payload)); tag != "" {
		return tag, true
	}
	return "", false
}

// ClearPending drops the staged migrate after it passes.
func (m *Manager) ClearPending() {
	_ = os.Remove(m.pendingPath())
}

// RunPending runs the staged migrate at boot, before serving. A failing
// script restores the backup and reports the error: boot stops, rollback
// starts, the user never lands on a dead UI.
func (m *Manager) RunPending(ctx context.Context) error {
	tag, ok := m.PendingMigrate()
	if !ok {
		return nil
	}
	if err := m.Migrate(ctx, tag); err != nil {
		rollbackErr := m.Rollback(err)
		if rollbackErr != nil {
			return fmt.Errorf("migrate failed and rollback failed: %w (rollback: %w)", err, rollbackErr)
		}
		return fmt.Errorf("migrate failed, rolled back: %w", err)
	}
	m.ClearPending()
	return nil
}
