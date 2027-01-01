package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/remote"
)

// `remote apply --hostname console --zone acornd.app` completes the label before anything is created, and says the
// name it made: the door answers on console.acornd.app, and a person should read that rather than discover it in
// remote.json afterwards (ADR 0036 §6).
func TestApplyingALabelSaysTheNameItBecame(t *testing.T) {
	cases := []struct {
		name, input, zone, hostname, want string
	}{
		{name: "a label", input: "console", zone: "acornd.app", hostname: "console.acornd.app", want: "console.acornd.app"},
		{name: "a whole name", input: "console.acornd.app", zone: "acornd.app", hostname: "console.acornd.app"},
		{name: "a capital", input: "Console", zone: "acornd.app", hostname: "console.acornd.app", want: "console.acornd.app"},
		{name: "a pasted url", input: "https://console.acornd.app/", zone: "acornd.app", hostname: "console.acornd.app", want: "console.acornd.app"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			// The whole point of the pair: what the command applies is what the command says.
			hostname, err := remote.Hostname(test.input, test.zone)
			if err != nil {
				t.Fatalf("hostname: %v", err)
			}
			if hostname != test.hostname {
				t.Fatalf("the command would apply %q, want %q", hostname, test.hostname)
			}
			line := completionLine(test.input, test.zone, hostname)
			if test.want == "" {
				if line != "" {
					t.Errorf("a name that needed no completion was announced: %q", line)
				}
				return
			}
			if !strings.Contains(line, test.want) || !strings.Contains(line, test.zone) {
				t.Errorf("the line %q does not name both %q and the zone %q", line, test.want, test.zone)
			}
		})
	}
}

// The one manual cleanup sentence is printed as itself, with the Cloudflare dashboard path a person must follow,
// rather than wrapped in a step line or replaced by the token-bearing API error.
func TestTheManualCleanupSentenceIsPrintedPlainly(t *testing.T) {
	var out bytes.Buffer
	printSteps(&out, []remote.Step{
		{Name: "tunnel", Detail: "acornd-console"},
		{Name: "manual step", Detail: remote.ManualAccessCleanup},
	})
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("printed %d lines, want 2: %q", len(lines), out.String())
	}
	if lines[1] != remote.ManualAccessCleanup {
		t.Errorf("manual line = %q, want the one sentence", lines[1])
	}
	for _, want := range []string{"Cloudflare dashboard", "Zero Trust", "Access → Applications", "Access → Groups"} {
		if !strings.Contains(lines[1], want) {
			t.Errorf("the manual sentence does not name %q: %q", want, lines[1])
		}
	}
}

// cloudflare answers an apply from memory. failDNS is the run that dies after the tunnel was made.
type cloudflare struct {
	remote.API
	failDNS error
}

func (c cloudflare) Tunnels(context.Context, string) ([]remote.Tunnel, error) { return nil, nil }
func (c cloudflare) CreateTunnel(_ context.Context, _, name string) (remote.Tunnel, error) {
	return remote.Tunnel{ID: "tunnel-1", Name: name}, nil
}
func (c cloudflare) TunnelToken(context.Context, string, string) (string, error) {
	return "token-1", nil
}
func (c cloudflare) TunnelRoute(context.Context, string, string) (remote.Route, error) {
	return remote.Route{}, nil
}
func (c cloudflare) SetTunnelIngress(context.Context, string, string, string, string) error {
	return nil
}
func (c cloudflare) DNSRecords(context.Context, string, string) ([]remote.DNSRecord, error) {
	return nil, c.failDNS
}
func (c cloudflare) CreateCNAME(_ context.Context, _, hostname, target string) (remote.DNSRecord, error) {
	return remote.DNSRecord{ID: "record-1", Name: hostname, Content: target}, nil
}

// What an apply made is written even when it fails, because those ids are what the next run resumes
// from instead of making a second tunnel.
func TestAnApplyKeepsWhatItMade(t *testing.T) {
	desire := remote.Desired{Hostname: "console.acornd.app", ZoneID: "zone-1", AccountID: "account-1"}
	refused := errors.New("dns refused")

	dir := t.TempDir()
	if _, _, err := applyDesire(t.Context(), dir, desire, remote.Setup{}, cloudflare{failDNS: refused}); !errors.Is(err, refused) {
		t.Fatalf("apply = %v, want the refusal", err)
	}
	saved, err := remote.Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if saved.State.TunnelID != "tunnel-1" || saved.State.DNSRecordID != "" {
		t.Fatalf("saved %+v, want the tunnel and no record", saved.State)
	}

	state, steps, err := applyDesire(t.Context(), dir, desire, saved, cloudflare{})
	if err != nil || !state.Ready() {
		t.Fatalf("resume = %+v, %v; want a ready state", state, err)
	}
	var out bytes.Buffer
	printSteps(&out, append(steps, remote.Step{Name: "access cleanup", Detail: "one application"}, remote.Step{Name: "dns", Moved: true}))
	for _, want := range []string{"created  ", "removed  access cleanup (one application)", "pointed  dns"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("the steps do not say %q:\n%s", want, out.String())
		}
	}
	if saved, err = remote.Load(dir); err != nil || !saved.State.Ready() {
		t.Fatalf("saved %+v (%v), want a ready record", saved.State, err)
	}

	// A record that cannot be written is said, together with what else went wrong.
	missing := filepath.Join(dir, "a-file")
	if err := os.WriteFile(missing, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := applyDesire(t.Context(), missing, desire, remote.Setup{}, cloudflare{}); err == nil || !strings.Contains(err.Error(), "could not be written") {
		t.Errorf("apply = %v, want the write failure", err)
	}
	if _, _, err := applyDesire(t.Context(), missing, desire, remote.Setup{}, cloudflare{failDNS: refused}); !errors.Is(err, refused) {
		t.Errorf("apply = %v, want both failures", err)
	}
}
