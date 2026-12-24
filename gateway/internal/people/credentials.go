// Credentials and the API-facing view: password hashes and passkeys stay in the book, while a
// screen sees only whether a password exists and each passkey's safe metadata.
package people

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

// Passkey is one registered WebAuthn credential. The credential id and public key are stored as
// bytes, the sign count is the authenticator's monotonic counter, and Flags is the raw WebAuthn
// authenticator flags byte so synced passkeys keep their backup-eligible/state bits across reads.
type Passkey struct {
	CredentialID []byte    `json:"credential_id"`
	PublicKey    []byte    `json:"public_key"`
	SignCount    uint32    `json:"sign_count"`
	Flags        uint8     `json:"flags,omitempty"`
	Name         string    `json:"name,omitempty"`
	RPID         string    `json:"rp_id"`
	Created      time.Time `json:"created"`
}

// PasskeyID is the stable non-secret identifier a view and account route use for one passkey:
// base64url of the SHA-256 of its credential id. The raw credential id stays in the book, and the
// id is not a secret even if the hash becomes public.
func PasskeyID(credentialID []byte) string {
	sum := sha256.Sum256(credentialID)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// ID is this passkey's stable public identifier.
func (p Passkey) ID() string { return PasskeyID(p.CredentialID) }

// Credential is what an invite or reset link sets: a password hash, passkeys, or both. The hash
// is produced by identity.HashPassword before the book lock is taken, so a slow hash never holds
// the file lock.
type Credential struct {
	PasswordHash string
	Passkeys     []Passkey
}

func (c Credential) empty() bool {
	return c.PasswordHash == "" && len(c.Passkeys) == 0
}

// PasswordCheck is the answer to checking a password without exposing the stored hash.
type PasswordCheck struct {
	Matched     bool
	NeedsRehash bool
}

// PersonView is the shape an API may return. It deliberately has no password hash, link hash,
// public key or raw credential id; adding one here is how a secret reaches a browser.
type PersonView struct {
	Email       string        `json:"email"`
	Name        string        `json:"name,omitempty"`
	Role        Role          `json:"role"`
	State       State         `json:"state"`
	Models      []string      `json:"models,omitempty"`
	CanCreate   bool          `json:"can_create,omitempty"`
	Created     string        `json:"created,omitempty"`
	LastSeen    string        `json:"last_seen,omitempty"`
	HasPassword bool          `json:"has_password"`
	Passkeys    []PasskeyView `json:"passkeys,omitempty"`
	Link        *LinkView     `json:"link,omitempty"`
}

// PasskeyView is the part of a passkey a People or Account screen shows. ID is the stable
// non-secret identifier used to rename or remove it; RPID says which origin registered it. No
// public key, credential id, sign count or raw flags leave the book.
type PasskeyView struct {
	ID      string    `json:"id"`
	Name    string    `json:"name,omitempty"`
	Created time.Time `json:"created"`
	RPID    string    `json:"rp_id"`
}

// LinkView says an invite or reset link is open and when it expires, never its hash.
type LinkView struct {
	Kind    LinkKind  `json:"kind"`
	Expires time.Time `json:"expires"`
}

// The credential refusals.
var (
	ErrNoCredential   = errors.New("a person needs a password or a passkey")
	ErrEmptyPasskey   = errors.New("a passkey needs a credential id")
	ErrPasskeyInUse   = errors.New("that passkey is already registered to another person")
	ErrPasskeyMissing = errors.New("that passkey is not on this account")
	ErrPasskeyName    = errors.New("a passkey needs a name")
)

// View strips every secret from a record for an API response.
func (p Person) View() PersonView {
	view := PersonView{
		Email:       p.Email,
		Name:        p.Name,
		Role:        p.Role,
		State:       p.State,
		Models:      append([]string(nil), p.Models...),
		CanCreate:   p.CanCreate,
		Created:     p.Created,
		LastSeen:    p.LastSeen,
		HasPassword: p.PasswordHash != "",
	}
	for _, passkey := range p.Passkeys {
		view.Passkeys = append(view.Passkeys, PasskeyView{
			ID:      passkey.ID(),
			Name:    passkey.Name,
			Created: passkey.Created,
			RPID:    passkey.RPID,
		})
	}
	if p.Link != nil {
		view.Link = &LinkView{Kind: p.Link.Kind, Expires: p.Link.Expires}
	}
	return view
}

// SetPassword replaces the stored password hash. An empty hash removes the password, which is
// allowed only while a passkey remains for an active person (plan D2).
func (b *Book) SetPassword(email, passwordHash string) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, err
	}
	defer release()
	for index := range records {
		if records[index].Email != address {
			continue
		}
		if passwordHash == "" && len(records[index].Passkeys) == 0 && records[index].State == Active {
			return Person{}, ErrNoCredential
		}
		records[index].PasswordHash = passwordHash
		if err := b.write(records); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
}

// SetPasskey adds a passkey or replaces one with the same credential id on this person. It is
// the older name for AddPasskey and keeps the same cross-person uniqueness rule.
func (b *Book) SetPasskey(email string, passkey Passkey) (Person, error) {
	return b.AddPasskey(email, passkey)
}

// AddPasskey adds a passkey or updates this person's own passkey with the same credential id. A
// credential id already owned by another person is refused, because two records for one
// authenticator would make login ownership depend on scan order. A missing creation time is filled
// from the book's clock so tests and callers do not need their own.
func (b *Book) AddPasskey(email string, passkey Passkey) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	if len(passkey.CredentialID) == 0 {
		return Person{}, ErrEmptyPasskey
	}
	if passkey.Created.IsZero() {
		passkey.Created = b.now()
	}
	passkey.CredentialID = bytes.Clone(passkey.CredentialID)
	passkey.PublicKey = bytes.Clone(passkey.PublicKey)
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, err
	}
	defer release()
	index := recordIndex(records, address)
	if index < 0 {
		return Person{}, ErrUnknown{Email: address}
	}
	if err := ensurePasskeysUnused(records, address, []Passkey{passkey}); err != nil {
		return Person{}, err
	}
	records[index].Passkeys = upsertPasskey(records[index].Passkeys, passkey)
	if err := b.write(records); err != nil {
		return Person{}, err
	}
	return records[index], nil
}

// FindPasskey looks up the person and passkey owning a raw credential id without writing the
// book. Login uses it to resolve a discoverable credential and to reject a stored RPID that does
// not match the current origin.
func (b *Book) FindPasskey(credentialID []byte) (Person, Passkey, bool, error) {
	if len(credentialID) == 0 {
		return Person{}, Passkey{}, false, nil
	}
	records, err := b.read()
	if err != nil {
		return Person{}, Passkey{}, false, err
	}
	for _, person := range records {
		for _, passkey := range person.Passkeys {
			if bytes.Equal(passkey.CredentialID, credentialID) {
				return person, clonePasskey(passkey), true, nil
			}
		}
	}
	return Person{}, Passkey{}, false, nil
}

// RecordPasskeyUse atomically writes back a passkey's sign count and raw flags after a successful
// assertion. The caller refuses CloneWarning before calling this, so the stored counter never
// moves backwards.
func (b *Book) RecordPasskeyUse(email string, credentialID []byte, signCount uint32, flags uint8) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	if len(credentialID) == 0 {
		return Person{}, ErrEmptyPasskey
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, err
	}
	defer release()
	index := recordIndex(records, address)
	if index < 0 {
		return Person{}, ErrUnknown{Email: address}
	}
	for passkeyIndex := range records[index].Passkeys {
		if bytes.Equal(records[index].Passkeys[passkeyIndex].CredentialID, credentialID) {
			records[index].Passkeys[passkeyIndex].SignCount = signCount
			records[index].Passkeys[passkeyIndex].Flags = flags
			if err := b.write(records); err != nil {
				return Person{}, err
			}
			return records[index], nil
		}
	}
	return Person{}, ErrPasskeyMissing
}

// RenamePasskey changes the display name of one passkey identified by its stable public id.
func (b *Book) RenamePasskey(email, id, name string) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return Person{}, ErrPasskeyName
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, err
	}
	defer release()
	index := recordIndex(records, address)
	if index < 0 {
		return Person{}, ErrUnknown{Email: address}
	}
	passkeyIndex := passkeyIndexByID(records[index].Passkeys, id)
	if passkeyIndex < 0 {
		return Person{}, ErrPasskeyMissing
	}
	records[index].Passkeys[passkeyIndex].Name = name
	if err := b.write(records); err != nil {
		return Person{}, err
	}
	return records[index], nil
}

// RemovePasskey deletes one passkey identified by its stable public id. Removing the last
// credential of a person with no password is refused (plan D2).
func (b *Book) RemovePasskey(email, id string) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, err
	}
	defer release()
	index := recordIndex(records, address)
	if index < 0 {
		return Person{}, ErrUnknown{Email: address}
	}
	remove := passkeyIndexByID(records[index].Passkeys, id)
	if remove < 0 {
		return Person{}, ErrPasskeyMissing
	}
	if records[index].PasswordHash == "" && len(records[index].Passkeys) == 1 {
		return Person{}, ErrNoCredential
	}
	passkeys := records[index].Passkeys
	records[index].Passkeys = append(passkeys[:remove], passkeys[remove+1:]...)
	if len(records[index].Passkeys) == 0 {
		records[index].Passkeys = nil
	}
	if err := b.write(records); err != nil {
		return Person{}, err
	}
	return records[index], nil
}

func passkeyIndexByID(passkeys []Passkey, id string) int {
	for index := range passkeys {
		if passkeys[index].ID() == id {
			return index
		}
	}
	return -1
}

// passkeyOwner finds the record holding a credential id, or -1 when none does.
func passkeyOwner(records []Person, credentialID []byte) int {
	for index := range records {
		for _, passkey := range records[index].Passkeys {
			if bytes.Equal(passkey.CredentialID, credentialID) {
				return index
			}
		}
	}
	return -1
}

// ensurePasskeysUnused refuses an empty credential id or one already owned by another person.
// The owner's own record is ignored so a reset or replacement may rewrite its credentials.
func ensurePasskeysUnused(records []Person, owner string, passkeys []Passkey) error {
	seen := make([][]byte, 0, len(passkeys))
	for _, passkey := range passkeys {
		if len(passkey.CredentialID) == 0 {
			return ErrEmptyPasskey
		}
		for _, prior := range seen {
			if bytes.Equal(prior, passkey.CredentialID) {
				return ErrPasskeyInUse
			}
		}
		seen = append(seen, passkey.CredentialID)
		index := passkeyOwner(records, passkey.CredentialID)
		if index >= 0 && records[index].Email != owner {
			return ErrPasskeyInUse
		}
	}
	return nil
}

func upsertPasskey(passkeys []Passkey, passkey Passkey) []Passkey {
	for index := range passkeys {
		if bytes.Equal(passkeys[index].CredentialID, passkey.CredentialID) {
			passkeys[index] = passkey
			return passkeys
		}
	}
	return append(passkeys, passkey)
}

// CheckPassword verifies a password without exposing the hash. A missing password is a
// non-match with no error so login can answer it like a wrong password; a revoked record is a
// refusal, and a weaker hash reports NeedsRehash for the caller to replace after login.
func (b *Book) CheckPassword(email, password string) (PasswordCheck, error) {
	address, err := address(email)
	if err != nil {
		return PasswordCheck{}, err
	}
	person, found, err := b.Find(address)
	if err != nil {
		return PasswordCheck{}, err
	}
	if !found {
		return PasswordCheck{}, ErrUnknown{Email: address}
	}
	if person.State == Revoked {
		return PasswordCheck{}, ErrRevoked{Email: address}
	}
	if person.PasswordHash == "" {
		// A person with no password and an unknown address must take the same work as a wrong
		// password so login timing does not reveal which accounts exist (plan D4/D7). The dummy
		// hash is a compile-time PHC string pinned by identity's own tests, so it cannot fail to parse.
		_, _ = identity.VerifyPassword(identity.DummyPasswordHash, password)
		return PasswordCheck{}, nil
	}
	check, err := identity.VerifyPassword(person.PasswordHash, password)
	if err != nil {
		return PasswordCheck{}, err
	}
	return PasswordCheck{Matched: check.Matched, NeedsRehash: check.NeedsRehash}, nil
}

// clonePasskeys deep-copies the byte slices so a caller cannot mutate a stored credential after
// the write.
func clonePasskeys(passkeys []Passkey) []Passkey {
	if len(passkeys) == 0 {
		return nil
	}
	copied := make([]Passkey, len(passkeys))
	for index, passkey := range passkeys {
		copied[index] = clonePasskey(passkey)
	}
	return copied
}

func clonePasskey(passkey Passkey) Passkey {
	passkey.CredentialID = bytes.Clone(passkey.CredentialID)
	passkey.PublicKey = bytes.Clone(passkey.PublicKey)
	return passkey
}

// preparedPasskeys clones a credential's passkeys and stamps missing creation times from the
// book clock, so a link redemption and an account add record the same complete passkey shape.
func preparedPasskeys(passkeys []Passkey, now time.Time) []Passkey {
	copied := clonePasskeys(passkeys)
	for index := range copied {
		if copied[index].Created.IsZero() {
			copied[index].Created = now
		}
	}
	return copied
}
