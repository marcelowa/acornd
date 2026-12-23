package main

import (
	"bytes"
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
