// Account passkey management: a signed-in person lists their own safe passkey views, and adds,
// renames or removes a passkey behind the step-up gate (plan D4/D6). Only the stable public id,
// label, creation time and RPID leave the book; key material never does.
package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
)

func (s *Server) accountPasskeyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/account/passkeys", s.accountPasskeysList)
	mux.HandleFunc("POST /api/account/passkeys/begin", s.sensitive(s.accountPasskeyBegin))
	mux.HandleFunc("POST /api/account/passkeys/finish", s.sensitive(s.accountPasskeyFinish))
	mux.HandleFunc("POST /api/account/passkeys/{id}/rename", s.sensitive(s.accountPasskeyRename))
	mux.HandleFunc("DELETE /api/account/passkeys/{id}", s.sensitive(s.accountPasskeyRemove))
}

func (s *Server) accountPerson(w http.ResponseWriter, r *http.Request) (people.Person, bool) {
	auth, _ := authOf(r)
	email := auth.caller.Email
	if email == "" {
		http.Error(w, "sign in as a person to manage passkeys", http.StatusForbidden)
		return people.Person{}, false
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return people.Person{}, false
	}
	person, found, err := s.gate.People.Find(email)
	if err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return people.Person{}, false
	}
	if !found {
		http.Error(w, people.ErrUnknown{Email: email}.Error(), http.StatusNotFound)
		return people.Person{}, false
	}
	return person, true
}

func passkeyViews(person people.Person) []people.PasskeyView {
	views := make([]people.PasskeyView, 0, len(person.Passkeys))
	return append(views, person.View().Passkeys...)
}

func writePasskeyViews(w http.ResponseWriter, person people.Person) {
	writeJSON(w, http.StatusOK, map[string]any{"passkeys": passkeyViews(person)})
}

func (s *Server) accountPasskeysList(w http.ResponseWriter, r *http.Request) {
	person, ok := s.accountPerson(w, r)
	if !ok {
		return
	}
	writePasskeyViews(w, person)
}

// accountPasskeyBegin starts a registration ceremony excluding every passkey the person already
// has, and stores the challenge under a random ceremony id returned to the client.
func (s *Server) accountPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	person, ok := s.accountPerson(w, r)
	if !ok {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	if !s.limitRequest(w, registerRequestPrefix+s.clientAddress(r), limitLoginRequests) {
		return
	}
	creation, session, err := ctx.BeginRegistration(registrationPasskeyUser(person), allPasskeyCredentials(person))
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	ceremony, err := newPasskeyCeremony()
	if err != nil {
		http.Error(w, passkeyStartFailureText, http.StatusInternalServerError)
		return
	}
	s.putChallenge(passkeyKey(passkeyAccountPrefix, ceremony), *session)
	writeJSON(w, http.StatusOK, passkeyBeginAnswer{Ceremony: ceremony, PublicKey: creation.Response})
}

type accountPasskeyFinishBody struct {
	Ceremony    string          `json:"ceremony"`
	PasskeyName string          `json:"passkey_name"`
	Credential  json.RawMessage `json:"credential"`
}

// accountPasskeyFinish verifies and adds one passkey to the signed-in person. The ceremony id is
// consumed before verification, and a credential id owned by another person is refused.
func (s *Server) accountPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	person, ok := s.accountPerson(w, r)
	if !ok {
		return
	}
	var body accountPasskeyFinishBody
	if !decodePasskey(w, r, &body) {
		return
	}
	ctx, ok := s.passkeyContext(w, r)
	if !ok {
		return
	}
	if !s.limitRequest(w, registerRequestPrefix+s.clientAddress(r), limitLoginRequests) {
		return
	}
	session, ok := s.takeChallenge(passkeyKey(passkeyAccountPrefix, body.Ceremony))
	if !ok {
		http.Error(w, passkeyExpiredText, http.StatusBadRequest)
		return
	}
	credential, err := ctx.FinishRegistration(registrationPasskeyUser(person), session, body.Credential)
	if err != nil {
		http.Error(w, passkeyRegistrationFailureText, http.StatusBadRequest)
		return
	}
	verified := identity.VerifiedPasskeyFrom(credential)
	passkey := storedPasskey(verified, passkeyDisplayName(body.PasskeyName), ctx.RPID, s.now())
	updated, err := s.gate.People.AddPasskey(person.Email, passkey)
	if err != nil {
		s.refuseAccountPasskey(w, err)
		return
	}
	writePasskeyViews(w, updated)
}

func (s *Server) accountPasskeyRename(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	person, ok := s.accountPerson(w, r)
	if !ok {
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	name := cleanPasskeyName(body.Name)
	if name == "" {
		http.Error(w, people.ErrPasskeyName.Error(), http.StatusBadRequest)
		return
	}
	updated, err := s.gate.People.RenamePasskey(person.Email, r.PathValue("id"), name)
	if err != nil {
		s.refuseAccountPasskey(w, err)
		return
	}
	writePasskeyViews(w, updated)
}

func (s *Server) accountPasskeyRemove(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	person, ok := s.accountPerson(w, r)
	if !ok {
		return
	}
	updated, err := s.gate.People.RemovePasskey(person.Email, r.PathValue("id"))
	if err != nil {
		s.refuseAccountPasskey(w, err)
		return
	}
	writePasskeyViews(w, updated)
}

func (s *Server) refuseAccountPasskey(w http.ResponseWriter, err error) {
	var unknown people.ErrUnknown
	switch {
	case errors.Is(err, people.ErrPasskeyMissing), errors.As(err, &unknown):
		http.Error(w, err.Error(), http.StatusNotFound)
	case errors.Is(err, people.ErrNoCredential), errors.Is(err, people.ErrPasskeyInUse):
		http.Error(w, err.Error(), http.StatusConflict)
	case errors.Is(err, people.ErrPasskeyName), errors.Is(err, people.ErrEmptyPasskey):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
