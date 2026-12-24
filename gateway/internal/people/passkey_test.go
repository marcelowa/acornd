package people

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func samplePasskey(id string, flags uint8) Passkey {
	return Passkey{
		CredentialID: []byte(id),
		PublicKey:    []byte("pub-" + id),
		SignCount:    0,
		Flags:        flags,
		Name:         "Laptop",
		RPID:         "console.example.com",
	}
}

func TestPasskeyFlagsStableIDAndView(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	key := samplePasskey("cred-1", 0x1d)
	updated, err := b.AddPasskey("ana@example.com", key)
	if err != nil {
		t.Fatalf("add passkey: %v", err)
	}
	if len(updated.Passkeys) != 1 || updated.Passkeys[0].Flags != 0x1d {
		t.Fatalf("passkey = %+v, want flags preserved", updated.Passkeys)
	}
	if updated.Passkeys[0].ID() != PasskeyID([]byte("cred-1")) {
		t.Errorf("id = %q, want hash of credential id", updated.Passkeys[0].ID())
	}
	raw, err := os.ReadFile(b.path)
	if err != nil {
		t.Fatalf("read book: %v", err)
	}
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode book: %v", err)
	}
	if doc.People[0].Passkeys[0].Flags != 0x1d {
		t.Errorf("stored flags = %#x, want 0x1d", doc.People[0].Passkeys[0].Flags)
	}
	view := updated.View()
	if len(view.Passkeys) != 1 {
		t.Fatalf("view passkeys = %+v", view.Passkeys)
	}
	if view.Passkeys[0].ID != updated.Passkeys[0].ID() || view.Passkeys[0].RPID != "console.example.com" || view.Passkeys[0].Name != "Laptop" {
		t.Errorf("view passkey = %+v", view.Passkeys[0])
	}
	text, _ := json.Marshal(view)
	for _, secret := range []string{"cred-1", "pub-cred-1", "credential_id", "public_key", "flags"} {
		if strings.Contains(string(text), secret) {
			t.Errorf("view leaked %q: %s", secret, text)
		}
	}
}

func TestFindPasskeyAddRejectsCrossPersonDuplicate(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	if _, err := b.AddPasskey("me@example.com", samplePasskey("shared", 1)); err != nil {
		t.Fatalf("add admin key: %v", err)
	}
	if _, err := b.AddPasskey("ana@example.com", samplePasskey("shared", 1)); !errors.Is(err, ErrPasskeyInUse) {
		t.Fatalf("duplicate cross-person err = %v, want ErrPasskeyInUse", err)
	}
	// The refused add wrote nothing for ana.
	ana, _, _ := b.Find("ana@example.com")
	if len(ana.Passkeys) != 0 {
		t.Errorf("refused add wrote a passkey: %+v", ana.Passkeys)
	}
	// Same person may update their own passkey record.
	updated := samplePasskey("shared", 0x1c)
	updated.Name = "Renamed"
	updated.SignCount = 4
	me, err := b.AddPasskey("me@example.com", updated)
	if err != nil || len(me.Passkeys) != 1 || me.Passkeys[0].Name != "Renamed" || me.Passkeys[0].Flags != 0x1c || me.Passkeys[0].SignCount != 4 {
		t.Fatalf("update own = %+v, %v", me.Passkeys, err)
	}
	person, passkey, found, err := b.FindPasskey([]byte("shared"))
	if err != nil || !found || person.Email != "me@example.com" || passkey.Name != "Renamed" {
		t.Errorf("FindPasskey = %+v %+v found=%v err=%v", person, passkey, found, err)
	}
	if _, _, found, err := b.FindPasskey([]byte("missing")); err != nil || found {
		t.Errorf("missing FindPasskey found=%v err=%v", found, err)
	}
	if _, _, found, err := b.FindPasskey(nil); err != nil || found {
		t.Errorf("empty FindPasskey found=%v err=%v", found, err)
	}
	if _, err := b.AddPasskey("ana@example.com", Passkey{}); !errors.Is(err, ErrEmptyPasskey) {
		t.Errorf("empty id err = %v", err)
	}
	if _, err := b.AddPasskey("nobody@example.com", samplePasskey("x", 0)); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown add err = %v", err)
	}
}

func TestRecordPasskeyUseWritesCounterAndFlagsOnly(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	hash := activeAnasPassword(t)
	if _, err := b.AddPasskey("ana@example.com", samplePasskey("cred-1", 0x05)); err != nil {
		t.Fatalf("add passkey: %v", err)
	}
	if _, err := b.SetPassword("ana@example.com", hash); err != nil {
		t.Fatalf("set password: %v", err)
	}
	before, _, _ := b.Find("ana@example.com")
	updated, err := b.RecordPasskeyUse("ana@example.com", []byte("cred-1"), 9, 0x1d)
	if err != nil {
		t.Fatalf("record use: %v", err)
	}
	key := updated.Passkeys[0]
	if key.SignCount != 9 || key.Flags != 0x1d || key.Name != before.Passkeys[0].Name || key.RPID != before.Passkeys[0].RPID || !key.Created.Equal(before.Passkeys[0].Created) {
		t.Errorf("updated passkey = %+v, want only counter and flags changed", key)
	}
	if updated.PasswordHash != before.PasswordHash || updated.Email != before.Email || updated.LastSeen != before.LastSeen {
		t.Errorf("record use changed other fields: %+v", updated)
	}
	if _, err := b.RecordPasskeyUse("ana@example.com", []byte("other"), 1, 0); !errors.Is(err, ErrPasskeyMissing) {
		t.Errorf("missing use err = %v", err)
	}
	if _, err := b.RecordPasskeyUse("ana@example.com", nil, 1, 0); !errors.Is(err, ErrEmptyPasskey) {
		t.Errorf("empty use err = %v", err)
	}
	if _, err := b.RecordPasskeyUse("nobody@example.com", []byte("cred-1"), 1, 0); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown use err = %v", err)
	}
}

func TestRenameRemoveAndLastPasskeyProtection(t *testing.T) {
	b := book(t)
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	hash := activeAnasPassword(t)
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("replace: %v", err)
	}
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{Passkeys: []Passkey{samplePasskey("one", 0), samplePasskey("two", 0)}}); err != nil {
		t.Fatalf("redeem passkey-only: %v", err)
	}
	firstID := PasskeyID([]byte("one"))
	secondID := PasskeyID([]byte("two"))
	renamed, err := b.RenamePasskey("ana@example.com", firstID, " Work laptop ")
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if renamed.Passkeys[0].Name != "Work laptop" {
		t.Errorf("renamed = %+v", renamed.Passkeys)
	}
	if _, err := b.RenamePasskey("ana@example.com", firstID, "  "); !errors.Is(err, ErrPasskeyName) {
		t.Errorf("empty rename err = %v", err)
	}
	if _, err := b.RenamePasskey("ana@example.com", "missing", "Other"); !errors.Is(err, ErrPasskeyMissing) {
		t.Errorf("missing rename err = %v", err)
	}
	if _, err := b.RenamePasskey("nobody@example.com", firstID, "Other"); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown rename err = %v", err)
	}
	left, err := b.RemovePasskey("ana@example.com", firstID)
	if err != nil || len(left.Passkeys) != 1 || left.Passkeys[0].ID() != secondID {
		t.Fatalf("remove first = %+v, %v", left.Passkeys, err)
	}
	if _, err := b.RemovePasskey("ana@example.com", secondID); !errors.Is(err, ErrNoCredential) {
		t.Fatalf("remove last passkey err = %v, want ErrNoCredential", err)
	}
	still, _, _ := b.Find("ana@example.com")
	if len(still.Passkeys) != 1 {
		t.Error("refused removal dropped the last passkey")
	}
	if _, err := b.RemovePasskey("ana@example.com", "missing"); !errors.Is(err, ErrPasskeyMissing) {
		t.Errorf("missing remove err = %v", err)
	}
	if _, err := b.RemovePasskey("nobody@example.com", secondID); !errors.As(err, &ErrUnknown{}) {
		t.Errorf("unknown remove err = %v", err)
	}
	// A password makes removing the last passkey allowed.
	if _, err := b.SetPassword("ana@example.com", hash); err != nil {
		t.Fatalf("set password: %v", err)
	}
	removed, err := b.RemovePasskey("ana@example.com", secondID)
	if err != nil || len(removed.Passkeys) != 0 || removed.PasswordHash != hash {
		t.Errorf("remove with password = %+v, %v", removed, err)
	}
}

func TestClaimWithCredentialIsAtomicForPasskeys(t *testing.T) {
	b := book(t)
	passkey := samplePasskey("admin-key", 0x0d)
	claimed, err := b.ClaimWithCredential("me@example.com", "Me", Credential{Passkeys: []Passkey{passkey}})
	if err != nil {
		t.Fatalf("claim passkey only: %v", err)
	}
	if claimed.Role != RoleAdmin || claimed.State != Active || claimed.PasswordHash != "" || len(claimed.Passkeys) != 1 || claimed.Passkeys[0].Flags != 0x0d {
		t.Errorf("claimed = %+v", claimed)
	}
	withPassword, err := b.ClaimWithCredential("other@example.com", "Other", Credential{})
	if !errors.Is(err, ErrNoCredential) || withPassword.Email != "" {
		t.Errorf("empty claim = %+v, %v; want ErrNoCredential", withPassword, err)
	}

	// A passkey already owned by somebody else refuses the claim without making an admin.
	blocked := book(t)
	if _, err := blocked.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add: %v", err)
	}
	if _, err := blocked.SetPasskey("ana@example.com", samplePasskey("shared", 0)); err != nil {
		t.Fatalf("set ana passkey: %v", err)
	}
	if _, err := blocked.ClaimWithCredential("me@example.com", "Me", Credential{Passkeys: []Passkey{samplePasskey("shared", 0)}}); !errors.Is(err, ErrPasskeyInUse) {
		t.Fatalf("claim duplicate err = %v, want ErrPasskeyInUse", err)
	}
	if _, found, err := blocked.Admin(); err != nil || found {
		t.Fatalf("failed claim made an admin: found=%v err=%v", found, err)
	}
	hash := activeAnasPassword(t)
	both, err := blocked.ClaimWithCredential("me@example.com", "Me", Credential{PasswordHash: hash, Passkeys: []Passkey{samplePasskey("fresh", 0x1d)}})
	if err != nil || both.PasswordHash != hash || len(both.Passkeys) != 1 || both.Passkeys[0].Flags != 0x1d {
		t.Errorf("claim both = %+v, %v", both, err)
	}
}

func TestRedeemLinkRefusesDuplicatePasskeyAndResetClearsOld(t *testing.T) {
	b := book(t)
	if _, err := b.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := b.SetPasskey("me@example.com", samplePasskey("admin-key", 0)); err != nil {
		t.Fatalf("admin key: %v", err)
	}
	if _, err := b.AddInvited("ana@example.com", "Ana", mustToken(t)); err != nil {
		t.Fatalf("add ana: %v", err)
	}
	token, shown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkInvite, token); err != nil {
		t.Fatalf("invite: %v", err)
	}
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{Passkeys: []Passkey{samplePasskey("admin-key", 0)}}); !errors.Is(err, ErrPasskeyInUse) {
		t.Fatalf("invite duplicate err = %v", err)
	}
	ana, _, _ := b.Find("ana@example.com")
	if ana.State != Invited || ana.Link == nil || len(ana.Passkeys) != 0 {
		t.Errorf("refused invite changed ana: %+v", ana)
	}
	oldHash := activeAnasPassword(t)
	if _, err := b.RedeemInvite("ana@example.com", shown, Credential{PasswordHash: oldHash, Passkeys: []Passkey{samplePasskey("old-key", 0x05)}}); err != nil {
		t.Fatalf("redeem invite: %v", err)
	}
	resetToken, resetShown := inviteToken(t)
	if _, err := b.ReplaceLink("ana@example.com", LinkReset, resetToken); err != nil {
		t.Fatalf("reset link: %v", err)
	}
	if _, _, err := b.RedeemLink(resetShown, Credential{Passkeys: []Passkey{samplePasskey("admin-key", 0)}}); !errors.Is(err, ErrPasskeyInUse) {
		t.Fatalf("reset duplicate err = %v", err)
	}
	before, _, _ := b.Find("ana@example.com")
	if before.State != Active || before.Link == nil || len(before.Passkeys) != 1 || before.Passkeys[0].Flags != 0x05 || before.PasswordHash != oldHash {
		t.Errorf("refused reset changed ana: %+v", before)
	}
	after, kind, err := b.RedeemLink(resetShown, Credential{Passkeys: []Passkey{samplePasskey("new-key", 0x1d)}})
	if err != nil || kind != LinkReset {
		t.Fatalf("reset passkey-only = %+v kind=%q err=%v", after, kind, err)
	}
	if after.Email != "ana@example.com" || after.Role != RoleMember || after.State != Active || after.PasswordHash != "" || len(after.Passkeys) != 1 || after.Passkeys[0].ID() != PasskeyID([]byte("new-key")) || after.Passkeys[0].Flags != 0x1d {
		t.Errorf("reset did not replace credentials cleanly: %+v", after)
	}
	if after.Passkeys[0].Created.IsZero() {
		t.Error("reset passkey has no creation time")
	}
	// The passkey creation time falls back to the book's clock when callers leave it zero.
	if !after.Passkeys[0].Created.Equal(time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)) {
		t.Errorf("created = %s, want the book clock", after.Passkeys[0].Created)
	}
}
