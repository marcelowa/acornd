// The token that proves the admin to their own console, and the door a run requires.
package main

import (
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/httpapi"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/remote"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// tokenCommand prints the install's token, minting one on first use.
//
// The value goes to stdout so it can be piped, and everything else goes to stderr: a command whose
// output is a credential must not mix a note into it.
func tokenCommand(argv []string) {
	flags := flag.NewFlagSet("token", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the acornd folder (default: ~/.acornd)")
	rotate := flags.Bool("rotate", false, "mint a new token; the old one stops working at once")
	if err := parseFlagsOnly(flags, argv); err != nil {
		os.Exit(2)
	}
	dir, err := resolveDataDir(*dataDir)
	if err != nil {
		logFatal(err)
	}
	if err := printToken(os.Stdout, os.Stderr, dir, *rotate); err != nil {
		logFatal(err)
	}
}

// printToken is the command's whole job in a function a test can call: the token on stdout, so it can be
// piped, and every note on stderr, so a pipe never becomes part of a credential.
func printToken(out, notes io.Writer, dir string, rotate bool) error {
	if rotate {
		token, err := identity.RotateToken(dir)
		if err != nil {
			return err
		}
		fmt.Fprintln(notes, "acornd: the previous token no longer works")
		fmt.Fprintln(out, token)
		return nil
	}
	token, minted, err := identity.EnsureToken(dir)
	if err != nil {
		return err
	}
	if minted {
		// Said out loud, because the file appearing is otherwise a credential nobody asked for.
		fmt.Fprintln(notes, "acornd: this install had no token; a new one is in the install folder")
	}
	fmt.Fprintln(out, token)
	return nil
}

// openGate builds what this run admits by: the door that proves who is calling, the book of people it must
// then know, and the device sessions it looks cookies up in.
//
// The book is opened on every install so the console sets itself up: no admin means setup mode, an admin means
// the door, and the mode is read per request so claiming takes effect without a restart (ADR 0036 §3). The door
// is always the install token and the edge's session cookie; remote access only changes where the listener binds.
func openGate(dir, host string) (httpapi.Gate, error) {
	setup, err := remote.Load(dir)
	if err != nil {
		return httpapi.Gate{}, err
	}
	if err := checkLoopback(setup, host); err != nil {
		return httpapi.Gate{}, err
	}
	if err := ensureInstallToken(dir); err != nil {
		return httpapi.Gate{}, err
	}
	book, err := openInstallBook(dir)
	if err != nil {
		return httpapi.Gate{}, err
	}
	// Device sessions live beside the book in the install folder, which no sandbox mounts, so the edge
	// can revoke one device's record without the token ever leaving the browser (plan D5).
	sessionStore, err := sessions.Open(layout.Sessions(dir))
	if err != nil {
		return httpapi.Gate{}, err
	}
	// What this boot started, so the remote screen can say whether a restart is needed to start the tunnel or
	// bind loopback after an apply.
	remoteActive := setup.Configured() && strings.TrimSpace(setup.State.TunnelToken) != ""
	return httpapi.Gate{
		Door: identity.Token{Dir: dir}, People: book, Sessions: sessionStore, Dir: dir,
		RemoteActive: remoteActive, RemoteTunnelID: setup.State.TunnelID, RunHost: recordedHost(dir),
	}, nil
}

// checkLoopback keeps a tunnel install on loopback: cloudflared forwards to 127.0.0.1, and a listener on every
// interface would answer without the tunnel. Without a tunnel the default stays every interface.
func checkLoopback(setup remote.Setup, host string) error {
	if !setup.Configured() || host == "" || loopback(host) {
		return nil
	}
	return fmt.Errorf("remote access is configured, so the console listens on loopback only, and --host %q is not one: bind 127.0.0.1 and reach it through the tunnel", host)
}

// ensureInstallToken mints the install token on first boot; the CLI reads it, and the browser can use it for the
// admin break-glass sign-in (ADR 0036 §3, plan D5). Every install has one, door or no door.
func ensureInstallToken(dir string) error {
	if _, minted, err := identity.EnsureToken(dir); err != nil {
		return err
	} else if minted {
		fmt.Fprintln(os.Stderr, "acornd: this install had no token; `acornd token` prints the new one")
	}
	return nil
}

// openInstallBook opens the people file and gives a fresh install the setup code it is claimed with on first boot
// (ADR 0036 §3). Failing here is the boot being unable to write its own folder, which every other file in it
// would also fail.
func openInstallBook(dir string) (*people.Book, error) {
	book, err := people.Open(layout.People(dir))
	if err != nil {
		return nil, err
	}
	if _, claimed, err := book.Admin(); err != nil {
		return nil, err
	} else if !claimed {
		if _, _, err := identity.EnsureSetupCode(dir); err != nil {
			return nil, err
		}
	}
	return book, nil
}

func loopback(host string) bool {
	if host == "localhost" {
		return true
	}
	address := net.ParseIP(host)
	return address != nil && address.IsLoopback()
}

// ownerEmail is the install admin's address, or empty when nobody has claimed it. It is the one answer
// control needs out of the book: whose the workspaces that predate people are.
func ownerEmail(book *people.Book) string {
	if book == nil {
		return ""
	}
	admin, ok, err := book.Admin()
	if err != nil || !ok {
		return ""
	}
	return admin.Email
}
