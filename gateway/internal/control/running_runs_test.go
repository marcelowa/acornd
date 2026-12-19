package control

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
)

// startedWorkspace puts a started control into a workspace layer without starting a worker: the
// rules RunningRuns checks are about the stored conversation rows, not a process.
func startedWorkspace(t *testing.T, workspaces *Workspaces, workspace Workspace, infos ...protocol.ConversationInfo) *Control {
	t.Helper()
	control := New(Options{Workspace: workspace, DataDir: t.TempDir()})
	control.workerUp = true
	control.conversations = append([]protocol.ConversationInfo(nil), infos...)
	workspaces.registry[workspace.Name] = workspace
	workspaces.controls[workspace.Name] = control
	return control
}

// The Runs window reads running conversations across started workspaces: only rows that are
// running, only rooms the caller may access, hidden and subagent runs included, and nothing from
// a workspace that was never started or woken.
func TestRunningRunsListsOnlyRunningConversationsAcrossStartedWorkspaces(t *testing.T) {
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir()})
	alpha := Workspace{
		Name: "alpha", Path: t.TempDir(), Kind: KindRoom,
		Members: []Member{
			{Email: "ana@example.com", Role: RoleOwner},
			{Email: "bo@example.com", Role: RoleGuest},
			{Email: "me@example.com", Role: RoleGuest},
		},
	}
	beta := Workspace{
		Name: "beta", Path: t.TempDir(), Kind: KindPersonal,
		Members: []Member{{Email: "ana@example.com", Role: RoleOwner}},
	}
	gamma := Workspace{
		Name: "gamma", Path: t.TempDir(), Kind: KindPersonal,
		Members: []Member{{Email: "bo@example.com", Role: RoleOwner}},
	}
	startedWorkspace(t, workspaces, alpha,
		protocol.ConversationInfo{
			ID: "a-running", Title: "Alpha running", Running: true, UpdatedAt: 2000,
			Tokens: 12, Cost: 0.5, Model: "anthropic/claude", Thinking: "high", Parent: "a-root",
		},
		protocol.ConversationInfo{ID: "a-idle", Title: "Alpha idle", Running: false, UpdatedAt: 3000},
		protocol.ConversationInfo{
			ID: "a-child", Title: "Alpha child", Running: true, Hidden: true, UpdatedAt: 2000, Parent: "a-running",
		},
	)
	startedWorkspace(t, workspaces, beta,
		protocol.ConversationInfo{ID: "b-running", Title: "Beta running", Running: true, UpdatedAt: 1000},
	)
	startedWorkspace(t, workspaces, gamma,
		protocol.ConversationInfo{ID: "g-running", Title: "Gamma running", Running: true, UpdatedAt: 5000},
	)
	// Registered but never started: it must contribute nothing and must not be woken by the read.
	workspaces.registry["stopped"] = Workspace{
		Name: "stopped", Path: t.TempDir(), Kind: KindPersonal,
		Members: []Member{{Email: "ana@example.com", Role: RoleOwner}},
	}

	got := workspaces.RunningRuns(Caller{Email: "ana@example.com"})
	if len(got) != 3 {
		t.Fatalf("runs = %+v, want alpha's two and beta's one", got)
	}
	wantOrder := []string{"alpha/a-child", "alpha/a-running", "beta/b-running"}
	var keys []string
	for _, run := range got {
		keys = append(keys, run.Workspace+"/"+run.ConversationID)
		if !run.Running {
			t.Errorf("%s is returned with running false", run.ConversationID)
		}
	}
	if !slices.Equal(keys, wantOrder) {
		t.Errorf("order = %v, want %v", keys, wantOrder)
	}
	running := got[1]
	if running.Title != "Alpha running" || running.UpdatedAt != 2000 || running.Tokens != 12 ||
		running.Cost != 0.5 || running.Model != "anthropic/claude" || running.Thinking != "high" || running.Parent != "a-root" {
		t.Errorf("the run lost stored fields: %+v", running)
	}
	if _, started := workspaces.controls["stopped"]; started {
		t.Error("an unstarted workspace was woken by the runs read")
	}
	if len(workspaces.controls) != 3 {
		t.Errorf("started controls = %d, want the three that were started", len(workspaces.controls))
	}

	if got := workspaces.RunningRuns(Caller{Email: "eve@example.com"}); len(got) != 0 {
		t.Errorf("a stranger sees %+v, want nothing", got)
	}
	if got := workspaces.RunningRuns(Caller{}); len(got) != 0 {
		t.Errorf("a caller with no address sees %+v, want nothing", got)
	}
	if got := workspaces.RunningRuns(Caller{Admin: true, Email: "me@example.com"}); len(got) != 2 {
		t.Errorf("the admin sees %d runs, want only the two in a room they are a member of", len(got))
	} else {
		for _, run := range got {
			if run.Workspace != "alpha" {
				t.Errorf("the admin saw a run in %q, want only alpha", run.Workspace)
			}
		}
	}
}

// Equal activity ties are broken by workspace and conversation id, so two reads of the same
// facts return the same order even though the controls are kept in a map.
func TestRunningRunsSortsTiesByWorkspaceThenConversation(t *testing.T) {
	workspaces := NewWorkspaces(WorkspacesOptions{DataDir: t.TempDir()})
	shared := []Member{{Email: "ana@example.com", Role: RoleOwner}}
	for _, workspace := range []Workspace{
		{Name: "zeta", Path: t.TempDir(), Kind: KindRoom, Members: shared},
		{Name: "alpha", Path: t.TempDir(), Kind: KindRoom, Members: shared},
	} {
		startedWorkspace(t, workspaces, workspace,
			protocol.ConversationInfo{ID: "2", Running: true, UpdatedAt: 100},
			protocol.ConversationInfo{ID: "1", Running: true, UpdatedAt: 100},
		)
	}
	startedWorkspace(t, workspaces, Workspace{Name: "newest", Path: t.TempDir(), Kind: KindRoom, Members: shared},
		protocol.ConversationInfo{ID: "9", Running: true, UpdatedAt: 200},
	)
	got := workspaces.RunningRuns(Caller{Email: "ana@example.com"})
	var keys []string
	for _, run := range got {
		keys = append(keys, run.Workspace+"/"+run.ConversationID)
	}
	want := []string{"newest/9", "alpha/1", "alpha/2", "zeta/1", "zeta/2"}
	if !slices.Equal(keys, want) {
		t.Errorf("order = %v, want %v", keys, want)
	}
}

// The wire shape has all ten fields the desktop client reads, even when the fields are zero or
// empty: updatedAt, tokens and cost stay numbers, and running is always true.
func TestRunningRunCarriesEveryWireField(t *testing.T) {
	payload, err := json.Marshal(RunningRun{
		Workspace: "alpha", ConversationID: "c1", Title: "A run", Running: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(payload, &fields); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"workspace", "conversationId", "title", "running", "updatedAt",
		"tokens", "cost", "model", "thinking", "parent",
	}
	if len(fields) != len(want) {
		t.Errorf("fields = %v, want exactly %v", fields, want)
	}
	for _, key := range want {
		if _, ok := fields[key]; !ok {
			t.Errorf("field %q is missing from %s", key, payload)
		}
	}
	if fields["running"] != true {
		t.Errorf("running = %v, want true", fields["running"])
	}
	for _, key := range []string{"updatedAt", "tokens", "cost"} {
		if _, ok := fields[key].(float64); !ok {
			t.Errorf("%s = %T, want a number", key, fields[key])
		}
	}
}
