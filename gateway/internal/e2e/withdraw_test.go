package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func inboxInView(v view) map[string]string {
	found := map[string]string{}
	raw, ok := v.Docs["pi.inbox"]
	if !ok {
		return found
	}
	var inbox struct {
		Items []struct {
			ID   any    `json:"id"`
			Mode string `json:"mode"`
		} `json:"items"`
	}
	if json.Unmarshal(raw, &inbox) != nil {
		return found
	}
	for _, item := range inbox.Items {
		found[fmt.Sprint(item.ID)] = item.Mode
	}
	return found
}

// A queued follow-up or steer is withdrawn by its inbox submission id through the route both
// bases expose; a second withdrawal reports it as settled, and an unknown id as not_found.
func TestWithdrawQueuedInput(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t,
		withSlowModel(),
		withScript(
			scriptRule{Match: "the long one", Reply: "a slow answer that goes on and on and on and on and on and on and finally says FINISHED"},
			scriptRule{Match: "queued follow-up", Reply: "SHOULD NOT APPEAR"},
			scriptRule{Match: "queued steer", Reply: "SHOULD NOT APPEAR"},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	defer c.watch("personal", root)()

	c.prompt("personal", root, "the long one")
	c.waitRunning("personal", root, 30*time.Second)
	c.promptWhenBusy("personal", root, "queued follow-up", "followUp")
	c.promptWhenBusy("personal", root, "queued steer", "steer")

	queued := c.waitView("personal", root, func(v view) bool {
		items := inboxInView(v)
		followUp, steer := false, false
		for _, mode := range items {
			if mode == "followUp" {
				followUp = true
			}
			if mode == "steer" {
				steer = true
			}
		}
		return followUp && steer
	}, 30*time.Second)
	items := inboxInView(queued)
	followUpID, steerID := "", ""
	for id, mode := range items {
		switch mode {
		case "followUp":
			followUpID = id
		case "steer":
			steerID = id
		}
	}
	if followUpID == "" || steerID == "" {
		t.Fatalf("both queued items should have ids: %v", items)
	}

	var answer struct {
		Status string `json:"status"`
	}
	status, payload := c.do(http.MethodPost,
		"/api/workspaces/personal/conversations/"+root+"/inbox/"+followUpID+"/withdraw", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("withdraw follow-up: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &answer); err != nil || answer.Status != "aborted" {
		t.Fatalf("withdraw follow-up answered %s, want status aborted", payload)
	}
	// The alias path under /api/conversations carries the same command.
	status, payload = c.do(http.MethodPost,
		"/api/conversations/"+root+"/inbox/"+steerID+"/withdraw", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("withdraw steer: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &answer); err != nil || answer.Status != "aborted" {
		t.Fatalf("withdraw steer answered %s, want status aborted", payload)
	}

	// The withdrawn items leave the inbox and never reach the transcript. A repeat reports settled.
	clean := c.waitView("personal", root, func(v view) bool {
		items := inboxInView(v)
		_, hasFollowUp := items[followUpID]
		_, hasSteer := items[steerID]
		return !hasFollowUp && !hasSteer
	}, 30*time.Second)
	if strings.Contains(clean.all(), "queued follow-up") || strings.Contains(clean.all(), "queued steer") {
		t.Errorf("a withdrawn message reached the transcript:\n%s", clean.all())
	}
	status, payload = c.do(http.MethodPost,
		"/api/workspaces/personal/conversations/"+root+"/inbox/"+followUpID+"/withdraw", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("repeat withdraw: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &answer); err != nil || answer.Status != "settled" {
		t.Fatalf("repeat withdraw answered %s, want status settled", payload)
	}
	status, payload = c.do(http.MethodPost,
		"/api/workspaces/personal/conversations/"+root+"/inbox/999999/withdraw", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("unknown withdraw: %d %s", status, payload)
	}
	if err := json.Unmarshal(payload, &answer); err != nil || answer.Status != "not_found" {
		t.Fatalf("unknown withdraw answered %s, want status not_found", payload)
	}
	// A malformed id keeps the worker's sentence.
	status, payload = c.do(http.MethodPost,
		"/api/workspaces/personal/conversations/"+root+"/inbox/not-an-id/withdraw", map[string]any{})
	if status != http.StatusConflict || !strings.Contains(string(payload), "submissionId") {
		t.Errorf("malformed id: %d %s, want 409 naming submissionId", status, payload)
	}

	c.waitIdle("personal", root, 30*time.Second)
}
