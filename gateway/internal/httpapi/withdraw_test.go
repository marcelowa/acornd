package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

// The withdraw route is behind the door and the room's membership like every other conversation
// mutation: no proof is refused, and a non-member — including the install's admin in somebody
// else's room — gets the same 404 as a room that is not there.
func TestWithdrawRouteFollowsTheDoorAndRoomRules(t *testing.T) {
	paths := []string{
		"/api/workspaces/ana/conversations/1/inbox/9/withdraw",
		"/api/conversations/1/inbox/9/withdraw",
	}
	for _, path := range paths {
		handler := admitted(t, withDoor(stubDoor{err: errors.New("no install token in the Authorization header")}))
		recorder := do(t, handler, http.MethodPost, path, "{}")
		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("%s without a proof = %d, want 401", path, recorder.Code)
		}
		if body := recorder.Body.String(); !strings.Contains(body, "no install token") {
			t.Errorf("%s refusal = %q, want the door's sentence", path, body)
		}
	}

	fixture := newMemberFixture(t)
	for _, caller := range []struct{ email, path string }{
		{"ana@example.com", "/api/workspaces/house/conversations/1/inbox/9/withdraw"},
		{"me@example.com", "/api/workspaces/ana/conversations/1/inbox/9/withdraw"},
	} {
		recorder := do(t, fixture.as(t, caller.email), http.MethodPost, caller.path, "{}")
		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s as %s = %d, want 404 (%s)", caller.path, caller.email, recorder.Code, recorder.Body.String())
		}
	}
}

// Both bases register the withdraw path, and a path with no submission id does not match the
// withdraw route at all.
func TestWithdrawRoutesAreRegistered(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	mux := http.NewServeMux()
	server.conversationRoutes(mux, "/api/workspaces/{ws}")
	server.conversationRoutes(mux, "/api")
	for path, want := range map[string]string{
		"/api/workspaces/ana/conversations/1/inbox/9/withdraw": "POST /api/workspaces/{ws}/conversations/{id}/inbox/{submissionId}/withdraw",
		"/api/conversations/1/inbox/9/withdraw":                "POST /api/conversations/{id}/inbox/{submissionId}/withdraw",
	} {
		if _, pattern := mux.Handler(mustRequest(t, http.MethodPost, path)); pattern != want {
			t.Errorf("%s pattern = %q, want %q", path, pattern, want)
		}
	}
	if _, pattern := mux.Handler(mustRequest(t, http.MethodPost, "/api/workspaces/ana/conversations/1/inbox//withdraw")); pattern == "POST /api/workspaces/{ws}/conversations/{id}/inbox/{submissionId}/withdraw" {
		t.Errorf("a path with no submission id matched the withdraw route")
	}
}
