// Invite and reset links: one active link per person, stored as a SHA-256 hash with a 24-hour
// expiry, redeemed once under the book lock (plan D3).
package people

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

// LinkKind is what a link may do: invite activates an invited person, reset replaces an active
// person's credentials.
type LinkKind string

const (
	// LinkInvite lets an invited person set a credential and become active.
	LinkInvite LinkKind = "invite"
	// LinkReset lets an active person replace every credential.
	LinkReset LinkKind = "reset"
)

// Link is the one active link on a record. Only its hash is stored; the token is shown once by
// the caller that minted it.
type Link struct {
	Kind    LinkKind  `json:"kind"`
	Hash    string    `json:"hash"`
	Expires time.Time `json:"expires"`
}

const linkLifetime = 24 * time.Hour

// The link refusals. Expiry and a wrong/used link are separate sentences so the screen can say
// whether to ask for a new one or check the code that was typed.
var (
	ErrLinkToken   = errors.New("a link needs a token")
	ErrLinkInvalid = errors.New("this link is not valid: ask the admin for a new one")
	ErrLinkExpired = errors.New("this link has expired: ask the admin for a new one")
)

// AddInvited names a person with an invite link in one write, so the first copy of the link is
// already stored hashed when the creator sees it.
func (b *Book) AddInvited(email, name, linkToken string) (Person, error) {
	link, err := b.newLink(LinkInvite, linkToken)
	if err != nil {
		return Person{}, err
	}
	return b.add(email, name, link)
}

// ReplaceLink puts a fresh invite or reset link on a person, replacing any earlier link when the
// owner regenerates or switches purpose.
func (b *Book) ReplaceLink(email string, kind LinkKind, linkToken string) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	link, err := b.newLink(kind, linkToken)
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
		if records[index].State == Revoked {
			return Person{}, ErrRevoked{Email: address}
		}
		records[index].Link = link
		if err := b.write(records); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
}

// ClearLink ends the active link without touching credentials or state.
func (b *Book) ClearLink(email string) (Person, error) {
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
		records[index].Link = nil
		if err := b.write(records); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
}

// RedeemInvite checks the invite link's hash and expiry under the lock, sets the first credential,
// activates the person and consumes the link in one write. Two concurrent redemptions have one
// winner because the second sees no link.
func (b *Book) RedeemInvite(email, token string, credential Credential) (Person, error) {
	return b.redeem(email, LinkInvite, token, credential)
}

// RedeemReset replaces every credential of the person without changing email or role, consumes
// the link, and leaves the record active. Sessions are ended by the caller that owns them.
func (b *Book) RedeemReset(email, token string, credential Credential) (Person, error) {
	return b.redeem(email, LinkReset, token, credential)
}

func (b *Book) redeem(email string, kind LinkKind, token string, credential Credential) (Person, error) {
	address, err := address(email)
	if err != nil {
		return Person{}, err
	}
	if credential.empty() {
		return Person{}, ErrNoCredential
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
		if records[index].State == Revoked {
			return Person{}, ErrRevoked{Email: address}
		}
		if err := b.matchLink(records[index].Link, kind, token); err != nil {
			return Person{}, err
		}
		records[index].PasswordHash = credential.PasswordHash
		records[index].Passkeys = clonePasskeys(credential.Passkeys)
		records[index].Link = nil
		records[index].LastSeen = b.today()
		if kind == LinkInvite {
			records[index].State = Active
		}
		if err := b.write(records); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
}

func (b *Book) newLink(kind LinkKind, token string) (*Link, error) {
	if kind != LinkInvite && kind != LinkReset {
		return nil, fmt.Errorf("%q is not a link kind", kind)
	}
	if strings.TrimSpace(token) == "" {
		return nil, ErrLinkToken
	}
	return &Link{
		Kind:    kind,
		Hash:    identity.HashLinkToken(token),
		Expires: b.now().Add(linkLifetime),
	}, nil
}

func (b *Book) matchLink(link *Link, kind LinkKind, token string) error {
	if link == nil || link.Kind != kind {
		return ErrLinkInvalid
	}
	want := identity.HashLinkToken(token)
	if subtle.ConstantTimeCompare([]byte(link.Hash), []byte(want)) != 1 {
		return ErrLinkInvalid
	}
	if !b.now().Before(link.Expires) {
		return ErrLinkExpired
	}
	return nil
}
