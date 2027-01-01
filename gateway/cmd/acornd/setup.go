package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"slices"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/sandbox/bwrap"
	"github.com/marcelowa/acornd/gateway/internal/sandbox/microsandbox"
)

// setupCommand answers "can this machine run a workspace, and if not, what does it need" — and
// then does it, in whichever of three ways this machine allows (ADR 0026):
//
//	already root        the plan is shown and applied on a yes, with no password to type
//	an ordinary user     the plan is shown, then sudo asks for the password
//	neither             the plan is printed as commands to run
//
// One command is the whole interface: `acornd setup`. The privileged half is the same binary
// with `--privileged --plan FILE`, which this command runs itself and nobody types.
func setupCommand(argv []string) {
	flags := flag.NewFlagSet("setup", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder")
	forUser := flags.String("for", "", "the account that runs acornd (default: the owner of the acornd folder)")
	probe := flags.Bool("probe", false, "internal: print what this account can do, as JSON (setup runs this as the account)")
	privileged := flags.Bool("privileged", false, "internal: run a plan as root (setup runs this through sudo)")
	planPath := flags.String("plan", "", "internal: the plan to run with --privileged")
	assumeYes := flags.Bool("yes", false, "apply the steps without asking first (for a script that already decided)")
	// The three flags above are the interface. The rest of this command's flags are how setup
	// calls itself, and printing them would offer a person switches that exist to avoid them.
	flags.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: acornd setup [--data-dir DIR] [--for USER] [--yes]

  --data-dir DIR  the acornd folder (default: ~/.acornd)
  --for USER      the account that runs acornd (default: the owner of that folder)
  --yes           apply the steps without asking first

It checks this machine, explains each step, and asks for your password only for the steps that
need root. Run with nothing to see what this machine needs.
`)
	}
	if err := parseFlagsOnly(flags, argv); err != nil {
		os.Exit(2)
	}
	if *privileged {
		runPlanAsRoot(*planPath)
		return
	}
	folder, err := resolveDataDir(*dataDir)
	if err != nil {
		fail(2, err)
	}
	if *probe {
		// The hidden half of "probe as the account that runs acornd": root re-executes this
		// binary with that account's credentials, and all it does is answer with the checks.
		writeProbe(folder)
		return
	}
	root := os.Geteuid() == 0
	account, err := accountFor(*forUser, root, folder)
	if err != nil {
		fail(2, err)
	}
	if root {
		fmt.Printf("checking for the account that runs acornd: %s (%s)\n\n", account.Name, account.Basis)
	}
	report, err := probeAs(account, folder)
	if err != nil {
		fail(2, err)
	}
	text, ok := renderSetup(report)
	fmt.Print(text)
	plan := planFor(report, account.Name)
	if plan.empty() {
		if !ok {
			os.Exit(1)
		}
		return
	}
	runPlan(report, plan, account, root, *assumeYes)
	reportAfter(account, folder, plan)
}

// fail reports a setup failure and exits with the code that failure deserves: 2 is "this could
// not be asked", 1 is "this was asked and the answer is no".
func fail(code int, err error) {
	logf("acornd: %v", err)
	os.Exit(code)
}

// runPlan shows what root would do, then has it done the way this account can: by applying it
// (already root), by asking for a password, or by printing the commands when it cannot ask.
func runPlan(report setupReport, plan rootPlan, account setupAccount, root, assumeYes bool) {
	if why := containerAdvice(report); why != "" {
		fmt.Print("\n" + why + "\n")
	}
	fmt.Printf("\n%s root, for %s:\n", stepCount(countSteps(plan)), account.Name)
	for _, line := range plan.description() {
		fmt.Printf("  · %s\n", line)
	}
	if root {
		// No password exists to ask for, so the plan is what gets approved.
		if !assumeYes && !confirm("apply these steps? [y/N] ") {
			fmt.Println("\nnothing was changed. the same steps are:")
			printFixes(report, account.Name)
			os.Exit(1)
		}
		if err := applyPlan(plan); err != nil {
			fail(1, err)
		}
		return
	}
	if err := escalate(plan); err != nil {
		if errors.Is(err, errNoEscalation) {
			fmt.Println("\nthis machine cannot ask for a password here (no sudo, or no terminal to type one into). run:")
			printFixes(report, account.Name)
			os.Exit(1)
		}
		fail(1, err)
	}
}

// printFixes is the plan as commands someone can paste.
func printFixes(report setupReport, who string) {
	for _, line := range printedFixes(report, who) {
		fmt.Printf("  %s\n", line)
	}
}

// reportAfter says what changed, from the same probes that said what was missing, asked of the
// same account. A group added to an account is in no running process's groups, and no command can
// put it there: only a new session can.
func reportAfter(account setupAccount, folder string, plan rootPlan) {
	fmt.Println()
	after, err := probeAs(account, folder)
	if err != nil {
		fail(1, err)
	}
	final, ready := renderSetup(after)
	fmt.Print(final)
	if plan.KVMUser != "" {
		fmt.Printf("\n%s must log out and back in for the kvm group to apply, and the gateway must be\nrestarted so it starts with that group\n", account.Name)
	}
	if !ready {
		fmt.Printf("\nstill not ready: this machine needs something root cannot give it\n")
		os.Exit(1)
	}
}

// stdinForTest is the terminal a person types a confirmation into; a test answers instead.
var stdinForTest io.Reader = os.Stdin

// confirm reads one answer. Anything but yes is no: a command that changes a machine should need
// a deliberate word, not a keystroke somebody typed on the way to something else.
func confirm(prompt string) bool {
	fmt.Print(prompt)
	reader := bufio.NewReader(stdinForTest)
	answer, err := reader.ReadString('\n')
	if err != nil && answer == "" {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(answer)) {
	case "y", "yes":
		return true
	}
	return false
}

// stepCount reads as a sentence for one step and for several: "1 step needs root" is the kind of
// sentence that makes a careful reader trust the rest less.
func stepCount(count int) string {
	if count == 1 {
		return "1 step needs"
	}
	return fmt.Sprintf("%d steps need", count)
}

func countSteps(plan rootPlan) int { return len(plan.actions()) }

// planFor is what the probes imply: which machine-level steps are missing, and for whom. It is
// the only place that decides, so the description a person reads and the commands root runs
// cannot disagree.
func planFor(report setupReport, who string) rootPlan {
	plan := rootPlan{
		Packages: missingPackages(report),
		Userns:   needsUserns(report),
		Tun:      report.TunErr != nil && !report.Container,
	}
	if len(plan.Packages) > 0 && slices.Contains(allowedManagers, report.PackageManager) {
		plan.Manager = report.PackageManager
	} else {
		// No package manager this command knows: the plan cannot carry it, and the printed list
		// says "install bubblewrap passt with your package manager" instead.
		plan.Packages = nil
	}
	// After the package decision: a plan this command cannot install a package with cannot bring
	// the profile either.
	plan.PastaProfile = needsPastaProfile(report, plan.Packages)
	if report.KVMErr != nil {
		plan.KVMUser = who
	}
	if report.LingerKnown && !report.Linger {
		plan.LingerUser = who
	}
	return plan
}

// needsUserns is the one machine-wide relaxation worth proposing. Only when the probe actually
// failed, and only on the machine that has the AppArmor restriction that causes it: inside a
// container the sysctl is not the answer, the container's own profile is.
func needsUserns(report setupReport) bool {
	return report.BwrapPath != "" && report.BwrapErr != nil && !report.BwrapVersionRefused && report.UsernsRestricted && !report.Container
}

// needsPastaProfile is the grant Ubuntu 26.04 needs and no earlier release does. The passt package
// ships an AppArmor profile for pasta whose only execute rule is `/{usr/,}bin/** Ux`, so pasta may
// start a program from those two directories and nothing else — and the first process it starts is
// acornd's supervisor, in the install folder. A machine whose probe passed is not given the step:
// the profile is not in the way there, and turning off a distribution's security profile for a
// problem it does not have is a change nobody asked for. A plan that installs passt carries the
// step anyway, because the package may bring the profile with it; whether it did is a question the
// step answers when it runs.
func needsPastaProfile(report setupReport, packages []string) bool {
	return (report.PastaProfile && report.PastaErr != nil) || slices.Contains(packages, "passt")
}

// containerAdvice explains what no command inside can fix. Empty when this is not a container, or
// when the container is not the reason anything is missing.
func containerAdvice(report setupReport) string {
	if !report.Container || (report.BwrapErr == nil || report.BwrapVersionRefused) && report.TunErr == nil {
		return ""
	}
	return "this looks like a container: a sandbox needs the container started with\n" +
		"  --security-opt seccomp=unconfined --device /dev/net/tun\n" +
		"which is a decision for whoever runs the container, not something acornd can change from inside."
}

// errNoEscalation is the machine where a password cannot be asked for: no sudo, or no terminal.
var errNoEscalation = errors.New("no way to ask for a password")

// escalate writes the plan, hands it to this same binary through sudo, and waits. sudo's own
// prompt is the password prompt: this never reads or passes a password.
func escalate(plan rootPlan) error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	sudo, err := findSudo()
	if err != nil {
		return errNoEscalation
	}
	if !terminalFor(os.Stdin) {
		// sudo would fail with "a terminal is required"; saying so before it tries is kinder.
		return errNoEscalation
	}
	dir, err := os.MkdirTemp("", "acornd-setup-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	path := filepath.Join(dir, "plan.json")
	payload, err := json.Marshal(plan)
	if err != nil {
		return err
	}
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		return err
	}
	fmt.Println()
	return runSudo(sudo, executable, "setup", "--privileged", "--plan", path)
}

// The three questions an escalation asks the machine, as variables: does sudo exist, is there a
// terminal to type a password into, and did the privileged half work. A test answers them, because
// the contract — a plan file at 0600, and the argv that hands it to root — is worth pinning and
// cannot be exercised for real without a password.
var (
	findSudo    = func() (string, error) { return exec.LookPath("sudo") }
	terminalFor = isTerminal
	runSudo     = func(name string, args ...string) error {
		command := exec.Command(name, args...)
		command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
		return command.Run()
	}
)

// setupReport is what the probes found. It is a value so that deciding, rendering, and the plan
// can be tested without a machine that has or lacks these things.
type setupReport struct {
	PackageManager      string
	BwrapPath           string
	BwrapVersion        string
	BwrapErr            error
	BwrapVersionRefused bool
	PastaPath           string
	PastaErr            error
	// TunErr is /dev/net/tun, opened the way pasta opens it.
	TunErr error
	// UsernsRestricted is the AppArmor gate that refuses unprivileged user namespaces on
	// Ubuntu 23.10 and later: the one machine-wide cause worth naming.
	UsernsRestricted bool
	// PastaProfile is whether this distribution ships the AppArmor profile Ubuntu 26.04 added for
	// pasta. The probe says whether it is in the way; this says whether turning it off is a step
	// this machine could need.
	PastaProfile bool
	// Container is whether this process is in one, which changes who can fix what.
	Container bool
	KVMErr    error
	// LingerKnown is false when this machine has no systemd for the user: not a problem, just a
	// question that does not apply.
	LingerKnown bool
	Linger      bool
	InstallDir  string
	InstallErr  error
}

// gatherSetup asks the drivers, which is the same code a start would run: a check here that
// passes while a start fails would be worse than no check.
func gatherSetup(dataDir string) setupReport {
	bubblewrap := bwrap.NewBwrap(dataDir)
	hypervisor := microsandbox.NewMicrosandbox(dataDir)
	bwrapErr := bubblewrap.Usable()
	report := setupReport{
		PackageManager:      packageManager(),
		BwrapPath:           bubblewrap.InstallDir(),
		BwrapVersion:        bubblewrap.Version(),
		BwrapErr:            bwrapErr,
		BwrapVersionRefused: errors.Is(bwrapErr, bwrap.ErrVersion),
		PastaErr:            bubblewrap.Egress(),
		TunErr:              tunDevice(),
		UsernsRestricted:    usernsRestricted(),
		PastaProfile:        pastaProfilePresent(),
		Container:           inContainer(),
		KVMErr:              hypervisor.Usable(),
	}
	if path, err := exec.LookPath("pasta"); err == nil {
		report.PastaPath = path
	}
	report.LingerKnown, report.Linger = lingering()
	report.InstallDir, report.InstallErr = installFolder()
	return report
}

// tunDevice opens /dev/net/tun the way pasta does, without creating an interface: presence and
// permission are the question, and opening them is how the kernel answers it.
func tunDevice() error {
	device, err := os.OpenFile("/dev/net/tun", os.O_RDWR, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return errors.New("/dev/net/tun is missing: pasta builds the sandbox's network from it")
		}
		if errors.Is(err, os.ErrPermission) {
			return errors.New("/dev/net/tun is not usable by this user: pasta builds the sandbox's network from it")
		}
		return fmt.Errorf("/dev/net/tun: %w", err)
	}
	_ = device.Close()
	return nil
}

// usernsRestricted reads the switch Ubuntu 23.10 added. A machine without the file is not
// restricted, which is every other distribution.
func usernsRestricted() bool {
	payload, err := os.ReadFile("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
	return err == nil && strings.TrimSpace(string(payload)) == "1"
}

// pastaProfilePresent reports whether the distribution ships the profile, which is a question about
// the files and not about whether it works: the probe answers that one.
func pastaProfilePresent() bool {
	_, err := os.Stat(pastaAppArmor.profile)
	return err == nil
}

// inContainer reports whether this process is in one. It is not an identity check — it is enough
// to know that the kernel's policy here belongs to somebody else.
func inContainer() bool {
	for _, path := range []string{"/run/.containerenv", "/.dockerenv"} {
		if _, err := os.Stat(path); err == nil {
			return true
		}
	}
	payload, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return false
	}
	text := string(payload)
	for _, marker := range []string{"docker", "kubepods", "libpod", "lxc", "containerd"} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

// renderSetup is the table a person reads: what works, what does not, and what it means.
func renderSetup(report setupReport) (string, bool) {
	var out strings.Builder
	out.WriteString("sandbox engines on this machine\n\n")
	ok := renderBwrap(&out, report)
	renderHypervisor(&out, report)
	renderLinger(&out, report)
	renderInstall(&out, report)
	out.WriteString("\n")
	writeVerdict(&out, report, ok)
	return out.String(), ok
}

// renderBwrap is the engine this install runs on, and the two things it needs that a distribution
// does not always provide. False means a sandbox cannot boot here.
func renderBwrap(out *strings.Builder, report setupReport) bool {
	if report.BwrapPath == "" {
		fmt.Fprintf(out, "  %s  bubblewrap        %s\n", mark(false), describePath(report.BwrapPath, report.BwrapVersion))
		return false
	}
	usable := report.BwrapErr == nil
	if report.BwrapVersionRefused {
		fmt.Fprintf(out, "  %s  bubblewrap        %s\n", mark(false), describePath(report.BwrapPath, report.BwrapVersion))
		fmt.Fprintf(out, "  %s  bubblewrap version %s\n", mark(false), describe(false, "", report.BwrapErr))
	} else {
		fmt.Fprintf(out, "  %s  bubblewrap        %s\n", mark(true), describePath(report.BwrapPath, report.BwrapVersion))
		fmt.Fprintf(out, "  %s  user namespaces   %s\n", mark(usable), describe(usable, "a sandbox can boot here", report.BwrapErr))
	}
	pasta := report.PastaErr == nil
	fmt.Fprintf(out, "  %s  sandbox network   %s\n", mark(pasta), describe(pasta, describePath(report.PastaPath, ""), pastaProblem(report)))
	if report.PastaProfile && !pasta {
		fmt.Fprintf(out, "  %s  pasta profile      %s\n", mark(false), "the passt package's AppArmor profile lets pasta start only /usr/bin and /bin, and acornd's supervisor is in neither")
	}
	if report.TunErr != nil && !pasta {
		fmt.Fprintf(out, "  %s  tun device        %s\n", mark(false), report.TunErr)
	}
	return usable && pasta
}

// renderHypervisor is the other engine: a machine without /dev/kvm still runs workspaces, on
// bubblewrap, which is why this is a note rather than a failure. The reason is kept so a device
// that is there and unreadable still names its group or its permission bits, not just "not
// available".
func renderHypervisor(out *strings.Builder, report setupReport) {
	if report.KVMErr == nil {
		fmt.Fprintf(out, "  %s  hypervisor        /dev/kvm is readable\n", mark(true))
		return
	}
	fmt.Fprintf(out, "  -  hypervisor        not available: %s; only the microVM engine needs it\n", describe(false, "", report.KVMErr))
}

func renderLinger(out *strings.Builder, report setupReport) {
	if !report.LingerKnown {
		return
	}
	fmt.Fprintf(out, "  %s  autostart         %s\n", mark(report.Linger), describe(report.Linger, "this user's services survive logout", errors.New("this user's services stop when the session ends")))
}

func renderInstall(out *strings.Builder, report setupReport) {
	updatable := report.InstallErr == nil
	fmt.Fprintf(out, "  %s  install folder    %s\n", mark(updatable), describe(updatable, report.InstallDir+" is writable, so self-update works", report.InstallErr))
}

// writeVerdict is the sentence at the end: what this machine will run, and the two things that no
// command can fix when they are what is missing.
func writeVerdict(out *strings.Builder, report setupReport, ok bool) {
	if ok {
		out.WriteString("this machine runs workspaces on bubblewrap")
		if report.KVMErr != nil {
			out.WriteString("; the microVM engine needs the hypervisor step")
		}
		out.WriteString(".\n")
	}
	if report.BwrapVersionRefused {
		out.WriteString("\nthis bubblewrap cannot run acornd's sandbox. Install bubblewrap 0.12.0 or newer from the\n" +
			"distribution, or build 0.13.1 from upstream source. Ubuntu 26.04 ships 0.11.1, which is\n" +
			"refused until its package is updated; Debian 13 ships 0.12.0.\n")
	}
	if report.UsernsRestricted && report.BwrapErr != nil && !report.BwrapVersionRefused && !report.Container {
		out.WriteString("\nthis machine restricts unprivileged user namespaces (Ubuntu 23.10 and later do).\n" +
			"allowing them is a machine-wide change; the alternative is an AppArmor profile for the\n" +
			"bubblewrap binary, which the distribution's own package ships.\n")
	}
}

// pastaProblem prefers the device over the packet: pasta's own message says it could not make a
// namespace, which is true but not the cause when the tun node is what is missing.
func pastaProblem(report setupReport) error {
	if report.PastaErr != nil && report.TunErr != nil {
		return report.TunErr
	}
	return report.PastaErr
}

// printedFixes are the same steps as copy-pasteable commands, for a machine where nobody can
// escalate: no sudo, no terminal.
func printedFixes(report setupReport, userName string) []string {
	plan := planFor(report, userName)
	var fixes []string
	for _, action := range plan.actions() {
		switch {
		case action.Run != nil:
			fixes = append(fixes, "sudo "+strings.Join(action.Run, " "))
		case action.File != "":
			fixes = append(fixes, fmt.Sprintf("sudo sh -c 'printf %s > %s'", shellQuote(action.Write), action.File))
		case action.PastaProfile:
			// Guarded: a distribution that ships no profile needs neither command, and a dangling
			// symlink is not a fix.
			fixes = append(fixes, fmt.Sprintf("if [ -f %s ]; then sudo ln -sf %s %s/%s && sudo apparmor_parser -R %s; fi",
				pastaAppArmor.profile, pastaAppArmor.profile, pastaAppArmor.disable, filepath.Base(pastaAppArmor.profile), pastaAppArmor.profile))
		}
	}
	fixesForPackages := report.BwrapPath == "" || report.PastaPath == ""
	if len(plan.Packages) == 0 && fixesForPackages {
		fixes = append(fixes, fmt.Sprintf("install %s with this distribution's package manager", strings.Join(missingPackages(report), " ")))
	}
	if report.BwrapVersionRefused {
		fixes = append(fixes, "install bubblewrap 0.12.0 or newer from your distribution, or build 0.13.1 from upstream source (Ubuntu 26.04 ships 0.11.1)")
	}
	if report.InstallErr != nil {
		fixes = append(fixes, "reinstall into a folder you own: sh scripts/install.sh --dir ~/.acornd/bin")
	}
	return fixes
}

func missingPackages(report setupReport) []string {
	var names []string
	if report.BwrapPath == "" {
		names = append(names, "bubblewrap")
	}
	if report.PastaPath == "" {
		names = append(names, "passt")
	}
	return names
}

// shellQuote is what makes a printed heredoc-safe command a command and not a shell surprise.
func shellQuote(text string) string {
	return "'" + strings.ReplaceAll(text, "'", `'"'"'`) + "'"
}

// packageManager is the command that installs a package here, from the distribution's own file.
// An unknown distribution gets no guess: the caller says so rather than inventing a command.
func packageManager() string {
	if manager := managerFromRelease(); manager != "" {
		return manager
	}
	for _, manager := range []string{"apt-get", "dnf", "pacman", "apk"} {
		if _, err := exec.LookPath(manager); err == nil {
			return manager
		}
	}
	return "install-with-your-package-manager"
}

// managerFromRelease reads the distribution's own file: the family it names decides between apt
// and dnf on a machine where both are installed.
func managerFromRelease() string {
	file, err := os.Open("/etc/os-release")
	if err != nil {
		return ""
	}
	defer func() { _ = file.Close() }()
	values := map[string]string{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		key, value, found := strings.Cut(scanner.Text(), "=")
		if found {
			values[key] = strings.Trim(value, `"`)
		}
	}
	for _, candidate := range []string{values["ID"], values["ID_LIKE"]} {
		if manager := managerForFamily(candidate); manager != "" {
			return manager
		}
	}
	return ""
}

func managerForFamily(family string) string {
	switch {
	case strings.Contains(family, "debian"), strings.Contains(family, "ubuntu"):
		return "apt-get"
	case strings.Contains(family, "fedora"), strings.Contains(family, "rhel"), strings.Contains(family, "centos"):
		return "dnf"
	case strings.Contains(family, "arch"):
		return "pacman"
	case strings.Contains(family, "alpine"):
		return "apk"
	}
	return ""
}

// installArgs is how one package manager says "install these, do not ask".
func installArgs(manager string) []string {
	switch manager {
	case "apt-get", "dnf":
		return []string{"install", "-y"}
	case "pacman":
		return []string{"-S", "--noconfirm"}
	case "apk":
		return []string{"add"}
	default:
		return []string{"install"}
	}
}

// lingering reports whether this user's services outlive a logout. A machine without systemd for
// the user answers "not applicable" rather than "no".
func lingering() (known, on bool) {
	current, err := user.Current()
	if err != nil {
		return false, false
	}
	if _, err := exec.LookPath("loginctl"); err != nil {
		return false, false
	}
	out, err := exec.Command("loginctl", "show-user", current.Username, "--property=Linger").Output()
	if err != nil {
		return false, false
	}
	return true, strings.Contains(string(out), "Linger=yes")
}

// installFolder reports whether this binary can be replaced: an update writes next to it, so a
// root-owned folder makes self-update a refusal rather than a surprise at swap time.
func installFolder() (string, error) {
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(executable)
	probe, err := os.CreateTemp(dir, ".acornd-setup-*")
	if err != nil {
		return dir, fmt.Errorf("%s is not writable by this user, so the update is refused before it downloads", dir)
	}
	_ = probe.Close()
	_ = os.Remove(probe.Name())
	return dir, nil
}

// mark is the two-character column that makes a list scannable: yes, no, or not applicable.
func mark(ok bool) string {
	if ok {
		return "ok"
	}
	return "no"
}

func describe(ok bool, good string, problem error) string {
	if ok {
		return good
	}
	if problem == nil {
		return "missing"
	}
	// The driver's refusal begins with its own classification ("sandbox unavailable: "), which is
	// noise in a row that already says "no".
	return strings.TrimPrefix(problem.Error(), "sandbox unavailable: ")
}

func describePath(path, version string) string {
	if path == "" {
		return "not installed"
	}
	if version == "" {
		return path
	}
	return path + " (" + version + ")"
}

// logf is the one place this command writes to stderr, so a test can read it without a log
// package's timestamps in the middle of a sentence.
func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
}
