package people

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"golang.org/x/crypto/argon2"
)

func inviteToken(t *testing.T) (string, string) {
	t.Helper()
	token, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("new link token: %v", err)
	}
	return token, identity.DisplayLinkToken(token)
}

func activeAnasPassword(t *testing.T) string {
	t.Helper()
	password := "correct horse battery staple"
	hash, err := identity.HashPassword(password)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	return hash
}

func TestAddInvitedStoresOnlyTheHashOfTheInviteLink(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	token, shown := inviteToken(t)
	before := b.Now()
	added, err := b.AddInvited("ana@example.com", "Ana", shown)
	if err != nil {
		t.Fatalf("add invited: %v", err)
	}
	if added.State != Invited || added.Role != RoleMember || !added.CanCreate {
		t.Errorf("added = %+v, want an invited member who may create rooms", added)
	}
	if added.Link == nil {
		t.Fatal("the invited person has no link")
	}
	if added.Link.Kind != LinkInvite {
		t.Errorf("link kind = %q, want invite", added.Link.Kind)
	}
	if added.Link.Hash != identity.HashLinkToken(token) {
		t.Errorf("stored hash = %q, want the SHA-256 of the token", added.Link.Hash)
	}
	if !added.Link.Expires.Equal(before.Add(24 * time.Hour)) {
		t.Errorf("link expires = %s, want 24 hours after %s", added.Link.Expires, before)
	}
	raw, err := os.ReadFile(b.path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode: %v", err)
	}
	stored := doc.People[1].Link
	if stored == nil || stored.Hash == token || stored.Hash == shown {
		t.Errorf("the file holds the token: %+v", stored)
	}
	if strings.Contains(string(raw), `"`+token+`"`) || strings.Contains(string(raw), `"`+shown+`"`) {
		t.Errorf("the file holds the token verbatim:\n%s", raw)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana again", token); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate add err = %v, want ErrExists", err)
	}
	if _, err := b.AddInvited("bo@example.com", "", "  "); !errors.Is(err, ErrLinkToken) {
		t.Fatalf("empty token err = %v, want ErrLinkToken", err)
	}
}

func TestReplaceAndClearLink(t *testing.T) {
	b := book(t)
	now := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return now }
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	first := mustToken(t)
	now = now.Add(time.Hour)
	second, shown := inviteToken(t)
	replaced, err := b.ReplaceLink("ana@example.com", LinkReset, shown)
	if err != nil {
		t.Fatalf("replace: %v", err)
	}
	if replaced.Link == nil || replaced.Link.Kind != LinkReset || replaced.Link.Hash != identity.HashLinkToken(second) {
		t.Errorf("replaced link = %+v, want a reset link for the second token", replaced.Link)
	}
	if !replaced.Link.Expires.Equal(now.Add(24 * time.Hour)) {
		t.Errorf("replaced expiry = %s, want %s", replaced.Link.Expires, now.Add(24*time.Hour))
	}
	if _, err := b.ReplaceLink("ana@example.com", LinkKind("other"), first); err == nil {
		t.Error("an unknown link kind was accepted")
	}
	if _, err := b.ReplaceLink("nobody@example.com", LinkReset, first); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown person err = %v", err)
	}
	cleared, err := b.ClearLink("ana@example.com")
	if err != nil {
		t.Fatalf("clear: %v", err)
	}
	if cleared.Link != nil || cleared.Email != "ana@example.com" || cleared.Name != "Ana" {
		t.Errorf("clear returned %+v, want ana with no link", cleared)
	}
	if again, err := b.ClearLink("ana@example.com"); err != nil || again.Link != nil {
		t.Errorf("clearing twice = %+v, %v", again.Link, err)
	}
	if _, err := b.ClearLink("nobody@example.com"); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("clear unknown err = %v", err)
	}
}

func TestRedeemInviteSetsCredentialActivatesAndConsumesLink(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("replace: %v", err)
	}
	hash, err := identity.HashPassword("ana's long password")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	passkey := Passkey{CredentialID: []byte("cred-1"), PublicKey: []byte("pub-1"), SignCount: 1, Name: "Laptop", RPID: "example.com"}
	redeemed, err := b.RedeemInvite("ana@example.com", " "+strings.ToLower(shown)+" ", Credential{PasswordHash: hash, Passkeys: []Passkey{passkey}})
	if err != nil {
		t.Fatalf("redeem: %v", err)
	}
	if redeemed.State != Active || redeemed.Role != RoleMember || redeemed.LastSeen != b.today() {
		t.Errorf("redeemed = %+v, want an active member last seen today", redeemed)
	}
	if redeemed.PasswordHash != hash || len(redeemed.Passkeys) != 1 || redeemed.Passkeys[0].Name != "Laptop" {
		t.Errorf("credentials = %q, %+v", redeemed.PasswordHash, redeemed.Passkeys)
	}
	if redeemed.Link != nil {
		t.Errorf("the link survived redemption: %+v", redeemed.Link)
	}
	if check, err := b.CheckPassword("ana@example.com", "ana's long password"); err != nil || !check.Matched {
		t.Errorf("new password did not match: %+v, %v", check, err)
	}
	if check, err := b.CheckPassword("ana@example.com", "wrong password here"); err != nil || check.Matched {
		t.Errorf("wrong password matched: %+v, %v", check, err)
	}
	if _, err := b.RedeemInvite("ana@example.com", token, Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("second redeem err = %v, want ErrLinkInvalid", err)
	}

	// An empty credential is refused and the link is not consumed.
	if _, err := b.AddInvited("bo@example.com", "Bo", mustToken(t)); err != nil {
		t.Fatalf("add bo: %v", err)
	}
	boToken, boShown := inviteToken(t)
	if _, err := b.ReplaceLink("bo@example.com", LinkInvite, boToken); err != nil {
		t.Fatalf("replace bo: %v", err)
	}
	if _, err := b.RedeemInvite("bo@example.com", boShown, Credential{}); !errors.Is(err, ErrNoCredential) {
		t.Errorf("empty credential err = %v, want ErrNoCredential", err)
	}
	if bo, found, err := b.Find("bo@example.com"); err != nil || !found || bo.State != Invited || bo.Link == nil {
		t.Errorf("empty credential changed the record: %+v, %v, %v", bo, found, err)
	}
	// An invite link cannot be redeemed through reset, and a reset link cannot be redeemed through invite.
	if _, err := b.RedeemReset("bo@example.com", boToken, Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("invite as reset err = %v, want ErrLinkInvalid", err)
	}
	resetToken, resetShown := inviteToken(t)
	if _, err := b.ReplaceLink("bo@example.com", LinkReset, resetToken); err != nil {
		t.Fatalf("replace bo reset: %v", err)
	}
	if _, err := b.RedeemInvite("bo@example.com", resetShown, Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("reset as invite err = %v, want ErrLinkInvalid", err)
	}
	if _, err := b.RedeemInvite("bo@example.com", "WRONG-TOKEN-2345", Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("wrong token err = %v, want ErrLinkInvalid", err)
	}
	if bo, found, err := b.Find("bo@example.com"); err != nil || !found || bo.State != Invited || bo.Link == nil || bo.PasswordHash != "" {
		t.Errorf("failed redemptions changed the record: %+v, %v, %v", bo, found, err)
	}
}

func TestInviteLinkExpiresAndRevokedLinksFail(t *testing.T) {
	b := book(t)
	now := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return now }
	token, shown := inviteToken(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", token); err != nil {
		t.Fatalf("add: %v", err)
	}
	hash := activeAnasPassword(t)
	now = now.Add(24 * time.Hour)
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: hash}); !errors.Is(err, ErrLinkExpired) {
		t.Fatalf("expired err = %v, want ErrLinkExpired", err)
	}

	// One second before the deadline still works.
	before := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return before }
	if _, err := b.AddInvited("bea@example.com", "Bea", mustToken(t)); err != nil {
		t.Fatalf("add bea: %v", err)
	}
	beaToken, beaShown := inviteToken(t)
	if _, err := b.ReplaceLink("bea@example.com", LinkInvite, beaToken); err != nil {
		t.Fatalf("replace bea: %v", err)
	}
	before = before.Add(24*time.Hour - time.Second)
	if _, err := b.RedeemInvite("bea@example.com", beaShown, Credential{PasswordHash: hash}); err != nil {
		t.Fatalf("redeem before expiry: %v", err)
	}

	// Revoking clears the link, and a stale token cannot redeem a revoked record.
	now = time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
	b.Now = func() time.Time { return now }
	if _, err := b.AddInvited("cy@example.com", "Cy", mustToken(t)); err != nil {
		t.Fatalf("add cy: %v", err)
	}
	cyToken, cyShown := inviteToken(t)
	if _, err := b.ReplaceLink("cy@example.com", LinkInvite, cyToken); err != nil {
		t.Fatalf("replace cy: %v", err)
	}
	if err := b.Revoke("cy@example.com"); err != nil {
		t.Fatalf("revoke cy: %v", err)
	}
	if _, err := b.RedeemInvite("cy@example.com", cyShown, Credential{PasswordHash: hash}); !errors.As(err, &ErrRevoked{}) {
		t.Fatalf("revoked redeem err = %v, want ErrRevoked", err)
	}
	if _, err := b.ReplaceLink("cy@example.com", LinkInvite, cyToken); !errors.As(err, &ErrRevoked{}) {
		t.Errorf("revoked replace link err = %v, want ErrRevoked", err)
	}
}

func TestConcurrentInviteRedemptionHasOneWinner(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("replace: %v", err)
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
			_, err := handle.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: hash})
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
			t.Errorf("unexpected redemption error: %v", err)
		}
	}
	if wins != 1 {
		t.Fatalf("%d redemptions won, want exactly 1", wins)
	}
	person, found, err := b.Find("ana@example.com")
	if err != nil || !found || person.State != Active || person.PasswordHash != hash || person.Link != nil {
		t.Errorf("after race: %+v found=%v err=%v", person, found, err)
	}
}

func TestRedeemResetReplacesCredentialsAndKeepsIdentity(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	invite, inviteShown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, invite); err != nil {
		t.Fatalf("invite: %v", err)
	}
	oldHash, err := identity.HashPassword("old long password")
	if err != nil {
		t.Fatalf("hash old: %v", err)
	}
	oldPasskey := Passkey{CredentialID: []byte("old-cred"), PublicKey: []byte("old-pub"), SignCount: 2, Name: "Old", RPID: "example.com"}
	if _, err := b.RedeemInvite("ana@example.com", inviteShown, Credential{PasswordHash: oldHash, Passkeys: []Passkey{oldPasskey}}); err != nil {
		t.Fatalf("redeem invite: %v", err)
	}
	before, _, _ := b.Find("ana@example.com")

	reset, resetShown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkReset, reset); err != nil {
		t.Fatalf("reset link: %v", err)
	}
	newHash, err := identity.HashPassword("new long password")
	if err != nil {
		t.Fatalf("hash new: %v", err)
	}
	newPasskey := Passkey{CredentialID: []byte("new-cred"), PublicKey: []byte("new-pub"), SignCount: 1, Name: "New", RPID: "example.com"}
	after, err := b.RedeemReset("ana@example.com", " "+strings.ToLower(resetShown)+" ", Credential{PasswordHash: newHash, Passkeys: []Passkey{newPasskey}})
	if err != nil {
		t.Fatalf("redeem reset: %v", err)
	}
	if after.Email != before.Email || after.Role != before.Role || after.State != Active || after.Created != before.Created {
		t.Errorf("reset changed identity: before=%+v after=%+v", before, after)
	}
	if after.PasswordHash != newHash || len(after.Passkeys) != 1 || after.Passkeys[0].Name != "New" {
		t.Errorf("reset left old credentials: %+v", after)
	}
	if after.Link != nil {
		t.Errorf("reset link survived: %+v", after.Link)
	}
	if check, err := b.CheckPassword("ana@example.com", "old long password"); err != nil || check.Matched {
		t.Errorf("old password still matched: %+v, %v", check, err)
	}
	if check, err := b.CheckPassword("ana@example.com", "new long password"); err != nil || !check.Matched {
		t.Errorf("new password did not match: %+v, %v", check, err)
	}
	if _, err := b.RedeemReset("ana@example.com", reset, Credential{PasswordHash: newHash}); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("second reset err = %v, want ErrLinkInvalid", err)
	}

	// A reset may leave a passkey-only account, and an empty credential is refused without consuming the link.
	passkeyOnly, passkeyShown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkReset, passkeyOnly); err != nil {
		t.Fatalf("passkey reset link: %v", err)
	}
	if _, err := b.RedeemReset("ana@example.com", passkeyShown, Credential{}); !errors.Is(err, ErrNoCredential) {
		t.Errorf("empty reset credential err = %v, want ErrNoCredential", err)
	}
	only, err := b.RedeemReset("ana@example.com", passkeyShown, Credential{Passkeys: []Passkey{newPasskey}})
	if err != nil {
		t.Fatalf("passkey-only reset: %v", err)
	}
	if only.PasswordHash != "" || len(only.Passkeys) != 1 {
		t.Errorf("passkey-only reset = %q, %+v", only.PasswordHash, only.Passkeys)
	}
	if check, err := b.CheckPassword("ana@example.com", "new long password"); err != nil || check.Matched {
		t.Errorf("cleared password still matched: %+v, %v", check, err)
	}
}

func TestSetPasswordAndPasskey(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("replace: %v", err)
	}
	firstHash := activeAnasPassword(t)
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: firstHash}); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	secondHash, err := identity.HashPassword("another long password")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	updated, err := b.SetPassword("ana@example.com", secondHash)
	if err != nil {
		t.Fatalf("set password: %v", err)
	}
	if updated.PasswordHash != secondHash {
		t.Errorf("password hash was not replaced")
	}
	if check, _ := b.CheckPassword("ana@example.com", "correct horse battery staple"); check.Matched {
		t.Error("the old password still matches")
	}
	if check, _ := b.CheckPassword("ana@example.com", "another long password"); !check.Matched {
		t.Error("the new password does not match")
	}

	key := Passkey{CredentialID: []byte("cred-1"), PublicKey: []byte("pub-1"), SignCount: 1, Name: "Laptop", RPID: "example.com"}
	withKey, err := b.SetPasskey("ana@example.com", key)
	if err != nil {
		t.Fatalf("set passkey: %v", err)
	}
	if len(withKey.Passkeys) != 1 || withKey.Passkeys[0].Name != "Laptop" || !withKey.Passkeys[0].Created.Equal(b.Now()) {
		t.Errorf("passkey = %+v, want the key with a creation time from the clock", withKey.Passkeys)
	}
	updatedKey := key
	updatedKey.Name = "Work laptop"
	updatedKey.SignCount = 7
	withKey, err = b.SetPasskey("ana@example.com", updatedKey)
	if err != nil {
		t.Fatalf("update passkey: %v", err)
	}
	if len(withKey.Passkeys) != 1 || withKey.Passkeys[0].Name != "Work laptop" || withKey.Passkeys[0].SignCount != 7 {
		t.Errorf("updated passkey = %+v", withKey.Passkeys)
	}
	secondKey := Passkey{CredentialID: []byte("cred-2"), PublicKey: []byte("pub-2"), SignCount: 1, Name: "Phone", RPID: "example.com"}
	withKey, err = b.SetPasskey("ana@example.com", secondKey)
	if err != nil || len(withKey.Passkeys) != 2 {
		t.Errorf("second passkey = %+v, %v", withKey.Passkeys, err)
	}
	if _, err := b.SetPasskey("ana@example.com", Passkey{Name: "No id"}); !errors.Is(err, ErrEmptyPasskey) {
		t.Errorf("empty credential id err = %v, want ErrEmptyPasskey", err)
	}
	if _, err := b.SetPasskey("nobody@example.com", secondKey); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown set passkey err = %v", err)
	}
	if _, err := b.SetPassword("nobody@example.com", secondHash); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown set password err = %v", err)
	}
	if cleared, err := b.SetPassword("ana@example.com", ""); err != nil || cleared.PasswordHash != "" {
		t.Errorf("clearing a password with passkeys present = %q, %v", cleared.PasswordHash, err)
	}

	// Clearing the last credential of an active person is refused.
	if _, err := b.AddInvited("bo@example.com", "Bo", mustToken(t)); err != nil {
		t.Fatalf("add bo: %v", err)
	}
	boToken, boShown := inviteToken(t)
	if _, err := b.ReplaceLink("bo@example.com", LinkInvite, boToken); err != nil {
		t.Fatalf("replace bo: %v", err)
	}
	if _, err := b.RedeemInvite("bo@example.com", boShown, Credential{PasswordHash: secondHash}); err != nil {
		t.Fatalf("redeem bo: %v", err)
	}
	if _, err := b.SetPassword("bo@example.com", ""); !errors.Is(err, ErrNoCredential) {
		t.Errorf("clearing last credential err = %v, want ErrNoCredential", err)
	}
	if check, _ := b.CheckPassword("bo@example.com", "another long password"); !check.Matched {
		t.Error("the refused clear changed the password")
	}
}

func TestCheckPasswordRefusalsAndRehash(t *testing.T) {
	b := book(t)
	if _, err := b.CheckPassword("nobody@example.com", "anything at all"); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown err = %v, want ErrUnknown", err)
	}
	if _, err := b.AddInvited("invited@example.com", "Invited", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	if check, err := b.CheckPassword("invited@example.com", "anything at all"); err != nil || check.Matched {
		t.Errorf("invited without a password = %+v, %v; want no match and no error", check, err)
	}

	// A hash written under weaker parameters reports that login should rehash it.
	password := "correct horse battery staple"
	weak := weakHash(t, password)
	path := filepath.Join(t.TempDir(), "people.json")
	written := `{"people":[{"email":"ana@example.com","role":"member","state":"active","password_hash":"` + weak + `"}]}`
	if err := os.WriteFile(path, []byte(written), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	opened, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	check, err := opened.CheckPassword("ana@example.com", password)
	if err != nil || !check.Matched || !check.NeedsRehash {
		t.Errorf("weak hash check = %+v, %v; want matched and needs-rehash", check, err)
	}
	if err := opened.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if _, err := opened.CheckPassword("ana@example.com", password); !errors.As(err, &ErrRevoked{}) {
		t.Errorf("revoked check err = %v, want ErrRevoked", err)
	}
}

func TestRevokeClearsCredentialsAndLinkAndRestoreIsInvited(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	invite, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, invite); err != nil {
		t.Fatalf("invite: %v", err)
	}
	hash := activeAnasPassword(t)
	passkey := Passkey{CredentialID: []byte("cred"), PublicKey: []byte("pub"), SignCount: 1, Name: "Laptop", RPID: "example.com"}
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: hash, Passkeys: []Passkey{passkey}}); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	reset, _ := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkReset, reset); err != nil {
		t.Fatalf("reset link: %v", err)
	}
	if err := b.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	revoked, _, err := b.Find("ana@example.com")
	if err != nil {
		t.Fatalf("find: %v", err)
	}
	if revoked.State != Revoked || revoked.PasswordHash != "" || len(revoked.Passkeys) != 0 || revoked.Link != nil {
		t.Errorf("revoked record still holds credentials or a link: %+v", revoked)
	}
	restored, err := b.Restore("ana@example.com")
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if restored.State != Invited || restored.PasswordHash != "" || len(restored.Passkeys) != 0 || restored.Link != nil {
		t.Errorf("restored record = %+v, want invited with no credentials or link", restored)
	}
}

func TestOldPeopleFileWithoutCredentialsLoadsUnchanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "people.json")
	old := `{"people":[
  {"email":"me@example.com","name":"Me","role":"admin","state":"active","created":"2026-10-30","last_seen":"2026-10-30"},
  {"email":"ana@example.com","name":"Ana","role":"member","state":"invited","models":["faux/faux-1"],"can_create":true,"created":"2026-10-30"}]}
`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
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
		t.Fatalf("loaded %d people, want 2", len(list))
	}
	admin, found, err := opened.Admin()
	if err != nil || !found {
		t.Fatalf("admin: found=%v err=%v", found, err)
	}
	if admin.Email != "me@example.com" || admin.Name != "Me" || admin.State != Active || admin.Created != "2026-10-30" {
		t.Errorf("admin loaded as %+v", admin)
	}
	if admin.PasswordHash != "" || admin.Passkeys != nil || admin.Link != nil {
		t.Errorf("old admin gained credential fields: %+v", admin)
	}
	ana, found, err := opened.Find("ana@example.com")
	if err != nil || !found || ana.State != Invited || len(ana.Models) != 1 || !ana.CanCreate {
		t.Errorf("ana loaded as %+v, found=%v, err=%v", ana, found, err)
	}
	if ana.PasswordHash != "" || ana.Passkeys != nil || ana.Link != nil {
		t.Errorf("old member gained credential fields: %+v", ana)
	}
	// A plain read did not rewrite the file.
	raw, err := os.ReadFile(path)
	if err != nil || string(raw) != old {
		t.Errorf("reading changed the old file:\n%s", raw)
	}
	if _, err := opened.SetModels("ana@example.com", []string{"faux/faux-1"}); err != nil {
		t.Fatalf("set models: %v", err)
	}
	raw, err = os.ReadFile(path)
	if err != nil {
		t.Fatalf("read after write: %v", err)
	}
	for _, absent := range []string{"password_hash", "passkeys", `"link"`} {
		if strings.Contains(string(raw), absent) {
			t.Errorf("the rewritten old book gained %s:\n%s", absent, raw)
		}
	}
}

func TestPersonViewNeverCarriesSecrets(t *testing.T) {
	person := Person{
		Email:        "ana@example.com",
		Name:         "Ana",
		Role:         RoleMember,
		State:        State("active"),
		Models:       []string{"faux/faux-1"},
		CanCreate:    true,
		PasswordHash: "password-hash-secret",
		Passkeys: []Passkey{{
			CredentialID: []byte("credential-id-secret"),
			PublicKey:    []byte("public-key-secret"),
			SignCount:    3,
			Name:         "Laptop",
			RPID:         "example.com",
			Created:      time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC),
		}},
		Link: &Link{
			Kind:    LinkReset,
			Hash:    "link-hash-secret",
			Expires: time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC),
		},
	}
	raw, err := json.Marshal(person.View())
	if err != nil {
		t.Fatalf("marshal view: %v", err)
	}
	text := string(raw)
	wantID := PasskeyID([]byte("credential-id-secret"))
	for _, secret := range []string{
		"password-hash-secret", "credential-id-secret", "public-key-secret", "link-hash-secret",
		"password_hash", `"hash"`, "credential_id", "public_key", "sign_count", "flags",
	} {
		if strings.Contains(text, secret) {
			t.Errorf("the API view carries %q: %s", secret, text)
		}
	}
	for _, present := range []string{
		`"has_password":true`, `"name":"Laptop"`, `"kind":"reset"`, `"expires":"2026-10-31T12:00:00Z"`,
		`"id":"` + wantID + `"`, `"rp_id":"example.com"`,
	} {
		if !strings.Contains(text, present) {
			t.Errorf("the API view lacks metadata %s: %s", present, text)
		}
	}
}

func mustToken(t *testing.T) string {
	t.Helper()
	token, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	return token
}

// weakHash builds a valid PHC string below the current parameters, so the check reports that a
// successful login should rehash it.
func weakHash(t *testing.T, password string) string {
	t.Helper()
	salt := []byte("0123456789abcdef")
	digest := argon2.IDKey([]byte(password), salt, 2, 32*1024, 1, 32)
	encoding := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=32768,t=2,p=1$%s$%s",
		encoding.EncodeToString(salt), encoding.EncodeToString(digest))
}
