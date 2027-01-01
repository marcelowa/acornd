package e2e

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A bwrap workspace's secret reaches an API without the guest ever holding it: the environment holds
// the placeholder, the proxy the gateway runs for the workspace swaps in the value for the host the
// secret names, and the sandbox trusts that proxy because its bundle was installed.
//
// This is the tier that can show it. The fast suite proves the proxy against a fake origin and the
// driver's argv against a fake runner; what is proved here is that the halves are wired to each
// other — pasta's forward, the trust bundle, HTTPS_PROXY, and a real client in a real namespace.
func TestABwrapWorkspaceSubstitutesASecretAtItsProxy(t *testing.T) {
	t.Parallel()
	bwrapEngine(t)
	const value = "e2e-bwrap-proxy-value"
	const rotated = "e2e-bwrap-rotated-value"
	const placeholder = "123456789"
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{{
				"name":         "E2E_TOKEN",
				"description":  "a token a command uses",
				"scope":        "global",
				"value":        value,
				"hosts":        []string{"httpbin.org"},
				"substitution": map[string]bool{"headers": true, "query": true, "body": true},
				"placeholder":  placeholder,
				"allowEnv":     false,
				"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
			}})
		}),
		withScript(
			scriptRule{
				Match: "use the token",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					// The first printf is what the guest holds; the request is what the proxy does
					// with it. httpbin echoes the headers, query and body it received, so the
					// answer is the proof that the upstream saw the value and the guest never did.
					// X-Boundary puts digits and word characters against the numeric placeholder:
					// those occurrences are not whole tokens and must pass through unchanged.
					//
					// apt goes direct: its own traffic is not what this test is about, and a package
					// fetch that had to present the proxy's session token would be a second thing
					// that could fail for a reason of its own.
					"command": `printf 'in-the-sandbox:[%s] ' "$E2E_TOKEN"; ` +
						`(command -v curl >/dev/null 2>&1 || (` +
						`if ! ((` + aptGet + ` -o Acquire::http::Proxy="DIRECT" update -qq || true) && ` +
						aptGet + ` -o Acquire::http::Proxy="DIRECT" install -y -qq --no-install-recommends curl) >/tmp/apt.log 2>&1; then command -v curl >/dev/null 2>&1 || cat /tmp/apt.log; fi)); ` +
						`curl -sS --max-time 30 -H "Authorization: Bearer $E2E_TOKEN" ` +
						`-H "X-Boundary: 9${E2E_TOKEN}0 ${E2E_TOKEN}_tail" ` +
						`--data-urlencode "payload=$E2E_TOKEN" ` +
						`"https://httpbin.org/anything?token=$E2E_TOKEN" | tr -d '\n'`,
				}}},
				Reply: "the request ran",
			},
			scriptRule{
				Match: "use it after rotation",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'after-rotation:[%s] ' "$E2E_TOKEN"; ` +
						`curl -sS --max-time 30 -H "Authorization: Bearer $E2E_TOKEN" https://httpbin.org/headers | tr -d '\n'`,
				}}},
				Reply: "the request ran again",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")

	c.prompt("personal", root, "use the token")
	got := c.waitForText("personal", root, "the request ran")
	output := got.lastToolResult()

	if !strings.Contains(output, "in-the-sandbox:["+placeholder+"]") {
		t.Fatalf("the guest should hold the placeholder, got %q", output)
	}
	if strings.Count(output, value) < 3 {
		t.Fatalf("the upstream should have received the value in headers, query and body, got %q", output)
	}
	for _, boundary := range []string{"91234567890", "123456789_tail"} {
		if !strings.Contains(output, boundary) {
			t.Errorf("the whole-token boundary should have left %q unchanged, got %q", boundary, output)
		}
	}
	if strings.Contains(output, "9"+value) || strings.Contains(output, value+"_tail") {
		t.Errorf("a whole-token boundary was substituted, got %q", output)
	}
	// The failure that this test exists to catch looks like a successful command: curl failing to
	// reach the proxy, or the proxy failing to trust the host, still prints something.
	for _, failure := range []string{"Connection refused", "proxy connect", "Could not resolve", "certificate"} {
		if strings.Contains(output, failure) {
			t.Fatalf("the request should have reached the upstream, got %q", output)
		}
	}
	state := c.state("personal")
	if state.Sandbox.SecretsRestart || len(state.Sandbox.Secrets) != 1 ||
		state.Sandbox.Secrets[0].Placeholder != placeholder {
		t.Fatalf("the custom placeholder state = %+v", state.Sandbox)
	}

	// Rotation keeps the same placeholder, so it is live and the guest keeps the literal.
	status, body := c.do(http.MethodPost, "/api/secrets/E2E_TOKEN/rotate", map[string]any{"value": rotated})
	if status != http.StatusOK {
		t.Fatalf("rotate E2E_TOKEN: %d %s", status, body)
	}
	afterRotate := c.state("personal")
	if afterRotate.Sandbox.SecretsRestart || len(afterRotate.Sandbox.Secrets) != 1 ||
		afterRotate.Sandbox.Secrets[0].Placeholder != placeholder {
		t.Fatalf("rotation changed the placeholder state = %+v", afterRotate.Sandbox)
	}
	c.prompt("personal", root, "use it after rotation")
	again := c.waitForText("personal", root, "the request ran again")
	second := again.lastToolResult()
	if !strings.Contains(second, "after-rotation:["+placeholder+"]") {
		t.Fatalf("the guest should still hold the custom placeholder, got %q", second)
	}
	if !strings.Contains(second, rotated) || strings.Contains(second, value) {
		t.Fatalf("the upstream should have received the rotated value, got %q", second)
	}
}

// Changing a substitute secret's placeholder while a command is running keeps serving the old
// placeholder in the live grants until the worker restarts; the running command finishes with the
// old literal, then the deferred restart gives the next command the new literal.
func TestABwrapWorkspaceKeepsActivePlaceholderUntilRestart(t *testing.T) {
	t.Parallel()
	bwrapEngine(t)
	const (
		value          = "e2e-bwrap-pending-value"
		oldPlaceholder = "111111111"
		newPlaceholder = "222222222"
	)
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{{
				"name":         "E2E_TOKEN",
				"description":  "a token whose placeholder will change",
				"scope":        "global",
				"value":        value,
				"hosts":        []string{"httpbin.org"},
				"substitution": map[string]bool{"headers": true},
				"placeholder":  oldPlaceholder,
				"allowEnv":     false,
				"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
			}})
		}),
		withScript(
			scriptRule{
				Match: "hold the old placeholder",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `(command -v curl >/dev/null 2>&1 || (` +
						`if ! ((` + aptGet + ` -o Acquire::http::Proxy="DIRECT" update -qq || true) && ` +
						aptGet + ` -o Acquire::http::Proxy="DIRECT" install -y -qq --no-install-recommends curl) >/tmp/apt.log 2>&1; then command -v curl >/dev/null 2>&1 || cat /tmp/apt.log; fi)); ` +
						`printf 'marker' > holding.marker; sleep 5; ` +
						`printf 'held:[%s] ' "$E2E_TOKEN"; ` +
						`curl -sS --max-time 30 -H "Authorization: Bearer $E2E_TOKEN" https://httpbin.org/headers | tr -d '\n'`,
				}}},
				Reply: "the held request finished",
			},
			scriptRule{
				Match: "show the new placeholder",
				Tools: []scriptTool{{Name: "bash", Args: map[string]any{
					"command": `printf 'new:[%s] ' "$E2E_TOKEN"; ` +
						`curl -sS --max-time 30 -H "Authorization: Bearer $E2E_TOKEN" https://httpbin.org/headers | tr -d '\n'`,
				}}},
				Reply: "the new placeholder ran",
			},
		),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "hold the old placeholder")
	c.waitRunning("personal", root, 30*time.Second)

	marker := filepath.Join(s.General, "holding.marker")
	deadline := time.Now().Add(90 * time.Second)
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the running command never wrote its marker")
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Change the placeholder while the turn is still active: the vault and state desirably show
	// the new literal, but the restart waits for the run to settle.
	status, body := c.do(http.MethodPost, "/api/secrets", map[string]any{
		"name":        "E2E_TOKEN",
		"placeholder": newPlaceholder,
		"format":      "new hint",
	})
	if status != http.StatusOK {
		t.Fatalf("change E2E_TOKEN placeholder: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the placeholder change leaked the value: %s", body)
	}
	pending := c.state("personal")
	if !pending.Sandbox.SecretsRestart {
		t.Fatalf("a placeholder change during a turn should owe a worker restart: %+v", pending.Sandbox)
	}
	if len(pending.Sandbox.Secrets) != 1 || pending.Sandbox.Secrets[0].Placeholder != newPlaceholder {
		t.Fatalf("the state should carry the desired placeholder: %+v", pending.Sandbox.Secrets)
	}

	held := c.waitForText("personal", root, "the held request finished")
	heldOutput := held.lastToolResult()
	if !strings.Contains(heldOutput, "held:["+oldPlaceholder+"]") {
		t.Fatalf("the running command should still hold the old placeholder, got %q", heldOutput)
	}
	if !strings.Contains(heldOutput, value) {
		t.Fatalf("the pending change should keep the old grant working, got %q", heldOutput)
	}

	// Once the run settles the deferred worker restart lands and the next command has the new
	// placeholder on the new grant.
	deadline = time.Now().Add(30 * time.Second)
	for {
		after := c.state("personal")
		if !after.Sandbox.SecretsRestart {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the deferred restart did not settle: %+v", after.Sandbox)
		}
		time.Sleep(50 * time.Millisecond)
	}
	c.prompt("personal", root, "show the new placeholder")
	shown := c.waitForText("personal", root, "the new placeholder ran")
	shownOutput := shown.lastToolResult()
	if !strings.Contains(shownOutput, "new:["+newPlaceholder+"]") {
		t.Fatalf("the restarted worker should hold the new placeholder, got %q", shownOutput)
	}
	if !strings.Contains(shownOutput, value) {
		t.Fatalf("the proxy should substitute the new placeholder with the value, got %q", shownOutput)
	}
}

// A one-time value reaches an API once: the guest only ever sees the placeholder the
// continuation names, the vault is never written, and a second use is refused.
func TestABwrapWorkspaceSpendsAOneTimeValueOnce(t *testing.T) {
	t.Parallel()
	bwrapEngine(t)
	const value = "e2e-one-time-value"
	const placeholder = "987654321"
	request := secretAsk("ask for a one-time code", "ONE_TIME_CODE")
	request.Tools[0].Args["one_time"] = true
	request.Tools[0].Args["hosts"] = []string{"httpbin.org"}
	request.Tools[0].Args["placeholder"] = placeholder
	use := `curl -sS --max-time 30 -H "Authorization: Bearer ` + placeholder + `" https://httpbin.org/headers | tr -d '\n'`
	// No stored secret: the proxy runs for every workspace with its network on (issue #211).
	s := start(t,
		withScript(request, scriptRule{
			Match: "the one-time value ONE_TIME_CODE is active",
			Tools: []scriptTool{{Name: "bash", Args: map[string]any{
				"command": `(command -v curl >/dev/null 2>&1 || (` +
					`if ! ((` + aptGet + ` -o Acquire::http::Proxy="DIRECT" update -qq || true) && ` +
					aptGet + ` -o Acquire::http::Proxy="DIRECT" install -y -qq --no-install-recommends curl) >/tmp/apt.log 2>&1; then command -v curl >/dev/null 2>&1 || cat /tmp/apt.log; fi)); ` +
					`printf 'first:'; ` + use + `; printf ' second:'; ` + use,
			}}},
			Reply: "the one-time request ran",
		}),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "ask for a one-time code")
	c.waitForText("personal", root, "Queued the one-time request for ONE_TIME_CODE")
	c.waitIdle("personal", root, 30*time.Second)
	pending := c.pendingSecrets("personal")
	if len(pending) != 1 {
		t.Fatalf("pending = %+v", pending)
	}
	status, body := c.do(http.MethodPost, secretAnswerPath(root, pending[0].RequestID), map[string]any{"value": value})
	if status != http.StatusOK || strings.Contains(string(body), value) {
		t.Fatalf("answer = %d %s", status, body)
	}
	output := c.waitForText("personal", root, "the one-time request ran").lastToolResult()
	first, second, found := strings.Cut(output, " second:")
	if !found || !strings.Contains(first, value) {
		t.Fatalf("the upstream should have received the value once, got %q", output)
	}
	if strings.Contains(second, value) || !strings.Contains(second, "ONE_TIME_CODE was already used") {
		t.Errorf("a second use should be refused, got %q", second)
	}
	var listed vaultWorkspace
	c.get("/api/workspaces/personal/secrets", &listed)
	if len(listed.Own) != 0 {
		t.Errorf("a one-time value was stored: %+v", listed.Own)
	}
	payload, err := os.ReadFile(filepath.Join(s.DataDir, "secrets.json"))
	if (err != nil && !os.IsNotExist(err)) || strings.Contains(string(payload), value) {
		t.Errorf("vault after a one-time answer holds the value or is unreadable: %v", err)
	}
}

// What the proxy running for every workspace must not cost one with no secrets: installing
// certificates still works, the CA's key stays on the machine, and the proxy reaches neither the
// machine nor a private network the sandbox is refused.
func TestABwrapWorkspaceWithNoSecretsIsNotHarmedByItsProxy(t *testing.T) {
	t.Parallel()
	bwrapEngine(t)
	s := start(t, withScript(scriptRule{
		Match: "check the sandbox",
		Tools: []scriptTool{{Name: "bash", Args: map[string]any{
			"command": `(` + aptGet + ` update -qq || true; ` + aptGet + ` install -y -qq --no-install-recommends ca-certificates curl) >/tmp/apt.log 2>&1; ` +
				`echo "apt=$?"; update-ca-certificates >/tmp/ca.log 2>&1; echo "update=$?"; ` +
				`grep -c 'PRIVATE KEY' /etc/ssl/certs/ca-certificates.crt /usr/local/share/acornd/ca-bundle.pem /usr/local/share/ca-certificates/acornd-proxy.crt; ` +
				`curl -sS -o /dev/null --max-time 30 -w 'public=%{http_code}\n' https://example.com; ` +
				`curl -sS --max-time 10 --noproxy '' -x "$HTTP_PROXY" -w ' loopback=%{http_code}\n' http://127.0.0.2:22/; ` +
				`curl -sS --max-time 10 -x "$HTTP_PROXY" -w ' private=%{http_code}\n' http://10.255.255.1/`,
		}}},
		Reply: "checked",
	}))
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "check the sandbox")
	output := c.waitForText("personal", root, "checked").lastToolResult()
	for _, want := range []string{
		"apt=0", "update=0", "public=200",
		"ca-certificates.crt:0", "ca-bundle.pem:0", "acornd-proxy.crt:0",
		"does not connect there", "private network this workspace may not reach",
	} {
		if !strings.Contains(output, want) {
			t.Errorf("missing %q in %q", want, output)
		}
	}
}
