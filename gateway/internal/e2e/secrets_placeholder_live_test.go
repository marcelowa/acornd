package e2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A custom numeric placeholder is quoted in sandbox.yaml, reaches the guest as a literal,
// survives a live value rotation, and a placeholder change on an existing sandbox lands
// through the SDK bridge and a restart. The vault, config and sandbox no longer substitute the
// old literal, and no value leaks.
func TestMicrosandboxPlaceholderRoundTripAndChange(t *testing.T) {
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
				Match: "show after change",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					// The old literal, sent as text, must reach the host as it is.
					"command": `printf 'after=[%s]' "$NUMERIC_TOKEN"; (` + aptGet + ` update -qq >/dev/null 2>&1 || true) && ` + aptGet + ` install -y -qq --no-install-recommends curl >/dev/null 2>&1 && curl -fsS -H 'X-Old: 123456789' https://httpbin.org/headers`,
				}}},
				Reply: "the numeric token changed",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")

	c.prompt("personal", root, "show the numeric token")
	assertNumericGuest(t, c.waitForText("personal", root, "the numeric token showed"), "guest", placeholder, value)
	configPath := assertNumericSecretState(t, c, s, placeholder, value)

	rotateNumericSecret(t, c, root, s, configPath, placeholder, rotated, value)
	assertNumericPlaceholderChange(t, c, root, s, configPath, placeholder, "987654321", value, rotated)
}

func assertNumericGuest(t *testing.T, view view, prefix, placeholder string, forbidden ...string) {
	t.Helper()
	if !strings.Contains(view.all(), prefix+"=["+placeholder+"]") {
		t.Fatalf("the guest should hold the custom numeric placeholder:\n%s", view.all())
	}
	for _, value := range forbidden {
		if strings.Contains(view.all(), value) {
			t.Fatalf("the secret value %q reached the transcript:\n%s", value, view.all())
		}
	}
}

func assertNumericSecretState(t *testing.T, c *client, s *system, placeholder, value string) string {
	t.Helper()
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
	configPath := filepath.Join(s.DataDir, "state", "personal", "sandbox.yaml")
	assertConfigPlaceholder(t, configPath, placeholder, value)
	return configPath
}

func assertConfigPlaceholder(t *testing.T, configPath, placeholder string, forbidden ...string) string {
	t.Helper()
	config, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatalf("read sandbox.yaml: %v", err)
	}
	if !strings.Contains(string(config), `placeholder: "`+placeholder+`"`) {
		t.Errorf("sandbox.yaml should quote the numeric placeholder:\n%s", config)
	}
	for _, value := range forbidden {
		if strings.Contains(string(config), value) {
			t.Errorf("sandbox.yaml must not hold the value %q:\n%s", value, config)
		}
	}
	return string(config)
}

func rotateNumericSecret(t *testing.T, c *client, root string, s *system, configPath, placeholder, rotated, value string) {
	t.Helper()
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
	assertConfigPlaceholder(t, configPath, placeholder, value)
	c.prompt("personal", root, "show it again")
	assertNumericGuest(t, c.waitForText("personal", root, "the numeric token showed again"), "rotated", placeholder, rotated)
}

func assertNumericPlaceholderChange(t *testing.T, c *client, root string, s *system, configPath, oldPlaceholder, placeholder, value, rotated string) {
	t.Helper()
	// A refused change writes neither the vault nor the sandbox config.
	vaultPath := filepath.Join(s.DataDir, "secrets.json")
	vaultBefore, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatal(err)
	}
	configBefore, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if status, body := c.do("POST", "/api/secrets", map[string]any{
		"name": "NUMERIC_TOKEN", "placeholder": "not a placeholder",
	}); status != 400 {
		t.Fatalf("an invalid placeholder should be refused, got %d %s", status, body)
	}
	assertFileUnchanged(t, "a refused change rewrote the vault", vaultPath, vaultBefore)
	assertFileUnchanged(t, "a refused change rewrote sandbox.yaml", configPath, configBefore)

	status, body := c.do("POST", "/api/secrets", map[string]any{
		"name":        "NUMERIC_TOKEN",
		"description": "a token with a numeric placeholder",
		"hosts":       []string{"httpbin.org"},
		"placeholder": placeholder,
	})
	if status != 200 {
		t.Fatalf("a placeholder change through the SDK bridge should succeed, got %d %s", status, body)
	}
	for _, leaked := range []string{value, rotated} {
		if strings.Contains(string(body), leaked) {
			t.Errorf("answer leaked a value %q: %s", leaked, body)
		}
	}
	after := c.state("personal")
	if after.Sandbox.SecretsProblem != "" {
		t.Fatalf("placeholder change left a vault problem: %s", after.Sandbox.SecretsProblem)
	}
	if len(after.Sandbox.Secrets) != 1 || after.Sandbox.Secrets[0].Placeholder != placeholder {
		t.Fatalf("delivered placeholder = %+v, want %s", after.Sandbox.Secrets, placeholder)
	}
	c.prompt("personal", root, "show after change")
	changed := c.waitForText("personal", root, "the numeric token changed")
	if !strings.Contains(changed.all(), "after=["+placeholder+"]") {
		t.Fatalf("the new placeholder should be in the guest:\n%s", changed.all())
	}
	// httpbin's echo, not the command's own text.
	if echo := strings.ReplaceAll(changed.all(), `\`, ""); !strings.Contains(echo, `"X-Old": "`+oldPlaceholder+`"`) {
		t.Fatalf("the old literal should reach the host unsubstituted:\n%s", changed.all())
	}
	if strings.Contains(changed.all(), "after=["+oldPlaceholder+"]") {
		t.Fatalf("the old placeholder should no longer be in the guest:\n%s", changed.all())
	}
	for _, leaked := range []string{value, rotated} {
		if strings.Contains(changed.all(), leaked) {
			t.Fatalf("the secret value %q reached the transcript:\n%s", leaked, changed.all())
		}
	}
}

func assertFileUnchanged(t *testing.T, message, path string, before []byte) {
	t.Helper()
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != string(before) {
		t.Errorf("%s:\nbefore:\n%s\nafter:\n%s", message, before, after)
	}
}
