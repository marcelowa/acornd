package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
)

func setupOutput(t *testing.T, out string) (code, link string) {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 2 {
		t.Fatalf("setup-code printed %d lines (%q), want the code and the fragment link", len(lines), out)
	}
	return lines[0], lines[1]
}

// The command prints the code in four groups plus the fragment link the page reads, and every
// note stays on stderr so a pipe cannot become part of a credential.
func TestTheSetupCodeCommandPrintsTheCodeAndFragmentLink(t *testing.T) {
	dir := t.TempDir()
	var out, notes strings.Builder
	if err := printSetupCode(&out, &notes, dir, false, false); err != nil {
		t.Fatalf("print: %v", err)
	}
	fromFile, err := identity.ReadSetupCode(dir)
	if err != nil {
		t.Fatalf("the command printed no code: %v", err)
	}
	code, link := setupOutput(t, out.String())
	if code != identity.DisplayLinkToken(fromFile) {
		t.Errorf("printed code %q, want grouped %q", code, identity.DisplayLinkToken(fromFile))
	}
	if link != "/setup#"+identity.NormalizeLinkToken(fromFile) {
		t.Errorf("printed link %q, want the fragment link for the stored code", link)
	}
	if strings.Contains(link, "?") {
		t.Errorf("the setup link put the code in a query: %q", link)
	}
	if !strings.Contains(notes.String(), "had no setup code") {
		t.Errorf("minting a credential said nothing about it: %q", notes.String())
	}
}

// Rotation is the one operation on a code that has to be observable: the printed value is the new one,
// the old one stops matching, and the second run does not announce a mint.
func TestTheSetupCodeCommandRotates(t *testing.T) {
	dir := t.TempDir()
	var first, notes strings.Builder
	if err := printSetupCode(&first, &notes, dir, false, false); err != nil {
		t.Fatalf("print: %v", err)
	}
	firstCode, _ := setupOutput(t, first.String())
	var second strings.Builder
	if err := printSetupCode(&second, &notes, dir, true, false); err != nil {
		t.Fatalf("rotate: %v", err)
	}
	secondCode, secondLink := setupOutput(t, second.String())
	if firstCode == secondCode {
		t.Fatal("rotation printed the same code")
	}
	fromFile, err := identity.ReadSetupCode(dir)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if fromFile != secondCode {
		t.Errorf("the install holds %q, want the printed new code", fromFile)
	}
	if secondLink != "/setup#"+identity.NormalizeLinkToken(fromFile) {
		t.Errorf("rotation printed link %q, want the new code's fragment", secondLink)
	}
	if !strings.Contains(notes.String(), "previous setup code no longer works") {
		t.Errorf("rotation did not say the old code stopped: %q", notes.String())
	}
}

// An install whose code file predates the sixteen-character change still prints its old grouped
// code and a fragment link that normalizes to the same value.
func TestTheSetupCodeCommandKeepsAnOldEightCharacterCode(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, identity.SetupCodeFile), []byte("abcd-efgh\n"), 0o600); err != nil {
		t.Fatalf("write old code: %v", err)
	}
	var out, notes strings.Builder
	if err := printSetupCode(&out, &notes, dir, false, false); err != nil {
		t.Fatalf("print old: %v", err)
	}
	code, link := setupOutput(t, out.String())
	if code != "ABCD-EFGH" {
		t.Errorf("old code printed %q, want ABCD-EFGH", code)
	}
	if link != "/setup#ABCDEFGH" {
		t.Errorf("old code link = %q, want /setup#ABCDEFGH", link)
	}
}

// Disabling says where the way in went instead: the install token is on the same form, so a person who
// removed the code is not locked out (ADR 0036 §3).
func TestTheSetupCodeCommandDisables(t *testing.T) {
	dir := t.TempDir()
	if _, err := identity.RotateSetupCode(dir); err != nil {
		t.Fatalf("rotate: %v", err)
	}
	var out, notes strings.Builder
	if err := printSetupCode(&out, &notes, dir, false, true); err != nil {
		t.Fatalf("disable: %v", err)
	}
	if out.String() != "" {
		t.Errorf("disabling printed a code: %q", out.String())
	}
	if _, err := identity.ReadSetupCode(dir); !errors.Is(err, identity.ErrNoSetupCode) {
		t.Fatalf("the code survived: %v", err)
	}
	if !strings.Contains(notes.String(), "acornd token") {
		t.Errorf("disabling did not say how to sign in: %q", notes.String())
	}
}

// Two answers to one command is a typo, and a command that silently picked one would hide it.
func TestTheSetupCodeCommandRefusesBothFlags(t *testing.T) {
	if err := printSetupCode(&strings.Builder{}, &strings.Builder{}, t.TempDir(), true, true); err == nil {
		t.Fatal("rotate and disable together were accepted")
	}
}

// claimBook is a book in dir with an admin, so the install has an owner.
func claimBook(t *testing.T, dir string) {
	t.Helper()
	book, err := people.Open(layout.People(dir))
	if err != nil {
		t.Fatalf("open book: %v", err)
	}
	if _, err := book.Claim("marcelo@example.com", "Marcelo"); err != nil {
		t.Fatalf("claim: %v", err)
	}
}

// The lines a person needs: where to claim this install with the code as a URL fragment, plus the
// typed code in four groups. It is empty once somebody owns the install or the code is gone.
func TestSetupLine(t *testing.T) {
	fresh := func(t *testing.T) string {
		t.Helper()
		dir := t.TempDir()
		if _, err := identity.RotateSetupCode(dir); err != nil {
			t.Fatalf("rotate: %v", err)
		}
		return dir
	}
	claimedDir := func(t *testing.T) string {
		t.Helper()
		dir := fresh(t)
		claimBook(t, dir)
		return dir
	}
	cases := []struct {
		name    string
		dir     func(*testing.T) string
		address string
		want    string
	}{
		{
			name:    "a wildcard bind is shown on loopback",
			dir:     fresh,
			address: "0.0.0.0:7777",
			want:    "http://127.0.0.1:7777/setup#",
		},
		{
			name:    "an address a person can open is shown as itself",
			dir:     fresh,
			address: "192.0.2.10:7777",
			want:    "http://192.0.2.10:7777/setup#",
		},
		{
			name:    "an install somebody owns has nothing to claim",
			dir:     claimedDir,
			address: "127.0.0.1:7777",
			want:    "",
		},
		{
			name:    "no code is nothing to print",
			dir:     func(t *testing.T) string { return t.TempDir() },
			address: "127.0.0.1:7777",
			want:    "",
		},
		{
			name:    "an address that is not one prints nothing",
			dir:     fresh,
			address: "not-an-address",
			want:    "",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := test.dir(t)
			got := setupLine(dir, test.address)
			if test.want == "" {
				if got != "" {
					t.Fatalf("setupLine = %q, want no line", got)
				}
				return
			}
			stored, err := identity.ReadSetupCode(dir)
			if err != nil {
				t.Fatalf("read code: %v", err)
			}
			token := identity.NormalizeLinkToken(stored)
			display := identity.DisplayLinkToken(stored)
			if !strings.Contains(got, test.want+token) {
				t.Fatalf("setupLine = %q, want it to contain %q", got, test.want+token)
			}
			if !strings.Contains(got, display) {
				t.Errorf("setupLine did not print the grouped code %q: %q", display, got)
			}
			if strings.Contains(got, "?code=") {
				t.Errorf("setupLine kept the old query link: %q", got)
			}
		})
	}
}

// The parent of a detached run mints the code before the child can, and an install somebody owns gets
// none: the code is refused the moment an admin exists (ADR 0036 §3).
func TestEnsureSetupCode(t *testing.T) {
	fresh := t.TempDir()
	ensureSetupCode(fresh)
	if _, err := identity.ReadSetupCode(fresh); err != nil {
		t.Fatalf("a fresh install got no code: %v", err)
	}
	claimed := t.TempDir()
	claimBook(t, claimed)
	ensureSetupCode(claimed)
	if _, err := identity.ReadSetupCode(claimed); !errors.Is(err, identity.ErrNoSetupCode) {
		t.Fatalf("a claimed install got a code nobody can use: %v", err)
	}
}
