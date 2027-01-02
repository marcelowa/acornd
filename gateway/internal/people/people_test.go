package people

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
)

func book(t *testing.T) *Book {
	t.Helper()
	opened, err := Open(filepath.Join(t.TempDir(), "people.json"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	opened.Now = func() time.Time { return time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC) }
	return opened
}

// An install with no file is the single admin ADR 0020 describes, not an error: the book appears the
// first time somebody is named, and until then nobody is.
func TestAnInstallWithNoBookHasNoPeople(t *testing.T) {
	b := book(t)
	list, err := b.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(list) != 0 {
		t.Errorf("list = %v, want none", list)
	}
	if _, ok, err := b.Admin(); err != nil || ok {
		t.Errorf("admin = %v, %v; want nobody and no error", ok, err)
	}
	if _, err := b.Admit("ana@example.com"); !errors.As(err, &ErrUnknown{}) {
		t.Fatalf("err = %v, want unknown", err)
	}
}

// Exactly one admin, and the command line is what claims it: the token already proves ownership, so
// there is no race and nothing to self-promote through the API.
func TestTheAdminIsClaimedOnce(t *testing.T) {
	b := book(t)
	admin, err := b.Claim("Me@Example.com", "Me")
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if admin.Role != RoleAdmin || admin.State != Active {
		t.Errorf("admin = %+v, want an active admin", admin)
	}
	if admin.Email != "me@example.com" {
		t.Errorf("email = %q, want it lowercased", admin.Email)
	}
	if admin.Created != "2026-10-30T12:00:00Z" {
		t.Errorf("created = %q, want the time of the claim", admin.Created)
	}
	if _, err := b.Claim("someone@example.com", "Someone"); !errors.Is(err, ErrHasAdmin) {
		t.Fatalf("err = %v, want ErrHasAdmin", err)
	}
}

// A person the admin names is invited until they redeem their invitation link; an invited record
// cannot sign in yet (plan D2/D3). Redeeming activates them, and a login records the visit.
func TestAnAddedPersonIsInvitedUntilTheyRedeemAndSignIn(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	added, err := b.Add("Ana@Example.com", "Ana")
	if err != nil {
		t.Fatalf("add: %v", err)
	}
	if added.State != Invited || added.Role != RoleMember {
		t.Fatalf("added = %+v, want an invited person", added)
	}
	if _, err := b.Admit("ana@example.com"); !errors.As(err, &ErrInvited{}) {
		t.Fatalf("an invited person was admitted: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("link: %v", err)
	}
	passwordHash := activeAnasPassword(t)
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: passwordHash}); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	signed, err := b.RecordLogin("ana@example.com")
	if err != nil {
		t.Fatalf("record login: %v", err)
	}
	if signed.State != Active {
		t.Errorf("state = %q, want active", signed.State)
	}
	if signed.LastSeen != "2026-10-30T12:00:00Z" {
		t.Errorf("last seen = %q, want the time of the login", signed.LastSeen)
	}
	// And it stays one record whatever case the door proved.
	if _, err := b.Add("ana@example.com", "Ana again"); !errors.Is(err, ErrExists) {
		t.Fatalf("err = %v, want ErrExists", err)
	}
}

// Revoked is a state, not a deletion: "who was here" is a question the admin asks later, and every
// request from a revoked address refuses from the next one.
func TestRevokingKeepsTheRecordAndRefusesSignIn(t *testing.T) {
	b := book(t)
	if _, err := b.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	if err := b.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	list, err := b.List()
	if err != nil || len(list) != 1 {
		t.Fatalf("list = %v, %v; want the record kept", list, err)
	}
	if list[0].State != Revoked {
		t.Errorf("state = %q, want revoked", list[0].State)
	}
	if _, err := b.Admit("ana@example.com"); !errors.As(err, &ErrRevoked{}) {
		t.Fatalf("err = %v, want revoked rather than unknown", err)
	}
	if _, err := b.RecordLogin("ana@example.com"); !errors.As(err, &ErrRevoked{}) {
		t.Fatalf("record login err = %v, want revoked", err)
	}
}

// Revoking the admin would leave nobody able to name anybody, and the only way back in is the token
// that belongs to the record being revoked.
func TestTheAdminCannotBeRevoked(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if err := b.Revoke("me@example.com"); err == nil {
		t.Fatal("the admin was revoked")
	}
	if admin, ok, _ := b.Admin(); !ok || admin.State != Active {
		t.Errorf("admin = %+v, want it intact", admin)
	}
}

// An address that is not an address is refused rather than stored: it would be a record nothing can
// ever prove, and a list that lies about who may get in.
func TestAnAddressThatIsNotOneIsRefused(t *testing.T) {
	b := book(t)
	for _, bad := range []string{"", "   ", "ana", "ana@", "@example.com"} {
		if _, err := b.Add(bad, "x"); err == nil {
			t.Errorf("Add(%q) was accepted", bad)
		}
		if _, err := b.Admit(bad); err == nil {
			t.Errorf("Admit(%q) was accepted", bad)
		}
	}
}

// The file is a list of people, so it is 0600 and written whole: a half-written list is a list of the
// wrong people.
func TestTheBookIsWrittenWholeAndUnreadableByOthers(t *testing.T) {
	b := book(t)
	if _, err := b.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	info, err := os.Stat(b.path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("mode = %o, want 600", mode)
	}
	payload, err := os.ReadFile(b.path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if !strings.Contains(string(payload), "ana@example.com") {
		t.Errorf("the file does not hold the person: %s", payload)
	}
	// No temporary file survives a write, or a list of people would accumulate in the install folder.
	entries, err := os.ReadDir(filepath.Dir(b.path))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".people.json-") {
			t.Errorf("a temporary file was left behind: %s", entry.Name())
		}
	}
}

// A file nobody can parse is reported by name rather than replaced: rewriting it would delete the list,
// and starting empty would admit nobody while looking like it worked.
func TestABookThatCannotBeParsedIsReported(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "people.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := opened.List(); err == nil || !strings.Contains(err.Error(), "not a people file") {
		t.Fatalf("err = %v, want it to name the file", err)
	}
	if _, err := opened.Claim("me@example.com", "Me"); err == nil {
		t.Fatal("a claim replaced a file it could not read")
	}
}

// A book whose file cannot be read — the path is a folder, or the install folder was deleted under a
// running process — is reported rather than treated as empty. "Empty" would admit nobody while looking
// like it worked.
func TestABookThatCannotBeReadIsReported(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "people.json"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	opened, err := Open(filepath.Join(dir, "people.json"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := opened.List(); err == nil {
		t.Fatal("a folder read as a list of people")
	}
}

// A write that cannot land is an error the caller sees: a change reported as done and not stored is a
// person who thinks they added somebody and did not.
func TestAChangeThatCannotBeStoredIsReported(t *testing.T) {
	dir := t.TempDir()
	opened, err := Open(filepath.Join(dir, "people.json"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	// The lock file is what every change takes first, so a folder in its place is the install becoming
	// unwritable for everybody at once.
	if err := os.Mkdir(filepath.Join(dir, "people.json.lock"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err == nil {
		t.Fatal("a change that could not take the lock reported success")
	}
}

// An install whose folder disappeared under it fails loudly instead of silently minting a new list in
// whatever directory is current.
func TestABookWhoseFolderIsGoneIsReported(t *testing.T) {
	dir := t.TempDir()
	opened, err := Open(filepath.Join(dir, "install", "people.json"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := os.RemoveAll(filepath.Join(dir, "install")); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err == nil {
		t.Fatal("a change to a folder that is gone reported success")
	}
}

// The clock is a seam, and with no clock injected the time is now's, in UTC.
func TestTheTimeIsNowWhenNoClockIsInjected(t *testing.T) {
	opened, err := Open(filepath.Join(t.TempDir(), "people.json"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	before := time.Now().Add(-time.Second)
	got, err := time.Parse(time.RFC3339, opened.stamp())
	if err != nil || got.Before(before) || got.After(time.Now()) || got.Location() != time.UTC {
		t.Errorf("stamp = %v, %v", got, err)
	}
}

// A record from before times were kept holds dates. Nothing invents a time for it: the date of
// creation stays as it is, and the next login records a full time of its own.
func TestADateOnlyRecordKeepsItsDate(t *testing.T) {
	b := book(t)
	raw := `{"people":[{"email":"ana@example.com","role":"member","state":"active","created":"2026-04-21","last_seen":"2026-04-22"}]}`
	if err := os.WriteFile(b.path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	person, err := b.Admit("ana@example.com")
	if err != nil {
		t.Fatalf("admit: %v", err)
	}
	if view := person.View(); view.Created != "2026-04-21" || view.LastSeen != "2026-04-22" {
		t.Errorf("view = %+v, want the stored dates", view)
	}
	signed, err := b.RecordLogin("ana@example.com")
	if err != nil {
		t.Fatalf("record login: %v", err)
	}
	if signed.Created != "2026-04-21" || signed.LastSeen != "2026-10-30T12:00:00Z" {
		t.Errorf("after login = %+v", signed)
	}
}

// Activity is limited so that requests do not rewrite the book, and it adds nobody: an address the
// book does not name is refused.
func TestRecordActivityWritesOncePerInterval(t *testing.T) {
	b := book(t)
	now := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return now }
	if _, err := b.ClaimWithPassword("ana@example.com", "Ana", activeAnasPassword(t)); err != nil {
		t.Fatalf("claim: %v", err)
	}
	for _, step := range []struct {
		after time.Duration
		want  string
	}{
		{0, "2026-10-30T12:00:00Z"},
		{activityInterval - time.Second, "2026-10-30T12:00:00Z"},
		{time.Second, "2026-10-30T12:05:00Z"},
		// A clock set back must not leave a time in the future standing.
		{-time.Hour, "2026-10-30T11:05:00Z"},
	} {
		now = now.Add(step.after)
		if err := b.RecordActivity("ana@example.com"); err != nil {
			t.Fatalf("record activity: %v", err)
		}
		person, _, err := b.Find("ana@example.com")
		if err != nil || person.LastSeen != step.want {
			t.Errorf("at %s: last seen = %q (%v), want %q", now, person.LastSeen, err, step.want)
		}
	}
	if err := b.RecordActivity("nobody@example.com"); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("err = %v, want unknown", err)
	}
}

// The refusal is what a family member reads on a page, so it is asserted as a sentence rather than as a
// type: "access denied" for a person who was removed is a support thread.
func TestTheRefusalsSayWhatToDo(t *testing.T) {
	unknown := ErrUnknown{Email: "ana@example.com"}
	if got := unknown.Error(); !strings.Contains(got, "ana@example.com") || !strings.Contains(got, "ask the admin") {
		t.Errorf("unknown = %q, want the address and who to ask", got)
	}
	revoked := ErrRevoked{Email: "ana@example.com"}
	if got := revoked.Error(); !strings.Contains(got, "no longer has access") {
		t.Errorf("revoked = %q, want it to say access was taken away", got)
	}
	b := book(t)
	if err := b.Revoke("nobody@example.com"); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("revoking an address nobody named = %v, want unknown", err)
	}
}

// A book with no path, and one whose folder cannot be created, are both refusals at the boundary: the
// file's location is the caller's decision and a wrong one is a sentence rather than a panic.
func TestABookNeedsAPlaceItCanWrite(t *testing.T) {
	if _, err := Open("   "); err == nil {
		t.Error("a book with no path was opened")
	}
	base := t.TempDir()
	file := filepath.Join(base, "install")
	if err := os.WriteFile(file, []byte("not a folder"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := Open(filepath.Join(file, "people.json")); err == nil {
		t.Error("a book was opened under a file")
	}
}

// The allowlist is "provider/modelId", and an empty list means every model the install has. A person is bound
// by theirs; nothing here decides who the admin is, because the admin has no list at all.
func TestAModelsListIsWhatTheyMayRun(t *testing.T) {
	narrowed := Person{Email: "ana@example.com", Models: []string{"anthropic/claude-sonnet-4", " faux / faux-1 "}}
	cases := []struct {
		name     string
		person   Person
		provider string
		model    string
		want     bool
	}{
		{"a listed model", narrowed, "anthropic", "claude-sonnet-4", true},
		{"a listed model written with spaces", narrowed, "faux", "faux-1", true},
		{"a model they were not given", narrowed, "anthropic", "claude-opus-4", false},
		{"another provider's model of the same name", narrowed, "other", "claude-sonnet-4", false},
		{"every model, because the list is empty", Person{Email: "bo@example.com"}, "anything", "at-all", true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := test.person.Allows(test.provider, test.model); got != test.want {
				t.Errorf("Allows(%q, %q) = %v, want %v", test.provider, test.model, got, test.want)
			}
		})
	}
	if got := narrowed.ModelsText(); !strings.Contains(got, "claude-sonnet-4") || !strings.Contains(got, "faux-1") {
		t.Errorf("ModelsText = %q, want the list a refusal can quote", got)
	}
}

// The admin narrows what somebody may run, and the book says so: a list, written down, that the door can read.
// The admin has no list to narrow, because the install is theirs.
func TestTheAdminNarrowsWhatSomebodyMayRun(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	narrowed, err := b.SetModels("ana@example.com", []string{"faux/faux-1", " Anthropic/Claude-Sonnet-4 "})
	if err != nil {
		t.Fatalf("set models: %v", err)
	}
	if !slices.Equal(narrowed.Models, []string{"faux/faux-1", "anthropic/Claude-Sonnet-4"}) {
		t.Errorf("models = %v, want them normalised", narrowed.Models)
	}
	if _, err := b.SetModels("me@example.com", []string{"faux/faux-1"}); err == nil {
		t.Error("the admin was narrowed")
	}
	if _, err := b.SetModels("ana@example.com", []string{"not-a-model"}); err == nil {
		t.Error("a model without a provider was accepted")
	}
	if _, err := b.SetModels("nobody@example.com", nil); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("err = %v, want unknown", err)
	}
	// An empty list is every model, which is how a narrowing is taken back.
	restored, err := b.SetModels("ana@example.com", nil)
	if err != nil || len(restored.Models) != 0 {
		t.Errorf("models = %v, %v; want the list cleared", restored.Models, err)
	}
}

// Adding somebody and then claiming them is the order the setup screen invites — the list fills the door's
// group, and the admin names themselves after. The second step must promote the record the first one wrote,
// not write a twin beside it: with two records for one address, "who is this" depends on line order, and an
// admin whose first line says "person" is locked out of their own install.
func TestClaimingSomebodyAlreadyInTheBookPromotesThem(t *testing.T) {
	path := filepath.Join(t.TempDir(), "people.json")
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := opened.Add("marcelo@example.com", ""); err != nil {
		t.Fatalf("add: %v", err)
	}
	claimed, err := opened.Claim("marcelo@example.com", "")
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if claimed.Role != RoleAdmin || claimed.State != Active {
		t.Errorf("claimed record is %q/%q, want admin and active", claimed.Role, claimed.State)
	}
	if records, err := opened.read(); err != nil || len(records) != 1 {
		t.Fatalf("%d records for one address (%v): %+v", len(records), err, records)
	} else if records[0].Role != RoleAdmin {
		t.Errorf("the record is %+v, want the same address as admin", records[0])
	}

	// Claiming again is the same answer, not ErrHasAdmin: it is the same person, and they may run the command
	// twice without being told their own install belongs to somebody else.
	if _, err := opened.Claim("marcelo@example.com", ""); err != nil {
		t.Fatalf("second claim: %v", err)
	}
	if records, _ := opened.read(); len(records) != 1 {
		t.Errorf("%d records after a second claim", len(records))
	}

	// A name already in the book survives a claim that does not give one: the record is promoted, not
	// replaced, and a command that forgot the name must not erase it.
	named := filepath.Join(t.TempDir(), "people.json")
	other, err := Open(named)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := other.Add("bea@example.com", "Bea"); err != nil {
		t.Fatalf("add: %v", err)
	}
	if claimed, err := other.Claim("bea@example.com", ""); err != nil {
		t.Fatalf("claim: %v", err)
	} else if claimed.Name != "Bea" {
		t.Errorf("the claim erased the name: %q", claimed.Name)
	}

	// A different address is still refused, because that is a different admin.
	if _, err := opened.Claim("ana@example.com", ""); !errors.Is(err, ErrHasAdmin) {
		t.Errorf("a second address claimed the install: %v", err)
	}
}

// A book that already holds two records for one address — written before Claim learned to promote — must not
// lock the admin out: the strongest record answers, whatever order the lines are in.
func TestAnAddressWrittenTwiceAnswersAsItsAdmin(t *testing.T) {
	path := filepath.Join(t.TempDir(), "people.json")
	written := `{"people":[
	  {"email":"ana@example.com","role":"member","state":"active","created":"2026-01-01"},
	  {"email":"ana@example.com","role":"admin","state":"active","created":"2026-01-02"}]}`
	if err := os.WriteFile(path, []byte(written), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	person, found, err := opened.Find("ana@example.com")
	if err != nil || !found {
		t.Fatalf("find: %v, found %v", err, found)
	}
	if person.Role != RoleAdmin {
		t.Errorf("the answer is %q, want the admin record", person.Role)
	}
	// And claiming heals the file rather than adding to it.
	if _, err := opened.Claim("ana@example.com", ""); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if records, _ := opened.read(); len(records) != 1 || records[0].Role != RoleAdmin {
		t.Errorf("the book still holds %+v", records)
	}

	// A duplicate is not the only way to be locked out: the record that answers may be the one with no role
	// written down at all, and an install that predates roles would then have nobody able to administer it.
	path = filepath.Join(t.TempDir(), "people.json")
	written = `{"people":[{"email":"ana@example.com","state":"active"},{"email":"ana@example.com"}]}`
	if err := os.WriteFile(path, []byte(written), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	opened, err = Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if person, _, err := opened.Find("ana@example.com"); err != nil || person.Role == RoleAdmin {
		t.Errorf("a roleless record answered as %q (%v)", person.Role, err)
	}
	if _, err := opened.Claim("ana@example.com", ""); err != nil {
		t.Fatalf("claim over roleless records: %v", err)
	}
	if records, _ := opened.read(); len(records) != 1 || records[0].Role != RoleAdmin {
		t.Errorf("the roleless book still holds %+v", records)
	}
}

// A wait that never ends is the worst answer: the command line looks hung, and a test run spends its whole
// timeout to learn nothing. Flock is released when its holder ends, so what a caller waits for is a write in
// progress — and when that outlives the budget, the caller is told rather than kept.
func TestAWedgedLockIsRefusedRatherThanWaitedOn(t *testing.T) {
	path := filepath.Join(t.TempDir(), "people.json")
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	// Somebody else holds the file, as another process would.
	held, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatalf("open lock: %v", err)
	}
	defer held.Close()
	if err := syscall.Flock(int(held.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatalf("hold the lock: %v", err)
	}
	start := time.Now()
	_, err = opened.Add("ana@example.com", "")
	if err == nil {
		t.Fatal("a held lock did not stop the write")
	}
	if !strings.Contains(err.Error(), "another acornd process") {
		t.Errorf("the refusal does not say what is happening: %v", err)
	}
	if waited := time.Since(start); waited > 3*layout.LockBudget {
		t.Errorf("it waited %s, which is longer than the budget it was given", waited)
	}
}

// A book written before the roles were renamed still reads: "owner" is the admin and "person" is a member,
// and the first write puts the new names back (ADR 0034).
func TestARoleWrittenBeforeTheRenameLoads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "people.json")
	written := `{"people":[
	  {"email":"me@example.com","role":"owner","state":"active"},
	  {"email":"ana@example.com","role":"person","state":"active"}]}`
	if err := os.WriteFile(path, []byte(written), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	list, err := opened.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("the book holds %d records, want 2", len(list))
	}
	for _, person := range list {
		switch person.Email {
		case "me@example.com":
			if person.Role != RoleAdmin {
				t.Errorf("owner loaded as %q, want %q", person.Role, RoleAdmin)
			}
		case "ana@example.com":
			if person.Role != RoleMember {
				t.Errorf("person loaded as %q, want %q", person.Role, RoleMember)
			}
		}
	}
	// The old names are read, never written back: a write is the migration.
	if _, err := opened.Add("bo@example.com", "Bo"); err != nil {
		t.Fatalf("add: %v", err)
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if strings.Contains(string(payload), `"role": "owner"`) || strings.Contains(string(payload), `"role": "person"`) {
		t.Errorf("the write kept the old role names:\n%s", payload)
	}
	if !strings.Contains(string(payload), `"role": "admin"`) || !strings.Contains(string(payload), `"role": "member"`) {
		t.Errorf("the write did not put the new names back:\n%s", payload)
	}
}

// A member may make rooms of their own until the admin says otherwise: a room somebody owns is the only thing
// there is to share, so a person who cannot make one can never lead a room (ADR 0034 §3).
func TestANewMemberMayMakeRoomsUntilTheAdminSaysNo(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	added, err := opened.Add("ana@example.com", "Ana")
	if err != nil {
		t.Fatalf("add: %v", err)
	}
	if !added.CanCreate {
		t.Error("a new member cannot make a room")
	}
	narrowed, err := opened.SetCanCreate("ana@example.com", false)
	if err != nil {
		t.Fatalf("set: %v", err)
	}
	if narrowed.CanCreate {
		t.Error("the record still allows a room")
	}
	if _, err := opened.SetCanCreate("me@example.com", false); err == nil {
		t.Error("the admin was narrowed")
	}
}

// A revoked person keeps their record and their rooms, so naming them again is the whole of bringing them back;
// revocation cleared their credentials and link, so they come back invited until a fresh link is redeemed.
func TestARevokedPersonComesBackWhenNamed(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := opened.AddInvited("ana@example.com", "Ana", shown); err != nil {
		t.Fatalf("add: %v", err)
	}
	if _, err := opened.RedeemInvite("ana@example.com", token, Credential{PasswordHash: activeAnasPassword(t)}); err != nil {
		t.Fatalf("invite: %v", err)
	}
	if err := opened.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	restored, err := opened.Restore("ana@example.com")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if restored.State != Invited {
		t.Errorf("somebody who had signed in came back as %q, want invited after revoke", restored.State)
	}
	if _, err := opened.Restore("me@example.com"); err == nil {
		t.Error("the admin was restored")
	}
	if _, err := opened.Restore("nobody@example.com"); err == nil {
		t.Error("a stranger was restored")
	}
}

// And somebody who never signed in comes back invited, because active is a visit and there was none.
func TestARestoreOfSomebodyWhoNeverSignedInIsAnInvitation(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	if err := opened.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	restored, err := opened.Restore("ana@example.com")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if restored.State != Invited {
		t.Errorf("somebody who never signed in came back as %q", restored.State)
	}
}

// The book lists the admin first and then by address, so two runs of the same file print one order
// and the screen does not reshuffle people between reads.
func TestTheListOrdersAdminFirstThenAddress(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("zed@example.com", "Zed"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	for _, email := range []string{"bo@example.com", "ana@example.com"} {
		if _, err := b.Add(email, ""); err != nil {
			t.Fatalf("add %s: %v", email, err)
		}
	}
	list, err := b.List()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(list) != 3 || list[0].Email != "zed@example.com" || list[1].Email != "ana@example.com" || list[2].Email != "bo@example.com" {
		t.Fatalf("list order = %+v, want admin then addresses", list)
	}
}

// Claiming an existing record with a password replaces its link and passkeys so a stale credential
// or invitation cannot survive the admin claim.
func TestClaimWithPasswordClearsAnOldLinkAndPasskeys(t *testing.T) {
	b := book(t)
	token, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	if _, err := b.AddInvited("me@example.com", "Me", token); err != nil {
		t.Fatalf("add invited: %v", err)
	}
	if _, err := b.SetPasskey("me@example.com", Passkey{CredentialID: []byte("id"), PublicKey: []byte("pub"), SignCount: 1, RPID: "example.com"}); err != nil {
		t.Fatalf("passkey: %v", err)
	}
	claimed, err := b.ClaimWithPassword("me@example.com", "Me", "argon2-hash")
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if claimed.PasswordHash != "argon2-hash" || claimed.Passkeys != nil || claimed.Link != nil {
		t.Errorf("claimed = %+v, want the link and passkeys cleared with the new password", claimed)
	}
	// The stored copy is the same as the returned one.
	stored, found, err := b.Find("me@example.com")
	if err != nil || !found || stored.PasswordHash != "argon2-hash" || stored.Passkeys != nil || stored.Link != nil {
		t.Errorf("stored = %+v, found=%v err=%v", stored, found, err)
	}
}

// SetCanCreate returns the updated record, not an empty one, so a caller can answer with it.
func TestSetCanCreateReturnsTheUpdatedPerson(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	allowed, err := b.SetCanCreate("ana@example.com", true)
	if err != nil {
		t.Fatalf("set: %v", err)
	}
	if allowed.Email != "ana@example.com" || !allowed.CanCreate {
		t.Errorf("allowed = %+v, want ana with can_create true", allowed)
	}
}
