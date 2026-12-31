package e2e

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// The host engine delivers through the worker's own environment. That is the environment
// contract a container engine will share: the value is in the sandbox, so a command can
// print it. `allowEnv: false` is the opt-out and the state says the secret was withheld.
func TestHostEngineDeliversSecretsIntoTheWorkerEnvironment(t *testing.T) {
	t.Parallel()
	workspaceResources(t)
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{
				{
					"name":         "ENV_TOKEN",
					"description":  "a value the host engine may hold",
					"scope":        "global",
					"value":        "host-engine-value",
					"substitution": map[string]bool{"headers": true},
					"allowEnv":     true,
					"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
				},
				{
					"name":         "HIDDEN_TOKEN",
					"description":  "a value that must stay out",
					"scope":        "global",
					"value":        "must-not-appear",
					"substitution": map[string]bool{"headers": true},
					"allowEnv":     false,
					"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
				},
			})
		}),
		withScript(
			scriptRule{
				Match: "read the environment token",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'seen=[%s] hidden=[%s]' "$ENV_TOKEN" "$HIDDEN_TOKEN"`,
				}}},
				Reply: "read it",
			},
			scriptRule{
				Match: "read it again",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'seen=[%s]' "$ENV_TOKEN"`,
				}}},
				Reply: "read it again",
			},
			scriptRule{
				Match: "ask for a host card token",
				Tools: []scriptTool{{
					Name: "secret",
					Args: map[string]any{
						"action":      "request",
						"name":        "HOST_CARD_TOKEN",
						"description": "a host card token",
						"hosts":       []string{"api.example.com"},
					},
				}},
			},
			scriptRule{
				Match: "keep busy",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{"command": "sleep 6"}}},
				Reply: "done being busy",
			},
			scriptRule{
				Match: "list the host secrets",
				Tools: []scriptTool{{Name: "secret", Args: map[string]any{"action": "list"}}},
				Reply: "the host secrets were listed",
			},
			scriptRule{
				Match: "list after metadata",
				Tools: []scriptTool{{Name: "secret", Args: map[string]any{"action": "list"}}},
				Reply: "the host secrets were listed again",
			},
			scriptRule{
				Match: "read the host card token",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'card=[%s]' "$HOST_CARD_TOKEN"`,
				}}},
				Reply: "the host card is readable",
			},
			scriptRule{
				Match: "read after metadata change",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'after=[%s]' "$HOST_CARD_TOKEN"`,
				}}},
				Reply: "the metadata change kept the value",
			},
			scriptRule{
				Match: "Automatic continuation",
				Reply: "continued after the host secret",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "read the environment token")
	first := c.waitForText("personal", root, "read it")
	if !strings.Contains(first.all(), "seen=[host-engine-value]") {
		t.Fatalf("the host engine should put the value in the worker environment:\n%s", first.all())
	}
	if strings.Contains(first.all(), "must-not-appear") {
		t.Fatalf("a secret that may not enter the sandbox was delivered:\n%s", first.all())
	}
	assertHostEnvironmentPrompt(t, first)

	c.prompt("personal", root, "list the host secrets")
	listed := c.waitForText("personal", root, "the host secrets were listed")
	assertHostSecretList(t, listed.lastToolResult())
	assertHostStateMetadata(t, c)

	// A rotation restarts the worker, because a running process's environment cannot change.
	c.post("/api/secrets/ENV_TOKEN/rotate", map[string]any{"value": "rotated-host-value"}, nil)
	c.prompt("personal", root, "read it again")
	second := c.waitForText("personal", root, "seen=[rotated-host-value]")
	if !strings.Contains(second.all(), "seen=[rotated-host-value]") {
		t.Fatalf("the restarted worker should have the new value:\n%s", second.all())
	}

	hostCardAnswer(t, c, root)
	waitForSecretsRestartCleared(t, c)
	c.waitForText("personal", root, "continued after the host secret")
	c.waitIdle("personal", root, 60*time.Second)
	c.prompt("personal", root, "read the host card token")
	read := c.waitForText("personal", root, "the host card is readable")
	if !strings.Contains(read.all(), "card=[host-card-value]") {
		t.Errorf("the restarted worker should have the card's value:\n%s", read.all())
	}

	assertHostMetadataChangeIsLive(t, c, root)
}

func assertHostEnvironmentPrompt(t *testing.T, view view) {
	t.Helper()
	sections := view.systemSections()
	if sections == nil {
		t.Fatal("the transcript should carry the system prompt sections")
	}
	secretsPrompt := sections["secrets"]
	if secretsPrompt == "" {
		t.Fatalf("the prompt should describe the delivered environment secret: %+v", sections)
	}
	if !strings.Contains(secretsPrompt, "The sandbox environment holds the real value.") {
		t.Errorf("the prompt should say the environment holds the value:\n%s", secretsPrompt)
	}
	for _, claim := range []string{"placeholder", "substitutes in", "substitution"} {
		if strings.Contains(strings.ToLower(secretsPrompt), claim) {
			t.Errorf("the environment prompt should not claim %q:\n%s", claim, secretsPrompt)
		}
	}
}

func assertHostSecretList(t *testing.T, listResult string) {
	t.Helper()
	if !strings.Contains(listResult, "ENV_TOKEN") || !strings.Contains(listResult, "(environment)") {
		t.Errorf("the list should name the environment secret:\n%s", listResult)
	}
	for _, claim := range []string{"substitutes in", "placeholder", "format hint"} {
		if strings.Contains(listResult, claim) {
			t.Errorf("the environment list should not claim %q:\n%s", claim, listResult)
		}
	}
}

func assertHostStateMetadata(t *testing.T, c *client) {
	t.Helper()
	state := c.state("personal")
	if state.Sandbox.Engine != "host" || state.Sandbox.Isolated {
		t.Fatalf("this test should be on the host engine, got %+v", state.Sandbox)
	}
	statuses := map[string]string{}
	deliveries := map[string]string{}
	for _, secret := range state.Sandbox.Secrets {
		statuses[secret.Name] = secret.Status
		deliveries[secret.Name] = secret.Delivery
	}
	if statuses["ENV_TOKEN"] != "delivered" || deliveries["ENV_TOKEN"] != "environment" {
		t.Errorf("ENV_TOKEN should be delivered through the environment: %+v", state.Sandbox.Secrets)
	}
	if !strings.Contains(statuses["HIDDEN_TOKEN"], "may not enter") {
		t.Errorf("HIDDEN_TOKEN should say why it was withheld: %+v", state.Sandbox.Secrets)
	}
	status, rawState := c.do(http.MethodGet, "/api/workspaces/personal/state", nil)
	if status != http.StatusOK {
		t.Fatalf("read state: %d %s", status, rawState)
	}
	for _, leaked := range []string{"host-engine-value", "must-not-appear"} {
		if strings.Contains(string(rawState), leaked) {
			t.Errorf("state returned the environment value %q:\n%s", leaked, rawState)
		}
	}
	var envState struct {
		Sandbox struct {
			Secrets []struct {
				Name        string `json:"name"`
				Delivery    string `json:"delivery"`
				Placeholder string `json:"placeholder"`
				Format      string `json:"format"`
			} `json:"secrets"`
		} `json:"sandbox"`
	}
	decodeInto(t, "environment state", rawState, &envState)
	for _, secret := range envState.Sandbox.Secrets {
		if secret.Name == "ENV_TOKEN" &&
			(secret.Delivery != "environment" || secret.Placeholder != "" || secret.Format != "") {
			t.Errorf("environment state should hide placeholder/format: %+v", secret)
		}
	}
}

func hostCardAnswer(t *testing.T, c *client, root string) {
	t.Helper()
	event := c.awaitSecretEvent("personal", root, "ask for a host card token")
	if event.Placeholder != "" || event.Format != "" {
		t.Errorf("the environment card should not carry a placeholder or format: %+v", event)
	}
	c.waitForQueued("personal", root, "HOST_CARD_TOKEN")
	// Answered while another run is busy, the worker restart has to wait and the answer says so.
	c.prompt("personal", root, "keep busy")
	c.waitRunning("personal", root, 30*time.Second)
	path := fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", root, event.RequestID)
	status, body := c.do(http.MethodPost, path, map[string]any{
		"value":       "host-card-value",
		"description": "a host card token",
		"hosts":       []string{"api.example.com"},
		"scope":       "workspace",
	})
	if status != http.StatusOK {
		t.Fatalf("answer the host card: %d %s", status, body)
	}
	if strings.Contains(string(body), "host-card-value") {
		t.Fatalf("the host card answer leaked the value: %s", body)
	}
	var cardAnswer struct {
		RestartRequired bool   `json:"restartRequired"`
		RestartKind     string `json:"restartKind"`
	}
	decodeInto(t, "host card answer", body, &cardAnswer)
	if !cardAnswer.RestartRequired || cardAnswer.RestartKind != "worker" {
		t.Errorf("host card restart = %t %q, want true worker", cardAnswer.RestartRequired, cardAnswer.RestartKind)
	}
	if !c.state("personal").Sandbox.SecretsRestart {
		t.Error("the state should say a restart is owed while the run is busy")
	}
	finished := c.waitForText("personal", root, "done being busy")
	if strings.Contains(finished.all(), "host-card-value") {
		t.Fatalf("the host card value reached the transcript:\n%s", finished.all())
	}
}

func waitForSecretsRestartCleared(t *testing.T, c *client) {
	t.Helper()
	// The run settled; the deferred worker restart should have put the value in the new
	// process environment.
	deadline := time.Now().Add(30 * time.Second)
	for {
		after := c.state("personal")
		if !after.Sandbox.SecretsRestart {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the host card's secret was not applied: %+v", after.Sandbox)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// A placeholder/format/location change on an environment engine is metadata only: the value is
// unchanged, so the worker is not restarted and still reads the same value.
func assertHostMetadataChangeIsLive(t *testing.T, c *client, root string) {
	t.Helper()
	status, body := c.do(http.MethodPost, "/api/workspaces/personal/secrets", map[string]any{
		"name":         "HOST_CARD_TOKEN",
		"placeholder":  "123456789",
		"format":       "9-digit ID number",
		"substitution": map[string]bool{"headers": true, "body": true},
	})
	if status != http.StatusOK {
		t.Fatalf("update environment secret metadata: %d %s", status, body)
	}
	if strings.Contains(string(body), "host-card-value") {
		t.Fatalf("metadata update leaked the value: %s", body)
	}
	var updated struct {
		Secret vaultMeta `json:"secret"`
	}
	decodeInto(t, "metadata update", body, &updated)
	if updated.Secret.Placeholder != "123456789" || updated.Secret.Format != "9-digit ID number" ||
		!updated.Secret.Substitution.Body {
		t.Errorf("metadata update response = %+v", updated.Secret)
	}
	if c.state("personal").Sandbox.SecretsRestart {
		t.Error("an environment engine metadata change should not restart the worker")
	}
	c.prompt("personal", root, "read after metadata change")
	afterRead := c.waitForText("personal", root, "the metadata change kept the value")
	if !strings.Contains(afterRead.all(), "after=[host-card-value]") {
		t.Errorf("the worker should keep the same value after the metadata change:\n%s", afterRead.all())
	}
	if again := afterRead.systemSections()["secrets"]; strings.Contains(strings.ToLower(again), "placeholder") ||
		strings.Contains(strings.ToLower(again), "substitutes in") {
		t.Errorf("the environment prompt after metadata should not claim substitution:\n%s", again)
	}
	c.prompt("personal", root, "list after metadata")
	listedAgain := c.waitForText("personal", root, "the host secrets were listed again")
	assertHostSecretList(t, listedAgain.lastToolResult())
}
