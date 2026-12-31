package e2e

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The agent asks for a secret; the stream carries the request, the test answers it through
// the gateway, and the tool continues. The value is in the vault and nowhere in the view.
func TestTheConversationAsksForASecretWithoutShowingItsValue(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	const value = "card-value-that-must-not-be-shown"
	s := start(t, withScript(scriptRule{
		Match: "ask for the card token",
		Tools: []scriptTool{{
			Name: "secret",
			Args: map[string]any{
				"action":      "request",
				"name":        "CARD_TOKEN",
				"description": "the card test token",
				"hosts":       []string{"api.example.com"},
			},
		}},
	}, scriptRule{
		Match: "Automatic continuation",
		Reply: "The token is ready.",
	}))
	c := s.client()
	root := c.waitForConversation("personal")

	event := c.awaitSecretEvent("personal", root, "ask for the card token")
	requestID := event.RequestID
	if event.Existing {
		t.Error("a new request should not say it is an existing secret")
	}
	if event.Substitution == nil || !event.Substitution.Headers || event.Substitution.Query || event.Substitution.Body {
		t.Errorf("a request with no locations should default to headers, got %+v", event.Substitution)
	}
	if event.Placeholder != "$ACORND_CARD_TOKEN" || event.Format != "" {
		t.Errorf("a request with no placeholder should carry the default and no format, got %q / %q", event.Placeholder, event.Format)
	}

	c.waitForQueued("personal", root, "CARD_TOKEN")
	if pending := c.pendingSecrets("personal"); len(pending) != 1 || pending[0].RequestID != requestID {
		t.Fatalf("the state should carry the queued request, got %+v", pending)
	}

	path := fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", root, requestID)
	status, body := c.do(http.MethodPost, path, map[string]any{
		"value":       value,
		"description": "a token set from the card",
		"hosts":       []string{"api.github.com"},
		"scope":       "workspace",
	})
	if status != http.StatusOK {
		t.Fatalf("answer the card: %d %s", status, body)
	}

	view := c.waitForText("personal", root, "The token is ready.")
	if !strings.Contains(view.all(), "Automatic continuation: the secret CARD_TOKEN is now available") {
		t.Errorf("the answer should start a new turn that names the secret:\n%s", view.all())
	}
	if pending := c.pendingSecrets("personal"); len(pending) != 0 {
		t.Errorf("an answered request should no longer be pending: %+v", pending)
	}
	if strings.Contains(view.all(), value) {
		t.Fatalf("the value reached the transcript:\n%s", view.all())
	}
	if !strings.Contains(view.all(), "CARD_TOKEN") || !strings.Contains(view.all(), "the card test token") {
		t.Errorf("the request should be visible by name and description:\n%s", view.all())
	}

	status, body = c.do(http.MethodGet, "/api/workspaces/personal/secrets", nil)
	if status != http.StatusOK {
		t.Fatalf("read the workspace's secrets: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the secrets API returned the value:\n%s", body)
	}
	var listed vaultWorkspace
	decodeInto(t, "workspace secrets", body, &listed)
	found := false
	for _, secret := range listed.Own {
		if secret.Name == "CARD_TOKEN" {
			found = true
			if secret.Description != "a token set from the card" {
				t.Errorf("the card's description should be stored, got %q", secret.Description)
			}
			if len(secret.Hosts) != 1 || secret.Hosts[0] != "api.github.com" {
				t.Errorf("the card's hosts should be stored, got %v", secret.Hosts)
			}
		}
	}
	if !found {
		t.Errorf("the workspace should hold the card's secret: %+v", listed.Own)
	}
}

// The agent can ask what exists. The answer carries names and descriptions; the prompt was
// written before the worker started, so this is the live read.
func TestTheConversationListsSecretsWithoutValues(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	const value = "listed-value-that-must-not-be-shown"
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			writeVault(t, s.DataDir, []map[string]any{{
				"name":         "LIST_TOKEN",
				"description":  "a token the agent should know about",
				"scope":        "global",
				"value":        value,
				"hosts":        []string{"api.example.com"},
				"substitution": map[string]bool{"headers": true},
				"allowEnv":     true,
				"rotatedAt":    time.Now().UTC().Format(time.RFC3339Nano),
			}})
		}),
		withScript(scriptRule{
			Match: "what secrets are there",
			Tools: []scriptTool{{
				Name: "secret",
				Args: map[string]any{"action": "list"},
			}},
			Reply: "That is the list.",
		}),
	)
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "what secrets are there")
	view := c.waitForText("personal", root, "That is the list.")
	if strings.Contains(view.all(), value) {
		t.Fatalf("the value reached the transcript:\n%s", view.all())
	}
	if !strings.Contains(view.all(), "Secrets available to commands here") {
		t.Errorf("the tool should have answered with the list:\n%s", view.all())
	}
	if !strings.Contains(view.all(), "LIST_TOKEN") || !strings.Contains(view.all(), "a token the agent should know about") {
		t.Errorf("the list should carry the name and description:\n%s", view.all())
	}
}

// The card refuses a substitute secret with no allowed host: storing it would be a secret
// that can never be used. The request stays queued, and cancelling closes it without a new turn.
func TestACardRefusesASecretWithoutHosts(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(scriptRule{
		Match: "ask for a hostless token",
		Tools: []scriptTool{{
			Name: "secret",
			Args: map[string]any{
				"action":      "request",
				"name":        "NOHOST_TOKEN",
				"description": "a token with nowhere to go",
			},
		}},
	}))
	c := s.client()
	root := c.waitForConversation("personal")
	event := c.awaitSecretEvent("personal", root, "ask for a hostless token")
	c.waitForQueued("personal", root, "NOHOST_TOKEN")
	path := fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", root, event.RequestID)
	status, body := c.do(http.MethodPost, path, map[string]any{
		"value":       "hostless-value",
		"description": "a token with nowhere to go",
		"hosts":       []string{},
		"scope":       "workspace",
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "allowed host") {
		t.Fatalf("a substitute secret with no hosts should be refused, got %d %s", status, body)
	}
	if pending := c.pendingSecrets("personal"); len(pending) != 1 {
		t.Fatalf("a refused answer should leave the request pending, got %+v", pending)
	}
	status, body = c.do(http.MethodPost, path, map[string]any{"cancelled": true})
	if status != http.StatusOK {
		t.Fatalf("cancel the hostless card: %d %s", status, body)
	}
	if pending := c.pendingSecrets("personal"); len(pending) != 0 {
		t.Errorf("a cancelled request should be gone: %+v", pending)
	}
	c.waitIdle("personal", root, 30*time.Second)
	view := c.view("personal", root)
	if strings.Contains(view.all(), "Automatic continuation") {
		t.Errorf("cancelling should not start a turn:\n%s", view.all())
	}
	if strings.Contains(view.all(), "hostless-value") {
		t.Fatalf("the rejected value reached the transcript:\n%s", view.all())
	}
	listed := vaultWorkspace{}
	c.get("/api/workspaces/personal/secrets", &listed)
	for _, secret := range listed.Own {
		if secret.Name == "NOHOST_TOKEN" {
			t.Error("a rejected secret must not be stored")
		}
	}
}

// An empty list is still an answer: the tool must not receive undefined and fall over, which
// is what an omitted empty JSON array would become.
func TestTheConversationListsNoSecrets(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(scriptRule{
		Match: "is anything here",
		Tools: []scriptTool{{Name: "secret", Args: map[string]any{"action": "list"}}},
		Reply: "nothing to use",
	}))
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "is anything here")
	view := c.waitForText("personal", root, "nothing to use")
	if !strings.Contains(view.all(), "No secrets are available") {
		t.Errorf("the tool should answer with an empty list:\n%s", view.all())
	}
}

// A shaped request carries its locations, placeholder and format through the worker frame and
// the stream event to the card. The card's edited answer becomes the stored metadata and the
// final tool answer and list both report it. A second request for the same secret with no
// fields keeps the stored metadata and, with a blank value, the stored value.
func TestTheConversationCarriesTheSecretRequestShapeAndKeepsStoredValues(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	const value = "shaped-card-value-that-must-not-be-shown"
	s := start(t, withScript(
		scriptRule{
			Match: "ask for the shaped card token",
			Tools: []scriptTool{{
				Name: "secret",
				Args: map[string]any{
					"action":       "request",
					"name":         "SHAPED_TOKEN",
					"description":  "a shaped card token",
					"hosts":        []string{"api.example.com"},
					"substitution": map[string]bool{"headers": true, "query": true, "body": false},
					"placeholder":  "123456789",
					"format":       "9-digit ID number",
				},
			}},
		},
		scriptRule{
			Match: "Automatic continuation",
			Reply: "the shaped card continued",
		},
		scriptRule{
			Match: "list the shaped token",
			Tools: []scriptTool{{Name: "secret", Args: map[string]any{"action": "list"}}},
			Reply: "the shaped token was listed",
		},
		scriptRule{
			Match: "ask again for the shaped token",
			Tools: []scriptTool{{
				Name: "secret",
				Args: map[string]any{"action": "request", "name": "SHAPED_TOKEN"},
			}},
		},
	))
	c := s.client()
	root := c.waitForConversation("personal")

	event := c.awaitSecretEvent("personal", root, "ask for the shaped card token")
	assertShapedRequestEvent(t, event)

	path := fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", root, event.RequestID)
	c.waitForQueued("personal", root, "SHAPED_TOKEN")
	answerShapedCard(t, c, path, value)
	finished := c.waitForText("personal", root, "the shaped card continued")
	assertShapedCardFinished(t, finished, value)
	c.waitIdle("personal", root, 60*time.Second)

	c.prompt("personal", root, "list the shaped token")
	listed := c.waitForText("personal", root, "the shaped token was listed")
	assertShapedListed(t, listed, value)

	vaultPath := assertShapedSecretStored(t, c, s.DataDir, value)

	existing := c.awaitSecretEvent("personal", root, "ask again for the shaped token")
	assertExistingShapedRequest(t, existing)

	c.waitForQueued("personal", root, "SHAPED_TOKEN")
	existingPath := fmt.Sprintf("/api/workspaces/personal/conversations/%s/secrets/%s", root, existing.RequestID)
	answerExistingShapedCard(t, c, existingPath, value)
	assertShapedValueKept(t, vaultPath, value)
	adjusted := c.waitView("personal", root, func(v view) bool {
		return strings.Count(v.all(), "the shaped card continued") >= 2
	}, 60*time.Second)
	if strings.Contains(adjusted.all(), value) {
		t.Fatalf("the existing card's value reached the transcript:\n%s", adjusted.all())
	}
	assertNoValueInStateOrLogs(t, s, c, value)
}

// The worker refuses a request with every location off before it emits a frame, so no card
// ever opens and the model gets the readable tool result instead.
func TestASecretRequestWithNoSubstitutionLocationIsRefusedBeforeACard(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(scriptRule{
		Match: "ask for an all-off token",
		Tools: []scriptTool{{
			Name: "secret",
			Args: map[string]any{
				"action":       "request",
				"name":         "ALL_OFF_TOKEN",
				"description":  "a token with every location off",
				"hosts":        []string{"api.example.com"},
				"substitution": map[string]bool{"headers": false, "query": false, "body": false},
			},
		}},
		Reply: "the all-off request finished",
	}))
	c := s.client()
	root := c.waitForConversation("personal")
	c.prompt("personal", root, "ask for an all-off token")
	view := c.waitForText("personal", root, "the all-off request finished")
	result := view.lastToolResult()
	if !strings.Contains(result, "at least one substitution location") {
		t.Fatalf("an all-off request should be refused in the tool result:\n%s", result)
	}
	status, body := c.do(http.MethodGet, "/api/workspaces/personal/secrets", nil)
	if status != http.StatusOK {
		t.Fatalf("read workspace secrets: %d %s", status, body)
	}
	if strings.Contains(string(body), "ALL_OFF_TOKEN") {
		t.Fatalf("an all-off request must not be stored:\n%s", body)
	}
}

func assertShapedRequestEvent(t *testing.T, event secretEvent) {
	t.Helper()
	if event.RequestID == "" || event.Name != "SHAPED_TOKEN" {
		t.Fatalf("unexpected request event: %+v", event)
	}
	if event.Existing {
		t.Error("the first request should not say it is an existing secret")
	}
	if event.Description != "a shaped card token" || len(event.Hosts) != 1 || event.Hosts[0] != "api.example.com" {
		t.Errorf("request description/hosts = %q / %v", event.Description, event.Hosts)
	}
	if event.Substitution == nil || !event.Substitution.Headers || !event.Substitution.Query || event.Substitution.Body {
		t.Errorf("request substitution = %+v", event.Substitution)
	}
	if event.Placeholder != "123456789" || event.Format != "9-digit ID number" {
		t.Errorf("request placeholder/format = %q / %q", event.Placeholder, event.Format)
	}
}

func answerShapedCard(t *testing.T, c *client, path, value string) {
	t.Helper()
	// All-off is refused at the HTTP boundary and leaves the card waiting.
	status, body := c.do(http.MethodPost, path, map[string]any{
		"value":        value,
		"description":  "an edited shaped token",
		"hosts":        []string{"api.example.com"},
		"scope":        "workspace",
		"substitution": map[string]bool{"headers": false, "query": false, "body": false},
	})
	if status != http.StatusBadRequest || !strings.Contains(string(body), "substitution") {
		t.Fatalf("all-off answer = %d %s, want a readable 400", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the all-off refusal leaked the value: %s", body)
	}

	// The card's edited answer stores the final locations, placeholder and format.
	status, body = c.do(http.MethodPost, path, map[string]any{
		"value":        value,
		"description":  "an edited shaped token",
		"hosts":        []string{"api.example.com"},
		"scope":        "workspace",
		"substitution": map[string]bool{"headers": false, "query": false, "body": true},
		"placeholder":  "555000111",
		"format":       "  customer number  ",
	})
	if status != http.StatusOK {
		t.Fatalf("answer the shaped card: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the answer response leaked the value: %s", body)
	}
	var answer struct {
		Secret          vaultMeta `json:"secret"`
		RestartRequired bool      `json:"restartRequired"`
		RestartKind     string    `json:"restartKind"`
	}
	decodeInto(t, "shaped answer", body, &answer)
	if answer.Secret.Placeholder != "555000111" || answer.Secret.Format != "customer number" {
		t.Errorf("stored placeholder/format = %q / %q", answer.Secret.Placeholder, answer.Secret.Format)
	}
	if answer.Secret.Substitution.Headers || answer.Secret.Substitution.Query || !answer.Secret.Substitution.Body {
		t.Errorf("stored substitution = %+v", answer.Secret.Substitution)
	}
	if answer.RestartKind != "" && answer.RestartKind != "worker" && answer.RestartKind != "sandbox" {
		t.Errorf("restart kind = %q, want worker, sandbox or empty", answer.RestartKind)
	}
}

func assertShapedCardFinished(t *testing.T, finished view, value string) {
	t.Helper()
	if strings.Contains(finished.all(), value) {
		t.Fatalf("the card value reached the transcript:\n%s", finished.all())
	}
	if !strings.Contains(finished.all(), "Automatic continuation: the secret SHAPED_TOKEN is now available") {
		t.Errorf("the continuation should name the secret:\n%s", finished.all())
	}
}

func assertShapedListed(t *testing.T, listed view, value string) {
	t.Helper()
	if strings.Contains(listed.all(), value) {
		t.Fatalf("the list leaked the value into the transcript:\n%s", listed.all())
	}
	listResult := listed.lastToolResult()
	for _, want := range []string{
		"SHAPED_TOKEN", "substitutes in body", "placeholder 555000111", `format hint "customer number"`,
	} {
		if !strings.Contains(listResult, want) {
			t.Errorf("the list should report %q:\n%s", want, listResult)
		}
	}
}

func assertShapedSecretStored(t *testing.T, c *client, dataDir, value string) string {
	t.Helper()
	status, body := c.do(http.MethodGet, "/api/workspaces/personal/secrets", nil)
	if status != http.StatusOK {
		t.Fatalf("read workspace secrets: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the secrets API returned the value:\n%s", body)
	}
	var view vaultWorkspace
	decodeInto(t, "workspace secrets", body, &view)
	found := false
	for _, secret := range view.Own {
		if secret.Name == "SHAPED_TOKEN" {
			found = true
			if secret.Placeholder != "555000111" || secret.Format != "customer number" ||
				!secret.Substitution.Body || secret.Substitution.Headers || secret.Substitution.Query {
				t.Errorf("workspace API metadata = %+v", secret)
			}
		}
	}
	if !found {
		t.Fatalf("the shaped secret should be stored: %+v", view.Own)
	}
	return filepath.Join(dataDir, "secrets.json")
}

func assertExistingShapedRequest(t *testing.T, existing secretEvent) {
	t.Helper()
	if existing.RequestID == "" {
		t.Fatal("the existing-secret request had no id")
	}
	if !existing.Existing {
		t.Error("a request for a stored name should say it is an existing secret")
	}
	if existing.Description != "an edited shaped token" || len(existing.Hosts) != 1 || existing.Hosts[0] != "api.example.com" {
		t.Errorf("existing description/hosts = %q / %v", existing.Description, existing.Hosts)
	}
	if existing.Substitution == nil || existing.Substitution.Headers ||
		existing.Substitution.Query || !existing.Substitution.Body {
		t.Errorf("existing substitution = %+v", existing.Substitution)
	}
	if existing.Placeholder != "555000111" || existing.Format != "customer number" {
		t.Errorf("existing placeholder/format = %q / %q", existing.Placeholder, existing.Format)
	}
}

func answerExistingShapedCard(t *testing.T, c *client, path, value string) {
	t.Helper()
	status, body := c.do(http.MethodPost, path, map[string]any{"value": "", "scope": "workspace"})
	if status != http.StatusOK {
		t.Fatalf("answer the existing card with a blank value: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("the metadata-only answer leaked the value: %s", body)
	}
	var kept struct {
		Secret vaultMeta `json:"secret"`
	}
	decodeInto(t, "existing answer", body, &kept)
	if kept.Secret.Placeholder != "555000111" || kept.Secret.Format != "customer number" ||
		kept.Secret.Substitution.Headers || kept.Secret.Substitution.Query || !kept.Secret.Substitution.Body {
		t.Errorf("existing answer changed metadata: %+v", kept.Secret)
	}
	if kept.Secret.Description != "an edited shaped token" || len(kept.Secret.Hosts) != 1 {
		t.Errorf("existing answer lost description/hosts: %+v", kept.Secret)
	}
}

func assertShapedValueKept(t *testing.T, vaultPath, value string) {
	t.Helper()
	after, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatalf("read the vault after the metadata-only answer: %v", err)
	}
	if !strings.Contains(string(after), value) {
		t.Error("a blank value on an existing secret should keep the stored value")
	}
}

func assertNoValueInStateOrLogs(t *testing.T, s *system, c *client, value string) {
	t.Helper()
	status, body := c.do(http.MethodGet, "/api/workspaces/personal/state", nil)
	if status != http.StatusOK {
		t.Fatalf("read state: %d %s", status, body)
	}
	if strings.Contains(string(body), value) {
		t.Fatalf("state returned the value:\n%s", body)
	}
	if strings.Contains(s.logs.String(), value) {
		t.Fatalf("the gateway log carried the value:\n%s", s.logs.String())
	}
}

// waitForQueued waits for the secret tool to say it queued the request, which ends its run.
func (c *client) waitForQueued(workspace, conversation, name string) {
	c.t.Helper()
	want := "Queued " + name + " for the user."
	c.waitView(workspace, conversation, func(v view) bool {
		return strings.Contains(v.lastToolResult(), want)
	}, 30*time.Second)
	c.waitIdle(workspace, conversation, 30*time.Second)
}

// pendingSecrets is the queue the state snapshot hands a client that connects later.
func (c *client) pendingSecrets(workspace string) []secretEvent {
	c.t.Helper()
	var out struct {
		Pending []secretEvent `json:"pending"`
	}
	c.get("/api/workspaces/"+workspace+"/state", &out)
	return out.Pending
}

// secretEvent is the subset of the wire's secret event these e2e tests assert. It is local so
// the test package keeps its import boundary (arch.AllowedInTests) without a new edge.
type secretEvent struct {
	Kind            string              `json:"kind"`
	RequestID       string              `json:"requestId"`
	ConversationID  string              `json:"conversationId,omitempty"`
	Name            string              `json:"name,omitempty"`
	Description     string              `json:"description,omitempty"`
	Hosts           []string            `json:"hosts,omitempty"`
	Scope           string              `json:"scope,omitempty"`
	Substitution    *secretSubstitution `json:"substitution,omitempty"`
	Placeholder     string              `json:"placeholder,omitempty"`
	Format          string              `json:"format,omitempty"`
	Existing        bool                `json:"existing,omitempty"`
	RestartRequired bool                `json:"restartRequired,omitempty"`
	RestartKind     string              `json:"restartKind,omitempty"`
	Reason          string              `json:"reason,omitempty"`
}

type secretSubstitution struct {
	Headers bool `json:"headers"`
	Query   bool `json:"query"`
	Body    bool `json:"body"`
}

// awaitSecretEvent opens a stream, prompts, and returns the card request event the stream
// carries. It is the test's card.
func (c *client) awaitSecretEvent(workspace, conversation, prompt string) secretEvent {
	c.t.Helper()
	requests := make(chan secretEvent, 1)
	go func() { requests <- c.waitForSecretEvent(workspace, conversation) }()
	time.Sleep(200 * time.Millisecond)
	c.prompt(workspace, conversation, prompt)
	select {
	case event := <-requests:
		if event.RequestID == "" {
			c.t.Fatal("the secret request had no id")
		}
		return event
	case <-time.After(10 * time.Second):
		c.t.Fatal("the secret request never reached the stream")
		return secretEvent{}
	}
}

// waitForSecretRequest opens a stream and reads until a secret request arrives. It is the
// test's card.
func (c *client) waitForSecretRequest(workspace, conversation string) string {
	c.t.Helper()
	return c.waitForSecretEvent(workspace, conversation).RequestID
}

// waitForSecretEvent is waitForSecretRequest with the whole card event, so a test can assert
// every field the interface receives before it answers.
func (c *client) waitForSecretEvent(workspace, conversation string) secretEvent {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/api/stream?workspace=%s&conversation=%s", c.base, workspace, conversation), nil)
	if err != nil {
		c.t.Error(err)
		return secretEvent{}
	}
	response, err := c.stream.Do(request)
	if err != nil {
		c.t.Error(err)
		return secretEvent{}
	}
	defer response.Body.Close()
	scanner := bufio.NewScanner(response.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		payload := strings.TrimPrefix(line, "data: ")
		var frame struct {
			Type   string       `json:"type"`
			Secret *secretEvent `json:"secret"`
		}
		if err := json.Unmarshal([]byte(payload), &frame); err != nil {
			continue
		}
		if frame.Type == "secret" && frame.Secret != nil && frame.Secret.Kind == "request" {
			return *frame.Secret
		}
	}
	return secretEvent{}
}
