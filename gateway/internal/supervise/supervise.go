// Package supervise is the process a sandbox runs as its first process: it holds the sandbox's
// namespaces open, runs the commands a workspace asks for, streams them back, and reaps what
// they leave behind.
//
// It is engine-neutral. Nothing here names a sandbox engine: it is "run this argv, in the
// namespaces I already have, and tell me what it printed". That is why an engine whose own
// `exec` is missing or broken (bubblewrap has none, youki's is broken rootless) can still run
// commands in one long-lived sandbox — and why a daemon a command started outlives that command.
//
// The protocol is JSON lines over a Unix socket, one request per line and one event per line:
//
//	{"type":"run","id":"1","argv":["/bin/echo","hi"],"env":{"PATH":"/bin"},"dir":"/work"}
//	{"type":"chunk","id":"1","stream":"stdout","data":"aGkK"}
//	{"type":"exit","id":"1","code":0}
//
// Data is base64 so that a command's bytes are its own. A second connection may attach while
// commands from the first are still running: a worker restarts, the sandbox does not.
package supervise

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Request is one line from a client.
type Request struct {
	// Type is "run", "kill", "shutdown", "ping", "keepalive", or one of the file verbs. A
	// ping asks whether the sandbox is up; a keepalive says the client is still attached and
	// nothing has run for a while, which is a different fact and the one the idle timer cares about.
	Type string `json:"type"`
	// ID names a command, is chosen by the client, and is what events carry.
	ID string `json:"id,omitempty"`
	// Argv is the program and its arguments; Argv[0] is the program.
	Argv []string `json:"argv,omitempty"`
	// Env is the whole environment of the command. Nothing is inherited: a secret reaches a
	// command because it was sent here, and for no other reason.
	Env map[string]string `json:"env,omitempty"`
	// Dir is the working directory inside the sandbox.
	Dir string `json:"dir,omitempty"`
	// Path is the file or directory a file verb names, on the sandbox's side of the boundary.
	Path string `json:"path,omitempty"`
	// To is the destination of a rename, again on the sandbox's side.
	To string `json:"to,omitempty"`
	// Content is the bytes a write carries. JSON encodes a []byte as base64, which is what the
	// chunk stream already does with a command's output.
	Content []byte `json:"content,omitempty"`
	// Append extends a write at the end of the file instead of replacing it.
	Append bool `json:"append,omitempty"`
	// Recursive and Force are remove's options: a directory tree, and a missing path that is
	// already the wanted state.
	Recursive bool `json:"recursive,omitempty"`
	Force     bool `json:"force,omitempty"`
}

// FileEntry is one entry a directory listing returns.
type FileEntry struct {
	Name      string `json:"name"`
	Directory bool   `json:"directory"`
	Size      int64  `json:"size"`
	MtimeMs   int64  `json:"mtimeMs"`
}

// FileInfo is what stat says about one path.
type FileInfo struct {
	Directory bool  `json:"directory"`
	Size      int64 `json:"size"`
	MtimeMs   int64 `json:"mtimeMs"`
}

// Event is one line to a client.
type Event struct {
	Type   string `json:"type"`
	ID     string `json:"id,omitempty"`
	PID    int    `json:"pid,omitempty"`
	Stream string `json:"stream,omitempty"`
	// Data is base64-encoded bytes, so a command's output is never mangled by JSON.
	Data string `json:"data,omitempty"`
	Code int    `json:"code,omitempty"`
	// Stopped says why we stopped it rather than it finishing: "killed" or "timeout".
	Stopped string `json:"stopped,omitempty"`
	Error   string `json:"error,omitempty"`
	// Version is what "ready" answers, so a client can tell a live supervisor from a stale one.
	Version string `json:"version,omitempty"`
	// Content is a file's bytes, or the bytes a write acknowledged.
	Content []byte `json:"content,omitempty"`
	// Missing says a read, list, or stat found no such path, which is an answer rather than an
	// error: every caller already has a word for "there is no file here".
	Missing bool `json:"missing,omitempty"`
	// Entries is a directory listing, and Info is a stat's answer.
	Entries []FileEntry `json:"entries,omitempty"`
	Info    *FileInfo   `json:"info,omitempty"`
}

// Server is the supervisor. It owns the sandbox's processes for as long as the sandbox lives.
type Server struct {
	socket string
	// version is reported to a client that asks, which is how the driver distinguishes a
	// supervisor that is up from a socket file left by one that is not.
	version string
	// idle is how long the sandbox may sit with nothing running before it stops itself. It is
	// the engine's own timer, the same shape a microVM engine keeps: the net under a gateway
	// that died, and under a workspace control deliberately keeps warm. Zero never stops.
	idle time.Duration

	mu    sync.Mutex
	runs  map[string]*run
	conns map[*conn]struct{}
	// commands are the pids whose exit belongs to exec.Cmd.Wait; the orphan reaper must skip them.
	commands map[int]struct{}
	// starting counts commands between the fork and the pid being added to commands, so the
	// reaper cannot reap a child before its run owns it.
	starting atomic.Int64
	// startSettled wakes the reaper after the last start has registered its pid.
	startSettled chan struct{}
	// lastActivity is the last time a client showed it was there: a keepalive, or a tick with a
	// command running. The idle timer measures from it.
	lastActivity time.Time
	// shuttingDown stops new runs and ends Serve.
	shuttingDown bool
	listener     net.Listener
	// logger is where an idle stop says so; nil is silent.
	logger func(string, ...any)
}

// run is one command, from request to exit.
type run struct {
	id  string
	cmd *exec.Cmd
	// stopped is why we killed it, if we did.
	stopped string
	// clients is every connection waiting for this command's events.
	clients map[*conn]struct{}
}

// New builds a supervisor that will listen on socket. It stops itself when it has been idle for
// idle, or never when that is zero.
func New(socket, version string, idle time.Duration) *Server {
	return &Server{
		socket:       socket,
		version:      version,
		idle:         idle,
		runs:         map[string]*run{},
		conns:        map[*conn]struct{}{},
		commands:     map[int]struct{}{},
		startSettled: make(chan struct{}, 1),
		lastActivity: time.Now(),
	}
}

// WithLogger reports what the sandbox does on its own, which for an idle stop is the only
// explanation a log will have.
func (s *Server) WithLogger(logger func(string, ...any)) *Server {
	s.logger = logger
	return s
}

// touch pushes the idle deadline out: a client said it is still attached. It is the keepalive's
// whole effect, and it is why a sandbox with a live worker does not stop under it.
func (s *Server) touch() {
	s.mu.Lock()
	s.lastActivity = time.Now()
	s.mu.Unlock()
}

// idleInterval is how often the idle deadline is checked: a quarter of the window, so a deadline
// is not missed by much, clamped at both ends — often enough to be honest, rarely enough to cost
// nothing. It is a function so the clamps can be read without waiting for a ticker.
func idleInterval(idle time.Duration) time.Duration {
	return min(max(idle/4, 100*time.Millisecond), 30*time.Second)
}

// idleLoop stops the sandbox when nothing has run in it for a while. It checks often enough that
// a deadline is not missed by much and rarely enough that it costs nothing.
//
// A command in flight is activity however long it takes, and so is a keepalive: the timer exists
// for a sandbox whose gateway and worker are both gone, not for one with a worker still attached
// and nothing to run. A worker can sit attached for hours; the sandbox it will run the next
// command in must still be there.
func (s *Server) idleLoop(ctx context.Context) {
	if s.idle <= 0 {
		return
	}
	interval := idleInterval(s.idle)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.mu.Lock()
			if len(s.runs) > 0 {
				s.lastActivity = time.Now()
			}
			idleFor := time.Since(s.lastActivity)
			s.mu.Unlock()
			if idleFor < s.idle {
				continue
			}
			// Nothing has run for the whole window: a sandbox holding nothing is the thing the
			// timer exists to reclaim, and control starts it again when a command arrives.
			if s.logger != nil {
				s.logger("idle for %s: stopping the sandbox", s.idle.Truncate(time.Second))
			}
			s.Shutdown()
			return
		}
	}
}

// Serve listens and answers until the context ends or a client asks it to shut down. It is the
// sandbox's first process: when it returns, everything it started goes with it.
func (s *Server) Serve(ctx context.Context) error {
	if err := becomeSubreaper(); err != nil {
		return fmt.Errorf("supervisor: cannot become a child subreaper: %w", err)
	}
	reaperCtx, stopReaper := context.WithCancel(ctx)
	reaperDone := make(chan struct{})
	go func() {
		defer close(reaperDone)
		s.reapLoop(reaperCtx)
	}()
	defer func() {
		stopReaper()
		<-reaperDone
	}()
	if err := os.RemoveAll(s.socket); err != nil {
		return err
	}
	if err := os.MkdirAll(dirOf(s.socket), 0o700); err != nil {
		return err
	}
	listener, err := listenSocket(s.socket)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.listener = listener
	s.mu.Unlock()

	// A signal means the sandbox is being stopped: take the commands with it rather than
	// leaving processes behind in a namespace nobody can reach.
	// The timer runs with the server: a sandbox that has been left alone stops itself, which is
	// what keeps a gateway that died from leaving one behind.
	go s.idleLoop(ctx)

	stopping := make(chan os.Signal, 1)
	signal.Notify(stopping, syscall.SIGTERM, syscall.SIGINT)
	defer signal.Stop(stopping)
	go func() {
		select {
		case <-ctx.Done():
		case <-stopping:
		}
		s.Shutdown()
	}()

	for {
		connection, err := listener.Accept()
		if err != nil {
			if s.done(ctx) {
				return nil
			}
			return err
		}
		go s.serveConn(&conn{conn: connection, server: s, encoder: json.NewEncoder(connection)})
	}
}

// Shutdown ends the server: no new runs, and every command is killed.
func (s *Server) Shutdown() {
	s.mu.Lock()
	if s.shuttingDown {
		s.mu.Unlock()
		return
	}
	s.shuttingDown = true
	listener := s.listener
	runs := make([]*run, 0, len(s.runs))
	for _, command := range s.runs {
		runs = append(runs, command)
	}
	conns := make([]*conn, 0, len(s.conns))
	for connection := range s.conns {
		conns = append(conns, connection)
	}
	s.mu.Unlock()

	if listener != nil {
		_ = listener.Close()
	}
	for _, command := range runs {
		s.kill(command, "killed")
	}
	for _, connection := range conns {
		_ = connection.conn.Close()
	}
	_ = os.Remove(s.socket)
}

// conn is one client connection.
type conn struct {
	conn    net.Conn
	server  *Server
	encoder *json.Encoder
	mu      sync.Mutex
}

// send writes one event. A client that has gone away is not an error: the command keeps running
// and its output is dropped, because the sandbox outlives the process watching it.
func (c *conn) send(event Event) {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.encoder.Encode(event)
}

func (s *Server) serveConn(connection *conn) {
	s.mu.Lock()
	s.conns[connection] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.conns, connection)
		// The connection no longer wants events, but its commands are not cancelled: a worker
		// restarting must not kill what the workspace is running.
		for _, command := range s.runs {
			delete(command.clients, connection)
		}
		s.mu.Unlock()
		_ = connection.conn.Close()
	}()

	decoder := json.NewDecoder(bufio.NewReader(connection.conn))
	for {
		var request Request
		if err := decoder.Decode(&request); err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			connection.send(Event{Type: "error", Error: err.Error()})
			return
		}
		if s.handleRequest(connection, request) {
			return
		}
	}
}

// readyEvent answers a live supervisor, and carries the host pid of the process inside the
// sandbox. A driver that has to place that process in a cgroup cannot use the runtime's pid
// file: rootless youki writes the namespace pid there, which is not a host pid.
func (s *Server) readyEvent() Event {
	return Event{Type: "ready", Version: s.version, PID: os.Getpid()}
}

// handleRequest answers one decoded line. It says whether the connection should stop, which is
// the one verb — shutdown — that ends the server as well as its answer.
func (s *Server) handleRequest(connection *conn, request Request) (stop bool) {
	if isFileVerb(request.Type) {
		s.fileRequest(connection, request)
		return false
	}
	switch request.Type {
	case "ping":
		connection.send(s.readyEvent())
	case "keepalive":
		// A client that is attached but idle, which is not the same as a sandbox nobody
		// needs. Nothing runs, so nothing is sent back beyond the acknowledgement.
		s.touch()
		connection.send(s.readyEvent())
	case "run":
		s.start(connection, request)
	case "kill":
		s.killRequested(connection, request)
	case "shutdown":
		connection.send(s.readyEvent())
		s.Shutdown()
		return true
	default:
		connection.send(Event{Type: "error", ID: request.ID, Error: "unknown request " + request.Type})
	}
	return false
}

// killRequested stops one command by id, and says so when there is none. It is out of the
// request switch because the switch is the protocol's shape and this is one verb's work.
func (s *Server) killRequested(connection *conn, request Request) {
	s.mu.Lock()
	command := s.runs[request.ID]
	s.mu.Unlock()
	if command == nil {
		connection.send(Event{Type: "error", ID: request.ID, Error: "no such command"})
		return
	}
	s.kill(command, "killed")
}

// start begins one command and reports its output to the client that asked for it.
func (s *Server) start(connection *conn, request Request) {
	if !s.validateStart(connection, request) {
		return
	}
	s.beginStart()
	command, stdout, stderr, err := startProcess(request)
	if err == nil {
		// Read the pid before locking: a broken start that returns no command must fail without
		// holding s.mu, or cleanup blocks on the lock forever.
		pid := command.Process.Pid
		s.mu.Lock()
		s.commands[pid] = struct{}{}
		s.mu.Unlock()
	}
	s.endStart()
	if err != nil {
		connection.send(Event{Type: "error", ID: request.ID, Error: err.Error()})
		return
	}

	current := &run{id: request.ID, cmd: command, clients: map[*conn]struct{}{connection: {}}}
	s.mu.Lock()
	s.runs[request.ID] = current
	s.mu.Unlock()
	connection.send(Event{Type: "started", ID: request.ID, PID: command.Process.Pid})

	var streams sync.WaitGroup
	streams.Add(2)
	pump := func(reader io.Reader, stream string) {
		defer streams.Done()
		buffer := make([]byte, 16*1024)
		for {
			read, err := reader.Read(buffer)
			if read > 0 {
				s.emit(current, Event{
					Type:   "chunk",
					ID:     request.ID,
					Stream: stream,
					Data:   base64.StdEncoding.EncodeToString(buffer[:read]),
				})
			}
			if err != nil {
				return
			}
		}
	}
	go pump(stdout, "stdout")
	go pump(stderr, "stderr")

	go s.finish(current, request.ID, command, stdout, stderr, &streams)
}

// finish reaps a command and reports its exit to the clients waiting on it.
//
// It reaps first, and it does not let the pipes hold the run open. A command can exit while a
// process it started — one that left its process group, as `timeout` does for the command it
// runs — still holds the write end of stdout. Waiting for that to close before calling Wait is a
// run that never ends: the shell stays a zombie and the client waiting on the exit hears nothing,
// past its own timeout and past an abort.
func (s *Server) finish(current *run, id string, command *exec.Cmd, stdout, stderr io.ReadCloser, streams *sync.WaitGroup) {
	err := command.Wait()
	s.mu.Lock()
	delete(s.commands, command.Process.Pid)
	s.mu.Unlock()
	drained := make(chan struct{})
	go func() {
		streams.Wait()
		close(drained)
	}()
	select {
	case <-drained:
	case <-time.After(pipeDrainGrace):
		// The command is gone and the rest of the output has been given its moment: the read
		// ends are ours, so close them and let the pumps finish.
		_ = stdout.Close()
		_ = stderr.Close()
		<-drained
	}
	// The pumps are done with them either way; leaving the read ends open would leak a file
	// descriptor per command.
	_ = stdout.Close()
	_ = stderr.Close()
	s.mu.Lock()
	delete(s.runs, id)
	stopped := current.stopped
	s.mu.Unlock()
	event := Event{Type: "exit", ID: id, Stopped: stopped}
	if command.ProcessState != nil {
		event.Code = command.ProcessState.ExitCode()
	}
	if err != nil && command.ProcessState == nil {
		// It never ran: Start succeeded and Wait failed, which is a broken process.
		event.Type = "error"
		event.Error = err.Error()
	}
	s.emit(current, event)
}

// beginStart and endStart bracket a fork and its registration in commands. The reaper waits for
// the last start to settle instead of guessing whether an unregistered child is an orphan.
func (s *Server) beginStart() {
	s.starting.Add(1)
}

func (s *Server) endStart() {
	if s.starting.Add(-1) == 0 {
		select {
		case s.startSettled <- struct{}{}:
		default:
		}
	}
}

// validateStart refuses what cannot be run, and says which: the sandbox stopping, an id that is not
// new, an argv with no program. Each is the caller's mistake, so each is an answer rather than a
// dropped request.
func (s *Server) validateStart(connection *conn, request Request) bool {
	s.mu.Lock()
	shuttingDown := s.shuttingDown
	_, exists := s.runs[request.ID]
	s.mu.Unlock()
	switch {
	case shuttingDown:
		connection.send(Event{Type: "error", ID: request.ID, Error: "the sandbox is stopping"})
	case request.ID == "" || exists:
		connection.send(Event{Type: "error", ID: request.ID, Error: "a run needs a unique id"})
	case len(request.Argv) == 0 || strings.TrimSpace(request.Argv[0]) == "":
		connection.send(Event{Type: "error", ID: request.ID, Error: "empty argv: no program to run"})
	default:
		return true
	}
	return false
}

// startProcess builds the command and its two pipes, and starts it. Its own process group, so a
// kill takes what the command started and not only the command: the sandbox's own first process
// stays out of it.
func startProcess(request Request) (command *exec.Cmd, stdout, stderr io.ReadCloser, err error) {
	command = exec.Command(request.Argv[0], request.Argv[1:]...)
	command.Env = environment(request.Env)
	command.Dir = request.Dir
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// Pipes of our own rather than StdoutPipe: a *os.File writer is passed straight to the child,
	// so Wait does not wait for an io.Copy goroutine, and the read ends stay ours to close when
	// the command has exited. A command that leaves a writer behind cannot pin the run open.
	stdoutRead, stdoutWrite, err := os.Pipe()
	if err != nil {
		return nil, nil, nil, err
	}
	stderrRead, stderrWrite, err := os.Pipe()
	if err != nil {
		_ = stdoutRead.Close()
		_ = stdoutWrite.Close()
		return nil, nil, nil, err
	}
	command.Stdout = stdoutWrite
	command.Stderr = stderrWrite
	if err := command.Start(); err != nil {
		for _, file := range []*os.File{stdoutRead, stdoutWrite, stderrRead, stderrWrite} {
			_ = file.Close()
		}
		return nil, nil, nil, err
	}
	// The child holds its own copies; leaving the parent's write ends open would keep the pipes
	// from ever reaching EOF, which is what the pumps wait for.
	_ = stdoutWrite.Close()
	_ = stderrWrite.Close()
	return command, stdoutRead, stderrRead, nil
}

// pipeDrainGrace bounds the wait for a run's output after the command itself has exited. A normal
// command closes its pipes with it; this only elapses when a process that left the run's group
// still holds one open, and the run has to end anyway.
const pipeDrainGrace = time.Second

// listenSocket is the supervisor's socket: only its owner may talk to it, which is why the mode is
// set before anything is accepted.
func listenSocket(path string) (net.Listener, error) {
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("supervisor: cannot listen on %s: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		// The chmod failure is the error worth reporting; it is the reason the socket is being
		// given back.
		_ = listener.Close()
		return nil, err
	}
	return listener, nil
}

// done is whether an accept failure is the end of the server rather than an error: a shutdown of
// its own, a cancelled owner, or the listener closed under it.
func (s *Server) done(ctx context.Context) bool {
	s.mu.Lock()
	shuttingDown := s.shuttingDown
	s.mu.Unlock()
	return shuttingDown || ctx.Err() != nil
}

// emit sends an event to every client waiting on this command.
func (s *Server) emit(command *run, event Event) {
	s.mu.Lock()
	clients := make([]*conn, 0, len(command.clients))
	for connection := range command.clients {
		clients = append(clients, connection)
	}
	if event.Type == "exit" || event.Type == "error" {
		// The command is over: nobody is waiting on it any more.
		command.clients = map[*conn]struct{}{}
	}
	s.mu.Unlock()
	for _, connection := range clients {
		connection.send(event)
	}
}

// kill ends a command and everything it started.
func (s *Server) kill(command *run, reason string) {
	s.mu.Lock()
	if command.stopped == "" {
		command.stopped = reason
	}
	s.mu.Unlock()
	if command.cmd.Process == nil {
		return
	}
	// The group first: a shell that started a server is not the process to kill, the group is.
	if err := syscall.Kill(-command.cmd.Process.Pid, syscall.SIGKILL); err != nil {
		_ = command.cmd.Process.Kill()
	}
}

// environment turns a request's map into a process environment, in a stable order so a
// command's /proc has no surprises, and with nothing inherited from the supervisor's own.
func environment(values map[string]string) []string {
	env := make([]string, 0, len(values))
	for key, value := range values {
		env = append(env, key+"="+value)
	}
	sort.Strings(env)
	return env
}

// dirOf is the folder a socket lives in.
func dirOf(path string) string {
	if index := strings.LastIndex(path, "/"); index > 0 {
		return path[:index]
	}
	return "."
}

// WaitForReady connects until the socket answers, or the deadline passes. The driver uses it so
// that a sandbox is only reported running when something on the other end actually answers.
func WaitForReady(ctx context.Context, socket string, timeout time.Duration) error {
	_, err := WaitForReadyPID(ctx, socket, timeout)
	return err
}

// WaitForReadyPID is WaitForReady with the supervisor's host pid, which is what a cgroup has
// to be given. A ready event with no pid is still an answer, and the caller sees zero.
func WaitForReadyPID(ctx context.Context, socket string, timeout time.Duration) (int, error) {
	deadline := time.Now().Add(timeout)
	var last error
	for time.Now().Before(deadline) {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		connection, err := net.DialTimeout("unix", socket, time.Second)
		if err == nil {
			encoder := json.NewEncoder(connection)
			decoder := json.NewDecoder(connection)
			_ = encoder.Encode(Request{Type: "ping"})
			_ = connection.SetReadDeadline(time.Now().Add(2 * time.Second))
			var event Event
			decodeErr := decoder.Decode(&event)
			_ = connection.Close()
			if decodeErr == nil && event.Type == "ready" {
				return event.PID, nil
			}
			if decodeErr != nil {
				last = decodeErr
			}
		} else {
			last = err
		}
		time.Sleep(25 * time.Millisecond)
	}
	if last == nil {
		last = errors.New("no answer")
	}
	return 0, fmt.Errorf("supervisor at %s did not answer: %w", socket, last)
}
