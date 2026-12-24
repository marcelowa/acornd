// Invite and reset links: one active link per person, stored as a SHA-256 hash with a 24-hour
// expiry, redeemed once under the book lock (plan D3).
package people

import (
	"crypto/subtle"
	"errors"
	"fmt"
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
	// errInviteNeedsInvited and errResetNeedsActive keep each owner action on the person it can
	// help: an active person replaces a credential with reset, an invited one joins with invite.
	errInviteNeedsInvited = errors.New("only an invited person needs an invite link: create a reset link for an active person")
	errResetNeedsActive   = errors.New("only an active person can use a reset link: create an invite link for somebody who has not signed in")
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
	return b.setLink(email, kind, linkToken, false)
}

// CreateInviteLink puts a fresh 24-hour invite link on an invited person, replacing any earlier
// link. An active or revoked person is refused rather than handed a link that cannot help them.
func (b *Book) CreateInviteLink(email, linkToken string) (Person, error) {
	return b.setLink(email, LinkInvite, linkToken, true)
}

// CreateResetLink puts a fresh 24-hour reset link on an active person, replacing any earlier
// link. An invited or revoked person is refused: they need an invite link instead.
func (b *Book) CreateResetLink(email, linkToken string) (Person, error) {
	return b.setLink(email, LinkReset, linkToken, true)
}

func (b *Book) setLink(email string, kind LinkKind, linkToken string, requireState bool) (Person, error) {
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
	index := recordIndex(records, address)
	if index < 0 {
		return Person{}, ErrUnknown{Email: address}
	}
	if records[index].State == Revoked {
		return Person{}, ErrRevoked{Email: address}
	}
	if requireState {
		if err := stateForLink(records[index].State, kind); err != nil {
			return Person{}, err
		}
	}
	records[index].Link = link
	if err := b.write(records); err != nil {
		return Person{}, err
	}
	return records[index], nil
}

func recordIndex(records []Person, address string) int {
	for index := range records {
		if records[index].Email == address {
			return index
		}
	}
	return -1
}

func stateForLink(state State, kind LinkKind) error {
	if kind == LinkInvite && state != Invited {
		return errInviteNeedsInvited
	}
	if kind == LinkReset && state != Active {
		return errResetNeedsActive
	}
	return nil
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

// FindByLink looks up the person holding the active link matching token without consuming it. It
// checks the same hash, expiry and kind/state rules as RedeemLink so a caller can refuse before
// doing expensive password work. The token is normalized and compared in constant time.
func (b *Book) FindByLink(token string) (Person, LinkKind, error) {
	normalized := identity.NormalizeLinkToken(token)
	if normalized == "" {
		return Person{}, "", ErrLinkToken
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, "", err
	}
	defer release()
	index, found := findLinkRecord(records, normalized)
	if !found {
		return Person{}, "", ErrLinkInvalid
	}
	kind, err := b.linkState(&records[index], normalized)
	if err != nil {
		return Person{}, "", err
	}
	return records[index], kind, nil
}

// RedeemLink consumes the active invite or reset link matching token without needing the email in
// the request: the link itself finds its record, its stored kind chooses invite activation or
// reset replacement, and the credential and consumed link are written atomically under the lock.
func (b *Book) RedeemLink(token string, credential Credential) (Person, LinkKind, error) {
	normalized := identity.NormalizeLinkToken(token)
	if normalized == "" {
		return Person{}, "", ErrLinkToken
	}
	if credential.empty() {
		return Person{}, "", ErrNoCredential
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	release, records, err := b.lock()
	if err != nil {
		return Person{}, "", err
	}
	defer release()
	index, found := findLinkRecord(records, normalized)
	if !found {
		return Person{}, "", ErrLinkInvalid
	}
	kind, err := b.linkState(&records[index], normalized)
	if err != nil {
		return Person{}, "", err
	}
	if err := b.applyRedemption(records, index, kind, credential); err != nil {
		return Person{}, "", err
	}
	return records[index], kind, nil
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
		if !stateAllowsLink(records[index].State, kind) {
			return Person{}, ErrLinkInvalid
		}
		if err := b.applyRedemption(records, index, kind, credential); err != nil {
			return Person{}, err
		}
		return records[index], nil
	}
	return Person{}, ErrUnknown{Email: address}
}

// applyRedemption writes the credential, clears the link and records the visit in one book write.
// Invite activates; reset leaves email, role and state alone. A passkey id owned by another person
// is refused before anything is written.
func (b *Book) applyRedemption(records []Person, index int, kind LinkKind, credential Credential) error {
	if err := ensurePasskeysUnused(records, records[index].Email, credential.Passkeys); err != nil {
		return err
	}
	records[index].PasswordHash = credential.PasswordHash
	records[index].Passkeys = preparedPasskeys(credential.Passkeys, b.now())
	records[index].Link = nil
	records[index].LastSeen = b.today()
	if kind == LinkInvite {
		records[index].State = Active
	}
	return b.write(records)
}

// linkState checks the stored link on a record again under the lock and returns its kind. Expiry,
// revocation and the kind's required state each have their own refusal.
func (b *Book) linkState(record *Person, token string) (LinkKind, error) {
	if record.State == Revoked {
		return "", ErrRevoked{Email: record.Email}
	}
	link := record.Link
	if link == nil || subtle.ConstantTimeCompare([]byte(link.Hash), []byte(identity.HashLinkToken(token))) != 1 {
		return "", ErrLinkInvalid
	}
	if !b.now().Before(link.Expires) {
		return "", ErrLinkExpired
	}
	if !stateAllowsLink(record.State, link.Kind) {
		return "", ErrLinkInvalid
	}
	return link.Kind, nil
}

// findLinkRecord scans every record instead of stopping at the first match so the lookup time does
// not say where in the file a person sits. A duplicated token still has one deterministic winner.
func findLinkRecord(records []Person, token string) (int, bool) {
	want := identity.HashLinkToken(token)
	found := -1
	for index := range records {
		link := records[index].Link
		if link == nil {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(link.Hash), []byte(want)) == 1 && found < 0 {
			found = index
		}
	}
	return found, found >= 0
}

func stateAllowsLink(state State, kind LinkKind) bool {
	switch kind {
	case LinkInvite:
		return state == Invited
	case LinkReset:
		return state == Active
	default:
		return false
	}
}

func (b *Book) newLink(kind LinkKind, token string) (*Link, error) {
	if kind != LinkInvite && kind != LinkReset {
		return nil, fmt.Errorf("%q is not a link kind", kind)
	}
	normalized := identity.NormalizeLinkToken(token)
	if normalized == "" {
		return nil, ErrLinkToken
	}
	return &Link{
		Kind:    kind,
		Hash:    identity.HashLinkToken(normalized),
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
