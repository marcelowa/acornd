// Passkey registration for claim, invite and reset links. Claim and link tokens key a pending
// challenge by purpose plus the hash of the normalized token; finish re-checks the token and state
// under the book lock, verifies the attestation, commits the credential, and only then creates the
// session (plan D3/D4).
package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

func linkTokenValue(token, code string) string {
	if strings.TrimSpace(token) != "" {
		return token
	}
	return code
}

type claimPasskeyBeginBody struct {
	Code  string `json:"code"`
	Email string `json:"email"`
	Name  string `json:"name"`
}

// setupClaimPasskeyBegin checks setup mode, the setup code and the prospective admin's address,
// stores the WebAuthn challenge in memory, and writes nothing to the book or session store.
func (s *Server) setupClaimPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body claimPasskeyBeginBody
	if !decodeCredential(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok || !s.claimable(w) {
		return
	}
	if _, ok := s.allowClaimCode(w, r, body.Code); !ok {
		return
	}
	email, err := people.Address(body.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	creation, session, err := ctx.BeginRegistration(newRegistrationUser(email, body.Name), nil)
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	s.putChallenge(passkeyKey(passkeyClaimPrefix, identity.HashLinkToken(body.Code)), *session)
	writeJSON(w, http.StatusOK, passkeyBeginAnswer{PublicKey: creation.Response})
}

type claimPasskeyFinishBody struct {
	Code        string          `json:"code"`
	Email       string          `json:"email"`
	Name        string          `json:"name"`
	Password    string          `json:"password"`
	PasskeyName string          `json:"passkey_name"`
	Credential  json.RawMessage `json:"credential"`
	Client      string          `json:"client"`
	Label       string          `json:"label"`
}

// setupClaimPasskeyFinish re-checks setup mode and the setup code, consumes the pending challenge,
// verifies the passkey (optionally with a password), and writes the admin and credential in one
// book write before disabling the setup code and creating the verified session. Any failure writes
// no admin and sets no cookie.
func (s *Server) setupClaimPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body claimPasskeyFinishBody
	if !decodePasskey(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok || !s.claimable(w) {
		return
	}
	codeKey, ok := s.allowClaimCode(w, r, body.Code)
	if !ok {
		return
	}
	session, ok := s.takeChallenge(passkeyKey(passkeyClaimPrefix, identity.HashLinkToken(body.Code)))
	if !ok {
		http.Error(w, passkeyExpiredText, http.StatusBadRequest)
		return
	}
	email, client, label, valid := s.claimPasskeyInputs(w, r, body)
	if !valid {
		return
	}
	credential, err := ctx.FinishRegistration(newRegistrationUser(email, body.Name), session, body.Credential)
	if err != nil {
		http.Error(w, passkeyRegistrationFailureText, http.StatusBadRequest)
		return
	}
	verified := identity.VerifiedPasskeyFrom(credential)
	passkey := storedPasskey(verified, passkeyDisplayName(body.PasskeyName), ctx.RPID, s.now())
	passwordHash, ok := s.optionalPasswordHash(w, body.Password)
	if !ok {
		return
	}
	person, err := s.gate.People.ClaimWithCredential(email, body.Name, people.Credential{
		PasswordHash: passwordHash,
		Passkeys:     []people.Passkey{passkey},
	})
	if err != nil {
		s.refuseClaimCredential(w, err)
		return
	}
	s.finishSetupClaim(w, r, person, client, label, codeKey)
}

func (s *Server) claimPasskeyInputs(w http.ResponseWriter, r *http.Request, body claimPasskeyFinishBody) (string, sessions.Client, string, bool) {
	email, err := people.Address(body.Email)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return "", "", "", false
	}
	if err := validateOptionalPassword(body.Password); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return "", "", "", false
	}
	client, label, valid := s.clientAndLabel(w, r, body.Client, body.Label)
	if !valid {
		return "", "", "", false
	}
	return email, client, label, true
}

func (s *Server) optionalPasswordHash(w http.ResponseWriter, password string) (string, bool) {
	if password == "" {
		return "", true
	}
	return s.hashPasswordWithGate(w, password)
}

func (s *Server) refuseClaimCredential(w http.ResponseWriter, err error) {
	if errors.Is(err, people.ErrHasAdmin) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	http.Error(w, err.Error(), peopleStatus(err))
}

// linkRedeemPasskeyBegin validates an invite or reset token read-only, keeps the person invited or
// active with the link untouched, and stores the registration challenge keyed by the token hash.
func (s *Server) linkRedeemPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body linkBody
	if !decodeCredential(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	token, person, _, ok := s.allowLinkRedeem(w, r, linkTokenValue(body.Token, body.Code))
	if !ok {
		return
	}
	creation, session, err := ctx.BeginRegistration(registrationPasskeyUser(person), nil)
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	s.putChallenge(passkeyKey(passkeyRedeemPrefix, identity.HashLinkToken(token)), *session)
	writeJSON(w, http.StatusOK, passkeyBeginAnswer{PublicKey: creation.Response})
}

type linkPasskeyFinishBody struct {
	Token       string          `json:"token"`
	Code        string          `json:"code"`
	Password    string          `json:"password"`
	PasskeyName string          `json:"passkey_name"`
	Credential  json.RawMessage `json:"credential"`
	Client      string          `json:"client"`
	Label       string          `json:"label"`
}

// linkRedeemPasskeyFinish re-checks the link, consumes the pending challenge, verifies the passkey
// and optional password, then commits invite activation or reset replacement atomically. A reset
// revokes all of the person's sessions before creating one fresh session; any failure writes
// nothing and sets no cookie.
func (s *Server) linkRedeemPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body linkPasskeyFinishBody
	if !decodePasskey(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	token, person, codeKey, ok := s.allowLinkRedeem(w, r, linkTokenValue(body.Token, body.Code))
	if !ok {
		return
	}
	session, ok := s.takeChallenge(passkeyKey(passkeyRedeemPrefix, identity.HashLinkToken(token)))
	if !ok {
		http.Error(w, passkeyExpiredText, http.StatusBadRequest)
		return
	}
	client, label, credential, ok := s.finishLinkPasskey(w, r, ctx, person, session, body)
	if !ok {
		return
	}
	updated, kind, err := s.gate.People.RedeemLink(token, credential)
	if err != nil {
		s.refuseLinkCredential(w, codeKey, err)
		return
	}
	if !s.applyLinkRedemption(w, updated, kind) {
		return
	}
	record, raw, err := s.createSession(updated.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(codeKey)
	s.setSessionCookie(w, r, raw)
	s.writeSession(w, control.Caller{Admin: updated.Role == people.RoleAdmin, Email: updated.Email}, record, raw)
}

func (s *Server) finishLinkPasskey(w http.ResponseWriter, r *http.Request, ctx identity.PasskeyContext, person people.Person, session identity.PasskeySession, body linkPasskeyFinishBody) (sessions.Client, string, people.Credential, bool) {
	if err := validateOptionalPassword(body.Password); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return "", "", people.Credential{}, false
	}
	client, label, valid := s.clientAndLabel(w, r, body.Client, body.Label)
	if !valid {
		return "", "", people.Credential{}, false
	}
	credential, err := ctx.FinishRegistration(registrationPasskeyUser(person), session, body.Credential)
	if err != nil {
		http.Error(w, passkeyRegistrationFailureText, http.StatusBadRequest)
		return "", "", people.Credential{}, false
	}
	verified := identity.VerifiedPasskeyFrom(credential)
	passkey := storedPasskey(verified, passkeyDisplayName(body.PasskeyName), ctx.RPID, s.now())
	passwordHash, ok := s.optionalPasswordHash(w, body.Password)
	if !ok {
		return "", "", people.Credential{}, false
	}
	return client, label, people.Credential{PasswordHash: passwordHash, Passkeys: []people.Passkey{passkey}}, true
}

func (s *Server) refuseLinkCredential(w http.ResponseWriter, codeKey string, err error) {
	if errors.Is(err, people.ErrPasskeyInUse) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	if errors.Is(err, people.ErrEmptyPasskey) {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if errors.Is(err, people.ErrNoCredential) {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	s.refuseLink(w, codeKey, err)
}
