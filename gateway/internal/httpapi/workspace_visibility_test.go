package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/vault"
)

// visibilityFixture has the install's admin (me), two members (ana, bo), each person's own room,
// a shared room owned by me with ana as guest, and a shared room owned by ana with bo as guest.
// A caller's list and routes must show only the rooms they are in (ADR 0032 §4, ADR 0034 §1).
func visibilityFixture(t *testing.T) memberFixture {
	t.Helper()
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	for _, person := range []struct{ email, name string }{
		{"ana@example.com", "Ana"}, {"bo@example.com", "Bo"},
	} {
		if _, err := opened.Add(person.email, person.name); err != nil {
			t.Fatalf("add %s: %v", person.email, err)
		}
		activateForDoor(t, opened, person.email)
	}
	store, err := vault.Open(filepath.Join(t.TempDir(), "secrets.json"))
	if err != nil {
		t.Fatalf("vault: %v", err)
	}
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{
		DataDir: t.TempDir(), AdminEmail: "me@example.com", Vault: store,
	})
	for _, room := range []control.Workspace{
		{Name: "me", Path: filepath.Join(t.TempDir(), "me"), Kind: control.KindPersonal,
			Members: []control.Member{{Email: "me@example.com", Role: control.RoleOwner}}},
		{Name: "ana", Path: filepath.Join(t.TempDir(), "ana"), Kind: control.KindPersonal,
			Members: []control.Member{{Email: "ana@example.com", Role: control.RoleOwner}}},
		{Name: "bo", Path: filepath.Join(t.TempDir(), "bo"), Kind: control.KindPersonal,
			Members: []control.Member{{Email: "bo@example.com", Role: control.RoleOwner}}},
		{Name: "house", Path: filepath.Join(t.TempDir(), "house"), Kind: control.KindRoom,
			Members: []control.Member{{Email: "me@example.com", Role: control.RoleOwner}, {Email: "ana@example.com", Role: control.RoleGuest}}},
		{Name: "team", Path: filepath.Join(t.TempDir(), "team"), Kind: control.KindRoom,
			Members: []control.Member{{Email: "ana@example.com", Role: control.RoleOwner}, {Email: "bo@example.com", Role: control.RoleGuest}}},
	} {
		if err := workspaces.Add(room); err != nil {
			t.Fatalf("add %s: %v", room.Name, err)
		}
	}
	return memberFixture{workspaces: workspaces, book: opened}
}

// The workspace list is the caller's rooms, never another person's personal room: the admin sees
// their own room and the shared room they are in, and a member sees theirs and the shared rooms
// they are in.
func TestWorkspaceListShowsOnlyTheCallersRooms(t *testing.T) {
	fixture := visibilityFixture(t)
	cases := []struct {
		name  string
		email string
		want  []string
	}{
		{"the install admin", "me@example.com", []string{"house", "me"}},
		{"a member who owns a personal room and a shared room", "ana@example.com", []string{"ana", "house", "team"}},
		{"a member who is a guest in a shared room", "bo@example.com", []string{"bo", "team"}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			recorder := do(t, fixture.as(t, test.email), http.MethodGet, "/api/workspaces", "")
			if recorder.Code != http.StatusOK {
				t.Fatalf("GET /api/workspaces = %d %s", recorder.Code, recorder.Body.String())
			}
			var listing struct {
				Workspaces []struct {
					Name     string `json:"name"`
					Personal bool   `json:"personal"`
				} `json:"workspaces"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &listing); err != nil {
				t.Fatalf("listing is not JSON: %v (%s)", err, recorder.Body.String())
			}
			names := make([]string, 0, len(listing.Workspaces))
			for _, workspace := range listing.Workspaces {
				names = append(names, workspace.Name)
			}
			slices.Sort(names)
			if !slices.Equal(names, test.want) {
				t.Errorf("workspaces = %v, want %v", names, test.want)
			}
		})
	}
}

// Another person's personal room is a 404 on every workspace-scoped route, the same answer as a
// room that does not exist, and the owner still opens it. The admin is not a member and gets the
// same refusal; the API never says the room exists, panics, or names a path.
func TestAnotherPersonsPersonalRoomIsRefusedCleanly(t *testing.T) {
	fixture := visibilityFixture(t)
	routes := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/workspaces/ana/state", ""},
		{http.MethodGet, "/api/workspaces/ana/status", ""},
		{http.MethodGet, "/api/workspaces/ana/stream", ""},
		{http.MethodGet, "/api/workspaces/ana/secrets", ""},
		{http.MethodPost, "/api/workspaces/ana/secrets", `{"name":"TOKEN","value":"v","hosts":["api.example.com"]}`},
		{http.MethodPost, "/api/workspaces/ana/attachments", ""},
		{http.MethodGet, "/api/workspaces/ana/conversations/1/entries", ""},
	}
	for _, email := range []string{"me@example.com", "bo@example.com"} {
		for _, route := range routes {
			recorder := do(t, fixture.as(t, email), route.method, route.path, route.body)
			if recorder.Code != http.StatusNotFound {
				t.Errorf("%s as %s %s = %d %s, want 404", email, route.method, route.path, recorder.Code, recorder.Body.String())
				continue
			}
			body := recorder.Body.String()
			if !strings.Contains(body, "no workspace") && !strings.Contains(body, "no such workspace") {
				t.Errorf("%s %s %s refusal = %q, want the normal not-found sentence", email, route.method, route.path, body)
			}
			if strings.Contains(body, "panic") || strings.Contains(body, "goroutine") {
				t.Errorf("%s %s %s leaked internal detail: %q", email, route.method, route.path, body)
			}
		}
	}
	if recorder := do(t, fixture.as(t, "me@example.com"), http.MethodPost, "/api/workspaces/ana/update", `{"title":"not mine"}`); recorder.Code != http.StatusNotFound {
		t.Errorf("the admin updated an unjoined personal room = %d %s, want 404", recorder.Code, recorder.Body.String())
	}

	// The owner still sees their own room and can list its secrets; access is membership, not denial.
	if recorder := do(t, fixture.as(t, "ana@example.com"), http.MethodGet, "/api/workspaces/ana/status", ""); recorder.Code != http.StatusOK {
		t.Errorf("the owner's status = %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := do(t, fixture.as(t, "ana@example.com"), http.MethodGet, "/api/workspaces/ana/secrets", ""); recorder.Code != http.StatusOK {
		t.Errorf("the owner's secrets = %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := do(t, fixture.as(t, "me@example.com"), http.MethodGet, "/api/workspaces/house/status", ""); recorder.Code != http.StatusOK {
		t.Errorf("the admin's shared room status = %d %s", recorder.Code, recorder.Body.String())
	}
}

// Creating a room whose name belongs to a room the caller cannot see is not a name oracle: the
// caller gets an ordinary 200 with their own new room under a different internal name and the
// title they typed, exactly like creating a fresh name. The hidden room stays hidden and intact,
// and the caller still gets 404 on its route (ADR 0032 §4, ADR 0034 §1).
func TestCreatingARoomWithAHiddenRoomsNameGetsANewOwnRoom(t *testing.T) {
	t.Chdir(t.TempDir())
	fixture := visibilityFixture(t)
	type entry struct {
		Name    string `json:"name"`
		Title   string `json:"title"`
		Kind    string `json:"kind"`
		Members []struct {
			Email string `json:"email"`
			Role  string `json:"role"`
		} `json:"members"`
	}
	list := func(email string, recorder *httptest.ResponseRecorder) []entry {
		t.Helper()
		var body struct {
			Workspaces []entry `json:"workspaces"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s listing is not JSON: %v (%s)", email, err, recorder.Body.String())
		}
		return body.Workspaces
	}
	before := do(t, fixture.as(t, "bo@example.com"), http.MethodGet, "/api/workspaces", "")
	if before.Code != http.StatusOK {
		t.Fatalf("bo's initial listing = %d %s", before.Code, before.Body.String())
	}
	beforeCount := len(list("bo@example.com", before))

	created := do(t, fixture.as(t, "bo@example.com"), http.MethodPost, "/api/workspaces", `{"name":"ana","title":"Bo's Ana"}`)
	if created.Code != http.StatusOK {
		t.Fatalf("creating over a hidden room name = %d %s, want 200 like a fresh name", created.Code, created.Body.String())
	}
	if strings.Contains(created.Body.String(), "already exists") || strings.Contains(created.Body.String(), "cannot be made") {
		t.Errorf("the response still carries a collision refusal: %s", created.Body.String())
	}
	after := list("bo@example.com", created)
	if len(after) != beforeCount+1 {
		t.Errorf("the listing has %d rooms, want %d after creating one", len(after), beforeCount+1)
	}
	createdEntry := entry{}
	found := false
	for _, workspace := range after {
		if workspace.Name == "ana" {
			t.Errorf("bo now sees ana's hidden room in the listing: %+v", workspace)
		}
		if workspace.Title == "Bo's Ana" {
			createdEntry = workspace
			found = true
		}
	}
	if !found {
		t.Fatalf("bo's new room with the typed title is not in the listing: %s", created.Body.String())
	}
	if createdEntry.Name == "" || createdEntry.Name == "ana" || createdEntry.Kind != control.KindRoom {
		t.Errorf("created room = %+v, want a room under its own internal name", createdEntry)
	}
	owned := false
	for _, member := range createdEntry.Members {
		if member.Email == "bo@example.com" && member.Role == string(control.RoleOwner) {
			owned = true
		}
	}
	if !owned {
		t.Errorf("bo's new room is not theirs: %+v", createdEntry.Members)
	}

	// A fresh name behaves the same way: 200, one new room, the typed title, the caller as owner.
	fresh := do(t, fixture.as(t, "bo@example.com"), http.MethodPost, "/api/workspaces", `{"name":"fresh","title":"Fresh"}`)
	if fresh.Code != http.StatusOK {
		t.Fatalf("creating a fresh name = %d %s", fresh.Code, fresh.Body.String())
	}
	freshList := list("bo@example.com", fresh)
	if len(freshList) != len(after)+1 {
		t.Errorf("fresh creation changed the listing to %d rooms, want %d", len(freshList), len(after)+1)
	}
	if !strings.Contains(fresh.Body.String(), `"title":"Fresh"`) {
		t.Errorf("a fresh room did not keep its title: %s", fresh.Body.String())
	}

	// Membership is still the door: bo did not gain ana's room, and ana still sees hers.
	if refused := do(t, fixture.as(t, "bo@example.com"), http.MethodGet, "/api/workspaces/ana/status", ""); refused.Code != http.StatusNotFound {
		t.Errorf("bo opened ana's hidden room: %d %s", refused.Code, refused.Body.String())
	}
	if own := do(t, fixture.as(t, "ana@example.com"), http.MethodGet, "/api/workspaces/ana/status", ""); own.Code != http.StatusOK {
		t.Errorf("ana lost her own room: %d %s", own.Code, own.Body.String())
	}
	anaList := do(t, fixture.as(t, "ana@example.com"), http.MethodGet, "/api/workspaces", "")
	if anaList.Code != http.StatusOK {
		t.Fatalf("ana's listing = %d %s", anaList.Code, anaList.Body.String())
	}
	seesAna := false
	for _, workspace := range list("ana@example.com", anaList) {
		if workspace.Name == "ana" {
			seesAna = true
		}
		if workspace.Title == "Bo's Ana" {
			t.Errorf("ana sees bo's room: %+v", workspace)
		}
	}
	if !seesAna {
		t.Errorf("ana's listing lost her own room: %s", anaList.Body.String())
	}
}
