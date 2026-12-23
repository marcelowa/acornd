package e2e

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// The package tests pin each rule in isolation; these tests pin the install-folder contract across
// layout, identity, people and sessions before the HTTP routes exist. Keeping them in the feature
// suite's root also keeps the foundation reachable from a real entry point.

func TestFoundationSetupCodeAndPasswordShareTheInstallContract(t *testing.T) {
	dir := t.TempDir()
	setup, err := identity.RotateSetupCode(dir)
	if err != nil {
		t.Fatalf("rotate setup code: %v", err)
	}
	if got := len(identity.NormalizeLinkToken(setup)); got != 16 {
		t.Fatalf("setup code normalized to %d characters, want 16", got)
	}
	if matched, err := identity.MatchSetupCode(dir, strings.ToLower(identity.DisplayLinkToken(setup))); err != nil || !matched {
		t.Fatalf("setup code did not match its display form: %v, %v", matched, err)
	}
	if err := identity.ValidatePassword("short"); !errors.Is(err, identity.ErrPasswordTooShort) {
		t.Fatalf("short password err = %v, want ErrPasswordTooShort", err)
	}
	hash, err := identity.HashPassword("foundation password")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	check, err := identity.VerifyPassword(hash, "foundation password")
	if err != nil || !check.Matched {
		t.Fatalf("password check = %+v, %v", check, err)
	}
	if dummy, err := identity.VerifyPassword(identity.DummyPasswordHash, "foundation password"); err != nil || dummy.Matched {
		t.Fatalf("dummy check = %+v, %v; want a non-match", dummy, err)
	}
}

func TestFoundationPeopleLinksAndCredentialsShareTheInstallContract(t *testing.T) {
	dir := t.TempDir()
	book, err := people.Open(layout.People(dir))
	if err != nil {
		t.Fatalf("open book: %v", err)
	}
	if _, err := book.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	passwordHash, err := identity.HashPassword("foundation password")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	invite, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("invite token: %v", err)
	}
	added, err := book.AddInvited("ana@example.com", "Ana", invite)
	if err != nil {
		t.Fatalf("add invited: %v", err)
	}
	if added.Link == nil || added.Link.Hash != identity.HashLinkToken(invite) {
		t.Fatalf("stored link = %+v, want the hashed invite", added.Link)
	}
	inviteAgain, _ := identity.NewLinkToken()
	if _, err := book.ReplaceLink("ana@example.com", people.LinkInvite, inviteAgain); err != nil {
		t.Fatalf("replace invite link: %v", err)
	}
	if _, err := book.ClearLink("me@example.com"); err != nil {
		t.Fatalf("clear link: %v", err)
	}
	passkey := people.Passkey{CredentialID: []byte("cred-1"), PublicKey: []byte("pub-1"), SignCount: 1, Name: "Laptop", RPID: "example.com"}
	active, err := book.RedeemInvite("ana@example.com", inviteAgain, people.Credential{PasswordHash: passwordHash, Passkeys: []people.Passkey{passkey}})
	if err != nil {
		t.Fatalf("redeem invite: %v", err)
	}
	if active.State != people.Active || len(active.Passkeys) != 1 {
		t.Fatalf("redeemed person = %+v", active)
	}
	secondHash, err := identity.HashPassword("second foundation password")
	if err != nil {
		t.Fatalf("hash second password: %v", err)
	}
	if _, err := book.SetPassword("ana@example.com", secondHash); err != nil {
		t.Fatalf("set password: %v", err)
	}
	if _, err := book.SetPasskey("ana@example.com", people.Passkey{CredentialID: []byte("cred-2"), PublicKey: []byte("pub-2"), SignCount: 1, Name: "Phone", RPID: "example.com", Created: time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)}); err != nil {
		t.Fatalf("set passkey: %v", err)
	}
	if checked, err := book.CheckPassword("ana@example.com", "second foundation password"); err != nil || !checked.Matched {
		t.Fatalf("check password = %+v, %v", checked, err)
	}
	reset, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("reset token: %v", err)
	}
	if _, err := book.ReplaceLink("ana@example.com", people.LinkReset, reset); err != nil {
		t.Fatalf("replace reset link: %v", err)
	}
	resetHash, err := identity.HashPassword("reset foundation password")
	if err != nil {
		t.Fatalf("hash reset password: %v", err)
	}
	resetPerson, err := book.RedeemReset("ana@example.com", reset, people.Credential{PasswordHash: resetHash})
	if err != nil {
		t.Fatalf("redeem reset: %v", err)
	}
	if resetPerson.Email != "ana@example.com" || resetPerson.Role != people.RoleMember || len(resetPerson.Passkeys) != 0 {
		t.Fatalf("reset person = %+v", resetPerson)
	}
	if view := resetPerson.View(); view.Email != "ana@example.com" || !view.HasPassword {
		t.Fatalf("person view = %+v", view)
	}
}

func TestFoundationSessionsUseTheInstallFolder(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	store, err := sessions.Open(layout.Sessions(t.TempDir()))
	if err != nil {
		t.Fatalf("open sessions: %v", err)
	}
	store.Now = func() time.Time { return now }
	created, rawToken, err := store.Create("ana@example.com", sessions.ClientWeb, "Browser")
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if created.TokenHash != sessions.HashToken(rawToken) || created.View().ID != created.ID {
		t.Fatalf("session hash or view is wrong: %+v", created)
	}
	lookedUp, found, err := store.Lookup(created.TokenHash)
	if err != nil || !found || lookedUp.ID != created.ID {
		t.Fatalf("lookup session = %+v, found=%v, err=%v", lookedUp, found, err)
	}
	if store.NeedsRenewal(created) {
		t.Fatal("a fresh session needs renewal")
	}
	now = now.Add(2 * time.Hour)
	if _, err := store.SetVerified(created.ID); err != nil {
		t.Fatalf("set verified: %v", err)
	}
	if listed, err := store.List("ana@example.com"); err != nil || len(listed) != 1 {
		t.Fatalf("list sessions = %+v, %v", listed, err)
	}
	if revoked, err := store.Revoke("ana@example.com", created.ID); err != nil || !revoked {
		t.Fatalf("revoke session = %v, %v", revoked, err)
	}
	if _, _, err := store.Create("ana@example.com", sessions.ClientDesktop, "Laptop"); err != nil {
		t.Fatalf("create second session: %v", err)
	}
	if err := store.RevokeAll("ana@example.com"); err != nil {
		t.Fatalf("revoke all sessions: %v", err)
	}
}
