package e2e

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// The host engine has no guest to keep a value out of, so it has no secrets: nothing stored reaches
// a command or the prompt, the agent's request is refused, and the API says so (ADR 0021).
func TestTheHostEngineHasNoSecrets(t *testing.T) {
	t.Parallel()
	workspaceResources(t)
	const value = "host-engine-value"
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{{
				"name":         "ENV_TOKEN",
				"description":  "a value a sandbox could use",
				"scope":        "global",
				"value":        value,
				"hosts":        []string{"api.example.com"},
				"substitution": map[string]bool{"headers": true},
				"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
			}})
		}),
		withScript(
			scriptRule{
				Match: "read the environment token",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'seen=[%s]' "$ENV_TOKEN"`,
				}}},
				Reply: "read it",
			},
			scriptRule{
				Match: "ask for a host token",
				Tools: []scriptTool{{Name: "secret", Args: map[string]any{
					"action": "request", "name": "HOST_TOKEN", "description": "d",
					"hosts": []string{"api.example.com"},
				}}},
				Reply: "asked",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "read the environment token")
	read := c.waitForText("personal", root, "read it")
	if !strings.Contains(read.all(), "seen=[]") || strings.Contains(read.all(), value) {
		t.Fatalf("no secret should reach a host command:\n%s", read.all())
	}
	if section := read.systemSections()["secrets"]; section != "" {
		t.Errorf("the prompt should not mention secrets:\n%s", section)
	}

	c.prompt("personal", root, "ask for a host token")
	asked := c.waitForText("personal", root, "asked")
	if !strings.Contains(asked.lastToolResult(), "secrets need a sandbox") {
		t.Errorf("the request should be refused: %s", asked.lastToolResult())
	}
	if pending := c.pendingSecrets("personal"); len(pending) != 0 {
		t.Errorf("a refused request leaves no card: %+v", pending)
	}
	if state := c.state("personal"); state.Sandbox.Engine != "host" || len(state.Sandbox.Secrets) != 0 {
		t.Errorf("the host state should list no secrets: %+v", state.Sandbox)
	}

	var listed struct {
		NoSecrets bool `json:"noSecrets"`
	}
	c.get("/api/workspaces/personal/secrets", &listed)
	if !listed.NoSecrets {
		t.Error("the workspace's secrets answer should say this engine has none")
	}
	for path, body := range map[string]map[string]any{
		"/api/workspaces/personal/secrets":                  {"name": "OWN", "description": "d", "value": "v"},
		"/api/workspaces/personal/secrets/ENV_TOKEN/rotate": {"value": "v"},
	} {
		status, answer := c.do(http.MethodPost, path, body)
		if status != http.StatusBadRequest || !strings.Contains(string(answer), "secrets need a sandbox") {
			t.Errorf("POST %s = %d %s, want a refusal", path, status, answer)
		}
	}
}
