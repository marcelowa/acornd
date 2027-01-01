package main

import (
	"io"
	"os"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// capture runs a command with stdout swapped, which is the only way to test one whose whole job is to
// print a table a person reads.
func capture(t *testing.T, run func()) string {
	t.Helper()
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe: %v", err)
	}
	original := os.Stdout
	os.Stdout = write
	printed := make(chan string, 1)
	go func() {
		data, _ := io.ReadAll(read)
		printed <- string(data)
	}()
	defer func() { os.Stdout = original }()
	run()
	if err := write.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	return <-printed
}

// An install nobody has been named for says what to do rather than printing an empty table: an empty
// table looks like a bug, and the fix is one command.
func TestTheListOfNobodySaysHowToStart(t *testing.T) {
	printed := capture(t, func() { peopleList([]string{"--data-dir", t.TempDir()}) })
	if !strings.Contains(printed, "claim") {
		t.Errorf("the empty list does not say how to name somebody: %q", printed)
	}
}

// The whole life of a person through the command line: claimed as the admin, added as a guest, listed,
// and revoked. It is one test because the order is the feature.
func TestTheCommandLineNamesPeopleAndTakesAccessAway(t *testing.T) {
	dir := t.TempDir()

	claimed := capture(t, func() { peopleClaim([]string{"--data-dir", dir, "--name", "Me", "me@example.com"}) })
	if !strings.Contains(claimed, "administers this install") {
		t.Errorf("claim said %q", claimed)
	}
	added := capture(t, func() { peopleAdd([]string{"ana@example.com", "--name", "Ana", "--data-dir", dir}) })
	if !strings.Contains(added, "may sign in from now on") {
		t.Errorf("add said %q", added)
	}

	list := capture(t, func() { peopleList([]string{"--data-dir", dir}) })
	for _, want := range []string{"me@example.com", "ana@example.com", "admin", "member", "invited"} {
		if !strings.Contains(list, want) {
			t.Errorf("the list does not mention %q: %q", want, list)
		}
	}

	revoked := capture(t, func() { peopleRevoke([]string{"--data-dir", dir, "ana@example.com"}) })
	if !strings.Contains(revoked, "may not sign in any more") {
		t.Errorf("revoke said %q", revoked)
	}

	// And the file agrees, because the command line and the gateway read the same one.
	book, err := people.Open(layout.People(dir))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	records, err := book.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(records) != 2 || records[0].Email != "me@example.com" || records[1].State != people.Revoked ||
		records[0].Name != "Me" || records[1].Name != "Ana" {
		t.Errorf("the book reads %+v", records)
	}
}

// Revoking from the command line ends that person's device sessions too, so a later restore and
// new invitation cannot revive an old browser cookie (plan D5).
func TestRevokingFromTheCommandLineEndsSessions(t *testing.T) {
	dir := t.TempDir()
	capture(t, func() { peopleClaim([]string{"--data-dir", dir, "me@example.com"}) })
	capture(t, func() { peopleAdd([]string{"--data-dir", dir, "ana@example.com"}) })
	store, err := sessions.Open(layout.Sessions(dir))
	if err != nil {
		t.Fatalf("open sessions: %v", err)
	}
	if _, _, err := store.Create("ana@example.com", sessions.ClientWeb, "Browser"); err != nil {
		t.Fatalf("create session: %v", err)
	}
	capture(t, func() { peopleRevoke([]string{"--data-dir", dir, "ana@example.com"}) })
	left, err := store.List("ana@example.com")
	if err != nil || len(left) != 0 {
		t.Fatalf("ana sessions after CLI revoke = %+v, %v", left, err)
	}
}
