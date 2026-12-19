package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

// GET /api/runs is behind the same door as the workspace list and answers an empty array rather
// than null when nothing is running. The caller rules and the row shape live on the control side;
// this checks the edge and the route table.
func TestRunsRouteFollowsTheDoorAndAnswersTheRunsShape(t *testing.T) {
	handler := admitted(t, withDoor(stubDoor{err: errors.New("no install token in the Authorization header")}))
	recorder := do(t, handler, http.MethodGet, "/api/runs", "")
	if recorder.Code != http.StatusUnauthorized || !strings.Contains(recorder.Body.String(), "no install token") {
		t.Errorf("without a proof = %d %s, want 401 with the door's sentence", recorder.Code, recorder.Body.String())
	}

	fixture := newMemberFixture(t)
	for _, email := range []string{"me@example.com", "ana@example.com"} {
		recorder := do(t, fixture.as(t, email), http.MethodGet, "/api/runs", "")
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s GET /api/runs = %d %s", email, recorder.Code, recorder.Body.String())
		}
		if got := strings.TrimSpace(recorder.Body.String()); got != `{"runs":[]}` {
			t.Errorf("%s runs = %s, want an empty runs array", email, got)
		}
	}
}

func TestRunsRouteIsRegistered(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	mux := http.NewServeMux()
	server.workspaceRoutes(mux)
	if _, pattern := mux.Handler(mustRequest(t, http.MethodGet, "/api/runs")); pattern != "GET /api/runs" {
		t.Errorf("runs pattern = %q, want GET /api/runs", pattern)
	}
}
