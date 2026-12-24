// Link redemption: invite and reset links share one route. The token arrives in the POST body
// (read by the page from the URL fragment), never a GET, and is consumed atomically by the book.
package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
)

// linkAnswer is the one-time display of an owner-created invite or reset link. The person carries
// the code and URL once; later book answers only expose the kind and expiry.
type linkAnswer struct {
	URL     string    `json:"url"`
	Code    string    `json:"code"`
	Expires time.Time `json:"expires"`
}

func (s *Server) linkRoutes(mux *http.ServeMux) {
	// Redeeming an invite or reset link is what signs in a person who has no session yet, so this
	// route reaches the handler without a proof and does its own token check (plan D3).
	mux.HandleFunc("POST /api/links/redeem", s.linkRedeem)
	mux.HandleFunc("POST /api/links/redeem/passkey/begin", s.linkRedeemPasskeyBegin)
	mux.HandleFunc("POST /api/links/redeem/passkey/finish", s.linkRedeemPasskeyFinish)
}

func newLinkAnswer(kind people.LinkKind, token string, expires time.Time) linkAnswer {
	normalized := identity.NormalizeLinkToken(token)
	path := "/invite"
	if kind == people.LinkReset {
		path = "/reset"
	}
	return linkAnswer{
		URL:     path + "#" + normalized,
		Code:    identity.DisplayLinkToken(normalized),
		Expires: expires,
	}
}

// linkBody carries the token a page read from the URL fragment or a person typed, plus the new
// password and optional device metadata.
type linkBody struct {
	Token    string `json:"token"`
	Code     string `json:"code"`
	Password string `json:"password"`
	Client   string `json:"client"`
	Label    string `json:"label"`
}

// linkRedeem consumes an invite or reset token with a fresh password. The token is looked up
// read-only before hashing so a wrong code fails cheaply and counts toward the wrong-code limit;
// the credential and consumed link are then written together under the book lock (plan D3/D7).
func (s *Server) linkRedeem(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	var body linkBody
	if !decodeCredential(w, r, &body) {
		return
	}
	token, codeKey, ok := s.beginLinkRedeem(w, r, body)
	if !ok {
		return
	}
	if err := identity.ValidatePassword(body.Password); err != nil {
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
	person, kind, err := s.gate.People.RedeemLink(token, people.Credential{PasswordHash: hash})
	if err != nil {
		s.refuseLink(w, codeKey, err)
		return
	}
	if !s.applyLinkRedemption(w, person, kind) {
		return
	}
	record, raw, err := s.createSession(person.Email, client, label)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.limiter.reset(codeKey)
	s.setSessionCookie(w, r, raw)
	s.writeSession(w, control.Caller{Admin: person.Role == people.RoleAdmin, Email: person.Email}, record, raw)
}

// allowLinkRedeem applies the address limits and checks an invite or reset token read-only before
// any expensive work. The returned token is normalized for the locked redemption.
func (s *Server) allowLinkRedeem(w http.ResponseWriter, r *http.Request, token string) (string, people.Person, string, bool) {
	address := s.clientAddress(r)
	if !s.limitRequest(w, "redeem:"+address, limitLinkRedemption) {
		return "", people.Person{}, "", false
	}
	codeKey := "code:" + address
	if !s.settleFailure(w, codeKey) {
		return "", people.Person{}, "", false
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return "", people.Person{}, "", false
	}
	normalized := identity.NormalizeLinkToken(token)
	person, _, err := s.gate.People.FindByLink(normalized)
	if err != nil {
		s.refuseLink(w, codeKey, err)
		return "", people.Person{}, "", false
	}
	return normalized, person, codeKey, true
}

// beginLinkRedeem is the password redemption's token check, shared with passkey redemption.
func (s *Server) beginLinkRedeem(w http.ResponseWriter, r *http.Request, body linkBody) (string, string, bool) {
	token := body.Token
	if strings.TrimSpace(token) == "" {
		token = body.Code
	}
	normalized, _, codeKey, ok := s.allowLinkRedeem(w, r, token)
	if !ok {
		return "", "", false
	}
	return normalized, codeKey, true
}

// applyLinkRedemption does the person-specific side effect before the session is minted: an invite
// gets their own room, a reset ends every existing session for that person.
func (s *Server) applyLinkRedemption(w http.ResponseWriter, person people.Person, kind people.LinkKind) bool {
	if kind == people.LinkInvite {
		if err := s.ensurePersonalWorkspace(person.Email); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return false
		}
		return true
	}
	if s.gate.Sessions == nil {
		return true
	}
	if err := s.gate.Sessions.RevokeAll(person.Email); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return false
	}
	return true
}

func (s *Server) refuseLink(w http.ResponseWriter, codeKey string, err error) {
	var revoked people.ErrRevoked
	switch {
	case errors.Is(err, people.ErrLinkToken):
		s.failLimit(codeKey, limitWrongCode)
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.Is(err, people.ErrLinkExpired):
		s.failLimit(codeKey, limitWrongCode)
		http.Error(w, err.Error(), http.StatusGone)
	case errors.Is(err, people.ErrLinkInvalid):
		s.failLimit(codeKey, limitWrongCode)
		http.Error(w, err.Error(), http.StatusUnauthorized)
	case errors.As(err, &revoked):
		s.failLimit(codeKey, limitWrongCode)
		http.Error(w, err.Error(), http.StatusForbidden)
	default:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// ensurePersonalWorkspace gives an invited person the same own room their first request would
// create: reuse one they already own (a restored person keeps their rooms), otherwise create it.
func (s *Server) ensurePersonalWorkspace(email string) error {
	if s.workspaces == nil {
		return nil
	}
	address, err := people.Address(email)
	if err != nil {
		return err
	}
	for _, workspace := range s.workspaces.List() {
		if workspace.Personal() && workspace.Owner() == address {
			return nil
		}
	}
	_, err = s.workspaces.CreatePersonal(address)
	return err
}
