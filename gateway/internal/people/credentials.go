// Credentials and the API-facing view: password hashes and passkeys stay in the book, while a
// screen sees only whether a credential exists and the passkey's label.
package people

import (
	"bytes"
	"errors"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

// Passkey is one registered WebAuthn credential. The credential id and public key are stored as
// bytes, and the sign count is the authenticator's monotonic counter.
type Passkey struct {
	CredentialID []byte    `json:"credential_id"`
	PublicKey    []byte    `json:"public_key"`
	SignCount    uint32    `json:"sign_count"`
	Name         string    `json:"name,omitempty"`
	RPID         string    `json:"rp_id"`
	Created      time.Time `json:"created"`
}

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
// public key or credential id; adding one here is how a secret reaches a browser.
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

// PasskeyView is the part of a passkey a People screen shows.
type PasskeyView struct {
	Name    string    `json:"name,omitempty"`
	Created time.Time `json:"created"`
}

// LinkView says an invite or reset link is open and when it expires, never its hash.
type LinkView struct {
	Kind    LinkKind  `json:"kind"`
	Expires time.Time `json:"expires"`
}

// The credential refusals.
var (
	ErrNoCredential = errors.New("a person needs a password or a passkey")
	ErrEmptyPasskey = errors.New("a passkey needs a credential id")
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
		view.Passkeys = append(view.Passkeys, PasskeyView{Name: passkey.Name, Created: passkey.Created})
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

// SetPasskey adds a passkey or replaces one with the same credential id. A missing creation time
// is filled from the book's clock so tests and callers do not need their own.
func (b *Book) SetPasskey(email string, passkey Passkey) (Person, error) {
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
	for index := range records {
		if records[index].Email != address {
			continue
		}
		records[index].Passkeys = upsertPasskey(records[index].Passkeys, passkey)
		if err := b.write(records); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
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
		copied[index] = passkey
		copied[index].CredentialID = bytes.Clone(passkey.CredentialID)
		copied[index].PublicKey = bytes.Clone(passkey.PublicKey)
	}
	return copied
}
