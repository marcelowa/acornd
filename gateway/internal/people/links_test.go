package people

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

func TestCreateInviteAndResetLinksRequireTheirState(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	invite, inviteShown := inviteToken(t)
	updated, err := b.CreateInviteLink("ana@example.com", inviteShown)
	if err != nil {
		t.Fatalf("invite link: %v", err)
	}
	if updated.Link == nil || updated.Link.Kind != LinkInvite || updated.Link.Hash != identity.HashLinkToken(invite) {
		t.Fatalf("invite link = %+v", updated.Link)
	}
	if _, err := b.CreateResetLink("ana@example.com", mustToken(t)); !errors.Is(err, errResetNeedsActive) {
		t.Errorf("reset link on invited err = %v, want errResetNeedsActive", err)
	}
	// The failed reset did not replace the invite link.
	still, found, err := b.Find("ana@example.com")
	if err != nil || !found || still.Link == nil || still.Link.Kind != LinkInvite {
		t.Errorf("record after refused reset = %+v, found=%v, err=%v", still, found, err)
	}
	hash := activeAnasPassword(t)
	if _, err := b.RedeemInvite("ana@example.com", inviteShown, Credential{PasswordHash: hash}); err != nil {
		t.Fatalf("redeem invite: %v", err)
	}
	if _, err := b.CreateInviteLink("ana@example.com", mustToken(t)); !errors.Is(err, errInviteNeedsInvited) {
		t.Errorf("invite link on active err = %v, want errInviteNeedsInvited", err)
	}
	reset, resetShown := inviteToken(t)
	if active, err := b.CreateResetLink("ana@example.com", resetShown); err != nil {
		t.Errorf("reset link on active: %v", err)
	} else if active.Link == nil || active.Link.Kind != LinkReset || active.Link.Hash != identity.HashLinkToken(reset) {
		t.Errorf("reset link = %+v", active.Link)
	}
	if _, err := b.CreateResetLink("nobody@example.com", resetShown); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown reset link err = %v, want ErrUnknown", err)
	}
	if _, err := b.CreateInviteLink("nobody@example.com", inviteShown); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown invite link err = %v, want ErrUnknown", err)
	}
	if err := b.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if _, err := b.CreateInviteLink("ana@example.com", mustToken(t)); !errors.As(err, &ErrRevoked{}) {
		t.Errorf("invite link on revoked err = %v, want ErrRevoked", err)
	}
	if _, err := b.CreateResetLink("ana@example.com", mustToken(t)); !errors.As(err, &ErrRevoked{}) {
		t.Errorf("reset link on revoked err = %v, want ErrRevoked", err)
	}
}

func TestFindByLinkNormalizesAndRedeemLinkFindsThePerson(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", shown); err != nil {
		t.Fatalf("add: %v", err)
	}
	// A grouped, lower-case code with whitespace reaches the stored hash without an address.
	found, kind, err := b.FindByLink(" " + strings.ToLower(shown) + " ")
	if err != nil || kind != LinkInvite || found.Email != "ana@example.com" {
		t.Fatalf("FindByLink = %+v kind=%q err=%v", found, kind, err)
	}
	if _, _, err := b.FindByLink("WRONG-TOKEN-2345"); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("wrong token err = %v, want ErrLinkInvalid", err)
	}
	if _, _, err := b.FindByLink("   "); !errors.Is(err, ErrLinkToken) {
		t.Errorf("empty token err = %v, want ErrLinkToken", err)
	}
	hash := activeAnasPassword(t)
	if _, _, err := b.RedeemLink(token, Credential{}); !errors.Is(err, ErrNoCredential) {
		t.Errorf("empty credential err = %v, want ErrNoCredential", err)
	}
	if _, _, err := b.RedeemLink("   ", Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkToken) {
		t.Errorf("empty redeem token err = %v, want ErrLinkToken", err)
	}
	person, kind, err := b.RedeemLink(" "+strings.ToLower(shown)+" ", Credential{PasswordHash: hash})
	if err != nil || kind != LinkInvite || person.Email != "ana@example.com" || person.State != Active || person.Link != nil {
		t.Fatalf("RedeemLink = %+v kind=%q err=%v", person, kind, err)
	}
	if person.LastSeen != b.today() {
		t.Errorf("last seen = %q, want %q", person.LastSeen, b.today())
	}
	if check, err := b.CheckPassword("ana@example.com", "correct horse battery staple"); err != nil || !check.Matched {
		t.Errorf("new password check = %+v, %v", check, err)
	}
	if _, _, err := b.FindByLink(shown); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("used link still found: %v", err)
	}
	if _, _, err := b.RedeemLink(shown, Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("second redeeem err = %v, want ErrLinkInvalid", err)
	}
}

func TestRedeemLinkReplacesAnOlderLinkAndResetsWithoutChangingRoleOrEmail(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	first, firstShown := inviteToken(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", firstShown); err != nil {
		t.Fatalf("add: %v", err)
	}
	second, secondShown := inviteToken(t)
	if _, err := b.CreateInviteLink("ana@example.com", secondShown); err != nil {
		t.Fatalf("replace invite: %v", err)
	}
	oldHash := activeAnasPassword(t)
	if _, _, err := b.RedeemLink(first, Credential{PasswordHash: oldHash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("replaced token err = %v, want ErrLinkInvalid", err)
	}
	if _, _, err := b.RedeemLink(second, Credential{PasswordHash: oldHash}); err != nil {
		t.Fatalf("redeem second: %v", err)
	}
	before, _, _ := b.Find("ana@example.com")
	reset, resetShown := inviteToken(t)
	if _, err := b.CreateResetLink("ana@example.com", resetShown); err != nil {
		t.Fatalf("reset link: %v", err)
	}
	newHash, err := identity.HashPassword("a brand new password")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	after, kind, err := b.RedeemLink(reset, Credential{PasswordHash: newHash})
	if err != nil || kind != LinkReset {
		t.Fatalf("reset redeem = %+v kind=%q err=%v", after, kind, err)
	}
	if after.Email != before.Email || after.Role != before.Role || after.State != Active || after.Created != before.Created {
		t.Errorf("reset changed identity: before=%+v after=%+v", before, after)
	}
	if check, _ := b.CheckPassword("ana@example.com", "correct horse battery staple"); check.Matched {
		t.Error("old password still works")
	}
	if check, _ := b.CheckPassword("ana@example.com", "a brand new password"); !check.Matched {
		t.Error("new password does not work")
	}
	// A reset link cannot redeem an invited person, and an invite link cannot redeem an active one.
	if _, err := b.AddInvited("bo@example.com", "Bo", mustToken(t)); err != nil {
		t.Fatalf("add bo: %v", err)
	}
	boReset, _ := inviteToken(t)
	if _, err := b.ReplaceLink("bo@example.com", LinkReset, boReset); err != nil {
		t.Fatalf("bo reset: %v", err)
	}
	if _, _, err := b.RedeemLink(boReset, Credential{PasswordHash: newHash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("reset link for invited err = %v, want ErrLinkInvalid", err)
	}
	boInvite, boInviteShown := inviteToken(t)
	if _, err := b.CreateInviteLink("bo@example.com", boInviteShown); err != nil {
		t.Fatalf("bo invite: %v", err)
	}
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, mustToken(t)); err != nil {
		t.Fatalf("ana invite link: %v", err)
	}
	if _, err := b.RedeemInvite("ana@example.com", boInviteShown, Credential{PasswordHash: newHash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("wrong token err = %v, want ErrLinkInvalid", err)
	}
	if _, _, err := b.RedeemLink(boInvite, Credential{PasswordHash: newHash}); err != nil {
		t.Errorf("bo invite redeem: %v", err)
	}
	// The expired and revoked paths refuse through the same token lookup.
	now := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return now }
	expiring, expiringShown := inviteToken(t)
	if _, err := b.AddInvited("cy@example.com", "Cy", expiringShown); err != nil {
		t.Fatalf("add cy: %v", err)
	}
	now = now.Add(24 * time.Hour)
	if _, _, err := b.FindByLink(expiring); !errors.Is(err, ErrLinkExpired) {
		t.Errorf("expired FindByLink err = %v, want ErrLinkExpired", err)
	}
	if _, _, err := b.RedeemLink(expiring, Credential{PasswordHash: newHash}); !errors.Is(err, ErrLinkExpired) {
		t.Errorf("expired RedeemLink err = %v, want ErrLinkExpired", err)
	}
	revoked, revokedShown := inviteToken(t)
	if _, err := b.AddInvited("di@example.com", "Di", revokedShown); err != nil {
		t.Fatalf("add di: %v", err)
	}
	if err := b.Revoke("di@example.com"); err != nil {
		t.Fatalf("revoke di: %v", err)
	}
	if _, _, err := b.FindByLink(revoked); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("revoked link err = %v, want ErrLinkInvalid", err)
	}
}

func TestConcurrentRedeemLinkHasOneWinner(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.CreateInviteLink("ana@example.com", shown); err != nil {
		t.Fatalf("invite: %v", err)
	}
	second, err := Open(b.path)
	if err != nil {
		t.Fatalf("open second: %v", err)
	}
	second.Now = b.Now
	hash := activeAnasPassword(t)
	const workers = 8
	results := make(chan error, workers)
	start := make(chan struct{})
	var wait sync.WaitGroup
	for index := range workers {
		wait.Add(1)
		go func(index int) {
			defer wait.Done()
			<-start
			handle := b
			if index%2 == 1 {
				handle = second
			}
			_, _, err := handle.RedeemLink(token, Credential{PasswordHash: hash})
			results <- err
		}(index)
	}
	close(start)
	wait.Wait()
	close(results)
	wins := 0
	for err := range results {
		switch {
		case err == nil:
			wins++
		case errors.Is(err, ErrLinkInvalid):
		default:
			t.Errorf("unexpected redeem error: %v", err)
		}
	}
	if wins != 1 {
		t.Fatalf("%d link redemptions won, want exactly 1", wins)
	}
	person, found, err := b.Find("ana@example.com")
	if err != nil || !found || person.State != Active || person.PasswordHash != hash || person.Link != nil {
		t.Errorf("after race: %+v found=%v err=%v", person, found, err)
	}
}
