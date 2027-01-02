// Package control's workspace layer: the install's registry of workspaces and one
// Control per started workspace.
//
// A Control owns one storage, and conversation ids are only unique inside a storage, so
// "which workspace" has to be answered before anything else can be looked up. That is what
// this file does: it routes, it starts workers lazily, and it keeps the registry.
// See docs/adr/0011-workspaces.md.
package control

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/protocol"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/internal/workerpool"
)

// PersonalWorkspaceName is the install's own workspace: the one the admin lands on when nothing else is
// chosen, the one that cannot be removed, and the name every install has exactly one of. It was called
// "general" because there was one workspace; ADR 0032 §9 renamed it when there was more than one person.
const PersonalWorkspaceName = "personal"

// DefaultWorkspacesDir is where workspaces are created. It is deliberately outside the
// hidden installation folder: this is the reader's own content, and it should be somewhere
// they would look.
//
// An install without a home directory gets an error rather than a relative guess: workspaces
// would otherwise land wherever the process happened to start, which is not a place anyone
// chose and is how a folder of them appears in a container's working directory.
func DefaultWorkspacesDir() (string, error) {
	dataDir, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("cannot tell where to create workspaces: %w (pass --workspaces-dir)", err)
	}
	return filepath.Join(dataDir, "acornd", "workspaces"), nil
}

// Workspace is a folder the agent works in, plus the decisions that belong to it.
type Workspace struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Title string `json:"title"`
	// Image is the sandbox's environment for this workspace: the project's toolchain, not
	// ours. Empty means the default, and changing it takes effect at the next sandbox
	// because the running one is where the workspace's dependencies live.
	Image string `json:"image,omitempty"`
	// Memory is the sandbox's memory limit, e.g. "4G". Empty means no limit. A change takes
	// effect at the next sandbox because the running one keeps the budget it booted with.
	Memory string `json:"memory,omitempty"`
	// CPUs is the sandbox's CPU limit in whole CPUs. Zero means no limit. Like Memory, a
	// change takes effect at the next sandbox.
	CPUs int `json:"cpus,omitempty"`
	// Network is whether the sandbox may reach the network: "on", "off", or empty for the
	// default, which is on. A string rather than a bool so that "not set" is expressible —
	// and so an allowlist can be added later without a migration.
	Network string `json:"network,omitempty"`
	// Private is whether the sandbox may reach private networks: this machine's own LAN,
	// link-local addresses, and any overlay it is part of, such as a tailnet. Off by default:
	// the network a workspace gets is the public internet unless someone said otherwise, because
	// a sandbox that reaches the machine's private networks does so as the machine.
	Private bool `json:"private,omitempty"`
	// KeepAlive keeps this workspace's sandbox running when nothing is watching it. It is for a
	// workspace that runs a daemon or a cron job: stopping an idle sandbox kills its processes,
	// which is fine for a folder and not fine for a server. Off by default, because the point of
	// stopping is that a personal machine is not holding workspaces nobody is using.
	KeepAlive bool `json:"keep_alive,omitempty"`
	// Engine is which sandbox engine this workspace runs on: microsandbox, bwrap, or host.
	// Empty means the install's default, from --sandbox-engine. Like Image, it takes effect
	// at the next sandbox, because a running sandbox is where the dependencies live.
	Engine string `json:"engine,omitempty"`
	// DisableVMNesting is whether this workspace's sandbox must not nest at all: run a
	// hypervisor, a container, or another user namespace inside it. Nil means "not set",
	// which follows the install's --disable-vm-nesting; a pointer because true is a choice and
	// absent is not. Like Image, it takes effect at the next sandbox, because nesting is
	// decided when one is created.
	DisableVMNesting *bool `json:"disable_vm_nesting,omitempty"`
	// DisableDevices is whether this bwrap workspace must not receive the host's
	// /dev/net/tun and /dev/kvm. Nil means the default: devices are granted, so a
	// workspace can run another acornd with its own bwrap engine and network. A
	// pointer because true is a decision and absent is not.
	DisableDevices *bool `json:"disable_devices,omitempty"`
	// Kind is what this workspace is: KindPersonal, somebody's own room, or KindRoom, which has one owner and
	// may have guests. It is stored rather than derived because a room is born with its owner, so a member
	// list no longer tells the two apart, and the two rules that follow from the kind — never shared, never
	// forgotten — are enforced where a record is read and written (rooms.go).
	Kind string `json:"kind,omitempty"`
	// Members is who may use this workspace, and what they are in it: exactly one owner, and its guests. Being
	// in the room is the whole of entry, and what a guest may not do inside it is a rule of its own
	// (ADR 0034 §4). Nobody named is the state every workspace was in before there were people, which the
	// admin's own claim fills in at load.
	Members []Member `json:"members,omitempty"`
	// Running is runtime state, never stored: a persisted `true` would be a claim about a
	// process that does not exist after a restart.
	Running bool `json:"-"`
}

// ErrNoWorkspace is "there is no workspace here for you": it does not exist, or it is not one you are a
// member of. The edge answers 404 for both, because a status that told them apart would let a person
// enumerate the workspaces they cannot see (ADR 0032 §4).
var ErrNoWorkspace = errors.New("no workspace")

// Caller is who a request is from, in control's own words: the install's admin, or a person. The edge
// translates the proof it obtained into this shape, because ADR 0002 keeps the transport's types out of
// the domain and control is what owns identity, resources and policy (ADR 0001).
type Caller struct {
	Admin bool
	Email string
}

// NetworkOff is the one non-default value Network has today.
const NetworkOff = "off"

// SandboxPolicy is what this workspace's sandbox is allowed to be. It is derived rather than
// stored so that a new field cannot be forgotten in one of the two places. `dataDir` is the
// installation folder and `userHome` is the user's, because the global resources live in two
// places and the worker reads both: the sandbox mounts the same paths at the same strings.
// `disableVMNesting` is the install's own answer, --disable-vm-nesting, and a workspace's
// own setting wins over it.
func (w Workspace) SandboxPolicy(dataDir, userHome string) sandbox.Policy {
	disableVMNesting := false
	if w.DisableVMNesting != nil {
		disableVMNesting = *w.DisableVMNesting
	}
	devices := true
	if w.DisableDevices != nil {
		devices = !*w.DisableDevices
	}
	policy := sandbox.Policy{
		Image:            w.Image,
		CPUs:             w.CPUs,
		Memory:           strings.TrimSpace(w.Memory),
		Workspace:        w.Path,
		Egress:           w.Network != NetworkOff,
		PrivateEgress:    w.Private,
		DisableVMNesting: disableVMNesting,
		Devices:          devices,
		Global:           sandbox.GlobalPaths(dataDir, userHome),
	}
	if w.KeepAlive {
		// An engine that stops idle sandboxes on its own has to be told not to here: control
		// already exempts this workspace from eviction, and a sandbox stopped under a live worker
		// is woken by the next command — which kills the daemons it was kept alive for.
		policy.IdleTimeout = sandbox.KeptAliveIdleTimeout
	}
	return policy
}

// ValidNetwork reports whether a network value means something. An unknown value is refused
// rather than ignored: a caller asking for "maybe" should be told, not humoured.
func ValidNetwork(value string) bool {
	return value == "" || value == "on" || value == NetworkOff
}

// ValidEngine reports whether a workspace may name an engine. The transport asks, because a bad
// name is a bad request rather than a failed workspace; the rule lives here because control is
// what provisions the engine, and a second copy of "which engines exist" in the HTTP layer is
// how the two drift apart.
func ValidEngine(name string) bool { return sandbox.ValidEngine(name) }

// ValidMemory reports whether a memory value is a size this build can enforce. Empty means no
// limit; anything else must parse as a memory size, because a limit nobody can read is not a
// limit the engine can honor.
func ValidMemory(value string) bool {
	_, err := sandbox.ParseMemoryBytes(value)
	return err == nil
}

// ValidCPUs reports whether a CPU count is a limit this build can enforce. Zero means no limit;
// a negative count is refused rather than treated as no cap.
func ValidCPUs(value int) bool { return value >= 0 }

// EngineNames is the list a refusal quotes, in the order the interface offers the choices: the
// host engine is not in it unless this install was told to have one.
func EngineNames() []string { return sandbox.ChoosableEngines() }

// ValidKeepAlive is a bool on the wire; nothing to validate. It is here so that a caller reading
// the create and update handlers sees the same shape for every workspace setting.

// Views renders workspaces for the interface, which is the only place `running` belongs.
//
// A conversion rather than a field-by-field copy, because the two shapes are the same shape:
// a field added to one and not the other is then a compile error instead of a value that
// quietly stops reaching the interface.
// Views is the wire shape of a workspace list, with the status each one is in. A nil progress
// function means the caller has none to give, and the views then say nothing about it.
func Views(list []Workspace, progress func(string) Progress) []WorkspaceState {
	views := make([]WorkspaceState, 0, len(list))
	for _, workspace := range list {
		view := WorkspaceState{
			Name:             workspace.Name,
			Path:             workspace.Path,
			Title:            workspace.Title,
			Personal:         workspace.Personal(),
			Kind:             workspace.Kind,
			Members:          workspace.Members,
			Image:            workspace.Image,
			Memory:           workspace.Memory,
			CPUs:             workspace.CPUs,
			Network:          workspace.Network,
			Private:          workspace.Private,
			KeepAlive:        workspace.KeepAlive,
			Engine:           workspace.Engine,
			DisableVMNesting: workspace.DisableVMNesting,
			DisableDevices:   workspace.DisableDevices,
			Running:          workspace.Running,
		}
		if progress != nil {
			state := progress(workspace.Name)
			view.Status = state.Status
			view.Stage = state.Stage
			view.Error = state.Error
		}
		views = append(views, view)
	}
	return views
}

// WorkspacesOptions configures the workspace layer.
type WorkspacesOptions struct {
	// DataDir is the installation folder: global resources, credentials, and state.
	DataDir string
	// UserHome is the user's home folder, where `~/.agents` lives. It is resolved at the
	// entry point so that the sandbox mount list and the worker's reads are built from the
	// same answer.
	UserHome string
	// WorkspacesDir is where workspaces are created, from --workspaces-dir. Empty means
	// the registry's value, and failing that the default.
	WorkspacesDir string
	WorkerCommand []string
	WorkerDir     string
	// Update reports the self-update summary for the state stream.
	Update func() UpdateSummary
	// Model is the last resort, from ACORND_MODEL: below every workspace and below the
	// install's own default, which `acornd model set` writes.
	Model string
	// Sandbox is the install's default engine, shared by every workspace that does not name
	// one of its own. Nil means this install has none: either it was told to run without one
	// (ACORND_NO_SANDBOX) or no engine can run on this machine, which SandboxProblem says.
	Sandbox *sandbox.Manager
	// SandboxProblem is why there is no default engine, when there is none: this machine can
	// run no sandbox. Nil when there is a manager, and when the run asked for none.
	SandboxProblem error
	// Sandboxes holds every engine this install can run, so a workspace that names one gets
	// that engine rather than the default. Nil means this install has one engine only.
	Sandboxes *sandbox.Tier
	// Vault is the install-wide tool-secret store. Nil means this install has none, which
	// is a state the interface reports rather than a reason not to open a workspace.
	Vault *vault.Store
	// DisableVMNesting is the install default from --disable-vm-nesting: a workspace's
	// sandbox nests when the engine and the machine can, unless a workspace refuses it.
	DisableVMNesting bool
	// AdminEmail is the install admin's address, from the book of people, or empty when nobody has claimed
	// it. It exists for one decision: a workspace that predates people is the admin's, and recording that
	// is what stops turning people on from locking the admin out of everything they had.
	AdminEmail string
}

// Workspaces is the install: a registry of workspaces and their started Controls.
type Workspaces struct {
	opts WorkspacesOptions
	// owner is the admin the book names, once somebody has claimed this install. It is atomic rather than
	// read under mu because it is answered from paths that already hold the lock, and the boot value in
	// opts.AdminEmail is only what the last start knew (ADR 0036 §3).
	owner atomic.Pointer[string]

	// mu guards the registry and the controls.
	//
	// Lock order, and it is not a preference: **registry before control, never the
	// reverse.** `List` and the eviction sweep read a control while holding this, so a
	// path that read the registry while holding a control would make two orders out of one
	// pair of locks, and a pending writer on either side would then hang every request
	// that touches both — which is every request. `TestStateDoesNotTakeTheRegistryLockInsideItsOwn`
	// checks the one place that had it backwards.
	//
	// The registry file's lock comes before this one: persist reads the registry under the file lock. So no
	// caller holds mu when it calls persist, and today none does (Add, Update, Remove, ClaimOwner, writeBack,
	// AddGuest and RemoveMember all release it first).
	mu       sync.RWMutex
	dir      string
	registry map[string]Workspace
	controls map[string]*Control
	progress map[string]Progress
	starting map[string]*sync.Mutex
	closed   bool
	// resuming is the start of the workspaces that owe an answered request its turn.
	resuming sync.WaitGroup

	// shutdown is cancelled when the gateway is asked to stop, and every opening is cancelled with
	// it. opening holds the ones in progress, under mu: they have a sandbox and are not yet in
	// controls, so Close has to find them here.
	shutdown context.Context
	cancel   context.CancelFunc
	opening  map[string]Workspace
	openings sync.WaitGroup
	// openingsWait is how long Close waits for them, a field so a test need not spend it.
	openingsWait time.Duration
	// evicting holds the idle workspaces being closed, under mu. They have left controls, so Close
	// waits for them, with the openings.
	evicting  map[*Control]Workspace
	evictions sync.WaitGroup

	// engines is the machine's answer for the chooser. It is kept because the probe behind it
	// does real work (bubblewrap runs a user namespace) and the answer rarely moves — but it
	// does move while a gateway runs: the microVM engine downloads itself on a workspace's
	// first use, so a workspace start drops the answer instead of serving a stale "not
	// installed" until the next restart.
	enginesMu  sync.Mutex
	engines    []EngineInfo
	enginesSet bool

	// used is guarded by usedMu rather than by mu, because it changes on every request:
	// taking the registry's write lock to store a timestamp would put the hot path in
	// front of everything that reads the registry. It is a leaf lock, never held while
	// taking another.
	usedMu sync.Mutex
	used   map[string]time.Time
}

func NewWorkspaces(opts WorkspacesOptions) *Workspaces {
	shutdown, cancel := context.WithCancel(context.Background())
	return &Workspaces{
		opts:         opts,
		registry:     map[string]Workspace{},
		controls:     map[string]*Control{},
		used:         map[string]time.Time{},
		starting:     map[string]*sync.Mutex{},
		shutdown:     shutdown,
		cancel:       cancel,
		opening:      map[string]Workspace{},
		openingsWait: openingsTimeout,
		evicting:     map[*Control]Workspace{},
	}
}

// Vault is the install-wide secret store, or nil when the gateway was built without one.
func (w *Workspaces) Vault() *vault.Store { return w.opts.Vault }

// Dir is the folder workspaces are created in.
func (w *Workspaces) Dir() string {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.dir
}

// Open loads the registry, seeding the install's own workspace on first run, and starts it so
// the interface has somewhere to land.
func (w *Workspaces) Open(ctx context.Context) error {
	// From the run's context, because a stop can arrive while this is still opening the first
	// workspace, and nothing calls Close until that returns.
	w.shutdown, w.cancel = context.WithCancel(ctx)
	if err := w.loadRegistry(); err != nil {
		return err
	}
	if err := os.MkdirAll(w.Dir(), 0o755); err != nil {
		return err
	}
	if err := w.migrate(); err != nil {
		return err
	}
	if err := w.migrateSecretPlaceholders(ctx); err != nil {
		// Logged, not fatal: a sandbox left behind is brought up to date when its workspace
		// opens, and a gateway that cannot start helps nobody fix it.
		workerpool.Log("secret placeholders: %v", err)
	}
	if _, err := w.Ensure(ctx, PersonalWorkspaceName); err != nil {
		// Logged, not fatal: the install's own workspace is where a client lands, but a client can
		// still be told what is wrong with it. Exiting here would leave nothing to talk to.
		workerpool.Log("%s workspace: %v", PersonalWorkspaceName, err)
	}
	w.resuming.Go(func() { w.resumeContinuations(ctx) })
	go w.evictIdle(ctx)
	go w.reconcileVaultEdits(w.shutdown, vaultSweep)
	return nil
}

// resumeContinuations starts every workspace that owes an answered request its turn. A workspace
// is otherwise only started when somebody opens it, and the answer would wait for that.
func (w *Workspaces) resumeContinuations(ctx context.Context) {
	for _, workspace := range w.List() {
		if ctx.Err() != nil {
			return
		}
		if !owesContinuation(layout.Pending(layout.State(w.opts.DataDir, workspace.Name))) {
			continue
		}
		if _, err := w.Ensure(ctx, workspace.Name); err != nil {
			workerpool.Log("%s workspace: %v", workspace.Name, err)
		}
	}
}

// openingsTimeout is how long Close waits for cancelled openings, and for idle workspaces already
// being closed, to end. A cancelled opening is done in seconds, and `acornd stop` kills the gateway
// after 30: the rest is for stopping what is open.
const openingsTimeout = 10 * time.Second

// Close stops every workspace, including the ones still opening or being evicted.
func (w *Workspaces) Close() {
	// A workspace that started opening now would register its control after the sweep below.
	w.mu.Lock()
	w.closed = true
	w.mu.Unlock()
	w.cancel()
	w.waitForOpenings()
	w.mu.Lock()
	controls := make([]*Control, 0, len(w.controls))
	for _, control := range w.controls {
		controls = append(controls, control)
	}
	w.controls = map[string]*Control{}
	stuck := slices.AppendSeq(slices.Collect(maps.Values(w.opening)), maps.Values(w.evicting))
	w.mu.Unlock()
	// An opening or eviction that outlasted the wait still owns its control, so only its sandbox is
	// stopped.
	for _, workspace := range stuck {
		w.stopSandbox(workspace)
	}
	for _, control := range controls {
		control.Close()
	}
}

// waitForOpenings waits for the openings and evictions in progress, for no longer than openingsWait.
func (w *Workspaces) waitForOpenings() {
	done := make(chan struct{})
	go func() {
		w.openings.Wait()
		w.resuming.Wait()
		w.evictions.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(w.openingsWait):
		workerpool.Log("a workspace was still opening or being evicted after %s: stopping its sandbox", w.openingsWait)
	}
}

func (w *Workspaces) stopSandbox(workspace Workspace) {
	manager := w.sandboxManagerFor(workspace)
	if manager == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), sandbox.Timeout)
	defer cancel()
	if err := manager.Stop(ctx, workspace.Path); err != nil && !errors.Is(err, sandbox.ErrUnavailable) {
		workerpool.Log("stopping the sandbox for %s: %v", workspace.Name, err)
	}
}

// beginOpening records an opening so that Close can cancel it and wait for it. The returned
// function ends the record.
func (w *Workspaces) beginOpening(workspace Workspace) (func(), error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.shutdown.Err() != nil {
		return nil, errClosed
	}
	w.opening[workspace.Name] = workspace
	w.openings.Add(1)
	return func() {
		w.mu.Lock()
		delete(w.opening, workspace.Name)
		w.mu.Unlock()
		w.openings.Done()
	}, nil
}

const (
	// A warm worker costs a process. Keeping every workspace the reader has visited alive
	// forever would turn a few visits into a few hundred megabytes, so an idle one that
	// nobody is watching is stopped and started again from its own storage.
	idleEviction  = 15 * time.Minute
	evictionSweep = time.Minute
)

// List returns the registry, general first and then by name. It includes whether each
// workspace's worker is running, because that is the difference between switching to a
// workspace and waiting for one to start.
func (w *Workspaces) List() []Workspace {
	w.mu.RLock()
	defer w.mu.RUnlock()
	list := make([]Workspace, 0, len(w.registry))
	for _, workspace := range w.registry {
		if control, started := w.controls[workspace.Name]; started {
			workspace.Running = control.WorkerUp()
		}
		list = append(list, workspace)
	}
	sort.Slice(list, func(i, j int) bool {
		// Somebody's own room leads the rail, then the rest by name: the derived rule below replaced the stored
		// flag this used to sort on.
		if list[i].Personal() != list[j].Personal() {
			return list[i].Personal()
		}
		return list[i].Name < list[j].Name
	})
	return list
}

// ListFor answers the workspaces a caller may see: only the rooms the caller is a member of, for
// everybody including the install's admin. Owning the install is not membership, and a list naming a
// room the caller would get a 404 from lies (ADR 0032 §4, ADR 0034 §1).
func (w *Workspaces) ListFor(caller Caller) []Workspace {
	visible := make([]Workspace, 0)
	for _, workspace := range w.List() {
		if workspace.Allows(caller) {
			visible = append(visible, workspace)
		}
	}
	return visible
}

// personal answers the name of the caller's own workspace, making it if they have none.
//
// It is made on the first request rather than at sign-in because that request is the sign-in: nobody gets a
// workspace they never showed up for, and nothing has to remember that the making was owed.
func (w *Workspaces) personal(caller Caller) (string, error) {
	if caller.Admin || strings.TrimSpace(caller.Email) == "" {
		return PersonalWorkspaceName, nil
	}
	// The room this person owns. A personal room is one person's by construction (rooms.go), so the owner is
	// the whole question: a room with nobody in it — an install with no admin claimed — matches nobody.
	for _, workspace := range w.List() {
		if workspace.Personal() && workspace.Owner() == strings.ToLower(caller.Email) {
			return workspace.Name, nil
		}
	}
	created, err := w.CreatePersonal(caller.Email)
	if err != nil {
		return "", err
	}
	return created.Name, nil
}

// CreatePersonal makes somebody's own workspace: named after their address, one member, in the workspaces
// folder like any other.
//
// The name is theirs and the console never shows it — the label is "Personal" — but a name has to be unique
// in one registry, so a second Ana becomes ana-2 rather than somebody's workspace going missing.
func (w *Workspaces) CreatePersonal(email string) (Workspace, error) {
	address := strings.ToLower(strings.TrimSpace(email))
	if address == "" {
		return Workspace{}, errors.New("a personal workspace needs somebody's address")
	}
	name, err := w.freeName(handle(address))
	if err != nil {
		return Workspace{}, err
	}
	path := filepath.Join(w.Dir(), name)
	if err := os.MkdirAll(path, 0o755); err != nil {
		return Workspace{}, err
	}
	workspace := Workspace{
		Name:    name,
		Path:    path,
		Title:   "Personal",
		Kind:    KindPersonal,
		Members: []Member{{Email: address, Role: RoleOwner}},
	}
	if err := w.Add(workspace); err != nil {
		return Workspace{}, err
	}
	return workspace, nil
}

// freeName is the first name that is not taken by a record, a state folder, or a workspace folder:
// ana, then ana-2, then ana-3. A cap rather than a loop that might not end, because a registry with a
// thousand Anas is a problem to look at rather than to keep trying.
func (w *Workspaces) freeName(base string) (string, error) {
	// A range rather than a counter, and that is not a style choice: mutation testing turns `++` into
	// `--`, the counter then falls away from the cap instead of towards it, and the loop ends only when
	// an assertion fails — which one never does, so every `make mutations` on this package waits out the
	// per-mutant timeout to learn nothing. Counting by assignment (`attempt += 1`) removes the `++`, and
	// it is one setting away from the same hang: gremlins maps `+=` to its assignment-inverter
	// (engine/mappings.go), which is off by default today. A range has no increment to invert and no
	// condition of its own, so the mutants left change which name is tried and never whether it ends.
	for attempt := range 100 {
		name := base
		if attempt > 0 {
			name = fmt.Sprintf("%s-%d", base, attempt+1)
		}
		if _, taken := w.Get(name); taken {
			continue
		}
		if _, err := os.Stat(layout.State(w.opts.DataDir, name)); err == nil {
			continue
		}
		if _, err := os.Stat(filepath.Join(w.Dir(), name)); err == nil {
			continue
		}
		return name, nil
	}
	return "", fmt.Errorf("no free workspace name for %q after 100 tries", base)
}

// handle is the readable part of an address, reduced to what a folder name and a workspace name allow. It is
// derived rather than asked for: the admin names people, and a form field for "what should my folder be
// called" is a question nobody wants to answer twice.
func handle(email string) string {
	local, _, _ := strings.Cut(email, "@")
	var cleaned strings.Builder
	for _, r := range strings.ToLower(local) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '.', r == '-', r == '_', r == '+':
			cleaned.WriteRune(r)
		default:
			cleaned.WriteRune('-')
		}
	}
	name := strings.Trim(cleaned.String(), "-.")
	if name == "" {
		return "personal"
	}
	return name
}

// Get returns one workspace by name.
func (w *Workspaces) Get(name string) (Workspace, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	workspace, ok := w.registry[name]
	return workspace, ok
}

// Create makes a room inside the workspaces folder. This is the only way the API
// creates one, which is what keeps the interface inside a single directory: a folder
// anywhere else on the machine is an operator's decision, not a form field.
//
// A room is born with its creator as its owner (ADR 0034 §3). It used to be born with nobody in it — no
// member who could open it, the admin included, because being in the room is what allows a caller — and
// that is the bug this signature ends: a room nobody owns is not constructible any more.
//
// An empty creator is an install with no admin claimed yet, which is the machine talking to itself. The
// room is then written with nobody in it, and the next load adopts it once an admin exists (ADR 0034 §8).
//
// A folder of that name already there is adopted rather than refused, so a workspace the
// reader prepared themselves works.
func (w *Workspaces) Create(name, creator string) (Workspace, error) {
	if strings.TrimSpace(name) == "" {
		return Workspace{}, errors.New("a workspace needs a name")
	}
	if strings.ContainsAny(name, "/\\ ") {
		return Workspace{}, fmt.Errorf("a workspace name cannot contain a slash or a space: %q", name)
	}
	title := name
	caller := Caller{Email: strings.ToLower(strings.TrimSpace(creator))}
	// An install with nobody claimed yet is the machine talking to itself, not a person hiding a room from
	// another person, so its existing rooms are all visible to it.
	caller.Admin = caller.Email == ""
	if w.unavailable(name, caller) {
		// Refusing would make creating a room an oracle for hidden names and leftover state (ADR 0032 §4);
		// give the caller their own room under an internal name, keeping the title they typed and never
		// touching the hidden room or its state.
		internal, err := w.freeName(name)
		if err != nil {
			return Workspace{}, err
		}
		name = internal
	} else if err := w.stateRefusal(name); err != nil {
		// Before the folder: a name whose state is still there would open somebody else's history, and a room that
		// looks empty and answers with a forgotten conversation is the worst of both.
		return Workspace{}, err
	}
	path := filepath.Join(w.Dir(), name)
	if err := os.MkdirAll(path, 0o755); err != nil {
		return Workspace{}, err
	}
	workspace := Workspace{Name: name, Path: path, Title: title, Kind: KindRoom}
	if address := strings.ToLower(strings.TrimSpace(creator)); address != "" {
		workspace.Members = []Member{{Email: address, Role: RoleOwner}}
	}
	if err := w.Add(workspace); err != nil {
		return Workspace{}, err
	}
	return workspace, nil
}

// unavailable reports whether a name belongs to a room this caller cannot see, or to leftover
// state of a forgotten room with no record behind it. Both take the internal-name path instead of
// a refusal, so creating a room cannot be used to probe either (ADR 0032 §4).
func (w *Workspaces) unavailable(name string, caller Caller) bool {
	if existing, taken := w.Get(name); taken {
		return !existing.Allows(caller)
	}
	_, err := os.Stat(layout.State(w.opts.DataDir, name))
	return err == nil
}

// Add registers a workspace at a folder of the caller's choosing. The API does not use it;
// the CLI and anyone editing the registry do.
// ClaimOwner hands the rooms that predate an owner to the person who just claimed the install.
//
// A fresh install boots with nobody in the book, so its own workspace is made with no members. The claim is the
// moment that changes, and a running console has to learn it without a restart: the room whose list is empty
// becomes the new admin's, which is the same answer boot gives an install that already had an owner (ADR 0036
// §3). Rooms that already hold somebody are left alone, so a second claim — refused by the book anyway — could
// not take somebody else's room.
func (w *Workspaces) ClaimOwner(email string) error {
	address := strings.ToLower(strings.TrimSpace(email))
	if address == "" {
		return errors.New("a claim needs an address")
	}
	w.owner.Store(&address)
	// The migration boot runs for an install that already had an owner, run now for the one that just got one:
	// empty rooms are filled with the admin, and every record keeps the roles it already had.
	changed, _, _ := w.migrateRooms()
	if len(changed) == 0 {
		return nil
	}
	// A workspace that is already running holds its own copy of the record, and the permissions it answers with
	// come from that copy: the registry alone would let the claim through and refuse the new owner's next press.
	w.mu.RLock()
	records := make(map[string]Workspace, len(w.registry))
	maps.Copy(records, w.registry)
	w.mu.RUnlock()
	for name, workspace := range records {
		if live := w.controlFor(name); live != nil {
			live.SetWorkspace(workspace)
		}
	}
	return w.persist(changed...)
}

func (w *Workspaces) Add(workspace Workspace) error {
	if err := validateWorkspace(workspace); err != nil {
		return err
	}
	// Exactly one owner, and never a guest in a personal room. It is checked here because this is where a record
	// is born; an update keeps the members it read, so it cannot change how many owners a room has (adopt), and a
	// file is checked when it is read (loadRegistry).
	if err := workspace.memberProblem(); err != nil {
		return fmt.Errorf("workspace %q: %w", workspace.Name, err)
	}
	if err := w.stateRefusal(workspace.Name); err != nil {
		return err
	}
	w.mu.Lock()
	if _, exists := w.registry[workspace.Name]; exists {
		w.mu.Unlock()
		return fmt.Errorf("workspace %q already exists", workspace.Name)
	}
	w.registry[workspace.Name] = workspace
	w.mu.Unlock()
	return w.persist(workspace.Name)
}

// stateRefusal refuses a name whose state folder is still there with no record behind it. A room made over it
// would open the conversations and the settings of one that was forgotten, so a new name is the cheap answer and
// the state has to go first.
//
// The record is what knows the folder, so purge is what deletes state, and a state with no record has none:
// the sentence says so and names the folder, because deleting it by hand is the one escape hatch left.
func (w *Workspaces) stateRefusal(name string) error {
	state := layout.State(w.opts.DataDir, name)
	if _, err := os.Stat(state); err != nil {
		return nil
	}
	return fmt.Errorf("workspace %q cannot be made: %s holds the state of one that is not registered, and a room of that name would open its history (delete it with `acornd workspace purge %s`, or remove %s by hand)", name, state, name, state)
}

// Update replaces a workspace record. The name may not change: it is the identity every
// route uses, and renaming would orphan conversations that nothing else references.
func (w *Workspaces) Update(workspace Workspace) error {
	if err := validateWorkspace(workspace); err != nil {
		return err
	}
	existing, control, rebuilt, err := w.adopt(workspace)
	if err != nil {
		return err
	}
	if control != nil && rebuilt {
		// Stopping is not enough for what the engine baked into the sandbox at creation: it is
		// started again, not built again, so the workspace would go on reaching nothing while the
		// record said otherwise. The sandbox is discarded so the next start is built from the
		// record — the network grant and the device grant are decisions about the guest, and a
		// guest keeps the one it booted with.
		control.discardSandbox(existing.Path)
	}
	return w.persist(workspace.Name)
}

// adopt writes the record and returns what the caller has to do about it: the previous record, the
// control that was running it, and whether a grant changed — which is the one edit that needs the
// sandbox rebuilt rather than the worker restarted.
func (w *Workspaces) adopt(workspace Workspace) (Workspace, *Control, bool, error) {
	w.mu.Lock()
	existing, exists := w.registry[workspace.Name]
	if !exists {
		w.mu.Unlock()
		return Workspace{}, nil, false, fmt.Errorf("no workspace %q", workspace.Name)
	}
	// A record keeps what it is and who it belongs to: a room's owner and its kind are not this call's to
	// change, and an update that could rewrite either would be a way to take somebody's room without saying
	// so, or to make a room un-forgettable.
	workspace.Members = existing.Members
	workspace.Kind = existing.Kind
	workspace.Name = existing.Name
	w.registry[workspace.Name] = workspace
	control := w.controls[workspace.Name]
	// The folder is passed to the worker when it starts, so a change only takes effect in a new
	// process. Restarting here is what makes a move mean something immediately instead of at the
	// next idle eviction. A grant is built into the sandbox at creation, so it needs a new one —
	// and withdrawing it is a downgrade that waits for nothing.
	rebuilt, restart := false, false
	if control != nil {
		rebuilt, restart = updateNeedsRestart(existing, workspace)
	}
	if restart {
		delete(w.controls, workspace.Name)
	}
	w.mu.Unlock()
	if restart {
		control.Close()
		workerpool.Log("workspace %s stopped: its record changed", workspace.Name)
	} else if control != nil {
		control.SetWorkspace(workspace)
	}
	return existing, control, rebuilt, nil
}

// updateNeedsRestart says what an edit to a running workspace requires: a new sandbox because
// a grant is baked into its creation, or a worker restart so the next sandbox start reads the
// new folder, limits, or grant.
func updateNeedsRestart(existing, workspace Workspace) (rebuilt, restart bool) {
	rebuilt = existing.Private != workspace.Private || disabled(existing.DisableDevices) != disabled(workspace.DisableDevices)
	limits := existing.CPUs != workspace.CPUs || strings.TrimSpace(existing.Memory) != strings.TrimSpace(workspace.Memory)
	return rebuilt, existing.Path != workspace.Path || rebuilt || limits
}

// disabled is a workspace's opt-out as a boolean: absent and false mean the same thing.
func disabled(value *bool) bool { return value != nil && *value }

// discardSandbox deletes the workspace's sandbox so the next start builds it from the record. It
// exists for the edits an engine bakes in at creation — the network policy above all — where
// stopping is not enough because a stopped sandbox is started again, not built again.
func (c *Control) discardSandbox(workspacePath string) {
	manager := c.sandboxManager()
	if manager == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), sandbox.Timeout)
	defer cancel()
	if err := manager.Remove(ctx, workspacePath); err != nil && !errors.Is(err, sandbox.ErrUnavailable) {
		workerpool.Log("discarding the sandbox for %s: %v", c.opts.Workspace.Name, err)
	}
}

// Remove forgets a room: it is gone from every rail and refused for every caller, and its folder and its
// history stay exactly where they are, the same way deleting a conversation is a tombstone rather than a
// delete. Forget and delete are two acts, and this is the first one (ADR 0034 §6): the second is
// `acornd workspace purge`, which needs the record this one takes away.
//
// A personal room refuses it. Somebody's own room is never shared and never removed, and the admin who wants
// one gone can revoke the person, which is a decision with a name.
func (w *Workspaces) Remove(ctx context.Context, name string) error {
	w.mu.Lock()
	workspace, exists := w.registry[name]
	if !exists {
		w.mu.Unlock()
		return fmt.Errorf("no workspace %q", name)
	}
	if workspace.Personal() {
		w.mu.Unlock()
		return fmt.Errorf("workspace %q is somebody's own room and cannot be forgotten: a personal room is never shared and never removed", name)
	}
	control := w.controls[name]
	delete(w.registry, name)
	delete(w.controls, name)
	delete(w.progress, name)
	w.mu.Unlock()
	w.forgetUsed(name)
	if control != nil {
		control.Close()
	}
	w.forgetVaultEntries(workspace)
	// The sandbox is deleted with the workspace: it is the one thing that holds what the
	// agent accumulated inside it, and leaving it behind would leak a disk per forgotten
	// workspace. A failure is reported and does not stop the removal the user asked for.
	// Resolved for this workspace's own engine: the default engine's manager knows nothing about
	// a sandbox another engine made, and asking it to delete one is a no-op that leaks the disk.
	if manager := w.sandboxManagerFor(workspace); manager != nil {
		if err := manager.Remove(ctx, workspace.Path); err != nil && !errors.Is(err, sandbox.ErrUnavailable) {
			workerpool.Log("removing the sandbox for %s: %v", name, err)
		}
	}
	return w.persist(name)
}

var errClosed = errors.New("the workspace layer is closed")

// Ensure returns the Control for a workspace, starting its worker if this is the first
// use. The install's own workspace cannot be missing; any other name must be registered.
func (w *Workspaces) Ensure(ctx context.Context, name string) (*Control, error) {
	if name == "" {
		name = PersonalWorkspaceName
	}
	workspace, control, starter, known, closed := w.lookup(name)
	if closed {
		return nil, errClosed
	}
	if !known {
		return nil, fmt.Errorf("no workspace %q", name)
	}
	if control != nil {
		w.markUsed(name)
		return control, nil
	}

	starter.Lock()
	defer starter.Unlock()
	// One starter per workspace, so two concurrent requests cannot spawn two workers over one
	// storage: the second would find it locked, or worse, write to it. The check is repeated
	// under that lock because the other request may have finished while this one waited.
	if control := w.controlFor(name); control != nil {
		w.markUsed(name)
		return control, nil
	}
	return w.open(ctx, name, workspace)
}

// lookup reads the registry once, and hands back the starter this workspace's open will use.
func (w *Workspaces) lookup(name string) (Workspace, *Control, *sync.Mutex, bool, bool) {
	w.mu.RLock()
	workspace, known := w.registry[name]
	control := w.controls[name]
	closed := w.closed
	starter := w.starting[name]
	w.mu.RUnlock()
	if starter != nil {
		return workspace, control, starter, known, closed
	}
	w.mu.Lock()
	if starter = w.starting[name]; starter == nil {
		starter = &sync.Mutex{}
		w.starting[name] = starter
	}
	w.mu.Unlock()
	return workspace, control, starter, known, closed
}

func (w *Workspaces) controlFor(name string) *Control {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.controls[name]
}

// open builds the control, opens it, and records what it became. From here the workspace is
// opening, and a second client asks what it is doing rather than waiting for it: the stage comes
// from the code that is doing the work.
func (w *Workspaces) open(ctx context.Context, name string, workspace Workspace) (*Control, error) {
	done, err := w.beginOpening(workspace)
	if err != nil {
		return nil, err
	}
	defer done()
	// Whoever asked may give up, and so may the gateway: either one ends the opening.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(w.shutdown, cancel)()
	w.setProgress(name, Progress{Status: StatusOpening, Stage: "starting", Since: time.Now()})
	state := layout.State(w.opts.DataDir, name)
	control := New(Options{
		OnStage:        w.stage(name),
		Progress:       w.Progress,
		Workspace:      workspace,
		Credentials:    filepath.Join(w.opts.DataDir, "credentials.json"),
		Registry:       w.List,
		WorkspacesDir:  w.Dir(),
		DataDir:        w.opts.DataDir,
		UserHome:       w.opts.UserHome,
		StoragePath:    layout.Session(state),
		SettingsPath:   layout.Settings(state),
		DraftsPath:     layout.Drafts(state),
		PendingPath:    layout.Pending(state),
		Sandbox:        w.opts.Sandbox,
		Sandboxes:      w.opts.Sandboxes,
		SandboxProblem: w.opts.SandboxProblem,
		Engines:        w.Engines,
		Vault:          w.opts.Vault,
		WorkerCommand:  w.opts.WorkerCommand,
		WorkerDir:      w.opts.WorkerDir,
		Update:         w.opts.Update,
		Model:          w.opts.Model,
	})
	if err := os.MkdirAll(state, 0o700); err != nil {
		return nil, err
	}
	control.Open(ctx)
	if w.shutdown.Err() != nil {
		// Whatever it got as far as starting is stopped here, before anything can adopt it.
		control.Close()
		return nil, errClosed
	}
	// A start is also an install: the microVM engine fetches itself the first time a workspace
	// asks for it, so the chooser's kept answer is stale from here on.
	w.refreshEngines()
	w.mu.Lock()
	w.controls[name] = control
	w.mu.Unlock()
	// A harness that did not come up is a workspace that opened with its tools disabled: it is
	// reported as failed, with the worker's own sentence, rather than as ready.
	if control.WorkerUp() {
		w.setProgress(name, Progress{Status: StatusReady, Since: time.Now()})
	} else {
		w.setProgress(name, Progress{Status: StatusFailed, Error: control.WorkerError(), Since: time.Now()})
	}
	w.markUsed(name)
	workerpool.Log("workspace %s started (%s)", name, workspace.Path)
	return control, nil
}

// SetInstallModel changes the model every workspace falls back to, below its own default
// and above the last resort.
func (w *Workspaces) SetInstallModel(ctx context.Context, provider, modelID string) error {
	if (provider == "") != (modelID == "") {
		return errors.New("a model default needs both a provider and a model id")
	}
	if provider != "" && w.noneOffer(provider, modelID) {
		return unavailableModel(provider, modelID)
	}
	return w.changeInstall(ctx, func(defaults *Defaults) error {
		defaults.Model = protocol.ModelBinding{Provider: provider, ModelID: modelID}
		return nil
	})
}

// SetInstallThinking changes the level every workspace falls back to.
func (w *Workspaces) SetInstallThinking(ctx context.Context, level string) error {
	if err := validateThinkingLevel(level); err != nil {
		return err
	}
	return w.changeInstall(ctx, func(defaults *Defaults) error {
		defaults.Thinking = level
		return nil
	})
}

// SetInstallAgent changes the definition every workspace falls back to. A definition a
// workspace keeps to itself is legitimately unknown to the others: resolution skips it where
// it is not there.
func (w *Workspaces) SetInstallAgent(ctx context.Context, name string) error {
	if name != "" && w.noDefinition(name) {
		return fmt.Errorf("no agent definition named %q", name)
	}
	return w.changeInstall(ctx, func(defaults *Defaults) error {
		defaults.Agent = name
		return nil
	})
}

// changeInstall writes the file once and tells every running workspace, so a change applies
// without a restart.
func (w *Workspaces) changeInstall(ctx context.Context, change func(*Defaults) error) error {
	defaults, err := ChangeDefaults(layout.Settings(w.opts.DataDir), change)
	if err != nil {
		return err
	}
	for _, control := range w.running() {
		if err := control.SetInstallDefaults(ctx, defaults); err != nil {
			workerpool.Log("apply install defaults to %s: %v", control.opts.Workspace.Name, err)
		}
	}
	return nil
}

// ApplySecrets reconciles the running workspaces a change affects. A global change reaches
// every started workspace; a workspace change reaches the one whose folder it names. A
// stopped workspace needs nothing: its next start reads the vault. Failures are logged and
// left in the workspace's sandbox state, because the store already has the value and the
// caller asked to save it, not to prove every sandbox accepted it.
func (w *Workspaces) ApplySecrets(ctx context.Context, scope vault.Scope, workspacePath string, deferRestart bool) {
	for _, control := range w.running() {
		if scope == vault.Workspace && control.opts.Workspace.Path != workspacePath {
			continue
		}
		if err := control.ApplySecrets(ctx, deferRestart); err != nil {
			workerpool.Log("secrets for %s: %v", control.opts.Workspace.Name, err)
		}
	}
}

// running is a snapshot of the started workspaces, copied out so nothing is called while the
// registry lock is held.
func (w *Workspaces) running() []*Control {
	w.mu.RLock()
	defer w.mu.RUnlock()
	controls := make([]*Control, 0, len(w.controls))
	for _, control := range w.controls {
		controls = append(controls, control)
	}
	return controls
}

// StopWorkers terminates every started workspace's worker process and
// leaves warm sandboxes alone: the next open reattaches. No failure is
// possible beyond the waits inside, so there is no error to return.
func (w *Workspaces) StopWorkers() {
	for _, control := range w.running() {
		control.stopWorker()
	}
}

// AbortAll stops every running conversation in every started workspace.
// One failure does not stop the rest: an update that asked for drain-stop
// wants everything quiet, and the joined error says what stayed loud.
func (w *Workspaces) AbortAll(ctx context.Context) error {
	var errs []error
	for _, control := range w.running() {
		for _, id := range control.RunningIDs() {
			if err := control.Abort(ctx, id); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

// AnyRunning reports whether any conversation in any started workspace is running.
// Only started workspaces are asked: an unstarted worker has no runs. The update
// tier reads this before swapping binaries, so an update never lands mid-run.
func (w *Workspaces) AnyRunning() bool {
	for _, control := range w.running() {
		if control.AnyRunning() {
			return true
		}
	}
	return false
}

// RunningWorkspace names one started workspace with runs, and how many, so the
// install dialog can say what stopping runs would stop instead of saying "runs".
type RunningWorkspace struct {
	Workspace string `json:"workspace"`
	Runs      int    `json:"runs"`
}

// RunningSummary answers what a drain-stop would stop: every started workspace
// with running conversations, and the count in each, by name. The registry lock
// is released before the controls are asked, so the lock order stays registry
// before control.
func (w *Workspaces) RunningSummary() []RunningWorkspace {
	w.mu.RLock()
	named := make(map[string]*Control, len(w.controls))
	maps.Copy(named, w.controls)
	w.mu.RUnlock()
	summary := make([]RunningWorkspace, 0, len(named))
	for name, control := range named {
		if runs := len(control.RunningIDs()); runs > 0 {
			summary = append(summary, RunningWorkspace{Workspace: name, Runs: runs})
		}
	}
	sort.Slice(summary, func(i, j int) bool { return summary[i].Workspace < summary[j].Workspace })
	return summary
}

// RunningRun is one running conversation in a started workspace, as the Runs window reads it.
// Every field is stored on the conversation; nothing here invents a command, start time, or
// duration the gateway does not know.
type RunningRun struct {
	Workspace      string  `json:"workspace"`
	ConversationID string  `json:"conversationId"`
	Title          string  `json:"title"`
	Running        bool    `json:"running"`
	UpdatedAt      int64   `json:"updatedAt"`
	Tokens         float64 `json:"tokens"`
	Cost           float64 `json:"cost"`
	Model          string  `json:"model"`
	Thinking       string  `json:"thinking"`
	Parent         string  `json:"parent"`
}

// RunningRuns lists running conversations across the started workspaces a caller may access.
// It only reads controls that are already started, never starts one, and copies the started
// controls under the registry lock before asking any control for its conversations, keeping
// the lock order registry-before-control. The order is newest activity first, then workspace
// and conversation id, so the answer is deterministic. Hidden and subagent conversations are
// included: a subagent with a run is still a run.
func (w *Workspaces) RunningRuns(caller Caller) []RunningRun {
	type started struct {
		name      string
		workspace Workspace
		control   *Control
	}
	w.mu.RLock()
	controls := make([]started, 0, len(w.controls))
	for name, control := range w.controls {
		workspace, known := w.registry[name]
		if !known {
			continue
		}
		controls = append(controls, started{name: name, workspace: workspace, control: control})
	}
	w.mu.RUnlock()
	runs := make([]RunningRun, 0)
	for _, item := range controls {
		// A caller sees only the started rooms they belong to, the install's admin included: owning
		// the install is not membership, and a run is a transcript's activity, not a name.
		if !item.workspace.Allows(caller) {
			continue
		}
		for _, conversation := range item.control.runningConversations() {
			runs = append(runs, RunningRun{
				Workspace:      item.name,
				ConversationID: conversation.ID,
				Title:          conversation.Title,
				Running:        true,
				UpdatedAt:      conversation.UpdatedAt,
				Tokens:         conversation.Tokens,
				Cost:           conversation.Cost,
				Model:          conversation.Model,
				Thinking:       conversation.Thinking,
				Parent:         conversation.Parent,
			})
		}
	}
	sort.Slice(runs, func(i, j int) bool {
		if runs[i].UpdatedAt != runs[j].UpdatedAt {
			return runs[i].UpdatedAt > runs[j].UpdatedAt
		}
		if runs[i].Workspace != runs[j].Workspace {
			return runs[i].Workspace < runs[j].Workspace
		}
		return runs[i].ConversationID < runs[j].ConversationID
	})
	return runs
}

// noneOffer reports whether no started workspace offers this model. With none started there
// is nothing to check against, and refusing would make the first thing anyone does fail.
func (w *Workspaces) noneOffer(provider, modelID string) bool {
	controls := w.running()
	if len(controls) == 0 {
		return false
	}
	for _, control := range controls {
		if control.isAvailable(control.Describe(), protocol.ModelBinding{Provider: provider, ModelID: modelID}) {
			return false
		}
	}
	return true
}

func (w *Workspaces) noDefinition(name string) bool {
	controls := w.running()
	if len(controls) == 0 {
		return false
	}
	for _, control := range controls {
		control.mu.RLock()
		found := definitionExists(control.catalog.Agents, name)
		control.mu.RUnlock()
		if found {
			return false
		}
	}
	return true
}

// Route finds the workspace a request is about and the control that serves it.
func (w *Workspaces) Route(ctx context.Context, caller Caller, workspaceName string) (Workspace, *Control, error) {
	name := workspaceName
	if name == "" {
		// "The workspace" meant one workspace when there was one admin. Now it means the caller's own, and
		// for a person that is their personal workspace, made the first time they ask (ADR 0032 §3, §9).
		own, err := w.personal(caller)
		if err != nil {
			return Workspace{}, nil, err
		}
		name = own
	}
	workspace, ok := w.Get(name)
	// One refusal for both, deliberately: a caller who is not a member learns nothing about whether the
	// workspace exists.
	if !ok || !workspace.Allows(caller) {
		return Workspace{}, nil, fmt.Errorf("%w %q", ErrNoWorkspace, name)
	}
	control, err := w.Ensure(ctx, name)
	if err != nil {
		return Workspace{}, nil, err
	}
	return workspace, control, nil
}

// The states a workspace can be in between "asked for" and "usable". They are strings because
// they cross the API, and the interface shows them as they are.
const (
	StatusStopped = "stopped"
	StatusOpening = "opening"
	StatusReady   = "ready"
	StatusFailed  = "failed"
)

// Progress is what a workspace's start is doing. The stage is a sentence from the code that is
// doing the work, so the interface can say "copying the image" instead of showing nothing.
type Progress struct {
	Status string    `json:"status"`
	Stage  string    `json:"stage,omitempty"`
	Since  time.Time `json:"since,omitzero"`
	Error  string    `json:"error,omitempty"`
}

// Progress reports where a workspace is: stopped, opening (with the step it is on), ready, or
// failed. It never starts anything, so the interface can ask this while a start is in flight.
func (w *Workspaces) Progress(name string) Progress {
	if name == "" {
		name = PersonalWorkspaceName
	}
	w.mu.RLock()
	control := w.controls[name]
	progress, known := w.progress[name]
	w.mu.RUnlock()
	// A live control answers for itself: a harness that came up and then died is failed, not
	// ready, and the stored entry would still say ready.
	if control != nil {
		if control.WorkerUp() {
			return Progress{Status: StatusReady}
		}
		return Progress{Status: StatusFailed, Error: control.WorkerError()}
	}
	if !known {
		return Progress{Status: StatusStopped}
	}
	return progress
}

// setProgress records a step. Called while a workspace opens, so it is short and happens under
// the lock the registry already uses.
func (w *Workspaces) setProgress(name string, progress Progress) {
	if progress.Since.IsZero() {
		progress.Since = time.Now()
	}
	w.mu.Lock()
	// Deferred so that a panic here unwinds: open() takes the same lock on its way out, and would
	// hang instead of crashing.
	defer w.mu.Unlock()
	if w.progress == nil {
		w.progress = map[string]Progress{}
	}
	w.progress[name] = progress
}

// stage is what a workspace's start tells the interface as it goes.
func (w *Workspaces) stage(name string) func(string) {
	return func(step string) {
		if strings.TrimSpace(step) == "" {
			return
		}
		w.setProgress(name, Progress{Status: StatusOpening, Stage: step, Since: time.Now()})
	}
}

// markUsed records that a workspace was asked for, which is what keeps an actively used
// one from being evicted.
func (w *Workspaces) markUsed(name string) {
	w.usedMu.Lock()
	w.used[name] = time.Now()
	w.usedMu.Unlock()
}

func (w *Workspaces) forgetUsed(name string) {
	w.usedMu.Lock()
	delete(w.used, name)
	w.usedMu.Unlock()
}

// idleFor reports how long a workspace has gone unused. An unknown one is idle: it has no
// worker to keep.
func (w *Workspaces) idleFor(name string) time.Duration {
	w.usedMu.Lock()
	defer w.usedMu.Unlock()
	at, known := w.used[name]
	if !known {
		return idleEviction
	}
	return time.Since(at)
}

// evictIdle stops workers nobody is watching. The install's own workspace is kept: it is where a
// fresh client lands, and starting it is the first thing every visit does.
func (w *Workspaces) evictIdle(ctx context.Context) {
	ticker := time.NewTicker(evictionSweep)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.evict()
		}
	}
}

// evict is one sweep: it closes the idle workspaces, one after another.
func (w *Workspaces) evict() {
	stopping := w.evictCandidates()
	for _, control := range stopping {
		control.Close()
		w.mu.Lock()
		delete(w.evicting, control)
		w.mu.Unlock()
		w.evictions.Done()
	}
	if len(stopping) > 0 {
		workerpool.Log("stopped %d idle workspace(s)", len(stopping))
	}
}

// evictCandidates decides which idle workspaces to stop, and removes them from the
// controls map so nothing can start a second worker over the same storage while they are
// being closed. Closing happens outside: it waits for a process, and the registry lock is
// not a place to wait for anything.
//
// This is the one caller that reads a control while holding the registry lock, which is why
// the order is registry-then-control everywhere.
func (w *Workspaces) evictCandidates() []*Control {
	w.mu.Lock()
	defer w.mu.Unlock()
	// Close takes what is still here, and must not gain an eviction while it waits.
	if w.closed {
		return nil
	}
	var stopping []*Control
	for name, control := range w.controls {
		if name == PersonalWorkspaceName {
			continue
		}
		// A workspace that runs something keeps running: its sandbox's processes die with it,
		// and a cron job that is not there at its next run is worse than a few megabytes held.
		if workspace, ok := w.registry[name]; ok && workspace.KeepAlive {
			continue
		}
		if w.idleFor(name) < idleEviction {
			continue
		}
		if control.Watching() || control.Busy() {
			continue
		}
		// Stopped is a state the interface shows, so it is recorded with the others. This runs
		// under the registry lock, which is why it does not go through setProgress.
		if w.progress == nil {
			w.progress = map[string]Progress{}
		}
		w.progress[name] = Progress{Status: StatusStopped, Since: time.Now()}
		stopping = append(stopping, control)
		delete(w.controls, name)
		w.evicting[control] = w.registry[name]
		w.evictions.Add(1)
	}
	return stopping
}

func validateWorkspace(workspace Workspace) error {
	if strings.TrimSpace(workspace.Name) == "" {
		return errors.New("a workspace needs a name")
	}
	if strings.ContainsAny(workspace.Name, "/\\ ") {
		return fmt.Errorf("a workspace name cannot contain a slash or a space: %q", workspace.Name)
	}
	if strings.TrimSpace(workspace.Path) == "" {
		return fmt.Errorf("workspace %q needs a folder", workspace.Name)
	}
	if !sandbox.ValidEngine(workspace.Engine) {
		return fmt.Errorf("workspace %q names an unknown sandbox engine %q (choose one of %s)", workspace.Name, workspace.Engine, strings.Join(sandbox.ChoosableEngines(), ", "))
	}
	if err := sandbox.ValidateLimits(workspace.CPUs, workspace.Memory); err != nil {
		return fmt.Errorf("workspace %q: %w", workspace.Name, err)
	}
	return nil
}

// OrphanFolders names every folder under the workspaces folder that no record points at: what forgetting a
// workspace leaves behind, since forgetting unregisters and never deletes (ADR 0034 §6). Doctor names them,
// so a folder nobody owns is seen once rather than forgotten twice.
//
// It reads; nothing is removed here. A folder with no record is just a folder, and whether it should go is
// its owner's decision rather than a diagnosis.
func OrphanFolders(registry RegistryFile) ([]string, error) {
	dir := registry.WorkspacesDir
	if dir == "" {
		// A registry written before the folder was recorded, or none at all: the install's own default is
		// where a workspace would have been made.
		defaultDir, err := DefaultWorkspacesDir()
		if err != nil {
			return nil, err
		}
		dir = defaultDir
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	recorded := make(map[string]bool, len(registry.Workspaces))
	for _, workspace := range registry.Workspaces {
		// By path rather than by name: `workspace add` points one at a folder of its choosing, which is
		// usually outside this folder, and a name is not where a workspace lives.
		recorded[filepath.Clean(workspace.Path)] = true
	}
	orphans := make([]string, 0)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		folder := filepath.Join(dir, entry.Name())
		if recorded[folder] {
			continue
		}
		orphans = append(orphans, folder)
	}
	sort.Strings(orphans)
	return orphans, nil
}

// loadRegistry reads the file, brings every record into the shape this build writes, and writes it back
// once if anything moved.
//
// One write, at the end, for the reason a migration that writes as it goes has always been wrong: a run
// that stops halfway leaves a file that is neither the old shape nor the new one, and every later reader
// has to guess which half it is looking at (ADR 0034 §8).
func (w *Workspaces) loadRegistry() error {
	file, err := NewRegistry(w.opts.DataDir).Load()
	if err != nil {
		return err
	}
	for _, workspace := range file.Workspaces {
		w.registry[workspace.Name] = workspace
	}
	if err := w.resolveDir(file.WorkspacesDir); err != nil {
		return err
	}
	renamed, err := w.renameGeneralToPersonal()
	if err != nil {
		return err
	}
	created, err := w.ensurePersonal()
	if err != nil {
		return err
	}
	changed, guessed, ownerless := w.migrateRooms()
	// Read before it is written: a file that says something this design says is impossible is refused
	// rather than loaded as if it were possible, and the sentence names the file because the fix is an
	// edit to it (ADR 0034 §8).
	if err := w.validateRegistry(file.Path); err != nil {
		return err
	}
	sayMigration(guessed, ownerless)
	return w.writeBack(renamed || created || len(changed) > 0 || file.dropped, created)
}

// sayMigration is what the load says out loud about the records it decided for: a guess about an address list,
// and a room it could not give an owner. Both are sentences rather than silence, because a migration that
// arranged somebody's rooms without saying so is a change nobody can audit (ADR 0034 §8).
func sayMigration(guessed, ownerless []string) {
	for _, name := range guessed {
		workerpool.Log("workspaces: %q named more than one address and no roles, so this is a guess: the first is its owner and the rest are guests", name)
	}
	for _, name := range ownerless {
		workerpool.Log("workspaces: %q has no members and no admin is claimed, so it has no owner yet", name)
	}
}

// writeBack stores the registry the load brought into shape, once.
func (w *Workspaces) writeBack(moved, firstRun bool) error {
	if !moved {
		return nil
	}
	// Every record, because the load may have moved any of them; and the old name, because a rename took it out.
	w.mu.RLock()
	names := append(slices.Collect(maps.Keys(w.registry)), oldWorkspaceName)
	w.mu.RUnlock()
	if err := w.persist(names...); err != nil {
		// A file that was read and could not be written back is read again next start, with the records it has;
		// losing every workspace because the disk was full is the worse failure of the two. The first run is the
		// exception: an install that cannot record its own room has nothing to open, and says so.
		if !firstRun {
			workerpool.Log("rewriting the workspace registry: %v", err)
			return nil
		}
		return err
	}
	return nil
}

// validateRegistry refuses a registry that cannot mean what it says: a personal room with a guest in it, a
// room with two owners, or a member whose role is neither.
func (w *Workspaces) validateRegistry(path string) error {
	w.mu.RLock()
	defer w.mu.RUnlock()
	// Sorted, so a file with two broken rooms always reports the same one: the registry is a map, and a
	// map's iteration order is not a decision.
	for _, name := range slices.Sorted(maps.Keys(w.registry)) {
		if err := w.registry[name].memberProblem(); err != nil {
			return fmt.Errorf("%s: room %q: %w", path, name, err)
		}
	}
	return nil
}

// resolveDir decides where workspaces live: the flag for this run, then what the file recorded,
// then the platform default. The flag is recorded, so where workspaces live is a decision that
// sticks rather than one that has to be repeated.
func (w *Workspaces) resolveDir(recorded string) error {
	dir := w.opts.WorkspacesDir
	if dir == "" {
		dir = recorded
	}
	if dir == "" {
		defaultDir, err := DefaultWorkspacesDir()
		if err != nil {
			return err
		}
		dir = defaultDir
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	w.dir = absolute
	if w.opts.WorkspacesDir != "" && w.opts.WorkspacesDir != recorded {
		workerpool.Log("workspaces folder: %s", absolute)
	}
	return nil
}

// oldWorkspaceName is what the install's own workspace was called before ADR 0032 §9.
const oldWorkspaceName = "general"

// renameGeneralToPersonal moves an install onto the name the ADR chose: the record, and the whole state folder
// with it.
//
// The folder has to travel. A workspace's storage, its settings and its drafts live under
// `<data-dir>/state/<name>/`, so a rename that moved the record and left the folder would present every
// conversation as lost — which is what ADR 0011's first attempt at moving one of those files did, one
// directory down.
func (w *Workspaces) renameGeneralToPersonal() (bool, error) {
	w.mu.Lock()
	legacy, found := w.registry[oldWorkspaceName]
	_, taken := w.registry[PersonalWorkspaceName]
	w.mu.Unlock()
	switch {
	case !found:
		return false, nil
	case taken:
		// Both names exist: a registry somebody edited, or an install that made the new one already. Nothing
		// is moved, because guessing which of the two holds the real history is how a transcript is lost.
		workerpool.Log("workspaces: %q and %q both exist, so nothing was renamed; %q is kept as an ordinary workspace", oldWorkspaceName, PersonalWorkspaceName, oldWorkspaceName)
		return false, nil
	}
	if err := w.moveState(oldWorkspaceName, PersonalWorkspaceName); err != nil {
		return false, err
	}
	w.mu.Lock()
	legacy.Name = PersonalWorkspaceName
	legacy.Title = "Personal"
	legacy.Kind = KindPersonal
	delete(w.registry, oldWorkspaceName)
	w.registry[PersonalWorkspaceName] = legacy
	w.mu.Unlock()
	workerpool.Log("workspaces: renamed %q to %q, with its state folder", oldWorkspaceName, PersonalWorkspaceName)
	return true, nil
}

// adminAddress is who owns this install now: the claim the book accepted during this run when there is one,
// and otherwise what the boot read. A room made after the claim is the new admin's, which a value captured at
// boot could not say (ADR 0036 §3).
func (w *Workspaces) adminAddress() string {
	if owner := w.owner.Load(); owner != nil {
		return *owner
	}
	return strings.ToLower(strings.TrimSpace(w.opts.AdminEmail))
}

// ownerMembers is the admin's address as the install's own room, when this install knows who the admin is. An
// install with no book keeps an empty list: nobody is named in it yet, and the room is the machine's.
func (w *Workspaces) ownerMembers() []Member {
	admin := w.adminAddress()
	if admin == "" {
		return nil
	}
	return []Member{{Email: admin, Role: RoleOwner}}
}

// moveState renames one workspace's state folder. One rename, so it either happened or it did not; a folder
// that is not there is not a failure, because a workspace nobody has opened has no state yet.
func (w *Workspaces) moveState(from, to string) error {
	source := layout.State(w.opts.DataDir, from)
	target := layout.State(w.opts.DataDir, to)
	switch _, err := os.Stat(source); {
	case errors.Is(err, os.ErrNotExist):
		return nil
	case err != nil:
		return err
	}
	if _, err := os.Stat(target); err == nil {
		// Refused rather than merged: two folders of conversations under one name is a question only a person
		// can answer, and boot says so instead of picking one.
		return fmt.Errorf("state/%s is in the way of renaming state/%s: move one aside and start again", to, from)
	}
	return os.Rename(source, target)
}

// ensurePersonal makes the install's own room on a first run, and says whether it did. It is personal by
// kind, not merely by name: the record is what Personal() answers from, and the load writes the file once.
func (w *Workspaces) ensurePersonal() (bool, error) {
	if _, ok := w.registry[PersonalWorkspaceName]; ok {
		return false, nil
	}
	// First run: the install's own workspace is a workspace like any other, created in the
	// workspaces folder under its own name. An install that has one already keeps it where it was,
	// because the registry says where it is.
	absolute, err := filepath.Abs(filepath.Join(w.dir, PersonalWorkspaceName))
	if err != nil {
		return false, err
	}
	if err := os.MkdirAll(absolute, 0o755); err != nil {
		return false, err
	}
	w.registry[PersonalWorkspaceName] = Workspace{
		Name:    PersonalWorkspaceName,
		Path:    absolute,
		Title:   filepath.Base(absolute),
		Kind:    KindPersonal,
		Members: w.ownerMembers(),
	}
	return true, nil
}

// persist writes the named records as this process holds them, and the folder it records, onto the file as it is
// now. A name this process no longer holds is taken out of the file; every other record is left as the file has
// it, so a workspace `acornd workspace add` recorded while the gateway ran survives the gateway's next write (#69).
//
// Memory is read inside the file lock, not before it: a copy taken before could wait behind a newer write and
// then put the older record back.
func (w *Workspaces) persist(names ...string) error {
	return NewRegistry(w.opts.DataDir).Change(func(file *RegistryFile) error {
		file.Workspaces = slices.DeleteFunc(file.Workspaces, func(workspace Workspace) bool { return slices.Contains(names, workspace.Name) })
		w.mu.RLock()
		defer w.mu.RUnlock()
		file.WorkspacesDir = w.dir
		for _, name := range names {
			if workspace, held := w.registry[name]; held {
				file.Workspaces = append(file.Workspaces, workspace)
			}
		}
		return nil
	})
}

// migrateSecretPlaceholders moves the vault's old default placeholder to $ACORND_<NAME> once.
// Existing microsandbox sandboxes get their stored placeholders set through the SDK bridge first.
// One that fails does not hold back the others or the vault: opening its workspace reconciles the
// sandbox with the vault again. A crash before the vault is written repeats the whole step on the
// next start. Custom placeholders are never touched, and no secret value leaves the vault.
func (w *Workspaces) migrateSecretPlaceholders(ctx context.Context) error {
	store := w.opts.Vault
	if store == nil {
		return nil
	}
	needed, err := store.PlaceholderMigrationNeeded()
	if err != nil || !needed {
		return err
	}
	planned, err := store.PlanDefaultPlaceholders()
	if err != nil {
		return err
	}
	var failures []error
	for _, workspace := range w.byName() {
		if err := w.migrateSandboxPlaceholders(ctx, workspace, planned); err != nil {
			failures = append(failures, fmt.Errorf("sandbox of %s, retried when it opens: %w", workspace.Name, err))
		}
	}
	changed, kept, err := store.MigrateDefaultPlaceholders()
	if err != nil {
		return errors.Join(append(failures, err)...)
	}
	if changed > 0 {
		workerpool.Log("migrated %d secret default placeholder(s) to $ACORND_<NAME>", changed)
	}
	if len(kept) > 0 {
		workerpool.Log("kept $MSB_<NAME> for %s: $ACORND_<NAME> would conflict with another secret", strings.Join(kept, ", "))
	}
	return errors.Join(failures...)
}

// byName is every registered workspace, in name order.
func (w *Workspaces) byName() []Workspace {
	w.mu.RLock()
	defer w.mu.RUnlock()
	workspaces := make([]Workspace, 0, len(w.registry))
	for _, workspace := range w.registry {
		workspaces = append(workspaces, workspace)
	}
	sort.Slice(workspaces, func(i, j int) bool { return workspaces[i].Name < workspaces[j].Name })
	return workspaces
}

// placeholderMigrationTimeout bounds one sandbox's update, which runs before the gateway serves.
const placeholderMigrationTimeout = time.Minute

func (w *Workspaces) migrateSandboxPlaceholders(ctx context.Context, workspace Workspace, planned []vault.Entry) error {
	manager := w.placeholderManager(workspace)
	if manager == nil {
		return nil
	}
	driver := manager.Driver()
	if driver == nil || driver.Name() != "microsandbox" || !driver.Installed() {
		return nil
	}
	migrator, ok := driver.(sandbox.PlaceholderMigrator)
	if !ok {
		return nil
	}
	resolved := resolveEntries(vault.EffectiveEntries(planned, workspace.Path))
	if resolved.problem != "" {
		// A conflict that predates the upgrade is reported when the workspace opens.
		workerpool.Log("secret placeholders for %s: %s", workspace.Name, resolved.problem)
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, placeholderMigrationTimeout)
	defer cancel()
	return migrator.MigrateDefaultPlaceholders(ctx, sandbox.Name(workspace.Path), resolved.delivered)
}

// placeholderManager resolves the manager a workspace would use, without installing anything.
func (w *Workspaces) placeholderManager(workspace Workspace) *sandbox.Manager {
	engine := strings.TrimSpace(workspace.Engine)
	if engine == "" && w.opts.Sandbox != nil {
		return w.opts.Sandbox
	}
	if w.opts.Sandboxes == nil {
		if only := w.opts.Sandbox; only != nil && only.Driver() != nil && only.Driver().Name() == engine {
			return only
		}
		return nil
	}
	// For resolves an empty name to the machine's default; an engine it cannot open has no sandbox.
	manager, err := w.opts.Sandboxes.For(engine)
	if err != nil {
		return nil
	}
	return manager
}

// migrate moves a single-workspace install onto the workspace layout: one storage and one
// settings file, moved into the install's own workspace's state directory. Nothing is rewritten
// inside them, so every conversation appears exactly where it was.
func (w *Workspaces) migrate() error {
	state := layout.State(w.opts.DataDir, PersonalWorkspaceName)
	// The write-ahead log travels with its database. Moving one without the other loses
	// every commit that had not been checkpointed and leaves megabytes behind.
	moves := []struct{ from, to string }{
		{layout.Session(w.opts.DataDir), layout.Session(state)},
		{layout.Session(w.opts.DataDir) + "-wal", layout.Session(state) + "-wal"},
		{layout.Session(w.opts.DataDir) + "-shm", layout.Session(state) + "-shm"},
		{layout.Settings(w.opts.DataDir), layout.Settings(state)},
	}
	for _, move := range moves {
		if _, err := os.Stat(move.from); err != nil {
			continue
		}
		if _, err := os.Stat(move.to); err == nil {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(move.to), 0o700); err != nil {
			return err
		}
		if err := os.Rename(move.from, move.to); err != nil {
			return fmt.Errorf("moving %s into the %s workspace: %w", move.from, PersonalWorkspaceName, err)
		}
		workerpool.Log("migrated %s to %s", move.from, move.to)
	}
	// A database that already moved leaves its sidecars behind: they belong to it, so
	// leaving them would both waste space and invite the next reader to use the wrong one.
	if _, err := os.Stat(layout.Session(state)); err == nil {
		for _, sidecar := range []string{"-wal", "-shm"} {
			path := layout.Session(w.opts.DataDir) + sidecar
			if _, err := os.Stat(path); err == nil {
				workerpool.Log("removing orphaned %s", path)
				_ = os.Remove(path)
			}
		}
	}
	return nil
}

// EngineInfo is one sandbox engine this install can run, as the chooser shows it. It is a
// machine fact, not a workspace's: the same for every workspace, cached because a listing is
// served on every state request.
type EngineInfo struct {
	Name      string `json:"name"`
	Default   bool   `json:"default,omitempty"`
	Isolated  bool   `json:"isolated"`
	Installed bool   `json:"installed"`
	Version   string `json:"version,omitempty"`
	// Substitutes is whether a secret's value stays on the host and only a placeholder enters the
	// sandbox. The card's wording follows it, so the interface does not carry its own list of which
	// engines substitute — a list that would be wrong the day a third engine arrives.
	Substitutes bool `json:"substitutes,omitempty"`
	// Problem is why this machine cannot run the engine, in a sentence. An engine that is
	// listed with a problem is still offered: the person choosing should see the reason.
	Problem string `json:"problem,omitempty"`
}

// DefaultEngine is the engine a workspace that names none gets: the install's own choice when
// the environment named one, otherwise the first engine this machine can actually run. It is
// what a workspace records at creation, so the choice is made once and stays visible. Empty
// means this machine has no sandbox: the workspace records that and its tools refuse, rather
// than being handed the host engine, which nothing selects on its own (ADR 0015).
func (w *Workspaces) DefaultEngine() string {
	if w.opts.Sandbox != nil && w.opts.Sandbox.Driver() != nil {
		return w.opts.Sandbox.Driver().Name()
	}
	return ""
}

// Engines reports every engine this build implements, whether this machine can run it, and
// which one a workspace with no engine of its own gets. The answer is kept until a workspace
// start drops it: an engine with no package manager installs itself on first use, so the
// chooser must not keep saying it is missing once it is there (refreshEngines).
func (w *Workspaces) Engines() []EngineInfo {
	w.enginesMu.Lock()
	defer w.enginesMu.Unlock()
	if w.enginesSet {
		return w.engines
	}
	def := w.DefaultEngine()
	infos := make([]EngineInfo, 0, len(sandbox.ChoosableEngines()))
	for _, name := range sandbox.ChoosableEngines() {
		infos = append(infos, w.engineInfo(name, name == def))
	}
	w.engines = infos
	w.enginesSet = true
	return infos
}

// refreshEngines drops the kept answer so the next request probes the machine again. A
// workspace's start is where an engine without a package manager arrives: the microVM
// downloads itself on first use, and a list cached before that would leave the switch that
// asked for it disabled with no way to install it.
func (w *Workspaces) refreshEngines() {
	w.enginesMu.Lock()
	w.enginesSet = false
	w.engines = nil
	w.enginesMu.Unlock()
}

// engineInfo is what this machine can say about one engine without starting it: whether it is
// installed, what version, and — a probe the machine answers rather than a claim from a table —
// whether it is usable here. Bubblewrap checks a user namespace and the package itself; the
// microVM engine checks its hypervisor, which is a fact about the machine and not about whether
// the 67 MB engine has been fetched. The probe runs whether or not the engine is on disk: an
// engine that is missing and cannot fetch itself must keep saying why, and one that fetches
// itself on first use must be offered with no download behind it.
func (w *Workspaces) engineInfo(name string, isDefault bool) EngineInfo {
	info := EngineInfo{Name: name, Default: isDefault}
	manager := w.engineManager(name)
	if manager == nil {
		return info
	}
	info.Substitutes = manager.SecretDelivery() == sandbox.DeliverySubstitute
	report := manager.Report()
	info.Installed = report.Installed
	info.Version = report.Version
	info.Isolated = report.Isolated
	if report.Problem != "" {
		info.Problem = report.Problem
		return info
	}
	if err := manager.Driver().Usable(); err != nil {
		info.Problem = err.Error()
	}
	return info
}

// NoSecrets is true only when the engine this workspace runs on is known to have no secrets. An
// engine that cannot be looked up answers false, so the interface never reads a failed lookup as
// "this workspace needs a sandbox".
func (w *Workspaces) NoSecrets(workspace Workspace) bool {
	manager := w.opts.Sandbox
	if name := strings.TrimSpace(workspace.Engine); name != "" {
		manager = w.engineManager(name)
	}
	return manager != nil && manager.SecretDelivery() == sandbox.DeliveryNone
}

// sandboxManagerFor is the manager that owns a workspace's sandbox: the workspace's own engine
// when it named one, the install's default when it did not, and nil when this install has no tier.
// It is the same rule Control applies when it provisions, and the two have to agree or a workspace
// is stopped by one engine and removed by another.
func (w *Workspaces) sandboxManagerFor(workspace Workspace) *sandbox.Manager {
	if name := strings.TrimSpace(workspace.Engine); name != "" && w.opts.Sandboxes != nil {
		if manager, err := w.opts.Sandboxes.For(name); err == nil {
			return manager
		}
	}
	return w.opts.Sandbox
}

// engineManager resolves one engine's manager without starting anything: the tier builds and
// caches managers, and building one installs nothing.
func (w *Workspaces) engineManager(name string) *sandbox.Manager {
	if w.opts.Sandboxes != nil {
		if manager, err := w.opts.Sandboxes.For(name); err == nil {
			return manager
		}
		return nil
	}
	if w.opts.Sandbox != nil && w.opts.Sandbox.Driver() != nil && w.opts.Sandbox.Driver().Name() == name {
		return w.opts.Sandbox
	}
	return nil
}
