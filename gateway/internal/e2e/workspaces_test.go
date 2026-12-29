package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Each workspace is its own everything: its own folder, its own harness process, its own
// history. A second workspace is created by name and is usable immediately.
func TestWorkspacesAreIsolatedAndStartOnDemand(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(scriptRule{Match: "in the other workspace", Reply: "answered elsewhere"}))
	c := s.client()

	// Nothing but general is running before anything asks for it.
	c.createWorkspace("second")
	after := c.state("personal")
	if len(after.Workspaces) != 2 {
		t.Fatalf("expected two workspaces, got %+v", after.Workspaces)
	}
	if len(after.Conversations) != 1 {
		t.Errorf("creating a workspace must not add conversations to another one, got %d", len(after.Conversations))
	}

	// The new workspace has its own root conversation, its own worker, and its own storage.
	second := c.state("second")
	if second.Workspace.Name != "second" {
		t.Fatalf("the state should be about the workspace asked for, got %q", second.Workspace.Name)
	}
	root := c.waitForConversation("second")
	if root == "" || len(second.Conversations) != 1 {
		t.Fatalf("a new workspace should have its own root conversation, got %+v", second.Conversations)
	}
	// The folder is created inside the workspaces folder, by name.
	if want := filepath.Join(s.WorkspacesDir, "second"); second.Workspace.Path != want {
		t.Errorf("the folder should be %s, got %s", want, second.Workspace.Path)
	}
	if _, err := os.Stat(filepath.Join(s.DataDir, "state", "second", "session.sqlite")); err != nil {
		t.Errorf("each workspace keeps its own storage: %v", err)
	}

	c.prompt("second", root, "in the other workspace")
	c.waitForText("second", root, "answered elsewhere")

	// The two histories stay apart. Conversation ids are the harness's own and are unique
	// only within a workspace, so both workspaces can have a conversation "1" — which is why
	// a route always names the workspace. What must not leak is the content.
	first := c.state("personal")
	if len(first.Conversations) != 1 || first.Conversations[0].ID != "1" {
		t.Fatalf("general should still have only its own root conversation, got %+v", first.Conversations)
	}
	generalView := c.view("personal", first.Conversation.ID)
	if strings.Contains(generalView.all(), "answered elsewhere") {
		t.Errorf("a conversation in one workspace leaked into another:\n%s", generalView.all())
	}
}

// The interface creates a workspace by name inside one folder; a path is refused rather than
// ignored, because accepting and dropping it would be a field that does nothing.
func TestWorkspaceCreationTakesANameAndRefusesAPath(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()

	status, body := c.postStatus("/api/workspaces", map[string]any{"name": "with-a-path", "path": "/etc"})
	if status == 400 {
		if !strings.Contains(body, "acornd workspace add") {
			t.Errorf("the refusal should say what to use instead, got %q", body)
		}
	} else {
		t.Errorf("a path should be refused, got %d", status)
	}
	if _, err := os.Stat("/etc/.acornd"); err == nil {
		t.Error("a workspace must never be created outside the workspaces folder")
	}

	// A name that already exists as a folder is adopted rather than refused: someone who made
	// the folder themselves means it.
	if err := os.MkdirAll(filepath.Join(s.WorkspacesDir, "prepared"), 0o755); err != nil {
		t.Fatal(err)
	}
	c.createWorkspace("prepared")
	got := c.state("prepared")
	if got.Workspace.Path != filepath.Join(s.WorkspacesDir, "prepared") {
		t.Errorf("an existing folder should be adopted, got %s", got.Workspace.Path)
	}

	// A name with a slash is not a name.
	status, _ = c.postStatus("/api/workspaces", map[string]any{"name": "../escape"})
	if status == 200 {
		t.Error("a name containing a path separator should be refused")
	}
}

// Workspace resource limits are opt-in and per workspace: absent means unlimited, a create
// or update records an explicit limit, and clearing it restores unlimited. Invalid values
// are refused before anything is stored.
func TestWorkspaceResourceLimitsAreStoredAndCleared(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()

	created := c.createWorkspaceWith("limited", map[string]any{"memory": "512M", "cpus": 2})
	found := false
	for _, workspace := range created.Workspaces {
		if workspace.Name != "limited" {
			continue
		}
		found = true
		if workspace.Memory != "512M" || workspace.CPUs != 2 {
			t.Errorf("created workspace limits = %q / %d, want 512M / 2", workspace.Memory, workspace.CPUs)
		}
	}
	if !found {
		t.Fatal("the created workspace is missing from the listing")
	}
	// A workspace with no limits reports none.
	if got := c.state("personal"); got.Workspace.Memory != "" || got.Workspace.CPUs != 0 {
		t.Errorf("an unset workspace should have no limits, got %q / %d", got.Workspace.Memory, got.Workspace.CPUs)
	}

	c.post("/api/workspaces/limited/update", map[string]any{"memory": "", "cpus": 0}, nil)
	cleared := c.state("limited").Workspace
	if cleared.Memory != "" || cleared.CPUs != 0 {
		t.Errorf("clearing limits should restore unlimited, got %q / %d", cleared.Memory, cleared.CPUs)
	}

	for _, one := range []struct {
		body map[string]any
		says string
	}{
		{map[string]any{"memory": "lots"}, "memory"},
		{map[string]any{"cpus": -1}, "cpus"},
	} {
		status, body := c.postStatus("/api/workspaces/limited/update", one.body)
		if status != http.StatusBadRequest {
			t.Errorf("%v: status %d, want 400 (%s)", one.body, status, body)
		} else if !strings.Contains(body, one.says) {
			t.Errorf("%v: refusal should name %q: %q", one.body, one.says, body)
		}
	}
}

// Removing a workspace forgets it. It never deletes the folder or the history, and the
// general one cannot be removed at all.
func TestRemovingAWorkspaceKeepsItsFolderAndHistory(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t, withScript(scriptRule{Match: "remember me", Reply: "remembered"}))
	c := s.client()

	c.createWorkspace("doomed")
	root := c.waitForConversation("doomed")
	c.prompt("doomed", root, "remember me")
	c.waitForText("doomed", root, "remembered")

	folder := filepath.Join(s.WorkspacesDir, "doomed")
	c.post("/api/workspaces/doomed/remove", nil, nil)

	after := c.state("personal")
	for _, workspace := range after.Workspaces {
		if workspace.Name == "doomed" {
			t.Fatalf("the workspace should be forgotten, got %+v", after.Workspaces)
		}
	}
	if _, err := os.Stat(folder); err != nil {
		t.Errorf("removing a workspace must not delete the folder: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.DataDir, "state", "doomed", "session.sqlite")); err != nil {
		t.Errorf("removing a workspace must not delete its history: %v", err)
	}
	// Its worker is stopped with it, so a removed workspace costs nothing.
	for _, workspace := range after.Workspaces {
		if workspace.Name == "doomed" && workspace.Running {
			t.Error("a removed workspace should not still be running")
		}
	}

	if status, body := c.postStatus("/api/workspaces/personal/remove", nil); status == 200 {
		t.Error("the general workspace cannot be removed")
	} else if !strings.Contains(body, "personal") {
		t.Errorf("the refusal should name the workspace, got %q", body)
	}
}

// A workspace's own resources are read: its rules, its guards, its agents, its commands.
//
// There used to be a trust flag that decided this, and the second half of this test used to
// flip it and watch everything disappear. What that bought was thin: the folder the agent works
// in was the one folder it could not take instructions from, while its tools stayed free to read
// the whole machine. Reach is the sandbox's business, and this is not it.
func TestAWorkspacesOwnResourcesAreRead(t *testing.T) {
	t.Parallel()
	maybeSandbox(t)
	guard := `{"defaults":{"hooks":{"guards":[{"tool":"bash","arg":"command","pattern":"rm -rf","reason":"no destructive commands here"}]}}}`
	s := start(t,
		withScript(scriptRule{
			Match: "tidy up",
			Tools: []scriptTool{{Name: "bash", Args: map[string]any{"command": "rm -rf build"}}},
			Reply: "cleaned up",
		}),
		withSetup(func(t *testing.T, s *system) {
			s.writeWorkspace(t, "AGENTS.md", "WORKSPACE RULES MARKER: keep the build directory")
			s.writeWorkspace(t, ".acornd/config.json", guard)
			s.writeWorkspace(t, ".acornd/agents/local.md", "---\nname: local-agent\ndescription: from this workspace\n---\nBody.")
			s.writeWorkspace(t, ".acornd/commands/local.md", "---\nname: local-command\ndescription: from this workspace\n---\nDo the local thing.")
		}),
	)
	c := s.client()
	root := c.waitForConversation("personal")

	got := c.state("personal")
	// The workspace's own agent, beside the general one the worker ships.
	if len(got.Agents) != 2 || got.Agents[0].Name != "general" || got.Agents[1].Name != "local-agent" {
		t.Errorf("a workspace's agents should be offered, got %+v", got.Agents)
	}
	var commands struct {
		Commands []struct {
			Name   string `json:"name"`
			Source string `json:"source"`
		} `json:"commands"`
	}
	c.get("/api/workspaces/personal/commands", &commands)
	found := false
	for _, command := range commands.Commands {
		if command.Name == "local-command" {
			found = true
		}
	}
	if !found {
		t.Errorf("a workspace's commands should be offered, got %+v", commands.Commands)
	}
	// The layer traces name the file each folder contributed, which is how a reader can tell
	// where a rule came from at all.
	if len(got.Defaults) == 0 || got.Defaults[len(got.Defaults)-1].Path == "" {
		t.Errorf("the workspace's config should be a reported layer, got %+v", got.Defaults)
	}

	// A prompt is what builds a system entry, so the prompt is where "what does the model see"
	// is answerable.
	c.prompt("personal", root, "tidy up")
	running := c.waitForText("personal", root, "cleaned up")
	if !strings.Contains(running.systemSections()["workspace-rules"], "WORKSPACE RULES MARKER") {
		t.Errorf("a workspace's AGENTS.md should reach the prompt, got %q", running.systemSections()["workspace-rules"])
	}
	if !strings.Contains(running.lastToolResult(), "no destructive commands here") {
		t.Errorf("a workspace's guard should block, got %q", running.lastToolResult())
	}
}

// The flag is gone, and a caller that still sends it is told so rather than humoured: a request
// for the old behaviour that quietly gets the new one is a lie in the other direction.
func TestTheTrustFlagIsGone(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()

	status, body := c.postStatus("/api/workspaces", map[string]any{"name": "untrusted-one", "trusted": false})
	if status != http.StatusBadRequest {
		t.Errorf("creating with a trust flag should be refused, got %d", status)
	}
	if !strings.Contains(body, "no trust flag") {
		t.Errorf("the refusal should say why, got %q", body)
	}

	status, body = c.postStatus("/api/workspaces/personal/update", map[string]any{"trusted": false})
	if status != http.StatusBadRequest {
		t.Errorf("updating with a trust flag should be refused, got %d", status)
	}
	if !strings.Contains(body, "no trust flag") {
		t.Errorf("the refusal should say why, got %q", body)
	}

	// And the workspace it was aimed at is untouched and still serving.
	if got := c.state("personal"); got.Workspace.Name != "personal" || !got.WorkerUp {
		t.Errorf("a refused update should change nothing, got %+v", got.Workspace)
	}
}

// A workspace takes seconds to come up — a worker, an image copy, a sandbox boot — and the
// interface has to say so instead of leaving an empty pane. The status endpoint answers without
// starting anything, and once a start is under way it names the step in the words of the code
// doing it.
func TestAnOpeningWorkspaceSaysWhichStepItIsOn(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()
	c.createWorkspace("coming-up")

	// Asked before anything wanted it: stopped, and answered now rather than in two seconds.
	started := time.Now()
	var before workspaceStatus
	c.get("/api/workspaces/coming-up/status", &before)
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("the status of a stopped workspace should not wait for a start, took %s", elapsed)
	}
	if before.Status != "stopped" {
		t.Fatalf("a workspace nobody asked for is stopped, got %q", before.Status)
	}

	// The state request is what starts it; the status is what the interface watches while that
	// request is in flight.
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.state("coming-up")
	}()
	stages := make(map[string]bool)
	deadline := time.Now().Add(30 * time.Second)
	var last workspaceStatus
	for time.Now().Before(deadline) {
		var status workspaceStatus
		c.get("/api/workspaces/coming-up/status", &status)
		last = status
		if status.Status == "opening" && status.Stage != "" {
			stages[status.Stage] = true
		}
		if status.Status == "ready" || status.Status == "failed" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	<-done
	if last.Status != "ready" {
		t.Fatalf("the workspace should end up ready, got %q (%s)", last.Status, last.Error)
	}
	if len(stages) == 0 {
		t.Fatalf("no step was ever reported while the workspace opened")
	}
	// And the list says the same thing, because that is what the rail reads.
	after := c.state("personal")
	for _, workspace := range after.Workspaces {
		if workspace.Name != "coming-up" {
			continue
		}
		if workspace.Status != "ready" || !workspace.Running {
			t.Fatalf("the list should say ready and running, got %+v", workspace)
		}
	}
}

// A workspace that asks for an engine this build does not implement is refused at the edge,
// and the refusal names the choices. The name is never defaulted: a workspace that asked for a
// sandbox and silently got another engine would be a security change nobody chose.
func TestAnUnknownEngineIsRefusedAndNamed(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()

	status, body := c.postStatus("/api/workspaces", map[string]any{"name": "refused", "engine": "firecracker"})
	if status != http.StatusBadRequest {
		t.Fatalf("an unknown engine: status %d, want 400; body %s", status, body)
	}
	for _, engine := range []string{"bwrap", "microsandbox"} {
		if !strings.Contains(body, engine) {
			t.Errorf("the refusal should name %q so the caller learns the choices, got %q", engine, body)
		}
	}
	// The host engine runs commands unconfined, so a normal install does not offer it at all:
	// it is off unless a test asks for it (ACORND_TEST_HOST).
	if strings.Contains(body, "host") {
		t.Errorf("a normal install offered the host engine, got %q", body)
	}
	// The chooser is this list, which is what the interface shows.
	var listing struct {
		Engines []struct {
			Name string `json:"name"`
		} `json:"engines"`
	}
	c.get("/api/workspaces", &listing)
	if len(listing.Engines) == 0 {
		t.Fatal("the listing should carry the engines to choose from")
	}
	for _, engine := range listing.Engines {
		if engine.Name == "host" {
			t.Error("a normal install offered the host engine in the chooser")
		}
	}
	if got := c.state("personal"); len(got.Workspaces) != 1 {
		t.Errorf("a refused create must leave the listing alone, got %d workspaces", len(got.Workspaces))
	}
}

// The routes the interface reads and the two defaults it writes, driven once each. They are not
// interesting one at a time, and that is the point: a route that answers nothing is a screen that
// goes blank, and the only way to know is to ask it.
func TestTheRoutesTheInterfaceReadsAnswer(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	s := start(t)
	c := s.client()
	root := c.waitForConversation("personal")

	reads := map[string]func(json.RawMessage) error{
		"/api/workspaces": func(payload json.RawMessage) error {
			var listing struct {
				WorkspacesDir string            `json:"workspacesDir"`
				Workspaces    []json.RawMessage `json:"workspaces"`
				Engines       []json.RawMessage `json:"engines"`
			}
			if err := json.Unmarshal(payload, &listing); err != nil {
				return err
			}
			if listing.WorkspacesDir == "" || len(listing.Workspaces) == 0 {
				return fmt.Errorf("the listing should carry the folder and the workspaces: %s", payload)
			}
			return nil
		},
		"/api/agents": func(payload json.RawMessage) error {
			var agents struct {
				Agents []json.RawMessage `json:"agents"`
			}
			if err := json.Unmarshal(payload, &agents); err != nil {
				return err
			}
			if len(agents.Agents) == 0 {
				return fmt.Errorf("a described harness has agents: %s", payload)
			}
			return nil
		},
		"/api/commands": func(payload json.RawMessage) error {
			if len(payload) < 2 {
				return fmt.Errorf("commands should be a list: %s", payload)
			}
			return nil
		},
		"/api/usage": func(payload json.RawMessage) error {
			if len(payload) < 2 {
				return fmt.Errorf("usage should be an object: %s", payload)
			}
			return nil
		},
		"/api/conversations/" + root + "/policy": func(payload json.RawMessage) error {
			if len(payload) < 2 {
				return fmt.Errorf("a policy should be an object: %s", payload)
			}
			return nil
		},
		"/api/conversations/" + root + "/messages": func(payload json.RawMessage) error {
			if len(payload) < 2 {
				return fmt.Errorf("the messages document should be an object: %s", payload)
			}
			return nil
		},
	}
	for path, check := range reads {
		var payload json.RawMessage
		c.get(path, &payload)
		if err := check(payload); err != nil {
			t.Errorf("GET %s: %v", path, err)
		}
	}

	// The two defaults the interface writes. Both answer with the state, and both are undoable:
	// the test leaves them as it found them.
	for _, route := range []struct {
		path string
		body map[string]any
	}{
		{"/api/defaults/thinking", map[string]any{"level": "low"}},
		{"/api/defaults/agent", map[string]any{"definition": "general"}},
	} {
		status, body := c.postStatus(route.path, route.body)
		if status != http.StatusOK {
			t.Errorf("POST %s: %d %s", route.path, status, body)
		}
	}
}
