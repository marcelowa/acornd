// The session routes: password login, the install-token break-glass login, the cookie-backed door's
// state, device listing and sign-out, step-up verification, and claiming a fresh install with its
// first password (plan D5/D6, HTTP API sketch).
package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

const (
	// loginFailureText is the one sentence every wrong/unknown/invited/revoked password login gets,
	// so the answer cannot be used to enumerate accounts (plan D4/D7).
	loginFailureText = "that email address and password do not match"
	// stepUpFailureText is the sentence a wrong password at the verify prompt gets.
	stepUpFailureText = "that password was not right"
	// maxLabelLength bounds a display-only device label from a body or User-Agent header.
	maxLabelLength = 200
)

var errArgonBusy = errors.New("the password hash is busy")

func (s *Server) sessionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/session", s.sessionState)
	mux.HandleFunc("POST /api/session", s.sessionPasswordLogin)
	mux.HandleFunc("POST /api/session/token", s.sessionTokenLogin)
	mux.HandleFunc("DELETE /api/session", s.sessionSignOut)
	mux.HandleFunc("GET /api/session/devices", s.sessionDevices)
	mux.HandleFunc("DELETE /api/session/devices/{id}", s.sessionDeviceRevoke)
	mux.HandleFunc("POST /api/session/sign-out-all", s.sessionSignOutAll)
	mux.HandleFunc("POST /api/session/verify", s.sessionVerify)
	mux.HandleFunc("POST /api/session/passkey/begin", s.sessionPasskeyBegin)
	mux.HandleFunc("POST /api/session/passkey/finish", s.sessionPasskeyFinish)
	mux.HandleFunc("POST /api/session/verify/passkey/begin", s.sessionVerifyPasskeyBegin)
	mux.HandleFunc("POST /api/session/verify/passkey/finish", s.sessionVerifyPasskeyFinish)
	mux.HandleFunc("POST /api/setup/claim", s.setupClaim)
	mux.HandleFunc("POST /api/setup/claim/passkey/begin", s.setupClaimPasskeyBegin)
	mux.HandleFunc("POST /api/setup/claim/passkey/finish", s.setupClaimPasskeyFinish)
}

// sessionState answers the sign-in screen's questions: setup mode, signed in, who, and whether the
// session is fresh enough for sensitive actions. Signed out it carries no email and no owner. A
// tampered or ended cookie is nobody rather than an error, because the page is the fallback.
func (s *Server) sessionState(w http.ResponseWriter, r *http.Request) {
	auth := s.optionalAuth(r)
	s.renewSessionCookie(w, r, auth)
	writeJSON(w, http.StatusOK, s.sessionAnswer(auth))
}

// sessionPasswordLogin signs in with email and password. Unknown email, wrong password, no
// password, invited and revoked all answer the same sentence and take roughly the same argon2id
// work; the account, address and request limits answer 429 with Retry-After (plan D4/D7).
func (s *Server) sessionPasswordLogin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
		Client   string `json:"client"`
		Label    string `json:"label"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	keys, ok := s.allowLogin(w, r, body.Email)
	if !ok {
		return
	}
	person, ok, err := s.checkPasswordPerson(body.Email, body.Password, true)
	if errors.Is(err, errArgonBusy) {
		s.refuseArgonBusy(w)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if !ok {
		s.failLimit(keys.addrFail, limitFailedLogin)
		s.failLimit(keys.password, limitWrongPassword)
		http.Error(w, loginFailureText, http.StatusUnauthorized)
		return
	}
	s.completePasswordLogin(w, r, person, body.Client, body.Label, keys)
}

type loginKeys struct {
	password string
	addrFail string
}

// allowLogin applies the per-address request and failure limits and the per-account password limit.
func (s *Server) allowLogin(w http.ResponseWriter, r *http.Request, email string) (loginKeys, bool) {
	address := s.clientAddress(r)
	if !s.limitRequest(w, "login-request:"+address, limitLoginRequests) {
		return loginKeys{}, false
	}
	keys := loginKeys{
		password: "password:" + accountKey(email),
		addrFail: "login-fail:" + address,
	}
	if !s.settleFailure(w, keys.addrFail) || !s.settleFailure(w, keys.password) {
		return loginKeys{}, false
	}
	return keys, true
}

// completePasswordLogin validates the device metadata, records the login date and session, clears
// the failure buckets and answers with the cookie and session document.
func (s *Server) completePasswordLogin(w http.ResponseWriter, r *http.Request, person people.Person, clientRaw, labelRaw string, keys loginKeys) {
	client, label, valid := s.clientAndLabel(w, r, clientRaw, labelRaw)
	if !valid {
		return
	}
	updated, err := s.gate.People.RecordLogin(person.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	record, raw, err := s.createSession(updated.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(keys.password)
	s.limiter.reset(keys.addrFail)
	s.setSessionCookie(w, r, raw)
	s.writeSession(w, control.Caller{Admin: updated.Role == people.RoleAdmin, Email: updated.Email}, record, raw)
}

// writeSession answers with a freshly authenticated session.
func (s *Server) writeSession(w http.ResponseWriter, caller control.Caller, record sessions.Record, raw string) {
	auth := requestAuth{
		caller:   caller,
		session:  &record,
		rawToken: raw,
		proof:    proofSession,
		verified: true,
	}
	writeJSON(w, http.StatusOK, s.sessionAnswer(auth))
}

// sessionTokenLogin is the install-token admin break-glass login: it verifies the token in constant
// time, records the admin's visit, creates a normal device session for the admin and sets the
// cookie. Rotating the token later does not end any session because the cookie is its own token
// (plan D5).
func (s *Server) sessionTokenLogin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body struct {
		Secret string `json:"secret"`
		Token  string `json:"token"`
		Client string `json:"client"`
		Label  string `json:"label"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	addrFailKey, ok := s.allowTokenRequest(w, r, secretFrom(r, body.Secret, body.Token))
	if !ok {
		return
	}
	client, label, valid := s.clientAndLabel(w, r, body.Client, body.Label)
	if !valid {
		return
	}
	issued, ok := s.issueTokenSession(w, client, label)
	if !ok {
		return
	}
	s.limiter.reset(addrFailKey)
	if issued.email != "" {
		s.limiter.reset("password:" + accountKey(issued.email))
	}
	s.setSessionCookie(w, r, issued.raw)
	s.writeSession(w, control.Caller{Admin: issued.admin, Email: issued.email}, issued.record, issued.raw)
}

// secretFrom reads the one token the sign-in form posts: secret, token, or a bearer header.
func secretFrom(r *http.Request, values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	scheme, value, found := strings.Cut(r.Header.Get("Authorization"), " ")
	if found && strings.EqualFold(scheme, "Bearer") {
		return strings.TrimSpace(value)
	}
	return ""
}

// allowTokenRequest applies the login request/address limits and checks the install token in
// constant time, writing the refusal itself when anything fails.
func (s *Server) allowTokenRequest(w http.ResponseWriter, r *http.Request, secret string) (string, bool) {
	address := s.clientAddress(r)
	if !s.limitRequest(w, "login-request:"+address, limitLoginRequests) {
		return "", false
	}
	addrFailKey := "login-fail:" + address
	if !s.settleFailure(w, addrFailKey) {
		return "", false
	}
	if secret == "" {
		http.Error(w, "an install token is required", http.StatusBadRequest)
		return "", false
	}
	matched, err := identity.MatchToken(s.gate.Dir, secret)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return "", false
	}
	if !matched {
		s.failLimit(addrFailKey, limitFailedLogin)
		http.Error(w, identity.ErrWrongToken.Error(), http.StatusUnauthorized)
		return "", false
	}
	return addrFailKey, true
}

type issuedSession struct {
	record sessions.Record
	raw    string
	email  string
	admin  bool
}

// issueTokenSession creates the admin's device session, including the no-admin-install case where
// the token is the only break-glass proof and the session carries no email.
func (s *Server) issueTokenSession(w http.ResponseWriter, client sessions.Client, label string) (issuedSession, bool) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return issuedSession{}, false
	}
	admin, found, err := s.gate.People.Admin()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return issuedSession{}, false
	}
	if !found {
		record, raw, err := s.createInstallAdminSession(client, label)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return issuedSession{}, false
		}
		return issuedSession{record: record, raw: raw, admin: true}, true
	}
	updated, err := s.gate.People.RecordLogin(admin.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return issuedSession{}, false
	}
	record, raw, err := s.createSession(updated.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return issuedSession{}, false
	}
	return issuedSession{
		record: record,
		raw:    raw,
		email:  updated.Email,
		admin:  updated.Role == people.RoleAdmin,
	}, true
}

// sessionSignOut ends this browser's session record and clears the cookie. A token-proved request
// has no session record; clearing its cookie is still the asked-for answer.
func (s *Server) sessionSignOut(w http.ResponseWriter, r *http.Request) {
	auth := s.optionalAuth(r)
	if auth.proof == proofSession && auth.session != nil && s.gate.Sessions != nil {
		if _, err := s.gate.Sessions.Revoke(auth.caller.Email, auth.session.ID); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.clearSessionCookie(w, r)
	writeJSON(w, http.StatusOK, s.sessionAnswer(requestAuth{}))
}

// deviceView is the safe shape a caller sees of its own sessions: metadata only, never the token
// hash. Current marks the session making this request. The device list is one canonical document,
// {"devices":[...]} (plan D5/D6).
type deviceView struct {
	ID        string          `json:"id"`
	Client    sessions.Client `json:"client"`
	Label     string          `json:"label"`
	Created   time.Time       `json:"created"`
	LastSeen  time.Time       `json:"last_seen"`
	ExpiresAt time.Time       `json:"expires_at"`
	Current   bool            `json:"current"`
}

func (s *Server) sessionDevices(w http.ResponseWriter, r *http.Request) {
	auth, _ := authOf(r)
	current := ""
	if auth.session != nil {
		current = auth.session.ID
	}
	s.writeDevices(w, auth.caller.Email, current)
}

func (s *Server) writeDevices(w http.ResponseWriter, email, currentID string) {
	if s.gate.Sessions == nil {
		http.Error(w, "this install has no session store yet", http.StatusInternalServerError)
		return
	}
	records, err := s.gate.Sessions.List(email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	views := make([]deviceView, 0, len(records))
	for _, record := range records {
		views = append(views, deviceView{
			ID:        record.ID,
			Client:    record.Client,
			Label:     record.Label,
			Created:   record.Created,
			LastSeen:  record.LastSeen,
			ExpiresAt: record.ExpiresAt,
			Current:   record.ID == currentID,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": views})
}

// sessionDeviceRevoke ends one of the caller's own sessions. Revoking the current session clears
// the cookie too; an id that is not the caller's is a 404, the same as one that is not there.
func (s *Server) sessionDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	auth, _ := authOf(r)
	id := r.PathValue("id")
	if id == "" || s.gate.Sessions == nil {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	revoked, err := s.gate.Sessions.Revoke(auth.caller.Email, id)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if !revoked {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	current := ""
	if auth.session != nil && auth.session.ID == id {
		s.clearSessionCookie(w, r)
	} else if auth.session != nil {
		current = auth.session.ID
	}
	s.writeDevices(w, auth.caller.Email, current)
}

// sessionSignOutAll ends every session belonging to the caller and clears this browser's cookie.
func (s *Server) sessionSignOutAll(w http.ResponseWriter, r *http.Request) {
	auth, _ := authOf(r)
	if s.gate.Sessions != nil {
		if err := s.gate.Sessions.RevokeAll(auth.caller.Email); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.clearSessionCookie(w, r)
	writeJSON(w, http.StatusOK, s.sessionAnswer(requestAuth{}))
}

// sessionVerify is the step-up route: it checks the signed-in person's password again, updates the
// session's verified_at and answers with verified true. Failures count toward both the account
// password limit and the step-up limit; a token-proved request is already verified (plan D6/D7).
func (s *Server) sessionVerify(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	auth, _ := authOf(r)
	if auth.proof == proofDoor {
		writeJSON(w, http.StatusOK, s.sessionAnswer(auth))
		return
	}
	if auth.proof != proofSession || auth.session == nil || s.gate.Sessions == nil {
		http.Error(w, "sign in before confirming your password", http.StatusUnauthorized)
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	keys, ok := s.allowStepUp(w, auth.caller.Email)
	if !ok || !s.confirmStepUp(w, auth.caller.Email, body.Password, keys) {
		return
	}
	updated, err := s.gate.Sessions.SetVerified(auth.session.ID)
	if err != nil {
		s.refuseSetVerified(w, r, err)
		return
	}
	updatedAuth := requestAuth{
		caller:   auth.caller,
		session:  &updated,
		rawToken: auth.rawToken,
		proof:    proofSession,
		verified: true,
	}
	writeJSON(w, http.StatusOK, s.sessionAnswer(updatedAuth))
}

type stepUpKeys struct {
	password string
	stepUp   string
}

func (s *Server) allowStepUp(w http.ResponseWriter, email string) (stepUpKeys, bool) {
	account := accountKey(email)
	keys := stepUpKeys{
		password: "password:" + account,
		stepUp:   "stepup:" + account,
	}
	if !s.settleFailure(w, keys.password) || !s.settleFailure(w, keys.stepUp) {
		return stepUpKeys{}, false
	}
	return keys, true
}

func (s *Server) confirmStepUp(w http.ResponseWriter, email, password string, keys stepUpKeys) bool {
	if password == "" {
		http.Error(w, "a password is required", http.StatusBadRequest)
		return false
	}
	_, ok, err := s.checkPasswordPerson(email, password, true)
	if errors.Is(err, errArgonBusy) {
		s.refuseArgonBusy(w)
		return false
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return false
	}
	if !ok {
		s.failLimit(keys.password, limitWrongPassword)
		s.failLimit(keys.stepUp, limitStepUpFailures)
		http.Error(w, stepUpFailureText, http.StatusUnauthorized)
		return false
	}
	s.limiter.reset(keys.password)
	s.limiter.reset(keys.stepUp)
	return true
}

func (s *Server) refuseSetVerified(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, sessions.ErrNotFound) {
		s.clearSessionCookie(w, r)
		http.Error(w, errSessionEnded.Error(), http.StatusUnauthorized)
		return
	}
	http.Error(w, err.Error(), http.StatusInternalServerError)
}

// checkPasswordPerson checks email/password under the argon2id cap and returns the active person
// on a match. Unknown email, invalid email, no password, wrong password, invited and revoked all
// return ok=false with no error; a storage or hash parse failure returns err. When rehash is true a
// weaker stored hash is replaced while the slot is still held (plan D4).
func (s *Server) checkPasswordPerson(email, password string, rehash bool) (people.Person, bool, error) {
	if !s.acquireArgon() {
		return people.Person{}, false, errArgonBusy
	}
	defer s.releaseArgon()
	check, err := s.verifyStoredPassword(email, password)
	if err != nil {
		return people.Person{}, false, err
	}
	if !check.Matched {
		return people.Person{}, false, nil
	}
	person, ok, err := s.personForLogin(email)
	if err != nil || !ok {
		return people.Person{}, false, err
	}
	if rehash && check.NeedsRehash {
		if err := s.rehashStoredPassword(email, password); err != nil {
			return people.Person{}, false, err
		}
	}
	return person, true, nil
}

// verifyStoredPassword normalizes the address, verifies against the stored hash or runs the dummy
// hash so unknown, invalid and revoked accounts take one argon2id job like a wrong password.
func (s *Server) verifyStoredPassword(email, password string) (people.PasswordCheck, error) {
	address, err := people.Address(email)
	if err != nil {
		return people.PasswordCheck{}, s.dummyPasswordCheck(password)
	}
	if s.gate.People == nil {
		return people.PasswordCheck{}, errors.New("this install has no book of people yet")
	}
	check, err := s.gate.People.CheckPassword(address, password)
	if err == nil {
		return check, nil
	}
	var unknown people.ErrUnknown
	var revoked people.ErrRevoked
	if errors.As(err, &unknown) || errors.As(err, &revoked) {
		return people.PasswordCheck{}, s.dummyPasswordCheck(password)
	}
	return people.PasswordCheck{}, err
}

func (s *Server) dummyPasswordCheck(password string) error {
	_, err := identity.VerifyPassword(identity.DummyPasswordHash, password)
	return err
}

// personForLogin admits the matched person read-only; invited, revoked and unknown all become an
// ordinary credential failure so login does not reveal which accounts exist.
func (s *Server) personForLogin(email string) (people.Person, bool, error) {
	address, err := people.Address(email)
	if err != nil {
		return people.Person{}, false, nil
	}
	person, err := s.gate.People.Admit(address)
	if err != nil {
		var unknown people.ErrUnknown
		var revoked people.ErrRevoked
		var invited people.ErrInvited
		if errors.As(err, &unknown) || errors.As(err, &revoked) || errors.As(err, &invited) {
			return people.Person{}, false, nil
		}
		return people.Person{}, false, err
	}
	return person, true, nil
}

func (s *Server) rehashStoredPassword(email, password string) error {
	address, err := people.Address(email)
	if err != nil {
		return err
	}
	hash, err := identity.HashPassword(password)
	if err != nil {
		return err
	}
	_, err = s.gate.People.SetPassword(address, hash)
	return err
}

func (s *Server) clientAndLabel(w http.ResponseWriter, r *http.Request, clientRaw, labelRaw string) (sessions.Client, string, bool) {
	client := sessions.ClientWeb
	if raw := strings.TrimSpace(clientRaw); raw != "" {
		client = sessions.Client(raw)
	}
	switch client {
	case sessions.ClientWeb, sessions.ClientDesktop, sessions.ClientMobile:
	default:
		http.Error(w, `client must be "web", "desktop" or "mobile"`, http.StatusBadRequest)
		return "", "", false
	}
	label := strings.TrimSpace(labelRaw)
	if label == "" {
		label = strings.TrimSpace(r.Header.Get("User-Agent"))
	}
	runes := []rune(label)
	if len(runes) > maxLabelLength {
		label = string(runes[:maxLabelLength])
	}
	return client, label, true
}

func (s *Server) createSession(email string, client sessions.Client, label string) (sessions.Record, string, error) {
	if s.gate.Sessions == nil {
		return sessions.Record{}, "", errors.New("this install has no session store yet")
	}
	return s.gate.Sessions.Create(email, client, label)
}

func (s *Server) createInstallAdminSession(client sessions.Client, label string) (sessions.Record, string, error) {
	if s.gate.Sessions == nil {
		return sessions.Record{}, "", errors.New("this install has no session store yet")
	}
	return s.gate.Sessions.CreateInstallAdmin(client, label)
}

// setupClaim is the one POST that makes an owner: the setup code proves the person holds the
// machine, the password becomes the admin's first credential, the book records them as its admin
// in one write, and the answer is the person with a verified session cookie. A wrong code claims
// nothing; an already-claimed install is a conflict (ADR 0036 §3, plan D2/D3/D5).
func (s *Server) setupClaim(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body struct {
		Code     string `json:"code"`
		Email    string `json:"email"`
		Name     string `json:"name"`
		Password string `json:"password"`
		Client   string `json:"client"`
		Label    string `json:"label"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	if !s.claimable(w) {
		return
	}
	codeKey, ok := s.allowClaimCode(w, r, body.Code)
	if !ok {
		return
	}
	if err := identity.ValidatePassword(body.Password); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	email, err := people.Address(body.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	client, label, valid := s.clientAndLabel(w, r, body.Client, body.Label)
	if !valid {
		return
	}
	hash, ok := s.hashPasswordWithGate(w, body.Password)
	if !ok {
		return
	}
	person, ok := s.createClaimedAdmin(w, email, body.Name, hash)
	if !ok {
		return
	}
	s.finishSetupClaim(w, r, person, client, label, codeKey)
}

// allowClaimCode applies the link-redemption and wrong-code limits and checks the setup code in
// constant time. It writes the refusal itself when the code is refused or the install is busy.
func (s *Server) allowClaimCode(w http.ResponseWriter, r *http.Request, code string) (string, bool) {
	address := s.clientAddress(r)
	if !s.limitRequest(w, "redeem:"+address, limitLinkRedemption) {
		return "", false
	}
	codeKey := "code:" + address
	if !s.settleFailure(w, codeKey) {
		return "", false
	}
	matched, err := identity.MatchSetupCode(s.gate.Dir, code)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return "", false
	}
	if !matched {
		s.failLimit(codeKey, limitWrongCode)
		http.Error(w, "that is not this install's setup code: read it again with `acornd setup-code`", http.StatusUnauthorized)
		return "", false
	}
	return codeKey, true
}

func (s *Server) hashPasswordWithGate(w http.ResponseWriter, password string) (string, bool) {
	if !s.acquireArgon() {
		s.refuseArgonBusy(w)
		return "", false
	}
	hash, err := identity.HashPassword(password)
	s.releaseArgon()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return "", false
	}
	return hash, true
}

func (s *Server) createClaimedAdmin(w http.ResponseWriter, email, name, hash string) (people.Person, bool) {
	person, err := s.gate.People.ClaimWithPassword(email, name, hash)
	if err != nil {
		if errors.Is(err, people.ErrHasAdmin) {
			http.Error(w, err.Error(), http.StatusConflict)
			return people.Person{}, false
		}
		http.Error(w, err.Error(), peopleStatus(err))
		return people.Person{}, false
	}
	return person, true
}

func (s *Server) finishSetupClaim(w http.ResponseWriter, r *http.Request, person people.Person, client sessions.Client, label, codeKey string) {
	if err := identity.DisableSetupCode(s.gate.Dir); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if _, err := s.gate.People.RecordLogin(person.Email); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := s.handOverWorkspaces(person.Email); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	_, raw, err := s.createSession(person.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(codeKey)
	s.setSessionCookie(w, r, raw)
	writeJSON(w, http.StatusOK, person.View())
}

// handOverWorkspaces gives the install's rooms to the person who just claimed it: they were made before there
// was an owner, and without this the new admin lands on a console whose workspace answers 404 (ADR 0036 §3).
func (s *Server) handOverWorkspaces(email string) error {
	if s.workspaces == nil {
		// A screen's tests build the server without a workspace layer; there is nothing there to hand over.
		return nil
	}
	if err := s.workspaces.ClaimOwner(email); err != nil {
		return fmt.Errorf("the install is claimed, but its workspace could not be handed over: %w", err)
	}
	return nil
}

// claimable answers whether this install may still be claimed, writing the refusal itself when it may not:
// an install with an owner is a conflict, and a book nobody can read is not a fresh install (ADR 0036 §3).
func (s *Server) claimable(w http.ResponseWriter) bool {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return false
	}
	noOwner, err := s.gate.noOwner()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return false
	}
	if !noOwner {
		http.Error(w, "this install already has an owner: sign in instead of claiming it", http.StatusConflict)
		return false
	}
	return true
}
