// Passkey helpers: the WebAuthn relying party is built from the browser's Origin and Host,
// credentials convert to and from the fields the people book stores, and the user handle is
// derived from the normalized email (plan D4). This package stays a leaf: it knows requests and
// WebAuthn records, not workspaces or the book.
package identity

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

// PasskeySession is the library's session data stored verbatim between begin and finish.
type PasskeySession = webauthn.SessionData

// PasskeyCeremonyLifetime is how long a begun passkey prompt may take to finish. The challenge
// store enforces it with the server's injected clock; the library's own Enforce flag is left off
// because it reads time.Now directly.
const PasskeyCeremonyLifetime = 5 * time.Minute

// The passkey request refusals. Each is a sentence a person can act on, and the edge maps
// ErrPasskeyOriginMismatch to 403 while the rest are 400.
var (
	// ErrPasskeyOriginRequired is a passkey request with no Origin header. A browser always sends
	// one; refusing its absence keeps a script from steering the relying-party checks off.
	ErrPasskeyOriginRequired = errors.New("a passkey request needs the browser Origin header")
	// ErrPasskeyOriginMalformed is an Origin header that is not a plain http or https origin.
	ErrPasskeyOriginMalformed = errors.New("this passkey request's Origin header is not valid")
	// ErrPasskeyOriginMismatch is an Origin whose host is not this request's Host.
	ErrPasskeyOriginMismatch = errors.New("this passkey request came from another site")
	// ErrPasskeyScheme is a passkey request on plain HTTP to a host other than localhost. Passkeys
	// need HTTPS or localhost; password login remains the fallback on plain LAN (plan D2).
	ErrPasskeyScheme = errors.New("passkeys need HTTPS or localhost: use a password on plain HTTP")
	// ErrPasskeyIPHost is a passkey request on an IP address. WebAuthn RP IDs are domain strings,
	// and the library rejects IP literals, including 127.0.0.1.
	ErrPasskeyIPHost = errors.New("passkeys need a hostname, not an IP address: open the console by its name")
	// ErrPasskeyRPID is a hostname the WebAuthn library cannot use as a relying-party ID.
	ErrPasskeyRPID = errors.New("this address cannot use passkeys")
)

// PasskeyContext is the relying party for one request's origin. A different origin produces a
// different RPID and origin, and passkeys registered elsewhere are filtered out by RPID.
type PasskeyContext struct {
	WebAuthn *webauthn.WebAuthn
	RPID     string
	Origin   string
}

// PasskeyContextForRequest builds the relying party from the browser's Origin header. The Origin
// host must equal r.Host, so a proxied request and the page it serves agree. Behind Cloudflare
// Tunnel the Host header must be preserved for this check to pass. The scheme comes from Origin,
// never X-Forwarded-Proto, so a plain HTTP LAN origin cannot be promoted to HTTPS for passkeys.
func PasskeyContextForRequest(r *http.Request) (PasskeyContext, error) {
	origin, rpid, err := passkeyOrigin(r)
	if err != nil {
		return PasskeyContext{}, err
	}
	config := &webauthn.Config{
		RPID:                  rpid,
		RPDisplayName:         "acornd",
		RPOrigins:             []string{origin},
		AttestationPreference: protocol.PreferNoAttestation,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
			UserVerification:   protocol.VerificationRequired,
		},
		Timeouts: webauthn.TimeoutsConfig{
			Login:        webauthn.TimeoutConfig{Timeout: PasskeyCeremonyLifetime},
			Registration: webauthn.TimeoutConfig{Timeout: PasskeyCeremonyLifetime},
		},
	}
	relyingParty, err := webauthn.New(config)
	if err != nil {
		return PasskeyContext{}, fmt.Errorf("%w: %w", ErrPasskeyRPID, err)
	}
	return PasskeyContext{WebAuthn: relyingParty, RPID: rpid, Origin: origin}, nil
}

func passkeyOrigin(r *http.Request) (string, string, error) {
	raw := strings.TrimSpace(r.Header.Get("Origin"))
	if raw == "" {
		return "", "", ErrPasskeyOriginRequired
	}
	parsed, err := parseOriginURL(raw)
	if err != nil {
		return "", "", err
	}
	if !strings.EqualFold(parsed.Host, strings.TrimSpace(r.Host)) {
		return "", "", ErrPasskeyOriginMismatch
	}
	scheme := strings.ToLower(parsed.Scheme)
	hostname := strings.ToLower(parsed.Hostname())
	if err := validatePasskeyHost(scheme, hostname); err != nil {
		return "", "", err
	}
	if err := protocol.ValidateRPID(hostname); err != nil {
		return "", "", fmt.Errorf("%w: %w", ErrPasskeyRPID, err)
	}
	return scheme + "://" + strings.ToLower(parsed.Host), hostname, nil
}

func parseOriginURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return nil, ErrPasskeyOriginMalformed
	}
	if parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, ErrPasskeyOriginMalformed
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, ErrPasskeyOriginMalformed
	}
	parsed.Scheme = scheme
	return parsed, nil
}

func validatePasskeyHost(scheme, hostname string) error {
	if hostname == "" {
		return ErrPasskeyOriginMalformed
	}
	if net.ParseIP(hostname) != nil {
		return ErrPasskeyIPHost
	}
	if scheme == "http" && hostname != "localhost" {
		return ErrPasskeyScheme
	}
	return nil
}

// UserHandle is the deterministic WebAuthn user handle for a normalized email: the first 32
// bytes of its SHA-256. Changing a person's email later would break discoverable login for
// credentials registered under the old address unless the handle is stored alongside them.
func UserHandle(email string) []byte {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(email))))
	return bytes.Clone(sum[:32])
}

// PasskeyCredential is the subset of a stored passkey the WebAuthn library needs. Flags is the
// raw authenticator flags byte; restoring it with NewCredentialFlags keeps synced passkeys
// (backup eligible/state) acceptable to the library's consistency checks.
type PasskeyCredential struct {
	CredentialID []byte
	PublicKey    []byte
	SignCount    uint32
	Flags        uint8
}

func toWebAuthnCredential(c PasskeyCredential) webauthn.Credential {
	return webauthn.Credential{
		ID:        bytes.Clone(c.CredentialID),
		PublicKey: bytes.Clone(c.PublicKey),
		Flags:     webauthn.NewCredentialFlags(protocol.AuthenticatorFlags(c.Flags)),
		Authenticator: webauthn.Authenticator{
			SignCount: c.SignCount,
		},
	}
}

// VerifiedPasskey is one registration or assertion result in the fields the people book stores.
// CloneWarning is the library's sign-count rollback signal; the caller refuses login on it and
// leaves the stored counter alone.
type VerifiedPasskey struct {
	CredentialID []byte
	PublicKey    []byte
	SignCount    uint32
	Flags        uint8
	CloneWarning bool
}

// VerifiedPasskeyFrom copies a verified library credential into the stored shape. The raw flags
// byte carries the backup eligible/state bits and the updated user-verification state.
func VerifiedPasskeyFrom(credential *webauthn.Credential) VerifiedPasskey {
	if credential == nil {
		return VerifiedPasskey{}
	}
	return VerifiedPasskey{
		CredentialID: bytes.Clone(credential.ID),
		PublicKey:    bytes.Clone(credential.PublicKey),
		SignCount:    credential.Authenticator.SignCount,
		Flags:        uint8(credential.Flags.ProtocolValue()),
		CloneWarning: credential.Authenticator.CloneWarning,
	}
}

// PasskeyUser is the library's User implementation. The email is the login name; the handle is
// UserHandle(email), so discoverable login can find the same person by the handle the
// authenticator returns.
type PasskeyUser struct {
	id          []byte
	name        string
	displayName string
	credentials []webauthn.Credential
}

// NewPasskeyUser builds a WebAuthn user from an address and the passkeys allowed for a ceremony.
// Empty name or display name fall back to the normalized address.
func NewPasskeyUser(email, name, displayName string, credentials []PasskeyCredential) *PasskeyUser {
	address := strings.ToLower(strings.TrimSpace(email))
	name = strings.TrimSpace(name)
	if name == "" {
		name = address
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = name
	}
	converted := make([]webauthn.Credential, 0, len(credentials))
	for _, credential := range credentials {
		converted = append(converted, toWebAuthnCredential(credential))
	}
	return &PasskeyUser{
		id:          UserHandle(email),
		name:        name,
		displayName: displayName,
		credentials: converted,
	}
}

// WebAuthnID returns a copy of the deterministic user handle.
func (u *PasskeyUser) WebAuthnID() []byte { return bytes.Clone(u.id) }

// WebAuthnName returns the login name shown to the authenticator.
func (u *PasskeyUser) WebAuthnName() string { return u.name }

// WebAuthnDisplayName returns the human-readable name shown to the authenticator.
func (u *PasskeyUser) WebAuthnDisplayName() string { return u.displayName }

// WebAuthnCredentials returns the credentials this ceremony may use.
func (u *PasskeyUser) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

// BeginRegistration starts a discoverable, user-verified credential creation bound to this
// request's origin and RPID, excluding existing credentials when provided.
func (c PasskeyContext) BeginRegistration(user *PasskeyUser, exclude []PasskeyCredential) (*protocol.CredentialCreation, *webauthn.SessionData, error) {
	options := []webauthn.RegistrationOption{
		webauthn.WithRegistrationOrigin(c.Origin),
		webauthn.WithRegistrationRelyingPartyID(c.RPID),
	}
	descriptors := make([]protocol.CredentialDescriptor, 0, len(exclude))
	for _, credential := range exclude {
		if len(credential.CredentialID) == 0 {
			continue
		}
		descriptors = append(descriptors, protocol.CredentialDescriptor{
			Type:         protocol.PublicKeyCredentialType,
			CredentialID: protocol.URLEncodedBase64(bytes.Clone(credential.CredentialID)),
		})
	}
	if len(descriptors) > 0 {
		options = append(options, webauthn.WithExclusions(descriptors))
	}
	return c.WebAuthn.BeginRegistration(user, options...)
}

// FinishRegistration parses and verifies an attestation response against the stored session.
func (c PasskeyContext) FinishRegistration(user *PasskeyUser, session webauthn.SessionData, response []byte) (*webauthn.Credential, error) {
	parsed, err := protocol.ParseCredentialCreationResponseBytes(response)
	if err != nil {
		return nil, err
	}
	return c.WebAuthn.CreateCredential(user, session, parsed)
}

// BeginLogin starts an assertion ceremony for a known user and their allowed credentials.
func (c PasskeyContext) BeginLogin(user *PasskeyUser) (*protocol.CredentialAssertion, *webauthn.SessionData, error) {
	return c.WebAuthn.BeginLogin(user,
		webauthn.WithLoginOrigin(c.Origin),
		webauthn.WithLoginRelyingPartyID(c.RPID),
		webauthn.WithUserVerification(protocol.VerificationRequired),
	)
}

// BeginDiscoverableLogin starts a usernameless assertion ceremony: no allowed credentials, and
// the authenticator returns the user handle for the credential it chose.
func (c PasskeyContext) BeginDiscoverableLogin() (*protocol.CredentialAssertion, *webauthn.SessionData, error) {
	return c.WebAuthn.BeginDiscoverableLogin(
		webauthn.WithLoginOrigin(c.Origin),
		webauthn.WithLoginRelyingPartyID(c.RPID),
		webauthn.WithUserVerification(protocol.VerificationRequired),
	)
}

// FinishLogin parses and verifies an assertion response against the stored session.
func (c PasskeyContext) FinishLogin(user *PasskeyUser, session webauthn.SessionData, response []byte) (*webauthn.Credential, error) {
	parsed, err := protocol.ParseCredentialRequestResponseBytes(response)
	if err != nil {
		return nil, err
	}
	return c.WebAuthn.ValidateLogin(user, session, parsed)
}

// UserLookup resolves a discoverable assertion's raw credential id and user handle to its user.
type UserLookup func(rawID, userHandle []byte) (*PasskeyUser, error)

// FinishDiscoverableLogin parses and verifies a discoverable assertion, using lookup to find the
// account the credential belongs to.
func (c PasskeyContext) FinishDiscoverableLogin(lookup UserLookup, session webauthn.SessionData, response []byte) (*webauthn.Credential, error) {
	parsed, err := protocol.ParseCredentialRequestResponseBytes(response)
	if err != nil {
		return nil, err
	}
	handler := func(rawID, userHandle []byte) (webauthn.User, error) {
		user, err := lookup(rawID, userHandle)
		if err != nil {
			return nil, err
		}
		if user == nil {
			return nil, errors.New("no account owns this passkey")
		}
		return user, nil
	}
	_, credential, err := c.WebAuthn.ValidatePasskeyLogin(handler, session, parsed)
	return credential, err
}

// CredentialIDFromAssertion parses just enough of an assertion response to read its credential id
// for rate-limit accounting before the full verification runs.
func CredentialIDFromAssertion(response []byte) ([]byte, error) {
	parsed, err := protocol.ParseCredentialRequestResponseBytes(response)
	if err != nil {
		return nil, err
	}
	return bytes.Clone(parsed.RawID), nil
}
