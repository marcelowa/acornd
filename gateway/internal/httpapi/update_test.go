package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/update"
)

func updateServer(t *testing.T) (*Server, *update.Manager) {
	t.Helper()
	dataDir := t.TempDir()
	bin := filepath.Join(t.TempDir(), "acornd")
	if err := os.WriteFile(bin, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	manager := update.New(dataDir, bin)
	if err := manager.SetCurrentVersion("v0.8.0"); err != nil {
		t.Fatal(err)
	}
	return New(nil, nil, manager, Gate{}), manager
}

func TestUpdateStatusNamesCurrentAndLatest(t *testing.T) {
	server, _ := updateServer(t)
	// No release checked yet: the status still names the current build and
	// carries every field the update screen reads.
	request := httptest.NewRequest(http.MethodGet, "/api/update/status", nil)
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d", recorder.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["current"] != "v0.8.0" {
		t.Fatalf("current = %v", body["current"])
	}
	for _, field := range []string{"available", "latest", "notes", "checking", "backups", "runsActive", "runs"} {
		if _, ok := body[field]; !ok {
			t.Fatalf("status must carry %q", field)
		}
	}
}

func TestUpdateCheckNeedsUpstream(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodPost, "/api/update/check", strings.NewReader("{}"))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	// No network in tests worth trusting: the point is the endpoint exists
	// and answers JSON either way, never a panic or a redirect.
	if recorder.Code != http.StatusOK && recorder.Code != http.StatusBadGateway {
		t.Fatalf("check = %d", recorder.Code)
	}
}

func TestUpdateApplyRefusesNonAdmin(t *testing.T) {
	server, manager := updateServer(t)
	manager.IsAdmin = func(*http.Request) bool { return false }
	request := httptest.NewRequest(http.MethodPost, "/api/update/apply",
		strings.NewReader(`{"drain":"stop"}`))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("apply as non-admin = %d, want 403", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "contact admin") {
		t.Fatalf("non-admin refusal must say who can: %q", recorder.Body.String())
	}
}

func TestUpdateApplyRefusesBadDrain(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodPost, "/api/update/apply",
		strings.NewReader(`{"drain":"eventually"}`))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad drain = %d, want 400", recorder.Code)
	}
}

func TestUpdateApplyRefusesWhileRunsActive(t *testing.T) {
	server, manager := updateServer(t)
	manager.RunsActive = func() bool { return true }
	// The runs gate runs before any fetch: no release is seeded and no
	// network is needed for this refusal.
	request := httptest.NewRequest(http.MethodPost, "/api/update/apply",
		strings.NewReader(`{"drain":"wait"}`))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("apply during runs = %d, want 409", recorder.Code)
	}
}

func TestUpdateReleasesRejectsBadLimit(t *testing.T) {
	server, _ := updateServer(t)
	// Validation runs before any fetch, so this needs no network.
	request := httptest.NewRequest(http.MethodGet, "/api/update/releases?limit=none", nil)
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad limit = %d, want 400", recorder.Code)
	}
}

func TestUpdateReleasesAnswersOrNamesUpstream(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodGet, "/api/update/releases", nil)
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	// No release source worth trusting in a unit test: the point is the
	// endpoint exists and answers JSON either way, never a panic or a page.
	if recorder.Code != http.StatusOK && recorder.Code != http.StatusBadGateway {
		t.Fatalf("releases = %d", recorder.Code)
	}
	if recorder.Code != http.StatusOK {
		return
	}
	var body struct {
		Releases []any `json:"releases"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Releases == nil {
		t.Fatal("releases must be a list, empty rather than null")
	}
}

func TestUpdateApplyNamesAMissingPickedTag(t *testing.T) {
	server, _ := updateServer(t)
	// A tag the repo does not have: the answer is 404 when the source
	// answers, 500 only when it cannot be reached at all.
	request := httptest.NewRequest(http.MethodPost, "/api/update/apply",
		strings.NewReader(`{"tag":"vnope-v0.0.0"}`))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNotFound && recorder.Code != http.StatusInternalServerError {
		t.Fatalf("missing picked tag = %d, want 404 (or 500 offline)", recorder.Code)
	}
}

func TestUpdateReleaseNamesAMissingTag(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodGet, "/api/update/releases/vnope-v0.0.0", nil)
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	// 404 when the source answers, 502 only when it cannot be reached.
	if recorder.Code != http.StatusNotFound && recorder.Code != http.StatusBadGateway {
		t.Fatalf("missing tag = %d, want 404 (or 502 offline)", recorder.Code)
	}
}

func TestUpdateRestartRefusesNonAdmin(t *testing.T) {
	server, manager := updateServer(t)
	manager.IsAdmin = func(*http.Request) bool { return false }
	request := httptest.NewRequest(http.MethodPost, "/api/update/restart", strings.NewReader("{}"))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("restart as non-admin = %d, want 403", recorder.Code)
	}
}

func TestUpdateSettingsValidatesChannel(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodPost, "/api/update/settings",
		strings.NewReader(`{"channel":"carrier-pigeon"}`))
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad channel = %d, want 400", recorder.Code)
	}
	// The tree-build channel is designed, not built: asking for it by
	// name refuses rather than silently keeping releases.
	second := httptest.NewRequest(http.MethodPost, "/api/update/settings",
		strings.NewReader(`{"channel":"main"}`))
	secondRecorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(secondRecorder, second)
	if secondRecorder.Code != http.StatusBadRequest {
		t.Fatalf("main channel = %d, want 400", secondRecorder.Code)
	}
}

func TestHealthNamesVersion(t *testing.T) {
	server, _ := updateServer(t)
	request := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	recorder := httptest.NewRecorder()
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("healthz = %d", recorder.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["ok"] != true || body["version"] != "v0.8.0" {
		t.Fatalf("bad health body %v", body)
	}
}

// The update dialog's runs list names rooms, so it follows workspace membership like the Runs
// window: the admin is not exempt, and hidden rooms neither appear nor turn the list into null.
// runsActive stays a whole-install boolean because an update must still stop at a hidden run.
func TestUpdateStatusRunsOnlyShowRoomsTheCallerIsIn(t *testing.T) {
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{
		DataDir: t.TempDir(), AdminEmail: "me@example.com", WorkspacesDir: t.TempDir(),
	})
	for _, room := range []control.Workspace{
		{Name: "alpha", Path: filepath.Join(t.TempDir(), "alpha"), Kind: control.KindRoom,
			Members: []control.Member{
				{Email: "ana@example.com", Role: control.RoleOwner},
				{Email: "me@example.com", Role: control.RoleGuest},
			}},
		{Name: "beta", Path: filepath.Join(t.TempDir(), "beta"), Kind: control.KindRoom,
			Members: []control.Member{{Email: "bo@example.com", Role: control.RoleOwner}}},
	} {
		if err := workspaces.Add(room); err != nil {
			t.Fatalf("add %s: %v", room.Name, err)
		}
	}
	dataDir := t.TempDir()
	bin := filepath.Join(t.TempDir(), "acornd")
	if err := os.WriteFile(bin, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	manager := update.New(dataDir, bin)
	manager.Running = func() []update.Running {
		return []update.Running{
			{Workspace: "alpha", Runs: 2},
			{Workspace: "beta", Runs: 3},
			{Workspace: "ghost", Runs: 1},
		}
	}
	server := New(workspaces, nil, manager, Gate{})

	cases := []struct {
		name   string
		caller control.Caller
		want   []update.Running
	}{
		{"a member of alpha", control.Caller{Email: "ana@example.com"}, []update.Running{{Workspace: "alpha", Runs: 2}}},
		{"the admin invited to alpha", control.Caller{Admin: true, Email: "me@example.com"}, []update.Running{{Workspace: "alpha", Runs: 2}}},
		{"the admin in no room", control.Caller{Admin: true, Email: "admin@example.com"}, []update.Running{}},
		{"a member of beta", control.Caller{Email: "bo@example.com"}, []update.Running{{Workspace: "beta", Runs: 3}}},
		{"a caller with no rooms", control.Caller{Email: "eve@example.com"}, []update.Running{}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/api/update/status", nil)
			request = request.WithContext(withCaller(request.Context(), test.caller))
			recorder := httptest.NewRecorder()
			server.updateStatus(recorder, request)
			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d %s", recorder.Code, recorder.Body.String())
			}
			var body struct {
				RunsActive bool             `json:"runsActive"`
				Runs       []update.Running `json:"runs"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
				t.Fatalf("body = %s: %v", recorder.Body.String(), err)
			}
			if !body.RunsActive {
				t.Error("runsActive should stay true while any room has a run")
			}
			if body.Runs == nil {
				t.Error("runs must be an array, not null")
			}
			if !slices.Equal(body.Runs, test.want) {
				t.Errorf("runs = %+v, want %+v", body.Runs, test.want)
			}
			for _, hidden := range []string{"beta", "ghost"} {
				if test.caller.Email == "bo@example.com" && hidden == "beta" {
					continue
				}
				if strings.Contains(recorder.Body.String(), hidden) {
					t.Errorf("response names hidden workspace %q: %s", hidden, recorder.Body.String())
				}
			}
		})
	}
}
