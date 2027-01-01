// Remote access: the Cloudflare Tunnel that carries a browser to this console. See docs/adr/0033-remote-access.md.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/remote"
)

func remoteCommand(argv []string) {
	if len(argv) > 0 {
		switch argv[0] {
		case "status":
			remoteStatus(argv[1:])
			return
		case "apply":
			remoteApply(argv[1:])
			return
		case "help", "-h", "--help":
			remoteUsage(os.Stdout)
			return
		}
	}
	remoteUsage(os.Stderr)
	os.Exit(2)
}

func remoteUsage(w *os.File) {
	fmt.Fprint(w, `usage: acornd remote <command>

  status                  what this install recorded, and whether it is ready
  apply --zone DOMAIN     make Cloudflare carry traffic to this install, for --hostname HOST
                          --token T, or ACORND_CLOUDFLARE_TOKEN

The hostname is a label (console) or a whole name (console.acornd.app): a label is
completed with the zone, and a name in another zone is refused. The zone is the one
the record and the tunnel belong to.

The API token needs Account · Cloudflare Tunnel · Edit and Zone · DNS · Edit.
Its tunnel ids are written to remote.json in the install folder, so a second apply
creates nothing and a run that died halfway resumes. The token is used and dropped,
never stored. Old Cloudflare Access resources recorded by an older version are
removed when the token allows it; otherwise the apply names the dashboard step.
`)
}

func remoteStatus(argv []string) {
	flags := flag.NewFlagSet("remote status", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder (default: ~/.acornd)")
	if err := parseFlagsOnly(flags, argv); err != nil {
		os.Exit(2)
	}
	dir, err := resolveDataDir(*dataDir)
	if err != nil {
		logFatal(err)
	}
	setup, err := remote.Load(dir)
	if err != nil {
		logFatal(err)
	}
	if !setup.Configured() {
		fmt.Println("no remote access yet: `acornd remote apply --zone DOMAIN --hostname HOST` sets it up")
		return
	}
	rows := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintf(rows, "hostname\t%s\n", setup.Desired.Hostname)
	fmt.Fprintf(rows, "zone\t%s\n", setup.Desired.ZoneID)
	fmt.Fprintf(rows, "account\t%s\n", setup.Desired.AccountID)
	for _, line := range []struct{ name, value string }{
		{"tunnel", setup.State.TunnelID},
		{"dns record", setup.State.DNSRecordID},
	} {
		value := line.value
		if value == "" {
			value = "missing"
		}
		fmt.Fprintf(rows, "%s\t%s\n", line.name, value)
	}
	fmt.Fprintf(rows, "updated\t%s\n", setup.Updated)
	if err := rows.Flush(); err != nil {
		logFatal(err)
	}
	if !setup.State.Ready() {
		fmt.Println("\nnot ready: run `acornd remote apply` again once the missing pieces can be made")
	}
}

func remoteApply(argv []string) {
	flags := flag.NewFlagSet("remote apply", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder (default: ~/.acornd)")
	hostname := flags.String("hostname", "", "the hostname the console answers on")
	zoneName := flags.String("zone", "", "the Cloudflare zone the hostname belongs to")
	token := flags.String("token", "", "the Cloudflare API token (default: ACORND_CLOUDFLARE_TOKEN)")
	if err := parseFlagsOnly(flags, argv); err != nil {
		os.Exit(2)
	}
	dir, err := resolveDataDir(*dataDir)
	if err != nil {
		logFatal(err)
	}
	if *hostname == "" || *zoneName == "" {
		logFatal(fmt.Errorf("remote apply needs --hostname and --zone"))
	}
	// A label is completed with the zone before anything is created, and a name in another zone is refused here
	// rather than by Cloudflare halfway through an apply (ADR 0036 §6). Desired.Validate is still the last word.
	name, err := remote.Hostname(*hostname, *zoneName)
	if err != nil {
		logFatal(err)
	}
	if line := completionLine(*hostname, *zoneName, name); line != "" {
		fmt.Println(line)
	}
	apiToken := *token
	if apiToken == "" {
		apiToken = os.Getenv("ACORND_CLOUDFLARE_TOKEN")
	}
	if apiToken == "" {
		logFatal(remote.ErrNoToken)
	}

	// A command that changes somebody else's account stops when the admin presses Ctrl-C, and the apply reads
	// the same context so a cancelled run does not keep creating things.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := applyRemote(ctx, dir, name, *zoneName, apiToken); err != nil {
		logFatal(err)
	}
}

// completionLine is what an apply says when the name it applies is not the string it was given: the person typed
// console, and the tunnel answers on console.acornd.app, which they should read rather than discover in remote.json
// afterwards.
func completionLine(input, zone, hostname string) string {
	if strings.EqualFold(strings.TrimSpace(input), hostname) {
		return ""
	}
	return fmt.Sprintf("acornd: --hostname %s is completed with the zone %s to %s", strings.TrimSpace(input), zone, hostname)
}

// applyRemote is the whole of the work, so the command above is flags and one failure path.
func applyRemote(ctx context.Context, dir, hostname, zoneName, apiToken string) error {
	setup, err := remote.Load(dir)
	if err != nil {
		return err
	}
	client := &remote.Client{Token: apiToken}
	zone, err := client.ZoneByName(ctx, zoneName)
	if err != nil {
		return err
	}
	desire := remote.Desired{Hostname: hostname, ZoneID: zone.ID, AccountID: zone.Account}
	_, steps, applyErr := applyDesire(ctx, dir, desire, setup, client)
	if applyErr != nil {
		return fmt.Errorf("%w (the ids it made are kept; run it again to finish)", applyErr)
	}
	printSteps(os.Stdout, steps)
	fmt.Printf("\n%s now reaches this machine through the tunnel; restart acornd to start it\n", desire.Hostname)
	return nil
}

// printSteps writes the apply's work in its own words. A cleanup this token could not do is printed as the
// manual sentence itself, not wrapped in a step line, because the person reading it has to act on it.
func printSteps(out io.Writer, steps []remote.Step) {
	for _, step := range steps {
		switch step.Name {
		case "manual step":
			fmt.Fprintln(out, step.Detail)
		case "access cleanup":
			fmt.Fprintf(out, "removed  %s%s\n", step.Name, stepDetail(step))
		default:
			fmt.Fprintf(out, "%-8s %s%s\n", stepVerb(step), step.Name, stepDetail(step))
		}
	}
}

// applyDesire is the work an apply does once the zone is resolved: make the account match the desire, write what
// it made, and hand back the steps it took.
func applyDesire(
	ctx context.Context,
	dir string,
	desire remote.Desired,
	setup remote.Setup,
	api remote.API,
) (remote.State, []remote.Step, error) {
	state, steps, applyErr := (&remote.Provisioner{API: api}).Apply(ctx, desire, setup.State, setup.Legacy)
	// Written whatever happened: what an apply made before it failed is the ids a resume reads instead of
	// starting over, and losing them is how a second tunnel appears.
	if err := remote.Save(dir, remote.Setup{Desired: desire, State: state}, time.Now()); err != nil {
		if applyErr != nil {
			return state, steps, fmt.Errorf("%w (and the ids it made could not be written: %w)", applyErr, err)
		}
		return state, steps, fmt.Errorf("the ids the apply made could not be written: %w", err)
	}
	return state, steps, applyErr
}

// stepVerb is what happened to one piece, in a word a person reads rather than decodes.
func stepVerb(step remote.Step) string {
	if step.Created {
		return "created"
	}
	if step.Moved {
		return "pointed"
	}
	return "kept"
}

func stepDetail(step remote.Step) string {
	if step.Detail == "" {
		return ""
	}
	return " (" + step.Detail + ")"
}
