// the server, and the shape every workspace-scoped handler has
//
// Part of the httpapi package. The layer table is in ADR 0002: this is the transport edge,
// and it forwards frames it does not interpret.
package httpapi

import (
	"encoding/json"
	"errors"
	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
	"github.com/marcelowa/acornd/gateway/internal/update"
	"io"
	"io/fs"
	"net/http"
	"time"
)

type Server struct {
	workspaces *control.Workspaces
	static     fs.FS
	update     *update.Manager
	gate       Gate
	// limiter holds the in-memory fixed-window counters and growing failure pauses (plan D7). Its
	// clock is injected through gate.Now or the session store's clock so tests never sleep.
	limiter *limiter
	// argon is the server-wide concurrency cap on argon2id work: two hashes at once. Each hash
	// uses 64 MiB and two threads, so two hashes fit this install's memory and CPU budget while
	// excess requests answer 429 instead of piling up work behind a slow login (plan D4/D7).
	argon chan struct{}
	// challenges holds pending passkey ceremonies for five minutes with the server's clock. A
	// token-keyed entry covers claim/invite/reset registration; login, step-up and account use a
	// random ceremony id the client returns on finish (plan D4).
	challenges *passkeyChallenges
	// handoffs holds pending desktop browser sign-ins and their hashed one-time codes (ADR 0045).
	handoffs *handoffStore
	// restart is how a press replaces this process with itself, keeping the argv and the environment it was
	// started with: the update tier's exec, for a different reason (ADR 0036 §6). It is a field rather than a
	// call straight into that tier so a test can press the button without the test process becoming a console.
	restart func() error
}

// Gate is what the edge admits by: the door that proves who is calling, and the book of people it has to
// know once it has.
//
// The zero Gate is the single admin ADR 0020 describes — no door, no list, every request answered —
// and it is the default on purpose: a guard nothing configured is how a switched-off guard comes back.
type Gate struct {
	Door   identity.Door
	People *people.Book
	// Sessions is the device-session store in the install folder: the door looks a cookie's token
	// hash up here, and login, step-up, device management and sign-out write the same file.
	Sessions *sessions.Store
	// Now is the edge's clock for rate limits and step-up freshness. Nil uses the session store's
	// clock when it has one, then time.Now, so a test's fake clock governs both.
	Now func() time.Time
	// Dir is the install folder. The remote-access screen reads and writes remote.json there, the
	// sign-in routes read the token and the setup code, and nothing else on the edge needs a path.
	Dir string
	// RemoteActive says this boot started with remote.json configured and its tunnel token present, so the
	// listener is on loopback and the connector is running. It is what remote.json cannot answer: a file written
	// after the listener opened needs a restart to start the tunnel and bind loopback.
	RemoteActive bool
	// RemoteTunnelID is the tunnel this boot started the connector with; a file that now names another tunnel
	// needs a restart to use it.
	RemoteTunnelID string
	// Tunnel is what this install's connector is doing, when it has one: a state word and the reason it is
	// not running. Nil means no remote access, and a handler answers with nothing.
	Tunnel func() (string, string)
	// RunHost is the --host this run was started with, when it was given one, and "" when it took the default.
	// An enable reads it because an exec cannot change the argv the process already has: a console started on
	// every interface cannot restart itself into a door (ADR 0036 §5).
	RunHost string
}

// mode is what the gate admits by, in the three states ADR 0036 §3 names: open with nothing
// configured at all, setup while the book has no admin, and door once it has one.
type mode int

const (
	// modeOpen is ADR 0020's single admin: no door to prove with, so every request is answered as it
	// always was.
	modeOpen mode = iota
	// modeSetup is an install nobody owns yet: the claim form and the sign-in have to be reachable, and
	// everything else waits for a proof (ADR 0036 §3).
	modeSetup
	// modeDoor is an install with an owner: every request needs one of the door's proofs.
	modeDoor
)

// mode answers what this gate is now. It is read on every request rather than once at boot, because
// the answer changes without a restart: claiming the install is one POST (ADR 0036 §3).
func (g Gate) mode() mode {
	switch {
	case g.Door == nil:
		return modeOpen
	case g.People == nil:
		// A door with no book: there is nobody to claim and nothing to set up, so the proof is the
		// whole rule. The entry point never builds this; a test that is about the door does.
		return modeDoor
	default:
		noOwner, err := g.noOwner()
		if err != nil || !noOwner {
			// A book nobody can read is not a fresh install: setup is the larger authority of the two,
			// and a damaged file must not hand it out.
			return modeDoor
		}
		return modeSetup
	}
}

// noOwner reports whether the book has no admin, which is the fact setup mode is made of: the setup
// code is accepted, the claim route answers, and every other API route waits for a proof. An
// unreadable book answers with its error rather than with "no owner" (ADR 0036 §3).
func (g Gate) noOwner() (bool, error) {
	if g.People == nil {
		return false, nil
	}
	_, claimed, err := g.People.Admin()
	if err != nil {
		return false, err
	}
	return !claimed, nil
}

func New(workspaces *control.Workspaces, static fs.FS, updates *update.Manager, gate Gate) *Server {
	server := &Server{workspaces: workspaces, static: static, update: updates, gate: gate}
	if updates != nil {
		// The same exec the update screen finishes with: same args, same environment, a new process that reads
		// remote.json and starts the recorded tunnel (ADR 0036 §6).
		server.restart = updates.Restart
	}
	server.initRuntime()
	return server
}

// initRuntime builds the per-server limiter and argon cap, using the injected clock. Handler calls
// it too so a Server built as a struct literal in a test still has them.
func (s *Server) initRuntime() {
	if s.limiter == nil {
		s.limiter = newLimiter(s.now)
	}
	if s.argon == nil {
		s.argon = make(chan struct{}, argonConcurrency)
	}
	if s.challenges == nil {
		s.challenges = newPasskeyChallenges(s.now, maxPasskeyChallenges)
	}
	if s.handoffs == nil {
		s.handoffs = newHandoffStore(s.now, maxHandoffRequests)
	}
}

// now is the edge's clock: an injected Gate.Now wins, then the session store's clock, then time.Now.
func (s *Server) now() time.Time {
	if s.gate.Now != nil {
		return s.gate.Now()
	}
	if s.gate.Sessions != nil && s.gate.Sessions.Now != nil {
		return s.gate.Sessions.Now()
	}
	return time.Now()
}

// controlFor finds the workspace a request is about. The workspace-scoped routes name it;
// the earlier paths do not, and mean the caller's own workspace.
func (s *Server) controlFor(r *http.Request) (*control.Control, error) {
	name := r.PathValue("ws")
	if name == "" {
		name = r.URL.Query().Get("workspace")
	}
	_, ctl, err := s.workspaces.Route(r.Context(), callerOf(r), name)
	if err != nil {
		return nil, err
	}
	return ctl, nil
}

// The shape every workspace-scoped handler has, in one place. Fifteen of them were the same
// four error checks, which is what the duplication report was pointing at; and the checks are
// the part a reader skips, so a handler that says only what it does reads better.
//
// A mutation answers with the state, deliberately: the client shows what changed instead of
// assuming it, and a reconnect needs nothing else.

// withControl finds the workspace a request is about. ok is false when the answer has already
// been written: there is no such workspace, and the sentence says which.
func (s *Server) withControl(w http.ResponseWriter, r *http.Request) (*control.Control, bool) {
	ctl, err := s.controlFor(r)
	if err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return nil, false
	}
	return ctl, true
}

// statusFor is the status a failed lookup gets. A workspace that does not exist and one the caller is not
// a member of answer the same thing, so a status cannot be used to enumerate the workspaces somebody cannot
// see (ADR 0032 §4); everything else that refuses a workspace is a conflict, as it always was.
func statusFor(err error) int {
	if errors.Is(err, control.ErrNoWorkspace) {
		return http.StatusNotFound
	}
	if errors.Is(err, control.ErrNotAllowed) {
		return http.StatusForbidden
	}
	return http.StatusConflict
}

// stateOf is the state a caller gets. The install's two answers — am I its admin, may I lead a room — come from
// the book, which is the edge's file; control builds the room's answer and cannot read people.json (ADR 0002).
func (s *Server) stateOf(ctl *control.Control, caller control.Caller, conversation string) control.State {
	state := ctl.StateFor(caller, conversation)
	state.Admin = caller.Admin
	state.Can.MakeRoom = caller.Admin
	if !caller.Admin && caller.Email != "" && s.gate.People != nil {
		if person, found, err := s.gate.People.Find(caller.Email); err == nil && found {
			state.Can.MakeRoom = person.CanCreate
		}
	}
	// Every state the interface receives is filtered, not only the first one: the stream and a mutation answer
	// with a state too, and an unfiltered frame put every model back in the picker after the first event.
	return s.offerable(state, caller)
}

// mayRoom refuses an action this room keeps for its owner. The table is control's; this only decides the status
// and the sentence, because a 403 here is "the room says no" and a 404 would be "there is no such room".
func (s *Server) mayRoom(w http.ResponseWriter, r *http.Request, ctl *control.Control, action control.Action) bool {
	if ctl.May(callerOf(r), action) {
		return true
	}
	http.Error(w, control.ErrNotAllowed.Error(), http.StatusForbidden)
	return false
}

// stateChange runs one mutation on the workspace and answers with its state.
func (s *Server) stateChange(w http.ResponseWriter, r *http.Request, change func(*control.Control) error) {
	ctl, ok := s.withControl(w, r)
	if !ok {
		return
	}
	if err := change(ctl); err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return
	}
	writeJSON(w, http.StatusOK, s.stateOf(ctl, callerOf(r), ""))
}

// stateBody is stateChange with one JSON body read first. A body that will not decode has
// already been answered.
func stateBody[B any](s *Server, w http.ResponseWriter, r *http.Request, change func(*control.Control, B) error) {
	bodyChange(s, w, r, func(ctl *control.Control, body B) (bool, error) {
		if err := change(ctl, body); err != nil {
			return false, err
		}
		writeJSON(w, http.StatusOK, s.stateOf(ctl, callerOf(r), ""))
		return true, nil
	})
}

// ownAnswer is stateBody for a handler whose answer is its own value rather than the state: a
// draft's answer is the stored draft, and a keystroke is not a change to anything else. The
// change writes the answer itself and says so, so the state is not written after it — two JSON
// documents on one response is a body no client can parse.
func ownAnswer[B any](s *Server, w http.ResponseWriter, r *http.Request, change func(*control.Control, B) error) {
	bodyChange(s, w, r, func(ctl *control.Control, body B) (bool, error) {
		return true, change(ctl, body)
	})
}

// bodyChange is the shared half: the workspace, the body, and the error the caller gets for a
// mutation it refused. answered is whether the change wrote its own response.
func bodyChange[B any](s *Server, w http.ResponseWriter, r *http.Request, change func(*control.Control, B) (bool, error)) {
	ctl, ok := s.withControl(w, r)
	if !ok {
		return
	}
	var body B
	if !decode(w, r, &body) {
		return
	}
	if _, err := change(ctl, body); err != nil {
		http.Error(w, err.Error(), statusFor(err))
	}
}

// view answers with what a read produced.
func view[T any](s *Server, w http.ResponseWriter, r *http.Request, read func(*control.Control) (T, error)) {
	ctl, ok := s.withControl(w, r)
	if !ok {
		return
	}
	result, err := read(ctl)
	if err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) workspaceList(w http.ResponseWriter, r *http.Request) {
	// The folder is reported with the list, so the interface can say where a new workspace
	// will be created instead of asking for a path it should not be given.
	writeJSON(w, http.StatusOK, s.listingFor(callerOf(r)))
}

// listingFor is the line every workspace endpoint answers with: only the rooms this caller is a
// member of, for the admin included. A rail showing rooms its reader cannot open would be worse than
// one that shows nothing (ADR 0032 §4, ADR 0034 §1).
func (s *Server) listingFor(caller control.Caller) map[string]any {
	return map[string]any{
		"workspacesDir": s.workspaces.Dir(),
		"workspaces":    control.ViewsFor(s.workspaces.ListFor(caller), caller, s.workspaces.Progress),
		// Every engine this build can run and whether this machine can: the chooser shows all
		// of them, with the sentence that says why one cannot be used here.
		"engines": s.workspaces.Engines(),
	}
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// noCache keeps a reload honest while the client has no build step and no
// content hashes: a stale bundle is indistinguishable from a broken one.
func noCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) state(w http.ResponseWriter, r *http.Request) {
	ctl, err := s.controlFor(r)
	if err != nil {
		http.Error(w, err.Error(), statusFor(err))
		return
	}
	writeJSON(w, http.StatusOK, s.stateOf(ctl, callerOf(r), r.URL.Query().Get("conversation")))
}

// workspaceStatus answers where a workspace is, and never starts it: opening a workspace is the
// request that takes seconds, so the interface asks this first and shows the step it is on
// instead of an empty pane. The status also rides every state frame, for the list.
func (s *Server) workspaceStatus(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("ws")
	if name == "" {
		name = r.URL.Query().Get("workspace")
	}
	if name == "" {
		name = control.PersonalWorkspaceName
	}
	workspace, known := s.workspaces.Get(name)
	if !known || !workspace.Allows(callerOf(r)) {
		http.Error(w, control.ErrNoWorkspace.Error(), http.StatusNotFound)
		return
	}
	writeJSON(w, http.StatusOK, s.workspaces.Progress(name))
}

func decode(w http.ResponseWriter, r *http.Request, out any) bool {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "cannot read body", http.StatusBadRequest)
		return false
	}
	if err := json.Unmarshal(body, out); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return false
	}
	return true
}

// decodeCredential reads the small JSON body of a login, claim or verification request. Four KiB
// is far past an email, name and password; a streamed megabyte of JSON is a denial of service
// rather than a longer password (plan D7).
func decodeCredential(w http.ResponseWriter, r *http.Request, out any) bool {
	return decodeBodyLimit(w, r, out, credentialBodyLimit)
}

// decodePasskey reads a passkey finish body. Attestation certificates and public keys push a
// registration response well past the 4 KiB password limit, so this route gets 64 KiB while
// password and session endpoints stay small (plan D7).
func decodePasskey(w http.ResponseWriter, r *http.Request, out any) bool {
	return decodeBodyLimit(w, r, out, passkeyBodyLimit)
}

func decodeBodyLimit(w http.ResponseWriter, r *http.Request, out any, limit int64) bool {
	if r.ContentLength > limit {
		http.Error(w, "request body is too large", http.StatusRequestEntityTooLarge)
		return false
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		http.Error(w, "cannot read body", http.StatusBadRequest)
		return false
	}
	if int64(len(body)) > limit {
		http.Error(w, "request body is too large", http.StatusRequestEntityTooLarge)
		return false
	}
	if err := json.Unmarshal(body, out); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeEvent(w http.ResponseWriter, name string, value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if _, err := w.Write([]byte("event: " + name + "\ndata: ")); err != nil {
		return err
	}
	if _, err := w.Write(payload); err != nil {
		return err
	}
	_, err = w.Write([]byte("\n\n"))
	return err
}
