// Passkey ceremonies: the in-memory five-minute challenge store, discoverable passkey login and
// signed-in step-up (plan D4/D6). Link and account registration live beside this file.
package httpapi

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

const (
	// passkeyBodyLimit is the larger finish-body limit: an attestation certificate and public key
	// can exceed the 4 KiB password limit, while 64 KiB is still far below a denial-of-service body.
	passkeyBodyLimit = 64 << 10
	// maxPasskeyChallenges bounds the in-memory ceremony map. Expired entries are purged on every
	// insert and take; a full map evicts the oldest pending prompt rather than growing without bound.
	maxPasskeyChallenges = 1024
	// passkeyLoginFailureText is one plain sentence for every wrong, unknown, invited or revoked
	// passkey login, so the answer does not enumerate accounts or credentials.
	passkeyLoginFailureText        = "that passkey could not sign in"
	passkeyStepUpFailureText       = "that passkey was not right"
	passkeyRegistrationFailureText = "that passkey could not be verified: try again"
	passkeyExpiredText             = "this passkey prompt expired: start again"
	passkeyStartFailureText        = "could not start a passkey prompt: try again"
	defaultPasskeyName             = "Passkey"
	verifyRequestPrefix            = "verify-request:"
	registerRequestPrefix          = "passkey-register:"
	loginRequestPrefix             = "login-request:"
	loginFailPrefix                = "login-fail:"
	passwordFailPrefix             = "password:"
	passkeyFailPrefix              = "passkey:"
	stepUpFailPrefix               = "stepup:"
	passkeyClaimPrefix             = "claim:"
	passkeyRedeemPrefix            = "redeem:"
	passkeyLoginPrefix             = "login:"
	passkeyVerifyPrefix            = "verify:"
	passkeyAccountPrefix           = "account:"
)

// errPasskeyLookup is the internal refusal when a discoverable assertion's credential or user
// handle does not resolve to an active person on this origin. Login maps it to the same plain
// sentence as a wrong passkey.
var errPasskeyLookup = errors.New("this passkey does not belong to an active account on this origin")

// passkeyBeginAnswer is the begin response every passkey route shares: the browser options under
// publicKey, plus the random ceremony id for login, step-up and account ceremonies. Claim and link
// registration are keyed by the token instead, so they omit ceremony.
type passkeyBeginAnswer struct {
	Ceremony  string `json:"ceremony,omitempty"`
	PublicKey any    `json:"publicKey"`
}

// passkeyChallenge is one pending ceremony. Session is stored verbatim as the library returned it,
// including challenge, RPID, origin, user handle and extension state.
type passkeyChallenge struct {
	session identity.PasskeySession
	expires time.Time
	seq     uint64
}

// passkeyChallenges holds pending ceremonies in memory with the server's injected clock. The
// map is bounded so a burst of begin calls cannot grow memory without limit (plan D4/D7).
type passkeyChallenges struct {
	mu      sync.Mutex
	now     func() time.Time
	limit   int
	nextSeq uint64
	entries map[string]passkeyChallenge
}

func newPasskeyChallenges(now func() time.Time, limit int) *passkeyChallenges {
	return &passkeyChallenges{
		now:     now,
		limit:   limit,
		entries: make(map[string]passkeyChallenge),
	}
}

// put stores or replaces one ceremony and removes every expired entry first.
func (c *passkeyChallenges) put(key string, session identity.PasskeySession) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.purge(now)
	if _, exists := c.entries[key]; !exists && c.limit > 0 && len(c.entries) >= c.limit {
		c.evictOldest()
	}
	c.nextSeq++
	c.entries[key] = passkeyChallenge{
		session: session,
		expires: now.Add(identity.PasskeyCeremonyLifetime),
		seq:     c.nextSeq,
	}
}

// take removes one ceremony atomically and reports whether it was present and unexpired. The entry
// is gone even when the later verification fails, so one prompt can never be tried twice.
func (c *passkeyChallenges) take(key string) (identity.PasskeySession, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.purge(now)
	entry, ok := c.entries[key]
	if !ok {
		return identity.PasskeySession{}, false
	}
	delete(c.entries, key)
	return entry.session, true
}

func (c *passkeyChallenges) purge(now time.Time) {
	for key, entry := range c.entries {
		if !now.Before(entry.expires) {
			delete(c.entries, key)
		}
	}
}

func (c *passkeyChallenges) evictOldest() {
	oldestKey := ""
	var oldestSeq uint64 = math.MaxUint64
	for key, entry := range c.entries {
		if entry.seq < oldestSeq {
			oldestKey, oldestSeq = key, entry.seq
		}
	}
	if oldestKey != "" {
		delete(c.entries, oldestKey)
	}
}

func (s *Server) putChallenge(key string, session identity.PasskeySession) {
	s.initRuntime()
	s.challenges.put(key, session)
}

func (s *Server) takeChallenge(key string) (identity.PasskeySession, bool) {
	s.initRuntime()
	return s.challenges.take(key)
}

func passkeyKey(prefix, value string) string { return prefix + value }

func newPasskeyCeremony() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("creating a passkey ceremony: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func (s *Server) passkeyContext(w http.ResponseWriter, r *http.Request) (identity.PasskeyContext, bool) {
	ctx, err := identity.PasskeyContextForRequest(r)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, identity.ErrPasskeyOriginMismatch) {
			status = http.StatusForbidden
		}
		http.Error(w, err.Error(), status)
		return identity.PasskeyContext{}, false
	}
	return ctx, true
}

func storedCredential(passkey people.Passkey) identity.PasskeyCredential {
	return identity.PasskeyCredential{
		CredentialID: passkey.CredentialID,
		PublicKey:    passkey.PublicKey,
		SignCount:    passkey.SignCount,
		Flags:        passkey.Flags,
	}
}

func passkeyCredentialsFor(person people.Person, rpid string) []identity.PasskeyCredential {
	out := make([]identity.PasskeyCredential, 0, len(person.Passkeys))
	for _, passkey := range person.Passkeys {
		if passkey.RPID != rpid {
			continue
		}
		out = append(out, storedCredential(passkey))
	}
	return out
}

func allPasskeyCredentials(person people.Person) []identity.PasskeyCredential {
	out := make([]identity.PasskeyCredential, 0, len(person.Passkeys))
	for _, passkey := range person.Passkeys {
		out = append(out, storedCredential(passkey))
	}
	return out
}

func passkeyUser(person people.Person, rpid string) *identity.PasskeyUser {
	return identity.NewPasskeyUser(person.Email, person.Email, person.DisplayName(), passkeyCredentialsFor(person, rpid))
}

func registrationPasskeyUser(person people.Person) *identity.PasskeyUser {
	return identity.NewPasskeyUser(person.Email, person.Email, person.DisplayName(), nil)
}

func newRegistrationUser(email, name string) *identity.PasskeyUser {
	display := people.Person{Email: email, Name: strings.TrimSpace(name)}.DisplayName()
	return identity.NewPasskeyUser(email, email, display, nil)
}

func storedPasskey(verified identity.VerifiedPasskey, name, rpid string, created time.Time) people.Passkey {
	return people.Passkey{
		CredentialID: verified.CredentialID,
		PublicKey:    verified.PublicKey,
		SignCount:    verified.SignCount,
		Flags:        verified.Flags,
		Name:         name,
		RPID:         rpid,
		Created:      created,
	}
}

func cleanPasskeyName(raw string) string {
	name := strings.TrimSpace(raw)
	runes := []rune(name)
	if len(runes) > maxLabelLength {
		name = string(runes[:maxLabelLength])
	}
	return name
}

func passkeyDisplayName(raw string) string {
	name := cleanPasskeyName(raw)
	if name == "" {
		return defaultPasskeyName
	}
	return name
}

func validateOptionalPassword(password string) error {
	if password == "" {
		return nil
	}
	return identity.ValidatePassword(password)
}

func stepUpKeysFor(email string) stepUpKeys {
	account := accountKey(email)
	return stepUpKeys{
		password: passwordFailPrefix + account,
		stepUp:   stepUpFailPrefix + account,
	}
}

func (s *Server) refusePasskeyStepUp(w http.ResponseWriter, keys stepUpKeys) {
	s.failLimit(keys.password, limitWrongPassword)
	s.failLimit(keys.stepUp, limitStepUpFailures)
	http.Error(w, passkeyStepUpFailureText, http.StatusUnauthorized)
}

// sessionPasskeyBegin starts a discoverable login: no email is known yet, so the authenticator
// chooses a resident credential and returns its user handle on finish.
func (s *Server) sessionPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	address := s.clientAddress(r)
	if !s.limitRequest(w, loginRequestPrefix+address, limitLoginRequests) {
		return
	}
	if !s.settleFailure(w, loginFailPrefix+address) {
		return
	}
	assertion, session, err := ctx.BeginDiscoverableLogin()
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	ceremony, err := newPasskeyCeremony()
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	s.putChallenge(passkeyKey(passkeyLoginPrefix, ceremony), *session)
	writeJSON(w, http.StatusOK, passkeyBeginAnswer{Ceremony: ceremony, PublicKey: assertion.Response})
}

type passkeyLoginFinishBody struct {
	Ceremony   string          `json:"ceremony"`
	Credential json.RawMessage `json:"credential"`
	Client     string          `json:"client"`
	Label      string          `json:"label"`
}

// sessionPasskeyFinish resolves the owner by credential id, checks the person is active on this
// RPID, verifies user presence and verification, refuses a sign-count rollback, writes the new
// counter and flags before creating the device session, and answers with the session document.
func (s *Server) sessionPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body passkeyLoginFinishBody
	if !decodePasskey(w, r, &body) {
		return
	}
	ctx, session, addrKey, ok := s.passkeyLoginGate(w, r, body.Ceremony)
	if !ok {
		return
	}
	client, label, valid := s.clientAndLabel(w, r, body.Client, body.Label)
	if !valid {
		return
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return
	}
	rawID, err := identity.CredentialIDFromAssertion(body.Credential)
	if err != nil {
		s.refusePasskeyLogin(w, addrKey, "")
		return
	}
	attemptEmail, ok := s.passkeyLoginAttempt(w, rawID)
	if !ok {
		return
	}
	var authenticated people.Person
	lookup := func(credentialID, userHandle []byte) (*identity.PasskeyUser, error) {
		return s.lookupPasskeyLogin(ctx, credentialID, userHandle, &authenticated)
	}
	credential, err := ctx.FinishDiscoverableLogin(lookup, session, body.Credential)
	if err != nil {
		s.refusePasskeyLogin(w, addrKey, attemptEmail)
		return
	}
	verified := identity.VerifiedPasskeyFrom(credential)
	if verified.CloneWarning {
		s.refusePasskeyLogin(w, addrKey, authenticated.Email)
		return
	}
	s.completePasskeyLogin(w, r, authenticated, verified, client, label, addrKey)
}

// passkeyLoginGate applies the Origin, request-limit, address-failure and ceremony checks shared by
// a login finish, consuming the challenge atomically before verification.
func (s *Server) passkeyLoginGate(w http.ResponseWriter, r *http.Request, ceremony string) (identity.PasskeyContext, identity.PasskeySession, string, bool) {
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return identity.PasskeyContext{}, identity.PasskeySession{}, "", false
	}
	address := s.clientAddress(r)
	if !s.limitRequest(w, loginRequestPrefix+address, limitLoginRequests) {
		return identity.PasskeyContext{}, identity.PasskeySession{}, "", false
	}
	addrKey := loginFailPrefix + address
	if !s.settleFailure(w, addrKey) {
		return identity.PasskeyContext{}, identity.PasskeySession{}, "", false
	}
	session, ok := s.takeChallenge(passkeyKey(passkeyLoginPrefix, ceremony))
	if !ok {
		s.failLimit(addrKey, limitFailedLogin)
		http.Error(w, passkeyExpiredText, http.StatusUnauthorized)
		return identity.PasskeyContext{}, identity.PasskeySession{}, "", false
	}
	return ctx, session, addrKey, true
}

// passkeyLoginAttempt resolves the credential id's owner before full verification so a paused
// account answers 429 even with a valid authenticator response.
func (s *Server) passkeyLoginAttempt(w http.ResponseWriter, rawID []byte) (string, bool) {
	person, _, found, err := s.gate.People.FindPasskey(rawID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return "", false
	}
	if !found {
		return "", true
	}
	if !s.settleFailure(w, passkeyFailPrefix+accountKey(person.Email)) {
		return "", false
	}
	return person.Email, true
}

func (s *Server) lookupPasskeyLogin(ctx identity.PasskeyContext, credentialID, userHandle []byte, authenticated *people.Person) (*identity.PasskeyUser, error) {
	person, passkey, found, err := s.gate.People.FindPasskey(credentialID)
	if err != nil {
		return nil, err
	}
	if !found || person.State != people.Active || passkey.RPID != ctx.RPID || !bytes.Equal(identity.UserHandle(person.Email), userHandle) {
		return nil, errPasskeyLookup
	}
	*authenticated = person
	return passkeyUser(person, ctx.RPID), nil
}

func (s *Server) refusePasskeyLogin(w http.ResponseWriter, addrKey, email string) {
	s.failLimit(addrKey, limitFailedLogin)
	if email != "" {
		s.failLimit(passkeyFailPrefix+accountKey(email), limitWrongPassword)
	}
	http.Error(w, passkeyLoginFailureText, http.StatusUnauthorized)
}

func (s *Server) completePasskeyLogin(w http.ResponseWriter, r *http.Request, person people.Person, verified identity.VerifiedPasskey, client sessions.Client, label, addrKey string) {
	if person.Email == "" {
		s.refusePasskeyLogin(w, addrKey, "")
		return
	}
	if _, err := s.gate.People.RecordPasskeyUse(person.Email, verified.CredentialID, verified.SignCount, verified.Flags); err != nil {
		s.refusePasskeyUse(w, addrKey, person.Email, err)
		return
	}
	updated, err := s.gate.People.RecordLogin(person.Email)
	if err != nil {
		s.refusePasskeyUse(w, addrKey, person.Email, err)
		return
	}
	record, raw, err := s.createSession(updated.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(passkeyFailPrefix + accountKey(updated.Email))
	s.limiter.reset(passwordFailPrefix + accountKey(updated.Email))
	s.limiter.reset(addrKey)
	s.setSessionCookie(w, r, raw)
	s.writeSession(w, control.Caller{Admin: updated.Role == people.RoleAdmin, Email: updated.Email}, record, raw)
}

func (s *Server) refusePasskeyUse(w http.ResponseWriter, addrKey, email string, err error) {
	var unknown people.ErrUnknown
	var revoked people.ErrRevoked
	var invited people.ErrInvited
	if errors.Is(err, people.ErrPasskeyMissing) || errors.As(err, &unknown) || errors.As(err, &revoked) || errors.As(err, &invited) {
		s.refusePasskeyLogin(w, addrKey, email)
		return
	}
	http.Error(w, err.Error(), http.StatusInternalServerError)
}

// stepUpAuth checks that a passkey step-up has a signed-in session proof. A direct token proof
// answers the verified session document and ends the request.
func (s *Server) stepUpAuth(w http.ResponseWriter, r *http.Request) (requestAuth, bool) {
	auth, _ := authOf(r)
	if auth.proof == proofDoor {
		writeJSON(w, http.StatusOK, s.sessionAnswer(auth))
		return requestAuth{}, false
	}
	if auth.proof != proofSession || auth.session == nil || s.gate.Sessions == nil || s.gate.People == nil {
		http.Error(w, "sign in before confirming your passkey", http.StatusUnauthorized)
		return requestAuth{}, false
	}
	return auth, true
}

func (s *Server) stepUpRateGate(w http.ResponseWriter, r *http.Request, email string) (stepUpKeys, bool) {
	if !s.limitRequest(w, verifyRequestPrefix+s.clientAddress(r), limitLoginRequests) {
		return stepUpKeys{}, false
	}
	keys := stepUpKeysFor(email)
	if !s.settleFailure(w, keys.password) || !s.settleFailure(w, keys.stepUp) {
		return stepUpKeys{}, false
	}
	return keys, true
}

// sessionVerifyPasskeyBegin starts a step-up assertion for the signed-in person's passkeys on
// this origin. It creates no session; finish updates verified_at only.
func (s *Server) sessionVerifyPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	auth, ok := s.stepUpAuth(w, r)
	if !ok {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	if _, ok := s.stepUpRateGate(w, r, auth.caller.Email); !ok {
		return
	}
	person, err := s.gate.People.Admit(auth.caller.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	if len(passkeyCredentialsFor(person, ctx.RPID)) == 0 {
		http.Error(w, "this account has no passkey for this address", http.StatusBadRequest)
		return
	}
	assertion, session, err := ctx.BeginLogin(passkeyUser(person, ctx.RPID))
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	ceremony, err := newPasskeyCeremony()
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	s.putChallenge(passkeyKey(passkeyVerifyPrefix, ceremony), *session)
	writeJSON(w, http.StatusOK, passkeyBeginAnswer{Ceremony: ceremony, PublicKey: assertion.Response})
}

type passkeyVerifyFinishBody struct {
	Ceremony   string          `json:"ceremony"`
	Credential json.RawMessage `json:"credential"`
}

// sessionVerifyPasskeyFinish verifies the step-up assertion, records its counter and flags, updates
// only the session's verified_at, and refuses on CloneWarning or any failed verification. Failures
// count toward both the account and step-up limits.
func (s *Server) sessionVerifyPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	auth, ok := s.stepUpAuth(w, r)
	if !ok {
		return
	}
	var body passkeyVerifyFinishBody
	if !decodePasskey(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	email := auth.caller.Email
	keys, ok := s.stepUpRateGate(w, r, email)
	if !ok {
		return
	}
	session, ok := s.takeChallenge(passkeyKey(passkeyVerifyPrefix, body.Ceremony))
	if !ok {
		s.refusePasskeyStepUp(w, keys)
		return
	}
	person, ok := s.activeStepUpPerson(w, email, keys)
	if !ok {
		return
	}
	if !s.recordStepUpAssertion(w, ctx, person, session, body.Credential, keys) {
		return
	}
	updated, err := s.gate.Sessions.SetVerified(auth.session.ID)
	if err != nil {
		s.refuseSetVerified(w, r, err)
		return
	}
	s.limiter.reset(keys.password)
	s.limiter.reset(keys.stepUp)
	updatedAuth := requestAuth{
		caller:   auth.caller,
		session:  &updated,
		rawToken: auth.rawToken,
		proof:    proofSession,
		verified: true,
	}
	writeJSON(w, http.StatusOK, s.sessionAnswer(updatedAuth))
}

func (s *Server) activeStepUpPerson(w http.ResponseWriter, email string, keys stepUpKeys) (people.Person, bool) {
	person, found, err := s.gate.People.Find(email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return people.Person{}, false
	}
	if !found || !foundActive(person) {
		s.refusePasskeyStepUp(w, keys)
		return people.Person{}, false
	}
	return person, true
}

func (s *Server) recordStepUpAssertion(w http.ResponseWriter, ctx identity.PasskeyContext, person people.Person, session identity.PasskeySession, response []byte, keys stepUpKeys) bool {
	credential, err := ctx.FinishLogin(passkeyUser(person, ctx.RPID), session, response)
	if err != nil {
		s.refusePasskeyStepUp(w, keys)
		return false
	}
	verified := identity.VerifiedPasskeyFrom(credential)
	if verified.CloneWarning || !hasPasskey(person, verified.CredentialID, ctx.RPID) {
		s.refusePasskeyStepUp(w, keys)
		return false
	}
	if _, err := s.gate.People.RecordPasskeyUse(person.Email, verified.CredentialID, verified.SignCount, verified.Flags); err != nil {
		s.refusePasskeyUseStepUp(w, keys, err)
		return false
	}
	return true
}

func foundActive(person people.Person) bool {
	return person.Email != "" && person.State == people.Active
}

func hasPasskey(person people.Person, credentialID []byte, rpid string) bool {
	for _, passkey := range person.Passkeys {
		if passkey.RPID == rpid && bytes.Equal(passkey.CredentialID, credentialID) {
			return true
		}
	}
	return false
}

func (s *Server) refusePasskeyUseStepUp(w http.ResponseWriter, keys stepUpKeys, err error) {
	var unknown people.ErrUnknown
	var revoked people.ErrRevoked
	var invited people.ErrInvited
	if errors.Is(err, people.ErrPasskeyMissing) || errors.As(err, &unknown) || errors.As(err, &revoked) || errors.As(err, &invited) {
		s.refusePasskeyStepUp(w, keys)
		return
	}
	http.Error(w, err.Error(), http.StatusInternalServerError)
}
