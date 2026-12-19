package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

// The entries read is a room read like any other: no proof is refused by the door, a person
// outside the room gets the same 404 as a room that is not there, and bad paging parameters
// are refused before a workspace is even opened.
func TestEntriesRouteFollowsTheDoorAndRoomRules(t *testing.T) {
	for _, path := range []string{
		"/api/workspaces/personal/conversations/1/entries",
		"/api/conversations/1/entries?before=12&limit=50",
	} {
		handler := admitted(t, withDoor(stubDoor{err: errors.New("no install token in the Authorization header")}))
		recorder := do(t, handler, http.MethodGet, path, "")
		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("%s without a proof = %d, want 401", path, recorder.Code)
		}
		if body := recorder.Body.String(); !strings.Contains(body, "no install token") {
			t.Errorf("%s refusal = %q, want the door's sentence", path, body)
		}
	}

	fixture := newMemberFixture(t)
	// Ana is in her own room, not in house; the admin is not in ana's room either.
	for _, caller := range []struct{ email, path string }{
		{"ana@example.com", "/api/workspaces/house/conversations/1/entries"},
		{"me@example.com", "/api/workspaces/ana/conversations/1/entries"},
	} {
		recorder := do(t, fixture.as(t, caller.email), http.MethodGet, caller.path, "")
		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s as %s = %d, want 404", caller.path, caller.email, recorder.Code)
		}
	}

	// A member who may read the room still gets 400 for a bad limit or cursor, before any
	// worker is started.
	for _, query := range []string{"limit=none", "limit=0", "before=not-an-id", "before=0"} {
		recorder := do(t, fixture.as(t, "ana@example.com"), http.MethodGet,
			"/api/workspaces/ana/conversations/1/entries?"+query, "")
		if recorder.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400 (%s)", query, recorder.Code, recorder.Body.String())
		}
	}
}

// The route table carries the entries path under both workspace-scoped and legacy bases, so
// neither path falls through to the page server.
func TestEntriesRoutesAreRegistered(t *testing.T) {
	// The route table itself: both bases name the entries handler, so neither path falls
	// through to the page server.
	server := New(nil, nil, nil, Gate{})
	mux := http.NewServeMux()
	server.conversationRoutes(mux, "/api/workspaces/{ws}")
	server.conversationRoutes(mux, "/api")
	if _, pattern := mux.Handler(mustRequest(t, http.MethodGet, "/api/workspaces/ana/conversations/1/entries")); pattern != "GET /api/workspaces/{ws}/conversations/{id}/entries" {
		t.Errorf("workspace entries pattern = %q", pattern)
	}
	if _, pattern := mux.Handler(mustRequest(t, http.MethodGet, "/api/conversations/1/entries")); pattern != "GET /api/conversations/{id}/entries" {
		t.Errorf("legacy entries pattern = %q", pattern)
	}
}

func mustRequest(t *testing.T, method, path string) *http.Request {
	t.Helper()
	request, err := http.NewRequest(method, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	return request
}
