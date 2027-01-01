package e2e

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func secretAsk(match, name string) scriptRule {
	return scriptRule{
		Match: match,
		Tools: []scriptTool{{Name: "secret", Args: map[string]any{
			"action": "request", "name": name, "description": "a queued token",
			"hosts": []string{"api.example.com"},
		}}},
	}
}

func secretAnswerPath(conversation, request string) string {
	return fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", conversation, request)
}

// Nobody is watching when the agent asks. The request waits on disk without a value, survives a
// gateway restart, and the answer given afterwards stores the value and starts the next turn.
// Of two answers only one counts.
func TestAQueuedSecretRequestOutlivesTheGatewayUntilItIsAnswered(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	const value = "queued-value-that-must-not-be-shown"
	s := start(t, withScript(
		secretAsk("ask for the queued token", "QUEUED_TOKEN"),
		scriptRule{Match: "Automatic continuation", Reply: "continued with the queued token"},
	))
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "ask for the queued token")
	c.waitForQueued("personal", root, "QUEUED_TOKEN")

	pendingFile := filepath.Join(s.DataDir, "state", "personal", "pending.json")
	info, err := os.Stat(pendingFile)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("pending requests file: %v %v", info, err)
	}
	before := c.pendingSecrets("personal")
	if len(before) != 1 || before[0].Name != "QUEUED_TOKEN" || before[0].ConversationID != root {
		t.Fatalf("pending before the restart = %+v", before)
	}

	s.restart()
	c = s.client()
	c.waitForConversation("personal")
	after := c.pendingSecrets("personal")
	if len(after) != 1 || after[0].RequestID != before[0].RequestID {
		t.Fatalf("pending after the restart = %+v", after)
	}

	path := secretAnswerPath(root, after[0].RequestID)
	answers := make(chan int, 2)
	for range 2 {
		go func() {
			status, _, err := c.doTry(http.MethodPost, path, map[string]any{"value": value})
			if err != nil {
				status = 0
			}
			answers <- status
		}()
	}
	first, second := <-answers, <-answers
	if min(first, second) != http.StatusOK || max(first, second) != http.StatusNotFound {
		t.Fatalf("two answers = %d and %d, want one 200 and one 404", first, second)
	}
	view := c.waitForText("personal", root, "continued with the queued token")
	if strings.Count(view.all(), "Automatic continuation:") != 1 {
		t.Errorf("one answer should start one turn:\n%s", view.all())
	}
	assertNoValueInStateOrLogs(t, s, c, value)
	if payload, err := os.ReadFile(pendingFile); err != nil || strings.Contains(string(payload), value) {
		t.Errorf("pending file after the answer = %q %v", payload, err)
	}
}

// A person's Stop and hiding the session both give up on its requests: a late answer is a 404
// and stores nothing.
func TestStopAndHideDropQueuedSecretRequests(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(
		secretAsk("ask for the stopped token", "STOPPED_TOKEN"),
		secretAsk("ask for the hidden token", "HIDDEN_AWAY_TOKEN"),
	))
	c := s.client()
	root := c.waitForConversation("personal")

	for _, gone := range []struct {
		prompt, name string
		giveUp       func()
	}{
		{"ask for the stopped token", "STOPPED_TOKEN", func() {
			c.post(c.conversationPath("personal", root)+"/abort", map[string]any{}, nil)
		}},
		{"ask for the hidden token", "HIDDEN_AWAY_TOKEN", func() { c.hide("personal", root, true) }},
	} {
		c.prompt("personal", root, gone.prompt)
		c.waitForQueued("personal", root, gone.name)
		pending := c.pendingSecrets("personal")
		if len(pending) != 1 {
			t.Fatalf("%s: pending = %+v", gone.name, pending)
		}
		gone.giveUp()
		deadline := time.Now().Add(10 * time.Second)
		for len(c.pendingSecrets("personal")) != 0 {
			if time.Now().After(deadline) {
				t.Fatalf("%s is still pending", gone.name)
			}
			time.Sleep(50 * time.Millisecond)
		}
		status, body := c.do(http.MethodPost, secretAnswerPath(root, pending[0].RequestID), map[string]any{"value": "late"})
		if status != http.StatusNotFound {
			t.Errorf("%s: a late answer = %d %s", gone.name, status, body)
		}
	}
	var listed vaultWorkspace
	c.get("/api/workspaces/personal/secrets", &listed)
	if len(listed.Own) != 0 {
		t.Errorf("a dropped request stored a secret: %+v", listed.Own)
	}
}

// A workspace that cannot deliver a one-time value says so and queues nothing: its network is off,
// or its engine has no proxy.
func TestAOneTimeSecretRequestIsRefused(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	rule := secretAsk("ask for a one-time code", "ONE_TIME_CODE")
	rule.Tools[0].Args["one_time"] = true
	rule.Reply = "the one-time request finished"
	s := start(t, withScript(rule))
	c := s.client()
	c.createWorkspaceWith("sealed", map[string]any{"network": "off"})
	root := c.waitForConversation("sealed")
	c.prompt("sealed", root, "ask for a one-time code")
	view := c.waitForText("sealed", root, "the one-time request finished")
	if result := view.lastToolResult(); !strings.Contains(result, "One-time values ") {
		t.Errorf("the tool should say why:\n%s", result)
	}
	if pending := c.pendingSecrets("sealed"); len(pending) != 0 {
		t.Errorf("a refused request was queued: %+v", pending)
	}
}

// The agent asks to remove a secret. Nothing is deleted until a person confirms; then the
// restart the list announced is reported, the next turn is told the secret is gone, and the list shows it.
func TestAnApprovedRemovalDeletesTheSecretAndSaysSo(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(
		scriptRule{Match: "remove the old token", Tools: []scriptTool{{Name: "secret", Args: map[string]any{
			"action": "remove", "name": "OLD_TOKEN",
		}}}},
		scriptRule{Match: "Automatic continuation", Reply: "carried on without it"},
	))
	c := s.client()
	root := c.waitForConversation("personal")
	status, body := c.do(http.MethodPost, "/api/workspaces/personal/secrets", map[string]any{
		"name": "OLD_TOKEN", "description": "an old token", "value": "old-token-value",
		"hosts": []string{"api.example.com"},
	})
	if status != http.StatusOK {
		t.Fatalf("store the secret: %d %s", status, body)
	}
	c.prompt("personal", root, "remove the old token")
	c.waitForText("personal", root, "Queued the request to remove OLD_TOKEN")
	c.waitIdle("personal", root, 30*time.Second)
	pending := c.pendingSecrets("personal")
	var listed vaultWorkspace
	c.get("/api/workspaces/personal/secrets", &listed)
	if len(pending) != 1 || len(listed.Own) != 1 {
		t.Fatalf("pending = %+v, stored = %+v: asking must not delete", pending, listed.Own)
	}

	// What forgetting it restarts depends on the engine here: nothing where none can run.
	var announced struct {
		Own []struct {
			RestartKind string `json:"restartKind"`
		} `json:"own"`
	}
	c.get("/api/workspaces/personal/secrets", &announced)
	status, body = c.do(http.MethodPost, secretAnswerPath(root, pending[0].RequestID), map[string]any{"action": "remove"})
	restarts := strings.Contains(string(body), `"restartRequired":true`)
	if status != http.StatusOK || restarts != (announced.Own[0].RestartKind != "") {
		t.Fatalf("confirm the removal: %d %s", status, body)
	}
	view := c.waitForText("personal", root, "carried on without it")
	if !strings.Contains(view.all(), "the secret OLD_TOKEN was removed") {
		t.Errorf("the continuation should say it was removed:\n%s", view.all())
	}
	c.get("/api/workspaces/personal/secrets", &listed)
	if len(listed.Own) != 0 {
		t.Errorf("still stored: %+v", listed.Own)
	}
}
