// Account routes: what a signed-in person changes about their own credential. Changing a
// password is sensitive (plan D6), so it sits behind the same step-up gate as the install's
// management routes.
package httpapi

import (
	"net/http"

	"github.com/marcelowa/acornd/gateway/internal/identity"
)

func (s *Server) accountRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/account/password", s.sensitive(s.accountPassword))
	s.accountPasskeyRoutes(mux)
}

// accountPassword replaces the password of the person making the request. It never changes their
// email or role, and it does not end their other device sessions: a reset link is the path that
// signs every device out (plan D3/D5). The current session stays signed in and verified because
// the caller just passed step-up.
func (s *Server) accountPassword(w http.ResponseWriter, r *http.Request) {
	s.initRuntime()
	auth, _ := authOf(r)
	email := auth.caller.Email
	if email == "" {
		http.Error(w, "sign in as a person to change your password", http.StatusForbidden)
		return
	}
	if s.gate.People == nil {
		http.Error(w, "this install has no book of people yet", http.StatusConflict)
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if !decodeCredential(w, r, &body) {
		return
	}
	if err := identity.ValidatePassword(body.Password); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	hash, ok := s.hashPasswordWithGate(w, body.Password)
	if !ok {
		return
	}
	if _, err := s.gate.People.SetPassword(email, hash); err != nil {
		http.Error(w, err.Error(), peopleStatus(err))
		return
	}
	writeJSON(w, http.StatusOK, s.sessionAnswer(auth))
}
