package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

func TestPasskeyRefusalMappings(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	server.initRuntime()
	recorder := httptest.NewRecorder()
	server.refuseClaimCredential(recorder, people.ErrHasAdmin)
	if recorder.Code != http.StatusConflict {
		t.Errorf("claim has-admin = %d, want 409", recorder.Code)
	}
	recorder = httptest.NewRecorder()
	server.refuseClaimCredential(recorder, people.ErrPasskeyInUse)
	if recorder.Code != http.StatusConflict || !strings.Contains(recorder.Body.String(), "already registered") {
		t.Errorf("claim duplicate = %d %q, want 409", recorder.Code, recorder.Body.String())
	}

	linkCases := []struct {
		name string
		err  error
		want int
	}{
		{"duplicate", people.ErrPasskeyInUse, http.StatusConflict},
		{"empty", people.ErrEmptyPasskey, http.StatusBadRequest},
		{"no credential", people.ErrNoCredential, http.StatusConflict},
		{"invalid", people.ErrLinkInvalid, http.StatusUnauthorized},
		{"expired", people.ErrLinkExpired, http.StatusGone},
		{"missing token", people.ErrLinkToken, http.StatusBadRequest},
		{"revoked", people.ErrRevoked{Email: "ana@example.com"}, http.StatusForbidden},
		{"storage", errors.New("disk broke"), http.StatusInternalServerError},
	}
	for _, test := range linkCases {
		t.Run("link "+test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			server.refuseLinkCredential(recorder, "code:test", test.err)
			if recorder.Code != test.want {
				t.Errorf("status = %d, want %d (%s)", recorder.Code, test.want, recorder.Body.String())
			}
		})
	}

	for _, test := range []struct {
		name string
		err  error
		want int
	}{
		{"missing", people.ErrPasskeyMissing, http.StatusUnauthorized},
		{"unknown", people.ErrUnknown{Email: "ana@example.com"}, http.StatusUnauthorized},
		{"revoked", people.ErrRevoked{Email: "ana@example.com"}, http.StatusUnauthorized},
		{"invited", people.ErrInvited{Email: "ana@example.com"}, http.StatusUnauthorized},
		{"storage", errors.New("disk broke"), http.StatusInternalServerError},
	} {
		t.Run("login use "+test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			server.refusePasskeyUse(recorder, "login-fail:test", "ana@example.com", test.err)
			if recorder.Code != test.want {
				t.Errorf("status = %d, want %d (%s)", recorder.Code, test.want, recorder.Body.String())
			}
			keys := stepUpKeys{password: "password:test", stepUp: "stepup:test"}
			server.limiter.reset(keys.password)
			server.limiter.reset(keys.stepUp)
			recorder = httptest.NewRecorder()
			server.refusePasskeyUseStepUp(recorder, keys, test.err)
			if recorder.Code != test.want {
				t.Errorf("step-up status = %d, want %d (%s)", recorder.Code, test.want, recorder.Body.String())
			}
		})
	}

	for _, test := range []struct {
		name string
		err  error
		want int
	}{
		{"missing", people.ErrPasskeyMissing, http.StatusNotFound},
		{"unknown", people.ErrUnknown{Email: "ana@example.com"}, http.StatusNotFound},
		{"no credential", people.ErrNoCredential, http.StatusConflict},
		{"duplicate", people.ErrPasskeyInUse, http.StatusConflict},
		{"name", people.ErrPasskeyName, http.StatusBadRequest},
		{"empty", people.ErrEmptyPasskey, http.StatusBadRequest},
		{"storage", errors.New("disk broke"), http.StatusInternalServerError},
	} {
		t.Run("account "+test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			server.refuseAccountPasskey(recorder, test.err)
			if recorder.Code != test.want {
				t.Errorf("status = %d, want %d (%s)", recorder.Code, test.want, recorder.Body.String())
			}
		})
	}
}

func TestPasskeyInputHelpers(t *testing.T) {
	long := strings.Repeat("x", maxLabelLength+10)
	if got := cleanPasskeyName("  " + long + "  "); len([]rune(got)) != maxLabelLength {
		t.Errorf("truncated name has %d runes, want %d", len([]rune(got)), maxLabelLength)
	}
	if got := passkeyDisplayName("   "); got != defaultPasskeyName {
		t.Errorf("empty display name = %q, want %q", got, defaultPasskeyName)
	}
	if got := passkeyDisplayName("  Phone  "); got != "Phone" {
		t.Errorf("display name = %q, want Phone", got)
	}
	if linkTokenValue(" token ", "code") != " token " || linkTokenValue("  ", "code") != "code" {
		t.Error("link token value did not prefer token and fall back to code")
	}
	if err := validateOptionalPassword(""); err != nil {
		t.Errorf("empty optional password = %v", err)
	}
	if err := validateOptionalPassword("short"); !errors.Is(err, identity.ErrPasswordTooShort) {
		t.Errorf("short optional password = %v", err)
	}
	if err := validateOptionalPassword(testPassword); err != nil {
		t.Errorf("valid optional password = %v", err)
	}
	person := people.Person{Email: "ana@example.com", Name: "Ana", Passkeys: []people.Passkey{{
		CredentialID: []byte("cred"), PublicKey: []byte("pub"), RPID: pkRPID, Name: "Laptop",
	}}}
	if len(passkeyCredentialsFor(person, "other.example.com")) != 0 {
		t.Error("credentials were not filtered by RPID")
	}
	if len(passkeyCredentialsFor(person, pkRPID)) != 1 || len(allPasskeyCredentials(person)) != 1 {
		t.Error("matching credentials were dropped")
	}
	if !hasPasskey(person, []byte("cred"), pkRPID) || hasPasskey(person, []byte("cred"), "other.example.com") || hasPasskey(person, []byte("other"), pkRPID) {
		t.Error("hasPasskey did not check credential id and RPID")
	}
	if len(passkeyUser(person, "other.example.com").WebAuthnCredentials()) != 0 {
		t.Error("passkey user kept a credential from another RPID")
	}
}

func TestClaimPasskeyInputValidation(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	request := httptest.NewRequest(http.MethodPost, pkOrigin+"/", nil)
	request.Header.Set("Origin", pkOrigin)
	cases := []struct {
		name string
		body claimPasskeyFinishBody
		want int
	}{
		{"bad email", claimPasskeyFinishBody{Email: "not-an-address"}, http.StatusBadRequest},
		{"bad password", claimPasskeyFinishBody{Email: "ana@example.com", Password: "short"}, http.StatusBadRequest},
		{"bad client", claimPasskeyFinishBody{Email: "ana@example.com", Client: "television"}, http.StatusBadRequest},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			if _, _, _, ok := server.claimPasskeyInputs(recorder, request, test.body); ok || recorder.Code != test.want {
				t.Errorf("inputs ok=%v status=%d, want %d (%s)", ok, recorder.Code, test.want, recorder.Body.String())
			}
		})
	}
	recorder := httptest.NewRecorder()
	email, client, label, ok := server.claimPasskeyInputs(recorder, request, claimPasskeyFinishBody{
		Email: "Ana@Example.com", Password: testPassword, Client: "desktop", Label: " Laptop ",
	})
	if !ok || email != "ana@example.com" || client != sessions.ClientDesktop || label != "Laptop" {
		t.Errorf("valid claim inputs = %q %q %q ok=%v (%s)", email, client, label, ok, recorder.Body.String())
	}
}

func TestFinishLinkPasskeyValidationAndRegistrationFailure(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, pkOrigin+"/", nil)
	request.Header.Set("Origin", pkOrigin)
	ctx, err := identity.PasskeyContextForRequest(request)
	if err != nil {
		t.Fatalf("context: %v", err)
	}
	person := people.Person{Email: "ana@example.com", Name: "Ana"}
	session := identity.PasskeySession{}
	server := New(nil, nil, nil, Gate{})
	for _, test := range []struct {
		name string
		body linkPasskeyFinishBody
	}{
		{"bad password", linkPasskeyFinishBody{Password: "short"}},
		{"bad client", linkPasskeyFinishBody{Client: "television"}},
		{"bad credential", linkPasskeyFinishBody{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			if _, _, _, ok := server.finishLinkPasskey(recorder, request, ctx, person, session, test.body); ok || recorder.Code != http.StatusBadRequest {
				t.Errorf("finish ok=%v status=%d, want 400 (%s)", ok, recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestStepUpPasskeyAuthAndNoPasskeyBranches(t *testing.T) {
	// Direct token proof is already verified for both step-up routes.
	c := newConsole(t)
	c.claim(t, testPassword)
	for _, path := range []string{"/api/session/verify/passkey/begin", "/api/session/verify/passkey/finish"} {
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:7777"+path, strings.NewReader("{}"))
		request.Header.Set("Authorization", "Bearer "+c.token)
		recorder := httptest.NewRecorder()
		c.handler.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusOK || !sessionOf(t, recorder).Verified {
			t.Errorf("token %s = %d %s", path, recorder.Code, recorder.Body.String())
		}
	}
	// A session with no session at all is refused.
	server := New(nil, nil, nil, Gate{})
	server.initRuntime()
	request := httptest.NewRequest(http.MethodPost, pkOrigin+"/api/session/verify/passkey/begin", nil)
	request.Header.Set("Origin", pkOrigin)
	recorder := httptest.NewRecorder()
	server.sessionVerifyPasskeyBegin(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("verify begin without session = %d %s, want 401", recorder.Code, recorder.Body.String())
	}
	recorder = httptest.NewRecorder()
	server.stepUpAuth(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("stepUpAuth without proof = %d, want 401", recorder.Code)
	}
	request = httptest.NewRequest(http.MethodPost, pkOrigin+"/api/session/verify/passkey/begin", nil)
	request.Header.Set("Origin", pkOrigin)
	request = request.WithContext(withAuth(request.Context(), requestAuth{proof: proofDoor, caller: control.Caller{Admin: true, Email: "admin@example.com"}, verified: true}))
	recorder = httptest.NewRecorder()
	if _, ok := server.stepUpAuth(recorder, request); ok || recorder.Code != http.StatusOK {
		t.Errorf("stepUpAuth door proof = ok %v status %d, want 200", ok, recorder.Code)
	}

	// A password-only account has no passkey to verify for this origin.
	passwordOnly := newConsole(t)
	cookie := passwordOnly.claim(t, testPassword)
	noKey := passwordOnly.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/begin", pkOrigin, map[string]any{}, cookie)
	if noKey.Code != http.StatusBadRequest || !strings.Contains(noKey.Body.String(), "no passkey") {
		t.Errorf("verify begin without passkey = %d %s, want 400", noKey.Code, noKey.Body.String())
	}
}

func TestAccountPasskeyRefusalsAndFinishErrors(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	server.initRuntime()
	makeRequest := func(email string) *http.Request {
		request := httptest.NewRequest(http.MethodGet, pkOrigin+"/api/account/passkeys", nil)
		return request.WithContext(withAuth(request.Context(), requestAuth{
			proof: proofSession, caller: control.Caller{Email: email},
		}))
	}
	recorder := httptest.NewRecorder()
	if _, ok := server.accountPerson(recorder, makeRequest("")); ok || recorder.Code != http.StatusForbidden {
		t.Errorf("account with no email = %d %v, want 403", recorder.Code, ok)
	}
	recorder = httptest.NewRecorder()
	if _, ok := server.accountPerson(recorder, makeRequest("ana@example.com")); ok || recorder.Code != http.StatusConflict {
		t.Errorf("account without book = %d %v, want 409", recorder.Code, ok)
	}
	book := book(t)
	if _, err := book.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	server.gate.People = book
	recorder = httptest.NewRecorder()
	if _, ok := server.accountPerson(recorder, makeRequest("not-an-address")); ok || recorder.Code == http.StatusOK {
		t.Errorf("account with invalid email = %d %v, want error", recorder.Code, ok)
	}
	recorder = httptest.NewRecorder()
	if _, ok := server.accountPerson(recorder, makeRequest("nobody@example.com")); ok || recorder.Code != http.StatusNotFound {
		t.Errorf("account unknown = %d %v, want 404", recorder.Code, ok)
	}
	recorder = httptest.NewRecorder()
	if person, ok := server.accountPerson(recorder, makeRequest("me@example.com")); !ok || person.Email != "me@example.com" {
		t.Errorf("account person = %+v ok=%v", person, ok)
	}

	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	// Account finish fails on an expired/absent ceremony or an invalid credential without adding anything.
	missingCeremony := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": "missing",
	}, "{}"), cookie)
	if missingCeremony.Code != http.StatusBadRequest || !strings.Contains(missingCeremony.Body.String(), "expired") {
		t.Errorf("account finish missing ceremony = %d %s, want 400", missingCeremony.Code, missingCeremony.Body.String())
	}
	begin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	doc := parseBegin(t, begin)
	badCredential := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": doc.Ceremony,
	}, "{}"), cookie)
	if badCredential.Code != http.StatusBadRequest || !strings.Contains(badCredential.Body.String(), "verified") {
		t.Errorf("account finish bad credential = %d %s, want 400", badCredential.Code, badCredential.Body.String())
	}
	// Invalid Origin is refused before any challenge work.
	badOriginBegin := c.pkRequestTo(t, http.MethodPost, pkOrigin+"/api/account/passkeys/begin", "http://console.example.com", map[string]any{}, cookie)
	if badOriginBegin.Code != http.StatusBadRequest {
		t.Errorf("account begin bad origin = %d %s, want 400", badOriginBegin.Code, badOriginBegin.Body.String())
	}
	badOriginFinish := c.pkRequestTo(t, http.MethodPost, pkOrigin+"/api/account/passkeys/finish", "http://console.example.com", "{}", cookie)
	if badOriginFinish.Code != http.StatusBadRequest {
		t.Errorf("account finish bad origin = %d %s, want 400", badOriginFinish.Code, badOriginFinish.Body.String())
	}
}

func TestCompletePasskeyLoginErrorBranches(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	server.initRuntime()
	request := httptest.NewRequest(http.MethodPost, pkOrigin+"/api/session/passkey/finish", nil)
	recorder := httptest.NewRecorder()
	server.completePasskeyLogin(recorder, request, people.Person{}, identity.VerifiedPasskey{}, sessions.ClientWeb, "", "login-fail:test")
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("complete login with no person = %d, want 401", recorder.Code)
	}
	book := book(t)
	person, err := book.ClaimWithCredential("me@example.com", "Me", people.Credential{Passkeys: []people.Passkey{{
		CredentialID: []byte("cred"), PublicKey: []byte("pub"), Name: "Laptop", RPID: pkRPID, Created: time.Now(),
	}}})
	if err != nil {
		t.Fatalf("claim credential: %v", err)
	}
	server.gate.People = book
	// No session store: the passkey use and login write succeed, then session creation fails loudly.
	recorder = httptest.NewRecorder()
	server.completePasskeyLogin(recorder, request, person, identity.VerifiedPasskey{
		CredentialID: []byte("cred"), PublicKey: []byte("pub"), SignCount: 1, Flags: 0x05,
	}, sessions.ClientWeb, "", "login-fail:test")
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("complete login without session store = %d %s, want 500", recorder.Code, recorder.Body.String())
	}
	// A credential that disappeared from the book is an ordinary login refusal.
	recorder = httptest.NewRecorder()
	server.completePasskeyLogin(recorder, request, person, identity.VerifiedPasskey{
		CredentialID: []byte("missing"), PublicKey: []byte("pub"), SignCount: 1, Flags: 0x05,
	}, sessions.ClientWeb, "", "login-fail:test")
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("complete login with missing passkey = %d, want 401", recorder.Code)
	}
}
