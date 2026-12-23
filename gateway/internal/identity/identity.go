// Package identity answers who is calling the console, and refuses when it cannot tell.
// See docs/adr/0032-who-may-call-the-console.md.
//
// A door is a proof, never an address. The install's token file proves the admin and is what this package
// owns; the edge also checks its own long-lived device session cookie. Loopback is not a proof — ADR 0012
// records that a workspace's guest can reach the gateway's own API, so treating "it came from this machine"
// as the admin would make every agent in every workspace the admin. A request from 127.0.0.1 with no proof
// is refused like any other.
package identity

import (
	"errors"
	"net/http"
)

// Caller is who is calling: the install's admin, proven by the install token, or a person, proven by the
// edge's session cookie and named in the book.
//
// Admin is the install admin and is deliberately not a member of anyone else's workspace (ADR 0032
// decision 4): owning the install means lifecycle, credentials and policy, not reading a
// conversation. Email is empty only while the admin has not been claimed with `acornd people`.
type Caller struct {
	Admin bool
	Email string
}

// Door proves who is calling. Prove answers a Caller, or an error whose text is the sentences the
// caller reads: a refusal that does not say why is a support case, and the people behind these
// doors are family, not operators.
type Door interface {
	Prove(*http.Request) (Caller, error)
}

var (
	// ErrNoProof is the refusal a request gets when no proof was presented. It is the one error the
	// edge answers 401 for, so it must not be reused for anything else.
	ErrNoProof = errors.New("this console needs to know who is calling: run `acornd token` on the machine that runs it, or sign in with your acornd account")
	// ErrWrongToken is the token door's refusal. It is separate from ErrNoProof because the fix is
	// different: the token exists, and it is not the install's.
	ErrWrongToken = errors.New("that is not this install's token: read it again with `acornd token`")
)
