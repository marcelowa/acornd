package e2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/sandbox"
)

// A custom numeric placeholder is quoted in sandbox.yaml, reaches the guest as a literal,
// survives a live value rotation, and a placeholder change on an existing sandbox is refused
// before saving when the engine has no supported modify path. The vault, config, grants and
// running sandbox stay unchanged and no value leaks.
func TestMicrosandboxPlaceholderRoundTripAndRefusal(t *testing.T) {
	t.Parallel()
	maybeSandbox(t)
	const (
		value       = "numeric-secret-original"
		rotated     = "numeric-secret-rotated"
		placeholder = "123456789"
	)
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{{
				"name":         "NUMERIC_TOKEN",
				"description":  "a token with a numeric placeholder",
				"scope":        "global",
				"value":        value,
				"hosts":        []string{"httpbin.org"},
				"substitution": map[string]bool{"headers": true},
				"placeholder":  placeholder,
				"format":       "9-digit ID",
				"allowEnv":     true,
				"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
			}})
		}),
		withScript(
			scriptRule{
				Match: "show the numeric token",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'guest=[%s]' "$NUMERIC_TOKEN"`,
				}}},
				Reply: "the numeric token showed",
			},
			scriptRule{
				Match: "show it again",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'rotated=[%s]' "$NUMERIC_TOKEN"`,
				}}},
				Reply: "the numeric token showed again",
			},
			scriptRule{
				Match: "show after refusal",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'after=[%s]' "$NUMERIC_TOKEN"`,
				}}},
				Reply: "the numeric token still showed",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")

	c.prompt("personal", root, "show the numeric token")
	view := c.waitForText("personal", root, "the numeric token showed")
	if !strings.Contains(view.all(), "guest=["+placeholder+"]") {
		t.Fatalf("the guest should hold the custom numeric placeholder:\n%s", view.all())
	}
	if strings.Contains(view.all(), value) {
		t.Fatalf("the secret value reached the transcript:\n%s", view.all())
	}

	state := c.state("personal")
	if state.Sandbox.SecretsProblem != "" {
		t.Fatalf("the vault should be readable: %s", state.Sandbox.SecretsProblem)
	}
	if len(state.Sandbox.Secrets) != 1 {
		t.Fatalf("expected one delivered secret, got %+v", state.Sandbox.Secrets)
	}
	secret := state.Sandbox.Secrets[0]
	if secret.Name != "NUMERIC_TOKEN" || secret.Placeholder != placeholder {
		t.Errorf("state should report the custom placeholder: %+v", secret)
	}
	if secret.Delivery != "substitute" || secret.Status != "delivered" {
		t.Errorf("unexpected delivery state: %+v", secret)
	}

	stateDir := filepath.Join(s.DataDir, "state", "personal")
	configPath := filepath.Join(stateDir, "sandbox.yaml")
	configBefore, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatalf("read sandbox.yaml: %v", err)
	}
	if !strings.Contains(string(configBefore), `placeholder: "`+placeholder+`"`) {
		t.Errorf("sandbox.yaml should quote the numeric placeholder:\n%s", configBefore)
	}
	if strings.Contains(string(configBefore), value) {
		t.Errorf("sandbox.yaml must not hold the value:\n%s", configBefore)
	}

	// Rotation keeps the name and custom placeholder, so it is live and does not rewrite the
	// stored placeholder to the default.
	status, body := c.do("POST", "/api/secrets/NUMERIC_TOKEN/rotate", map[string]any{"value": rotated})
	if status != 200 {
		t.Fatalf("rotate NUMERIC_TOKEN: %d %s", status, body)
	}
	afterRotate := c.state("personal")
	if afterRotate.Sandbox.SecretsRestart {
		t.Error("rotating an existing secret should not need a restart")
	}
	if len(afterRotate.Sandbox.Secrets) != 1 || afterRotate.Sandbox.Secrets[0].Placeholder != placeholder {
		t.Errorf("rotation changed the placeholder: %+v", afterRotate.Sandbox.Secrets)
	}
	configAfterRotate, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(configAfterRotate), `placeholder: "`+placeholder+`"`) {
		t.Errorf("rotation rewrote the placeholder:\n%s", configAfterRotate)
	}
	c.prompt("personal", root, "show it again")
	again := c.waitForText("personal", root, "the numeric token showed again")
	if !strings.Contains(again.all(), "rotated=["+placeholder+"]") {
		t.Fatalf("the guest should still hold the custom placeholder:\n%s", again.all())
	}
	if strings.Contains(again.all(), rotated) {
		t.Fatalf("the rotated value reached the guest:\n%s", again.all())
	}

	vaultPath := filepath.Join(s.DataDir, "secrets.json")
	vaultBefore, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatal(err)
	}
	configBeforeRefusal, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}

	// Changing the placeholder on the existing sandbox has no supported modify path. The save
	// is refused before the vault or sandbox config changes.
	status, body = c.do("POST", "/api/secrets", map[string]any{
		"name":        "NUMERIC_TOKEN",
		"description": "a token with a numeric placeholder",
		"hosts":       []string{"httpbin.org"},
		"placeholder": "987654321",
	})
	if status != 400 {
		t.Fatalf("a placeholder change should be refused with 400, got %d %s", status, body)
	}
	if !strings.Contains(string(body), sandbox.SecretPlaceholderRefusal) {
		t.Errorf("refusal should be readable, got %s", body)
	}
	for _, leaked := range []string{value, rotated} {
		if strings.Contains(string(body), leaked) {
			t.Errorf("refusal leaked a value %q: %s", leaked, body)
		}
	}
	vaultAfter, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(vaultAfter) != string(vaultBefore) {
		t.Errorf("a refused placeholder change rewrote the vault:\nbefore:\n%s\nafter:\n%s", vaultBefore, vaultAfter)
	}
	configAfter, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(configAfter) != string(configBeforeRefusal) {
		t.Errorf("a refused placeholder change rewrote sandbox.yaml:\nbefore:\n%s\nafter:\n%s", configBeforeRefusal, configAfter)
	}
	afterRefusal := c.state("personal")
	if afterRefusal.Sandbox.SecretsProblem != "" {
		t.Errorf("a refusal should not report a vault problem: %s", afterRefusal.Sandbox.SecretsProblem)
	}
	if len(afterRefusal.Sandbox.Secrets) != 1 || afterRefusal.Sandbox.Secrets[0].Placeholder != placeholder {
		t.Errorf("a refusal changed the delivered placeholder: %+v", afterRefusal.Sandbox.Secrets)
	}

	// The old grant and placeholder still work; nothing silently switched to the default or
	// the refused literal.
	c.prompt("personal", root, "show after refusal")
	still := c.waitForText("personal", root, "the numeric token still showed")
	if !strings.Contains(still.all(), "after=["+placeholder+"]") {
		t.Fatalf("the old placeholder should still be in use:\n%s", still.all())
	}
	if strings.Contains(still.all(), "$MSB_NUMERIC_TOKEN") || strings.Contains(still.all(), "987654321") {
		t.Fatalf("the refused placeholder change leaked into the sandbox:\n%s", still.all())
	}
}
