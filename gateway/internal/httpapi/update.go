package httpapi

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/update"
)

// health is the update tier's proof of life: the switch and the rollback
// both read it. It names the running version, so a check can tell whether
// the process it reached is the new build or the old one.
func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	version := "unknown"
	if s.update != nil {
		version = s.update.Status().Current
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": version})
}

func (s *Server) updateStatus(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	status := s.update.Status()
	allRuns := s.update.Runs()
	caller := callerOf(r)
	runs := make([]update.Running, 0, len(allRuns))
	for _, run := range allRuns {
		if s.workspaces == nil {
			continue
		}
		workspace, ok := s.workspaces.Get(run.Workspace)
		if !ok || !workspace.Allows(caller) {
			continue
		}
		runs = append(runs, run)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"current":         status.Current,
		"latest":          status.Latest,
		"notes":           status.Notes,
		"channel":         status.Channel,
		"autoCheck":       s.update.Settings().AutoCheck,
		"checking":        status.Checking,
		"downloadSize":    status.DownloadSize,
		"workerSize":      status.WorkerSize,
		"available":       status.Available,
		"failed":          status.Failed,
		"restartRequired": status.RestartRequired,
		"backups":         s.update.Backups(),
		"runsActive":      len(allRuns) > 0,
		"runs":            runs,
	})
}

func (s *Server) updateCheck(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	if _, err := s.update.Check(r.Context()); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	s.updateStatus(w, r)
}

// updateReleases is the update screen's picker: the newest releases,
// newest first. GA only, unless `prerelease` is present: the screen's
// switch is per visit, so it rides the request rather than a setting.
// This is a read, so it carries no role check.
func (s *Server) updateReleases(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	limit := update.DefaultListLimit
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			http.Error(w, "limit is a positive number", http.StatusBadRequest)
			return
		}
		limit = parsed
	}
	releases, err := s.update.List(r.Context(), limit, r.URL.Query().Has("prerelease"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	list := make([]wireRelease, 0, len(releases))
	for _, release := range releases {
		list = append(list, wireReleaseOf(release, s.update.Status().Current))
	}
	writeJSON(w, http.StatusOK, map[string]any{"releases": list})
}

// wireRelease is one release as the update page reads it: the facts of the
// list row, the sizes for this machine, and what it is next to the running
// build.
type wireRelease struct {
	Tag          string `json:"tag"`
	Name         string `json:"name"`
	Notes        string `json:"notes"`
	PublishedAt  string `json:"publishedAt"`
	Prerelease   bool   `json:"prerelease"`
	DownloadSize int64  `json:"downloadSize"`
	WorkerSize   int64  `json:"workerSize"`
	Relation     string `json:"relation"`
}

func wireReleaseOf(release update.Release, current string) wireRelease {
	return wireRelease{
		Tag:          release.Tag,
		Name:         release.Name,
		Notes:        release.Notes,
		PublishedAt:  release.PublishedAt,
		Prerelease:   release.Prerelease,
		DownloadSize: update.AssetFor(release).Size,
		WorkerSize:   update.WorkerTarballAsset(release).Size,
		Relation:     update.Relation(current, release.Tag),
	}
}

// updateRelease answers one release by name. The version page and the
// running row need it: a tag older than the twenty, or the one that is
// running, still has a date, a size and notes.
func (s *Server) updateRelease(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	release, err := s.update.Release(r.Context(), r.PathValue("tag"))
	if err != nil {
		if errors.Is(err, update.ErrReleaseNotFound) {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	writeJSON(w, http.StatusOK, wireReleaseOf(release, s.update.Status().Current))
}

// updateRestart finishes a pending update: the files are swapped and the old
// process still answers, so the process replaces itself with the binary on
// disk. One click, same args, same environment.
func (s *Server) updateRestart(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	if !s.update.IsAdmin(r) {
		http.Error(w, "contact admin: only an admin can restart an update", http.StatusForbidden)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"restarting": true})
	// The answer is on its way before the process becomes the new binary.
	// The stream drops and the client reconnects on its own. ScheduleRestart, not an inline
	// sleep-and-exec: a Rollback landing in the same window has to be able to cancel this one.
	s.update.ScheduleRestart(func(err error) {
		log.Printf("update: restart failed: %v", err)
	})
}

func (s *Server) updateApply(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	// The role check lives here now so the later admin split is a policy
	// change, not a new endpoint. Default allow: single user, same rights.
	if !s.update.IsAdmin(r) {
		http.Error(w, "contact admin: only an admin can start an update", http.StatusForbidden)
		return
	}
	var body struct {
		CleanVMs bool   `json:"cleanVMs"`
		Drain    string `json:"drain"`
		Tag      string `json:"tag"`
	}
	if !decode(w, r, &body) {
		return
	}
	switch body.Drain {
	case "", "wait", "stop":
	default:
		http.Error(w, `drain is "wait" or "stop"`, http.StatusBadRequest)
		return
	}
	if err := s.update.Apply(r.Context(), update.ApplyOptions{CleanVMs: body.CleanVMs, Drain: body.Drain, Tag: strings.TrimSpace(body.Tag)}); err != nil {
		if errors.As(err, &update.ErrRunsActive{}) || errors.As(err, &update.ErrRestartPending{}) {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		if errors.Is(err, update.ErrReleaseNotFound) {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.updateStatus(w, r)
	// One click finishes the job: the answer is on its way, then this
	// process becomes the new binary with the same args and environment.
	// The stream drops and the client reconnects on its own; an Exec
	// failure keeps the old process and the screen still says restart.
	// ScheduleRestart, not an inline sleep-and-exec: a Rollback landing in the same window has
	// to be able to cancel this one, and a second Apply refused above never reaches this line to
	// begin with, so it cannot cancel anyone else's.
	s.update.ScheduleRestart(func(err error) {
		log.Printf("update: self-restart failed: %v", err)
	})
}

func (s *Server) updateRollback(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	if !s.update.IsAdmin(r) {
		http.Error(w, "contact admin: only an admin can roll back an update", http.StatusForbidden)
		return
	}
	if err := s.update.Rollback(errors.New("manual rollback from the update screen")); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.updateStatus(w, r)
}

func (s *Server) updateSettings(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	var body struct {
		Channel   *string `json:"channel"`
		AutoCheck *bool   `json:"autoCheck"`
	}
	if !decode(w, r, &body) {
		return
	}
	settings := s.update.Settings()
	if body.Channel != nil {
		// Releases only: the tree-build channel is designed, not built.
		// A toggle for it would be a control that does nothing.
		if *body.Channel != "releases" {
			http.Error(w, `channel is "releases": tree builds are not available yet`, http.StatusBadRequest)
			return
		}
		settings.Channel = *body.Channel
	}
	if body.AutoCheck != nil {
		settings.AutoCheck = *body.AutoCheck
	}
	if err := s.update.SaveSettings(settings); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.updateStatus(w, r)
}

// updateNotes resolves several releases' notes in one read: the page's "what
// changed in between" needs a handful, and a read per release was five seconds
// of waiting. `tags` is a comma-separated list, capped at the list limit.
func (s *Server) updateNotes(w http.ResponseWriter, r *http.Request) {
	if s.update == nil {
		http.Error(w, "updates are not configured", http.StatusServiceUnavailable)
		return
	}
	raw := strings.TrimSpace(r.URL.Query().Get("tags"))
	if raw == "" {
		writeJSON(w, http.StatusOK, map[string]any{"notes": map[string]string{}})
		return
	}
	parts := strings.Split(raw, ",")
	if len(parts) > update.MaxListLimit {
		http.Error(w, "too many tags", http.StatusBadRequest)
		return
	}
	tags := make([]string, 0, len(parts))
	for _, tag := range parts {
		if trimmed := strings.TrimSpace(tag); trimmed != "" {
			tags = append(tags, trimmed)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": s.update.Notes(r.Context(), tags)})
}
