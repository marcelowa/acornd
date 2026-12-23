// the book of people: who may use this install, and what they may do
//
// Part of the httpapi package. The book is the edge's file, and the screen that changes it is the admin's
// (ADR 0032 §3): a person manages rooms, never the install.
package httpapi

import (
	"errors"
	"net/http"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
)

func (s *Server) peopleRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/people", s.admin(s.peopleList))
	mux.HandleFunc("POST /api/people", s.admin(s.sensitive(s.peopleAdd)))
	mux.HandleFunc("POST /api/people/{email}/invite", s.admin(s.sensitive(s.peopleInvite)))
	mux.HandleFunc("POST /api/people/{email}/reset", s.admin(s.sensitive(s.peopleReset)))
	mux.HandleFunc("POST /api/people/{email}/sessions/revoke", s.admin(s.sensitive(s.peopleSessionsRevoke)))
	mux.HandleFunc("POST /api/people/{email}/revoke", s.admin(s.sensitive(s.peopleRevoke)))
	mux.HandleFunc("POST /api/people/{email}/restore", s.admin(s.sensitive(s.peopleRestore)))
	mux.HandleFunc("POST /api/people/{email}/models", s.admin(s.sensitive(s.peopleModels)))
	mux.HandleFunc("POST /api/people/{email}/can_create", s.admin(s.sensitive(s.peopleCanCreate)))
}

// peopleAnswer is the book as the screen reads it, after whatever the request changed: one document, so a
// list that was refetched between a write and a read cannot show the screen a state that never existed.
func (s *Server) peopleAnswer(w http.ResponseWriter) {
	payload, err := s.peoplePayload()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

// peopleLinkAnswer includes the whole book and the one-time link fields: the owner sees the URL,
// typed code and expiry once when the link is created, never in a later list answer.
func (s *Server) peopleLinkAnswer(w http.ResponseWriter, link linkAnswer) {
	payload, err := s.peoplePayload()
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	payload["url"] = link.URL
	payload["code"] = link.Code
	payload["expires"] = link.Expires
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) peoplePayload() (map[string]any, error) {
	if s.gate.People == nil {
		return map[string]any{"people": []people.PersonView{}}, nil
	}
	list, err := s.gate.People.List()
	if err != nil {
		return nil, err
	}
	views := make([]people.PersonView, len(list))
	for index, person := range list {
		views[index] = person.View()
	}
	return map[string]any{"people": views}, nil
}

func (s *Server) peopleList(w http.ResponseWriter, r *http.Request) {
	s.peopleAnswer(w)
}

// peopleAdd names somebody. Their record is invited until they first sign in, and they may make rooms of
// their own unless the body says otherwise.
func (s *Server) peopleAdd(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email     string   `json:"email"`
		Name      string   `json:"name"`
		Models    []string `json:"models"`
		CanCreate *bool    `json:"can_create"`
	}
	if !decode(w, r, &body) {
		return
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	token, err := identity.NewLinkToken()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	person, err := s.gate.People.AddInvited(body.Email, body.Name, token)
	if err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	if body.CanCreate != nil {
		if _, err := s.gate.People.SetCanCreate(person.Email, *body.CanCreate); err != nil {
			http.Error(w, err.Error(), peopleStatus(err))
			return
		}
	}
	if body.Models != nil {
		if _, err := s.gate.People.SetModels(person.Email, body.Models); err != nil {
			http.Error(w, err.Error(), peopleStatus(err))
			return
		}
	}
	go s.reconcileAfterPeople()
	s.peopleLinkAnswer(w, newLinkAnswer(people.LinkInvite, token, person.Link.Expires))
}

// peopleInvite creates or replaces the one invite link on an invited person. The answer carries
// the link once; the book itself never contains the token.
func (s *Server) peopleInvite(w http.ResponseWriter, r *http.Request) {
	s.peopleLink(w, r, people.LinkInvite)
}

// peopleReset creates or replaces the one reset link on an active person.
func (s *Server) peopleReset(w http.ResponseWriter, r *http.Request) {
	s.peopleLink(w, r, people.LinkReset)
}

func (s *Server) peopleLink(w http.ResponseWriter, r *http.Request, kind people.LinkKind) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	token, err := identity.NewLinkToken()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	var person people.Person
	if kind == people.LinkInvite {
		person, err = s.gate.People.CreateInviteLink(r.PathValue("email"), token)
	} else {
		person, err = s.gate.People.CreateResetLink(r.PathValue("email"), token)
	}
	if err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	s.peopleLinkAnswer(w, newLinkAnswer(kind, token, person.Link.Expires))
}

// peopleSessionsRevoke ends every session belonging to one person. The owner can do it without
// revoking them; a revoked person's sessions are also ended by revoke itself.
func (s *Server) peopleSessionsRevoke(w http.ResponseWriter, r *http.Request) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	address, err := people.Address(r.PathValue("email"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if _, found, err := s.gate.People.Find(address); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	} else if !found {
		http.Error(w, people.ErrUnknown{Email: address}.Error(), http.StatusNotFound)
		return
	}
	if s.gate.Sessions != nil {
		if err := s.gate.Sessions.RevokeAll(address); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.peopleAnswer(w)
}

func (s *Server) peopleRevoke(w http.ResponseWriter, r *http.Request) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	email := r.PathValue("email")
	if err := s.gate.People.Revoke(email); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	// Revoking clears every way back in; ending the person's device sessions here keeps an old
	// cookie from coming back after a later restore and invite redemption (plan D5).
	if address, err := people.Address(email); err == nil && s.gate.Sessions != nil {
		if err := s.gate.Sessions.RevokeAll(address); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	go s.reconcileAfterPeople()
	s.peopleAnswer(w)
}

// peopleRestore puts a revoked person back. Their rooms never lost their name, so the door and the rooms agree
// again on the next request (ADR 0034 §1).
func (s *Server) peopleRestore(w http.ResponseWriter, r *http.Request) {
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	if _, err := s.gate.People.Restore(r.PathValue("email")); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	go s.reconcileAfterPeople()
	s.peopleAnswer(w)
}

func (s *Server) peopleModels(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Models []string `json:"models"`
	}
	if !decode(w, r, &body) {
		return
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	if _, err := s.gate.People.SetModels(r.PathValue("email"), body.Models); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	s.peopleAnswer(w)
}

func (s *Server) peopleCanCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CanCreate bool `json:"can_create"`
	}
	if !decode(w, r, &body) {
		return
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people", http.StatusConflict)
		return
	}
	if _, err := s.gate.People.SetCanCreate(r.PathValue("email"), body.CanCreate); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	s.peopleAnswer(w)
}

// peopleStatus says what went wrong in the book's terms: an address it does not hold is not there, and a
// record that already exists is a conflict rather than a refusal of the person asking.
func peopleStatus(err error) int {
	if _, unknown := errors.AsType[people.ErrUnknown](err); unknown {
		return http.StatusNotFound
	}
	if errors.Is(err, people.ErrExists) {
		return http.StatusConflict
	}
	return http.StatusConflict
}
