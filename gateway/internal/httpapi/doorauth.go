// Session-backed admission and step-up: the cookie is a raw device-session token, looked up by hash
// in the session store on every request, and the person is read from the book without writing it.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// SessionCookie is the browser's session cookie name. Its value is the raw device-session token;
// the server stores only its SHA-256 hash (plan D5).
const SessionCookie = "acornd_session"

const (
	stepUpCode    = "step_up_required"
	stepUpMessage = "confirm your password to continue: this action needs a recent sign-in"
)

type proofKind int

const (
	proofNone proofKind = iota
	proofSession
	proofDoor
)

// requestAuth is what a request's proof established: the control caller, the session record when a
// cookie proved it, and whether a sensitive action may pass without a step-up.
type requestAuth struct {
	caller   control.Caller
	session  *sessions.Record
	rawToken string
	proof    proofKind
	verified bool
	// needsRenewal is set when the session store saw the browser cookie's session inside the
	// renewal window; admit or GET /api/session then refreshes the cookie's Max-Age.
	needsRenewal bool
}

type authKey struct{}

func withAuth(ctx context.Context, auth requestAuth) context.Context {
	return context.WithValue(ctx, authKey{}, auth)
}

func authOf(r *http.Request) (requestAuth, bool) {
	auth, ok := r.Context().Value(authKey{}).(requestAuth)
	return auth, ok
}

var errSessionEnded = errors.New("this browser's session has ended: sign in again")

// authenticate accepts a session cookie or the install token (or the legacy assertion door). A
// session cookie is hashed and looked up, expired/ended records are refused, and the person is
// loaded read-only so revocation and role changes apply on the next request. The status is 0 on
// success, 403 when a proof was good but the person may not come in, 401 when no proof held, and
// 500 when the session file could not be read.
func (s *Server) authenticate(r *http.Request) (requestAuth, int, error) {
	auth, status, err := s.cookieProof(r)
	if status == 0 && err == nil && auth.proof == proofSession {
		return auth, 0, nil
	}
	if status == http.StatusForbidden || status == http.StatusInternalServerError {
		return requestAuth{}, status, err
	}
	return s.doorProof(r, err)
}

func (s *Server) doorProof(r *http.Request, sessionErr error) (requestAuth, int, error) {
	if s.gate.Door == nil {
		if sessionErr != nil {
			return requestAuth{}, http.StatusUnauthorized, sessionErr
		}
		return requestAuth{}, http.StatusUnauthorized, identity.ErrNoProof
	}
	caller, doorErr := s.gate.Door.Prove(r)
	if doorErr != nil {
		if sessionErr != nil {
			return requestAuth{}, http.StatusUnauthorized, sessionErr
		}
		return requestAuth{}, http.StatusUnauthorized, doorErr
	}
	admitted, err := s.admitted(caller)
	if err != nil {
		return requestAuth{}, http.StatusForbidden, err
	}
	// Direct install-token (and legacy assertion) proofs are re-checked on every request, so
	// they count as verified and never need a step-up (plan D6).
	return requestAuth{
		caller:   control.Caller{Admin: admitted.Admin, Email: admitted.Email},
		proof:    proofDoor,
		verified: true,
	}, 0, nil
}

// cookieProof is the session-cookie half of authenticate. status 0 with a proofSession is success;
// status 0 with an error is a cookie that did not prove anyone and can fall through to another
// door. A good cookie whose person is refused is 403, and a session file failure is 500.
func (s *Server) cookieProof(r *http.Request) (requestAuth, int, error) {
	cookie, err := r.Cookie(SessionCookie)
	if err != nil || cookie.Value == "" {
		return requestAuth{}, 0, nil
	}
	if s.gate.Sessions == nil {
		return requestAuth{}, 0, errors.New("this install has no session store yet")
	}
	record, found, renew, err := s.gate.Sessions.LookupForRequest(sessions.HashToken(cookie.Value))
	if err != nil {
		return requestAuth{}, http.StatusInternalServerError, err
	}
	if !found || !s.now().Before(record.ExpiresAt) {
		return requestAuth{}, 0, errSessionEnded
	}
	auth, err := s.sessionAuth(record, cookie.Value, renew)
	if err != nil {
		return requestAuth{}, http.StatusForbidden, err
	}
	return auth, 0, nil
}

func (s *Server) sessionAuth(record sessions.Record, rawToken string, renew bool) (requestAuth, error) {
	caller := control.Caller{Admin: true}
	if record.Email != "" {
		admitted, err := s.admitted(identity.Caller{Email: record.Email})
		if err != nil {
			return requestAuth{}, err
		}
		caller = control.Caller{Admin: admitted.Admin, Email: admitted.Email}
	}
	rec := record
	return requestAuth{
		caller:       caller,
		session:      &rec,
		rawToken:     rawToken,
		proof:        proofSession,
		verified:     !s.now().After(rec.VerifiedAt.Add(stepUpWindow)),
		needsRenewal: renew || s.gate.Sessions.NeedsRenewal(rec),
	}, nil
}

// optionalAuth is the non-refusing form for the routes that answer a screen before a proof exists:
// GET /api/session and DELETE /api/session. A tampered cookie is simply nobody.
func (s *Server) optionalAuth(r *http.Request) requestAuth {
	auth, status, err := s.authenticate(r)
	if err != nil || status != 0 {
		return requestAuth{}
	}
	return auth
}

// renewSessionCookie slides the browser cookie when the session store says the record is inside
// its renewal window. Protected routes do this in admit; GET /api/session is public and does it
// here so a long-lived session is renewed whichever route the browser happens to call.
func (s *Server) renewSessionCookie(w http.ResponseWriter, r *http.Request, auth requestAuth) {
	if auth.proof != proofSession || auth.session == nil || auth.rawToken == "" || s.gate.Sessions == nil {
		return
	}
	if auth.needsRenewal || s.gate.Sessions.NeedsRenewal(*auth.session) {
		s.setSessionCookie(w, r, auth.rawToken)
	}
}

// isVerified reports whether an authenticated request may perform a sensitive action now.
func (s *Server) isVerified(auth requestAuth) bool {
	switch auth.proof {
	case proofDoor:
		return true
	case proofSession:
		if auth.session == nil {
			return false
		}
		// "Older than 15 minutes" refuses; exactly at the boundary is still recent.
		return !s.now().After(auth.session.VerifiedAt.Add(stepUpWindow))
	case proofNone:
		return false
	}
	return false
}

// setSessionCookie hands the browser its session token. HttpOnly, SameSite=Lax, Path=/, no Domain,
// and Secure only when the request arrived over TLS; Max-Age comes from the session lifetime so
// there is one number (plan D5/D7).
func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	// #nosec G124 -- Secure is set from the request's TLS state on the line below; HttpOnly and
	// SameSite are here, and the cookie is host-only (no Domain).
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    token,
		Path:     "/",
		MaxAge:   int(sessions.Lifetime / time.Second),
		HttpOnly: true,
		Secure:   identity.OverTLS(r),
		SameSite: http.SameSiteLaxMode,
	})
}

// clearSessionCookie drops the browser's copy. The record is ended by the route; this only tells
// the browser not to send the token again.
func (s *Server) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	// #nosec G124 -- Secure is set from the request's TLS state on the line below; HttpOnly and
	// SameSite are here, and the cookie is host-only (no Domain).
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   identity.OverTLS(r),
		SameSite: http.SameSiteLaxMode,
	})
}

// sessionAnswer is the shape GET, POST, DELETE and the token route share. Signed out answers carry
// no email and no owner: the login screen learns nothing about who owns the install (plan D7).
func (s *Server) sessionAnswer(auth requestAuth) map[string]any {
	signedIn := auth.proof != proofNone
	email := ""
	verified := false
	if signedIn {
		email = auth.caller.Email
		verified = s.isVerified(auth)
	}
	return map[string]any{
		"setup":    s.gate.mode() == modeSetup,
		"signedIn": signedIn,
		"email":    email,
		"verified": verified,
	}
}

// sensitive wraps a D6 sensitive route with the step-up refusal. A request with no auth context is
// the open single-admin gate ADR 0020 describes; a door-proof request is verified by construction;
// a session proves itself again only when verified_at is within 15 minutes. The refusal is JSON so
// the interface can open the verify dialog and retry.
func (s *Server) sensitive(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		auth, ok := authOf(r)
		if ok && !s.isVerified(auth) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error":   stepUpCode,
				"message": stepUpMessage,
			})
			return
		}
		next(w, r)
	}
}
