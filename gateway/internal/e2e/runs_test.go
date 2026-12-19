package e2e

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

// The Runs window's route answers across started workspaces only: the running conversation is
// listed with the stored fields, an idle conversation is not, and a workspace nobody opened stays
// stopped because reading runs never wakes one.
func TestRunningRunsAnswersFromStartedWorkspacesOnly(t *testing.T) {
	t.Parallel()
	workspaceResources(t)
	s := start(t, withSlowModel(), withScript(scriptRule{
		Match: "keep going",
		Reply: strings.Repeat("a long answer that stays running ", 60),
	}))
	c := s.client()

	c.createWorkspace("second")
	root := c.waitForConversation("personal")
	defer c.watch("personal", root)()
	_ = c.create("personal") // an idle conversation must not appear
	c.prompt("personal", root, "keep going")
	c.waitRunning("personal", root, 30*time.Second)

	status, payload := c.do(http.MethodGet, "/api/runs", nil)
	if status != http.StatusOK {
		t.Fatalf("GET /api/runs = %d %s", status, payload)
	}
	var answer struct {
		Runs []map[string]json.RawMessage `json:"runs"`
	}
	if err := json.Unmarshal(payload, &answer); err != nil {
		t.Fatalf("runs is not JSON: %v\n%s", err, payload)
	}
	if len(answer.Runs) != 1 {
		t.Fatalf("runs = %s, want only the one running conversation", payload)
	}
	keys := []string{
		"workspace", "conversationId", "title", "running", "updatedAt",
		"tokens", "cost", "model", "thinking", "parent",
	}
	if len(answer.Runs[0]) != len(keys) {
		t.Errorf("run fields = %v, want %v", answer.Runs[0], keys)
	}
	for _, key := range keys {
		if _, ok := answer.Runs[0][key]; !ok {
			t.Errorf("run is missing %q: %s", key, payload)
		}
	}
	var runs struct {
		Runs []struct {
			Workspace      string  `json:"workspace"`
			ConversationID string  `json:"conversationId"`
			Running        bool    `json:"running"`
			UpdatedAt      int64   `json:"updatedAt"`
			Tokens         float64 `json:"tokens"`
			Cost           float64 `json:"cost"`
		} `json:"runs"`
	}
	if err := json.Unmarshal(payload, &runs); err != nil {
		t.Fatal(err)
	}
	run := runs.Runs[0]
	if run.Workspace != "personal" || run.ConversationID != root || !run.Running || run.UpdatedAt <= 0 {
		t.Errorf("run = %+v, want the running root in personal", run)
	}

	var progress struct {
		Status string `json:"status"`
	}
	c.get("/api/workspaces/second/status", &progress)
	if progress.Status != "stopped" {
		t.Errorf("the unopened workspace is %q, want stopped: reading runs woke it", progress.Status)
	}
}
