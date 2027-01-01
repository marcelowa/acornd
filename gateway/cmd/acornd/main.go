package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/httpapi"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/ready"
	"github.com/marcelowa/acornd/gateway/internal/remote"
	"github.com/marcelowa/acornd/gateway/internal/sandbox"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/bwrap"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/microsandbox"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/youki"
	"github.com/marcelowa/acornd/gateway/internal/update"
	"github.com/marcelowa/acornd/gateway/internal/vault"
	"github.com/marcelowa/acornd/gateway/web"
)

func main() {
	bwrap.Register()
	microsandbox.Register()
	youki.Register()
	// One place configures logging, and it is the entry point: a package that sets global
	// logger state when it is imported decides something the program did not ask for.
	log.SetFlags(log.Ltime)
	args := os.Args[1:]
	if len(args) == 0 {
		// Nothing is a guess, and starting a server is too big a guess: a command is named.
		usage(os.Stderr)
		os.Exit(2)
	}
	command, known := commands[args[0]]
	if !known {
		fmt.Fprintf(os.Stderr, "acornd: no such command %q\n\n", args[0])
		usage(os.Stderr)
		os.Exit(2)
	}
	command(args[1:])
}

// commands is the whole surface: a name and what it does. A table rather than a switch because
// the list is the interface, and side by side with `usage` below, a command that exists in one and
// not the other is visible.
var commands = map[string]func([]string){
	"start": func(args []string) {
		if err := serve(args); err != nil {
			log.Fatalf("acornd: %v", err)
		}
	},
	"stop":      stopCommand,
	"restart":   restartCommand,
	"status":    statusCommand,
	"setup":     setupCommand,
	"doctor":    doctorCommand,
	"support":   supportCommand,
	"workspace": workspaceCommand,
	"secret":    secretCommand,
	"provider":  providers,
	"model":     modelCommand,
	"people":    peopleCommand,
	"remote":    remoteCommand,
	"token":     tokenCommand,
	// setup-code sits beside token in the table because the two are the credentials an install prints:
	// one proves ownership, the other claims a fresh install before there is an owner (ADR 0036 §3).
	"setup-code": setupCodeCommand,
	"update":     updateCommand,
	"version":    versionCommand,
	"internal":   internalCommand,
	"help":       func([]string) { usage(os.Stdout) },
	"-h":         func([]string) { usage(os.Stdout) },
	"--help":     func([]string) { usage(os.Stdout) },
}

// internalCommand dispatches the verbs that binaries call. An unknown one is refused like any
// other unknown command, because a typo in a driver should say so.
func internalCommand(argv []string) {
	if len(argv) > 0 {
		switch argv[0] {
		case "netns":
			netnsCommand(argv[1:])
			return
		case "sandbox-supervisor":
			supervisorCommand(argv[1:])
			return
		case "overlay":
			if err := sandbox.OverlayCommand(argv[1:]); err != nil {
				log.Fatalf("acornd: overlay: %v", err)
			}
			return
		case "overlay-run":
			if err := sandbox.OverlayRunCommand(argv[1:]); err != nil {
				log.Fatalf("acornd: overlay-run: %v", err)
			}
			return
		}
	}
	fmt.Fprintln(os.Stderr, "usage: acornd internal <netns|sandbox-supervisor|overlay|overlay-run> [flags]")
	os.Exit(2)
}

// usage is the whole command surface on one screen: a verb and what it is for. The flags are
// per command, because a flag that belongs to one command should not look like it belongs to
// all of them.
func usage(w io.Writer) {
	fmt.Fprint(w, `usage: acornd <command> [flags]

  start      run the gateway (foreground; -d detaches and logs to the install folder)
  stop       stop the run recorded in this install folder
  restart    start it again with the arguments it was started with
  status     is it running, where, and since when
  setup      check this machine, and make it able to run sandboxes
  setup-code print, rotate, or remove the code that claims a fresh install
  doctor     report what the sandbox engines can do here; changes nothing
  support    preview or collect a redacted bundle for a bug report
  workspace  list, add, forget, and purge workspaces
  secret     list, add, show, rotate, and remove secrets
  provider   list, add, and remove model provider keys
  model      list or choose the default model
  people     who may use this install, and what they may do
  remote     the tunnel a browser comes through
  token      print the token that proves you own this install
  update     check for a release, and install it
  version    print the running version

acornd <command> -h    explains that command's flags
`)
}

// announceSetup writes the line that claims a fresh install, right after the address it is reachable at. A
// detached run logs it too: the log is 0600, and the code is what the person starting the install needs
// (ADR 0036 §3).
func announceSetup(dir, address string) {
	if line := setupLine(dir, address); line != "" {
		log.Print(line)
	}
}

// untilAskedToStop is the run's context: an interrupt or a terminate ends it. From then on a log line nobody
// can read must not end the process by SIGPIPE before its sandboxes are stopped. Notify rather than Ignore, so
// that no child inherits it.
func untilAskedToStop() (context.Context, context.CancelFunc) {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	context.AfterFunc(ctx, func() { signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE) })
	return ctx, stop
}

func serve(argv []string) error {
	flags := flag.NewFlagSet("acornd start", flag.ContinueOnError)
	host := flags.String("host", "", "interface to listen on (default: 127.0.0.1 when remote access is configured, otherwise every interface)")
	port := flags.Int("port", 7777, "port to listen on")
	dataDir := flags.String("data-dir", "", "the acornd folder: config, credentials, state, workspaces (default: ~/.acornd)")
	workspacesDir := flags.String("workspaces-dir", "", "where workspaces are created (default: ~/acornd/workspaces)")
	workerCommand := flags.String("worker", "", `worker command (default: ensured bun over ensured sources)`)
	cloudflaredPath := flags.String("cloudflared", "", `the connector binary (default: the pinned one, ensured under the install folder)`)
	detach := flags.Bool("d", false, "detach: log to <data-dir>/acornd.log and return")
	if err := parseFlagsOnly(flags, argv); err != nil {
		return err
	}
	startWithKVMGroup(append([]string{"start"}, argv...)) // the kvm group this session may be missing; see kvmsg.go

	if *detach {
		return startDetached(argv, *dataDir, *host, *port)
	}

	install, err := openInstall(*dataDir, *host)
	if err != nil {
		return err
	}
	dir, userHome, secrets := install.dir, install.userHome, install.vault
	if err := recordRun(dir, net.JoinHostPort(install.host, strconv.Itoa(*port))); err != nil {
		return err
	}
	defer removeRunRecord(dir)
	ctx, stop := untilAskedToStop()
	defer stop()

	// The self-update tier, owned early: boot readiness (migrate, bun, worker
	// sources) is decided before anything serves.
	updates, err := bootUpdates(ctx, dir)
	if err != nil {
		return err
	}
	command, worker, workerManaged := resolveWorker(*workerCommand, updates)
	ensureWorkerSources(ctx, updates, workerManaged)
	// The sandbox tier. One engine per install, and the worker is told which one, because it
	// attaches with that engine's client and the two must agree. Nothing here chooses for a
	// machine: naming the host engine is what makes a run unconfined.
	// The engine is a property of a workspace, recorded when the workspace is created. This
	// install-wide name exists for tests and for a machine that must be told; the environment is
	// where it lives now, because a flag on the server is a decision nobody meant to make once
	// per boot.
	engineName := os.Getenv("ACORND_SANDBOX_ENGINE")
	microsandbox.RegisterWithWorker(placeholderWorkerDir(worker, workerManaged))
	sandboxed, err := sandboxTier(ctx, dir, engineName)
	if err != nil {
		return err
	}

	go updates.StartLoop(ctx)

	// The gate is opened before the registry, because the registry needs one answer out of it: whose the
	// workspaces that predate people are. Control is told an address, not a file — it knows what a
	// workspace is and not what a people file is.
	gate, err := openGate(dir, install.host)
	if err != nil {
		return err
	}
	// The Remote screen asks this process what its connector is doing: the public hostname cannot answer for it
	// when the connector is down (ADR 0033 §5).
	tunnel := &tunnelReport{}
	gate.Tunnel = tunnel.get
	workspaces := newWorkspaces(dir, userHome, *workspacesDir, command, worker, updates, secrets, sandboxed, ownerEmail(gate.People))
	if err := workspaces.Open(ctx); err != nil {
		return err
	}
	defer workspaces.Close()

	wireUpdates(updates, workspaces, sandboxed.engine)

	logReadiness(ready.Check(readyInputForBoot(dir, updates, sandboxed)))

	return serveConsole(ctx, install.host, *port, dir, workspaces, updates, gate, *cloudflaredPath, tunnel)
}

// listenHost is where a run binds, now that the default follows remote access rather than a flag (ADR 0036 §5).
// Its answer is resolved once and then used by the gate, the listener, the setup URL and the run record, so all
// four name the same address.
//
// An explicit --host wins, and an explicit one that is not loopback is refused later, by the gate. Otherwise an
// install with remote access configured listens on loopback and is reached through the tunnel, and an install
// without it listens on every interface, because a headless machine has to be reachable on the LAN to be
// configured at all.
func listenHost(explicit, dir string) (string, error) {
	if host := strings.TrimSpace(explicit); host != "" {
		return host, nil
	}
	setup, err := remote.Load(dir)
	if err != nil {
		return "", err
	}
	if setup.Configured() {
		return "127.0.0.1", nil
	}
	return "0.0.0.0", nil
}

// serveConsole starts what runs beside the listener and then serves. The tunnel starts from what remote.json
// records and runs under the same context; it never blocks the console.
func serveConsole(ctx context.Context, host string, port int, dir string, workspaces *control.Workspaces, updates *update.Manager, gate httpapi.Gate, cloudflaredPath string, tunnel *tunnelReport) error {
	startTunnel(ctx, dir, cloudflaredPath, tunnel)
	return listen(ctx, host, port, httpapi.New(workspaces, web.Files, updates, gate).Handler(), dir)
}

// newWorkspaces is the workspace layer as this boot configured it: where its folders are, what
// it starts workers with, and the two tiers it may reach.
func newWorkspaces(
	dir, userHome, workspacesDir string,
	command []string, worker string,
	updates *update.Manager,
	secrets *vault.Store,
	sandboxed sandboxes,
	admin string,
) *control.Workspaces {
	return control.NewWorkspaces(control.WorkspacesOptions{
		DataDir:       dir,
		UserHome:      userHome,
		WorkspacesDir: workspacesDir,
		WorkerCommand: command,
		WorkerDir:     worker,
		Update: func() control.UpdateSummary {
			status := updates.Status()
			return control.UpdateSummary{
				Current:         status.Current,
				Latest:          status.Latest,
				Available:       status.Available,
				Failed:          status.Failed,
				RestartRequired: status.RestartRequired,
			}
		},
		Model:     os.Getenv("ACORND_MODEL"),
		Sandbox:   sandboxed.engine,
		Sandboxes: sandboxed.tier,
		// Why there is no default engine, when there is none: a workspace's state says it
		// instead of "no sandbox is configured", which reads like a choice nobody made.
		SandboxProblem: sandboxed.problem,
		Vault:          secrets,
		AdminEmail:     admin,
	})
}

// install is where this install lives, opened: its folder, the user's home the sandbox mounts
// from, the vault, and the interface this run listens on.
type install struct {
	dir      string
	userHome string
	vault    *vault.Store
	// host is where this run binds, resolved with the folder because every later answer uses it: the gate,
	// the listener, the setup URL and the run record (ADR 0036 §5).
	host string
}

// openInstall resolves the install once, creates the folders a sandbox will mount from, and resolves the
// interface this run listens on. The user's home is resolved here rather than inside control: the sandbox
// mounts `~/.agents` at the same path the worker reads it from, and both have to be answering about the same
// folder.
func openInstall(dataDir, explicitHost string) (install, error) {
	dir, err := resolveDataDir(dataDir)
	if err != nil {
		return install{}, err
	}
	host, err := listenHost(explicitHost, dir)
	if err != nil {
		return install{}, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return install{}, err
	}
	// The vault is install-wide: one file beside credentials.json, never inside a workspace and
	// never mounted into a sandbox.
	store, err := vault.Open(layout.Secrets(dir))
	if err != nil {
		return install{}, err
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		return install{}, fmt.Errorf("cannot tell where the user's home is: %w", err)
	}
	if err := sandbox.EnsureGlobal(dir, userHome); err != nil {
		return install{}, err
	}
	return install{dir: dir, userHome: userHome, vault: store, host: host}, nil
}

// bootUpdates opens the self-update tier and runs whatever migrate is pending. A failing migrate
// stops boot and rolls back: the supervisor restarts the last good build instead of a dead UI.
func bootUpdates(ctx context.Context, dir string) (*update.Manager, error) {
	updates := update.New(dir, "")
	if err := updates.Open(); err != nil {
		return nil, err
	}
	if err := updates.RunPending(ctx); err != nil {
		return nil, err
	}
	return updates, nil
}

// ensureWorkerSources fetches bun and the worker's sources when this install manages them. Best
// effort, never fatal: a missing toolchain with no network is a loud refusal at workspace open,
// not a bricked boot.
func ensureWorkerSources(ctx context.Context, updates *update.Manager, managed bool) {
	if !managed || updates.Status().Current == "dev" {
		return
	}
	if _, err := updates.EnsureBun(ctx); err != nil {
		log.Printf("worker: %v", err)
	}
	if err := updates.EnsureWorker(ctx, updates.RuntimeTag()); err != nil {
		log.Printf("worker: %v", err)
	}
}

// logReadiness is readiness, plainly: every unsatisfied requirement is one log line with its fix.
// Auto-installable pieces were ensured above; what is still missing refuses loudly at use, never
// silently.
func logReadiness(requirements []ready.Requirement) {
	for _, requirement := range requirements {
		if requirement.OK {
			continue
		}
		log.Printf("ready: %s not satisfied: %s (fix: %s)", requirement.Name, requirement.Detail, requirement.Fix)
	}
}

// wireUpdates is what the update tier may do to this install: it may ask what is running, stop
// it, and clean the sandboxes a rollback orphaned. The shapes cross the layer boundary as this
// tier's own, so neither side learns the other's types.
func wireUpdates(updates *update.Manager, workspaces *control.Workspaces, engine *sandbox.Manager) {
	updates.RunsActive = workspaces.AnyRunning
	updates.StopRuns = workspaces.AbortAll
	updates.StopWorkers = workspaces.StopWorkers
	updates.Running = func() []update.Running {
		// The dialog names what stopping runs would stop, so the counts cross
		// the layer boundary as this tier's own shape.
		summary := workspaces.RunningSummary()
		runs := make([]update.Running, 0, len(summary))
		for _, item := range summary {
			runs = append(runs, update.Running{Workspace: item.Workspace, Runs: item.Runs})
		}
		return runs
	}
	updates.CleanVMs = func(ctx context.Context) error {
		// Paths, not names: engine sandbox names derive from the folder.
		names := make([]string, 0, len(workspaces.List()))
		for _, workspace := range workspaces.List() {
			names = append(names, workspace.Path)
		}
		stateDir := ""
		remove := func(context.Context, string) error { return nil }
		if engine != nil {
			stateDir = engine.Report().StateDir
			remove = engine.Remove
		}
		return update.CleanSandboxes(ctx, names, remove, stateDir)
	}
}

// listen serves until the admin stops, shutting down within five seconds and no later.
func listen(ctx context.Context, host string, port int, handler http.Handler, dir string) error {
	server := &http.Server{
		Addr:              net.JoinHostPort(host, strconv.Itoa(port)),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		// The cancellation that got here is the one this budget must outlive, so it is taken from a
		// copy of the context that keeps its values and not its deadline: a plain Background would
		// drop the request's own logging and tracing on the way out.
		shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()

	// Listen explicitly so the line below reports the address that was actually bound: with
	// a port of 0 the configured address says nothing about where to reach it.
	listener, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return err
	}
	bound := listener.Addr().String()
	log.Printf("acornd listening on http://%s  home=%s", displayAddr(bound), dir)
	// Where to claim it, once the address is the one that was actually bound: with a port of 0 the configured
	// address names no port at all, and a URL a person cannot open is worse than no line (ADR 0036 §3).
	announceSetup(dir, bound)
	if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}

// sandboxes is what one boot decided about sandboxes: the install's default engine, the tier a
// workspace's own engine is resolved through, and — when this machine can run none — why there
// is no default, because a workspace's state has to say that and not something vaguer.
type sandboxes struct {
	engine  *sandbox.Manager
	tier    *sandbox.Tier
	problem error
}

// sandboxTier builds the machine's sandbox tier, or returns it empty when this run asks for none.
// Opening it installs nothing: the engine is fetched on the first workspace that needs it, so
// starting the gateway stays fast and a machine that cannot sandbox still runs everything else —
// with tools that refuse.
//
// A machine that can run no sandbox is that refusal by fact, not a fallback: there is no default
// engine, every workspace that names one still resolves it, and the tools refuse. Choosing the
// host engine here would make the install unconfined without anybody saying so (ADR 0015).
//
// ACORND_NO_SANDBOX is the same refusal on purpose: no engine is configured, nothing is
// installed or booted, and the worker's tools refuse. Tests use it so one command behaves the
// same on a machine with /dev/kvm and in CI, which auto-detecting did not.
func sandboxTier(ctx context.Context, dataDir, engineName string) (sandboxes, error) {
	if os.Getenv("ACORND_NO_SANDBOX") != "" {
		log.Printf("sandbox: disabled by ACORND_NO_SANDBOX; commands and file tools will refuse")
		return sandboxes{}, nil
	}
	_ = ctx
	// Every engine this build has, one manager each, so a workspace can choose its own. The
	// default is what this machine can run; a workspace that recorded an engine wins over it.
	tier := sandbox.NewTier(dataDir, "", log.Printf)
	engine, err := tier.For(engineName)
	if err != nil {
		// No engine named and none that can run here: the console works, and every workspace that
		// named an engine still gets it. Anything else — a name nobody implements — is a
		// configuration mistake and stays an error at boot.
		if engineName == "" && errors.Is(err, sandbox.ErrNoEngine) {
			log.Printf("sandbox: %v", err)
			log.Printf("sandbox: commands and file tools will refuse; acornd doctor says what this machine needs")
			return sandboxes{tier: tier, problem: err}, nil
		}
		return sandboxes{}, err
	}
	if engineName == "" {
		// Not a silent choice: which engine a new workspace gets is a security decision, and the
		// reason is this machine's ability, so it is said rather than discovered in a record.
		// %q, because the driver's name comes from the configuration and a newline in it would end
		// the line early and start a record nobody wrote. gosec's taint analysis follows the value
		// and not the verb, so the escaping it cannot see is named here.
		// #nosec G706 -- %q escapes the control characters a log injection needs.
		log.Printf("sandbox: no engine named, and this machine can run %q, so that is the default (each workspace keeps the engine it recorded)", engine.Driver().Name())
	}
	report := engine.Report()
	if problem := engine.Problem(); problem != nil {
		log.Printf("sandbox: %v", problem)
		log.Printf("sandbox: commands and file tools will refuse until this is fixed; tools never run on the host")
	}
	log.Printf("sandbox: engine %s %s, state %s", report.Engine, report.Version, report.StateDir)
	if !report.Isolated {
		log.Printf("sandbox: the host engine is not isolated: commands and file tools run with this user's own reach")
	}
	return sandboxes{engine: engine, tier: tier}, nil
}

// versionCommand prints the running tag: the version file, the build
// stamp, or dev. The update tier's exec gate runs it on staged binaries,
// and scripts check it without starting anything.
func versionCommand(argv []string) {
	flags := flag.NewFlagSet("version", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder")
	flagArgs, _ := splitFlags(argv, map[string]bool{"data-dir": true})
	if err := flags.Parse(flagArgs); err != nil {
		os.Exit(2)
	}
	dir, err := resolveDataDir(*dataDir)
	if err != nil {
		log.Fatalf("acornd: %v", err)
	}
	version, err := versionString(dir)
	if err != nil {
		log.Fatalf("acornd: %v", err)
	}
	fmt.Println(version)
}

func versionString(dataDir string) (string, error) {
	manager := update.New(dataDir, "")
	if err := manager.Open(); err != nil {
		return "", err
	}
	return manager.Status().Current, nil
}

func providers(argv []string) {
	flags := flag.NewFlagSet("provider", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder")
	flagArgs, positional := splitFlags(argv, map[string]bool{"data-dir": true})
	if err := flags.Parse(flagArgs); err != nil {
		os.Exit(2)
	}
	args := positional
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: acornd provider <list|add|remove>")
		os.Exit(2)
	}
	dir, err := resolveDataDir(*dataDir)
	if err != nil {
		log.Fatalf("acornd: %v", err)
	}
	path := filepath.Join(dir, "credentials.json")
	switch args[0] {
	case "list":
		providerList(path)
	case "add":
		providerAdd(path, args[1:])
	case "remove":
		providerRemove(path, args[1:])
	default:
		fmt.Fprintf(os.Stderr, "unknown provider command %q\n", args[0])
		os.Exit(2)
	}
}

// providerList is one line per provider: the id, and how this install holds it. Never the key.
func providerList(path string) {
	all := readCredentials(path)
	if len(all) == 0 {
		fmt.Println("no providers configured")
		return
	}
	for id, credential := range all {
		fmt.Printf("%-24s %s\n", id, credential.Type)
	}
}

func providerAdd(path string, args []string) {
	if len(args) < 1 || len(args) > 2 {
		fmt.Fprintln(os.Stderr, `usage: acornd provider add <provider> [<api-key>]

With the key in argv the value is in the shell history and in every process listing; with the
key left out it is read from stdin, which is what a script should do.`)
		os.Exit(2)
	}
	key, err := apiKey(args)
	if err != nil {
		log.Fatalf("acornd: %v", err)
	}
	if key == "" {
		log.Fatalf("acornd: no api key for %s", args[0])
	}
	all := readCredentials(path)
	all[args[0]] = credential{Type: "api_key", Key: key}
	if err := writeCredentials(path, all); err != nil {
		log.Fatalf("acornd: %v", err)
	}
	fmt.Printf("stored api key for %s\n", args[0])
}

// apiKey is argv when it was given there, and stdin when it was not: a key on a command line is
// in the shell history and in every process listing on the machine.
func apiKey(args []string) (string, error) {
	if len(args) == 2 {
		return args[1], nil
	}
	payload, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(payload)), nil
}

func providerRemove(path string, args []string) {
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "usage: acornd provider remove <provider>")
		os.Exit(2)
	}
	all := readCredentials(path)
	delete(all, args[0])
	if err := writeCredentials(path, all); err != nil {
		log.Fatalf("acornd: %v", err)
	}
	fmt.Printf("removed %s\n", args[0])
}

// credential is the pi-ai api-key credential shape. Go never interprets other
// credential types; it only stores and returns them.
type credential struct {
	Type string `json:"type"`
	Key  string `json:"key,omitempty"`
}

func readCredentials(path string) map[string]credential {
	all := map[string]credential{}
	payload, err := os.ReadFile(path)
	if err != nil {
		return all
	}
	if err := json.Unmarshal(payload, &all); err != nil {
		log.Fatalf("acornd: %s is not valid JSON: %v", path, err)
	}
	return all
}

func writeCredentials(path string, all map[string]credential) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(all, "", "  ")
	if err != nil {
		return err
	}
	temp := path + ".tmp"
	if err := os.WriteFile(temp, append(payload, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temp, path)
}

// resolveWorker picks the worker process and its directory, and whether
// the runtime is managed. An explicit --worker wins, then --worker-bin,
// then an explicit --worker-dir over the system bun (development), then
// the managed path: ensured bun over ensured sources, both under the
// install folder, nothing on the host.
func resolveWorker(explicit string, updates *update.Manager) ([]string, string, bool) {
	if explicit != "" {
		worker, err := resolveWorkerDir("")
		if err != nil {
			return strings.Fields(explicit), "", false
		}
		return strings.Fields(explicit), worker, false
	}
	if dir := os.Getenv("ACORND_WORKER"); dir != "" {
		worker, err := resolveWorkerDir(dir)
		if err != nil {
			return []string{"bun", "run", "src/main.ts"}, "", false
		}
		return []string{"bun", "run", "src/main.ts"}, worker, false
	}
	return []string{updates.BunPath(), "run", "src/main.ts"}, updates.WorkerDir(), true
}

// placeholderWorkerDir is the worker folder host scripts may come from: the managed one, or the
// one ACORND_WORKER names, never one found by searching beside the current directory. Empty leaves the driver with the folder under the install.
func placeholderWorkerDir(worker string, managed bool) string {
	if managed {
		return worker
	}
	if dir := os.Getenv("ACORND_WORKER"); dir != "" {
		if abs, err := filepath.Abs(dir); err == nil {
			return abs
		}
	}
	return ""
}

// displayAddr turns a wildcard bind into something clickable.
func displayAddr(addr string) string {
	if strings.HasPrefix(addr, ":") {
		return "0.0.0.0" + addr
	}
	return addr
}

func resolveDataDir(flagValue string) (string, error) {
	if flagValue != "" {
		return filepath.Abs(flagValue)
	}
	if env := os.Getenv("ACORND_DATA_DIR"); env != "" {
		return filepath.Abs(env)
	}
	// The two older names, read only so an update can happen: the updater that stages a new
	// binary runs it to ask its version, and the updater doing that is the one already on disk.
	// A v0.14 install therefore points a v0.15 binary at an empty folder with ACORND_HOME,
	// and without this the binary would answer about the live folder and be refused as the
	// wrong version. Nothing but an updater should set them; they go when v0.14 is out of
	// support (ADR 0027).
	for _, legacy := range []string{"ACORND_HOME", "ACORND_DATA"} {
		if env := os.Getenv(legacy); env != "" {
			return filepath.Abs(env)
		}
	}
	// The user's own home, not this install's folder: the two are different answers and the
	// same word, which is why the install folder is called dataDir everywhere now.
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".acornd"), nil
}

// resolveWorkerDir finds the worker package without requiring configuration.
func resolveWorkerDir(flagValue string) (string, error) {
	candidates := []string{flagValue, "./worker", "../worker"}
	if executable, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(executable), "..", "..", "worker"))
	}
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if _, err := os.Stat(filepath.Join(candidate, "src", "main.ts")); err == nil {
			return filepath.Abs(candidate)
		}
	}
	return "", fmt.Errorf("worker not found: pass --worker-dir or set ACORND_WORKER")
}
