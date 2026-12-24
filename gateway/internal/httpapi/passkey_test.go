package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/descope/virtualwebauthn"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

const (
	pkOrigin = "https://console.example.com"
	pkRPID   = "console.example.com"
)

type pkAuthenticator struct {
	auth virtualwebauthn.Authenticator
	cred virtualwebauthn.Credential
	rp   virtualwebauthn.RelyingParty
}

func newPKA(t *testing.T, origin, rpid string, opts virtualwebauthn.AuthenticatorOptions) *pkAuthenticator {
	t.Helper()
	return &pkAuthenticator{
		auth: virtualwebauthn.NewAuthenticatorWithOptions(opts),
		cred: virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2),
		rp:   virtualwebauthn.RelyingParty{ID: rpid, Name: "acornd", Origin: origin},
	}
}

func (p *pkAuthenticator) attestation(t *testing.T, begin *httptest.ResponseRecorder) string {
	t.Helper()
	options, err := virtualwebauthn.ParseAttestationOptions(begin.Body.String())
	if err != nil {
		t.Fatalf("parse attestation options: %v (%s)", err, begin.Body.String())
	}
	return virtualwebauthn.CreateAttestationResponse(p.rp, p.auth, p.cred, *options)
}

func (p *pkAuthenticator) assertion(t *testing.T, begin *httptest.ResponseRecorder) string {
	t.Helper()
	options, err := virtualwebauthn.ParseAssertionOptions(begin.Body.String())
	if err != nil {
		t.Fatalf("parse assertion options: %v (%s)", err, begin.Body.String())
	}
	return virtualwebauthn.CreateAssertionResponse(p.rp, p.auth, p.cred, *options)
}

func (c *console) pkRequestTo(t *testing.T, method, target, origin string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	payload := ""
	switch value := body.(type) {
	case nil:
	case string:
		payload = value
	default:
		encoded, err := json.Marshal(value)
		if err != nil {
			t.Fatalf("marshal passkey body: %v", err)
		}
		payload = string(encoded)
	}
	request := httptest.NewRequest(method, target, strings.NewReader(payload))
	request.Header.Set("Content-Type", "application/json")
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	c.handler.ServeHTTP(recorder, request)
	return recorder
}

func (c *console) pkRequest(t *testing.T, method, path, origin string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	return c.pkRequestTo(t, method, origin+path, origin, body, cookies...)
}

func finishBody(t *testing.T, fields map[string]any, credential string) string {
	t.Helper()
	body := make(map[string]any, len(fields)+1)
	for key, value := range fields {
		body[key] = value
	}
	body["credential"] = json.RawMessage(credential)
	return jsonBody(t, body)
}

type pkBeginDoc struct {
	Ceremony  string          `json:"ceremony"`
	PublicKey json.RawMessage `json:"publicKey"`
}

func parseBegin(t *testing.T, recorder *httptest.ResponseRecorder) pkBeginDoc {
	t.Helper()
	if recorder.Code != http.StatusOK {
		t.Fatalf("passkey begin = %d (%s)", recorder.Code, recorder.Body.String())
	}
	var doc pkBeginDoc
	if err := json.Unmarshal(recorder.Body.Bytes(), &doc); err != nil {
		t.Fatalf("decode begin: %v (%s)", err, recorder.Body.String())
	}
	if len(doc.PublicKey) == 0 {
		t.Fatalf("begin answer has no publicKey: %s", recorder.Body.String())
	}
	return doc
}

// claimPasskeyAdmin claims a fresh console with a passkey-only admin on the HTTPS test origin.
func claimPasskeyAdmin(t *testing.T, c *console, opts virtualwebauthn.AuthenticatorOptions) (*http.Cookie, *pkAuthenticator) {
	t.Helper()
	pk := newPKA(t, pkOrigin, pkRPID, opts)
	begin := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	credential := pk.attestation(t, begin)
	finish := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo", "passkey_name": "Laptop",
	}, credential))
	if finish.Code != http.StatusOK {
		t.Fatalf("claim passkey finish = %d (%s)", finish.Code, finish.Body.String())
	}
	cookie := cookieOf(t, finish)
	if cookie == nil {
		t.Fatal("claim passkey finish set no cookie")
	}
	pk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	return cookie, pk
}

func loginPasskeyFinish(t *testing.T, c *console, pk *pkAuthenticator, origin string, fields map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	begin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", origin, map[string]any{})
	doc := parseBegin(t, begin)
	credential := pk.assertion(t, begin)
	body := map[string]any{"ceremony": doc.Ceremony}
	for key, value := range fields {
		body[key] = value
	}
	return c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", origin, finishBody(t, body, credential))
}

func TestClaimPasskeyOnlyThenPasskeyLogin(t *testing.T) {
	c := newConsole(t)
	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	begin := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("claim begin wrote an admin: found=%v err=%v", found, err)
	}
	if cookieOf(t, begin) != nil {
		t.Error("claim begin set a cookie")
	}
	credential := pk.attestation(t, begin)
	finish := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"code": " " + strings.ToLower(c.code) + " ", "email": "Marcelo@Example.com", "name": "Marcelo",
		"passkey_name": "Laptop", "client": "web", "label": "Browser",
	}, credential))
	if finish.Code != http.StatusOK {
		t.Fatalf("claim passkey finish = %d (%s)", finish.Code, finish.Body.String())
	}
	var view people.PersonView
	if err := json.Unmarshal(finish.Body.Bytes(), &view); err != nil {
		t.Fatalf("claim answer: %v", err)
	}
	if view.Email != "marcelo@example.com" || view.HasPassword || view.Role != people.RoleAdmin || len(view.Passkeys) != 1 {
		t.Errorf("claim view = %+v", view)
	}
	if view.Passkeys[0].ID == "" || view.Passkeys[0].RPID != pkRPID || view.Passkeys[0].Name != "Laptop" {
		t.Errorf("claim passkey view = %+v", view.Passkeys[0])
	}
	if strings.Contains(finish.Body.String(), "credential_id") || strings.Contains(finish.Body.String(), "public_key") || strings.Contains(finish.Body.String(), "flags") {
		t.Errorf("claim answer leaked key material: %s", finish.Body.String())
	}
	cookie := cookieOf(t, finish)
	if cookie == nil || cookie.Value == "" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("claim cookie = %+v", cookie)
	}
	admin, found, err := c.gate.People.Admin()
	if err != nil || !found || admin.State != people.Active || admin.PasswordHash != "" || len(admin.Passkeys) != 1 {
		t.Fatalf("admin = %+v found=%v err=%v", admin, found, err)
	}
	if admin.Passkeys[0].RPID != pkRPID || admin.Passkeys[0].Flags == 0 || admin.Passkeys[0].Name != "Laptop" {
		t.Errorf("stored admin passkey = %+v", admin.Passkeys[0])
	}
	if _, err := identity.ReadSetupCode(c.dir); !errors.Is(err, identity.ErrNoSetupCode) {
		t.Errorf("setup code survived claim: %v", err)
	}
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) != 1 || records[0].Label != "Browser" || records[0].Client != sessions.ClientWeb {
		t.Errorf("claim sessions = %+v err=%v", records, err)
	}
	if password := c.login(t, "marcelo@example.com", testPassword); password.Code != http.StatusUnauthorized || cookieOf(t, password) != nil {
		t.Errorf("passkey-only password login = %d %s, want 401", password.Code, password.Body.String())
	}

	pk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	pk.cred.Counter = 1
	login := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{"client": "desktop", "label": "Laptop"})
	if login.Code != http.StatusOK {
		t.Fatalf("passkey login = %d (%s)", login.Code, login.Body.String())
	}
	doc := sessionOf(t, login)
	if !doc.SignedIn || doc.Email != "marcelo@example.com" || !doc.Verified {
		t.Errorf("passkey login session = %+v", doc)
	}
	loginCookie := cookieOf(t, login)
	if loginCookie == nil || loginCookie.Value == "" || !loginCookie.Secure {
		t.Errorf("passkey login cookie = %+v, want Secure over HTTPS", loginCookie)
	}
	records, _ = c.gate.Sessions.List("marcelo@example.com")
	if len(records) != 2 {
		t.Errorf("sessions after passkey login = %d, want 2", len(records))
	}
	foundDesktop := false
	for _, record := range records {
		if record.Client == sessions.ClientDesktop && record.Label == "Laptop" {
			foundDesktop = true
		}
	}
	if !foundDesktop {
		t.Errorf("desktop session metadata missing: %+v", records)
	}
	stored, _, _ := c.gate.People.Find("marcelo@example.com")
	if stored.Passkeys[0].SignCount != 1 || stored.LastSeen != "2026-12-23" {
		t.Errorf("stored after login = %+v", stored)
	}
	// Claiming twice is refused and writes nothing, even for an admin caller.
	again := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "other@example.com", "name": "Other",
	}, cookie)
	if again.Code != http.StatusConflict {
		t.Errorf("second claim begin = %d %s, want 409", again.Code, again.Body.String())
	}
	// Without a proof on a claimed install the door refuses the public claim route.
	otherBegin := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "other@example.com", "name": "Other",
	})
	if otherBegin.Code == http.StatusOK {
		t.Errorf("second claim begin without proof answered 200")
	}
	_ = loginCookie
}

func TestClaimPasskeyWithPasswordSupportsBothCredentials(t *testing.T) {
	c := newConsole(t)
	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	begin := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	credential := pk.attestation(t, begin)
	finish := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo", "password": testPassword, "passkey_name": "Laptop",
	}, credential))
	if finish.Code != http.StatusOK {
		t.Fatalf("claim password+passkey = %d (%s)", finish.Code, finish.Body.String())
	}
	var view people.PersonView
	if err := json.Unmarshal(finish.Body.Bytes(), &view); err != nil || !view.HasPassword || len(view.Passkeys) != 1 {
		t.Fatalf("claim view = %+v err=%v", view, err)
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || !check.Matched {
		t.Errorf("claim password did not verify: %+v %v", check, err)
	}
	if password := c.login(t, "marcelo@example.com", testPassword); password.Code != http.StatusOK || cookieOf(t, password) == nil {
		t.Errorf("password login with both = %d %s", password.Code, password.Body.String())
	}
	pk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	pk.cred.Counter = 1
	if passkey := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); passkey.Code != http.StatusOK || cookieOf(t, passkey) == nil {
		t.Errorf("passkey login with both = %d %s", passkey.Code, passkey.Body.String())
	}
}

func TestClaimPasskeyFailuresWriteNothingAndConsumeChallenge(t *testing.T) {
	c := newConsole(t)
	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{UserNotVerified: true})
	begin := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	bad := pk.attestation(t, begin)
	finishBodyText := finishBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	}, bad)
	failed := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBodyText)
	if failed.Code != http.StatusBadRequest || cookieOf(t, failed) != nil {
		t.Fatalf("claim with unverified passkey = %d (%s), want 400 and no cookie", failed.Code, failed.Body.String())
	}
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("failed claim wrote an admin: found=%v err=%v", found, err)
	}
	if list, _ := c.gate.People.List(); len(list) != 0 {
		t.Errorf("failed claim wrote the book: %+v", list)
	}
	if _, err := identity.ReadSetupCode(c.dir); err != nil {
		t.Errorf("failed claim disabled the setup code: %v", err)
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 0 {
		t.Errorf("failed claim created a session: %+v", records)
	}
	pk.auth.Options.UserNotVerified = false
	good := pk.attestation(t, begin)
	second := c.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo",
	}, good))
	if second.Code != http.StatusBadRequest || cookieOf(t, second) != nil {
		t.Fatalf("reused claim challenge = %d (%s), want 400", second.Code, second.Body.String())
	}
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Errorf("reused challenge wrote an admin: found=%v err=%v", found, err)
	}
}

func TestInvitePasskeyFinish(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	workspaces := withWorkspaces(t, c)
	added := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{
		"email": "ana@example.com", "name": "Ana",
	}), adminCookie)
	token := tokenOf(t, linkOf(t, added), "/invite")

	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{UserNotVerified: true})
	begin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": token})
	parseBegin(t, begin)
	if person, _, _ := c.gate.People.Find("ana@example.com"); person.State != people.Invited || person.Link == nil {
		t.Fatalf("link begin changed the person: %+v", person)
	}
	bad := pk.attestation(t, begin)
	failed := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": token, "passkey_name": "Laptop",
	}, bad))
	if failed.Code != http.StatusBadRequest || cookieOf(t, failed) != nil {
		t.Fatalf("failed invite finish = %d (%s), want 400", failed.Code, failed.Body.String())
	}
	if person, _, _ := c.gate.People.Find("ana@example.com"); person.State != people.Invited || person.Link == nil || len(person.Passkeys) != 0 {
		t.Errorf("failed invite finish wrote the person: %+v", person)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 0 {
		t.Errorf("failed invite finish created a session: %+v", records)
	}
	pk.auth.Options.UserNotVerified = false
	good := pk.attestation(t, begin)
	if again := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": token, "passkey_name": "Laptop",
	}, good)); again.Code != http.StatusBadRequest || cookieOf(t, again) != nil {
		t.Fatalf("reused invite challenge = %d (%s), want 400", again.Code, again.Body.String())
	}

	begin = c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{
		"code": identity.DisplayLinkToken(token),
	})
	parseBegin(t, begin)
	credential := pk.attestation(t, begin)
	redeemed := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": token, "password": testPassword, "passkey_name": "Laptop", "client": "desktop", "label": "Laptop",
	}, credential))
	if redeemed.Code != http.StatusOK {
		t.Fatalf("invite passkey finish = %d (%s)", redeemed.Code, redeemed.Body.String())
	}
	session := sessionOf(t, redeemed)
	if !session.SignedIn || session.Email != "ana@example.com" || !session.Verified {
		t.Errorf("invite session = %+v", session)
	}
	anaCookie := cookieOf(t, redeemed)
	if anaCookie == nil || anaCookie.Value == "" {
		t.Fatal("invite passkey finish set no cookie")
	}
	ana, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || ana.State != people.Active || ana.Link != nil || ana.PasswordHash == "" || len(ana.Passkeys) != 1 || ana.Passkeys[0].RPID != pkRPID {
		t.Errorf("after invite = %+v found=%v err=%v", ana, found, err)
	}
	if check, err := c.gate.People.CheckPassword("ana@example.com", testPassword); err != nil || !check.Matched {
		t.Errorf("invite password did not verify: %+v %v", check, err)
	}
	foundPersonal := false
	for _, workspace := range workspaces.List() {
		if workspace.Personal() && workspace.Owner() == "ana@example.com" {
			foundPersonal = true
		}
	}
	if !foundPersonal {
		t.Errorf("invite passkey finish created no personal workspace: %+v", workspaces.List())
	}
	if used := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": token}); used.Code == http.StatusOK {
		t.Errorf("used link began another ceremony: %d %s", used.Code, used.Body.String())
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Errorf("ana sessions = %+v", records)
	}
	_ = anaCookie
}

func TestInvitePasskeyLinkReplacedOrExpiredFails(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	bo := linkOf(t, c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "bo@example.com", "name": "Bo"}), adminCookie))
	boToken := tokenOf(t, bo, "/invite")
	boPk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	boBegin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": boToken})
	parseBegin(t, boBegin)
	boCredential := boPk.attestation(t, boBegin)
	replaced := linkOf(t, c.do(t, http.MethodPost, "/api/people/bo@example.com/invite", "{}", adminCookie))
	if replaced.URL == bo.URL {
		t.Fatal("invite link was not replaced")
	}
	oldFinish := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": boToken, "passkey_name": "Old",
	}, boCredential))
	if oldFinish.Code != http.StatusUnauthorized || cookieOf(t, oldFinish) != nil {
		t.Errorf("replaced link finish = %d (%s), want 401", oldFinish.Code, oldFinish.Body.String())
	}
	if boPerson, _, _ := c.gate.People.Find("bo@example.com"); boPerson.State != people.Invited || boPerson.Link == nil || len(boPerson.Passkeys) != 0 {
		t.Errorf("replaced link wrote bo: %+v", boPerson)
	}

	cy := linkOf(t, c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "cy@example.com", "name": "Cy"}), adminCookie))
	cyToken := tokenOf(t, cy, "/invite")
	cyPk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	cyBegin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": cyToken})
	parseBegin(t, cyBegin)
	cyCredential := cyPk.attestation(t, cyBegin)
	c.advance(24*time.Hour + time.Second)
	expired := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": cyToken, "passkey_name": "Old",
	}, cyCredential))
	if expired.Code != http.StatusGone || cookieOf(t, expired) != nil {
		t.Errorf("expired link finish = %d (%s), want 410", expired.Code, expired.Body.String())
	}
	if records, _ := c.gate.Sessions.List("cy@example.com"); len(records) != 0 {
		t.Errorf("expired link created a session: %+v", records)
	}
}

func TestInvitePasskeyRevokedLinkFails(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	di := linkOf(t, c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "di@example.com", "name": "Di"}), adminCookie))
	diToken := tokenOf(t, di, "/invite")
	if revoke := c.do(t, http.MethodPost, "/api/people/di@example.com/revoke", "{}", adminCookie); revoke.Code != http.StatusOK {
		t.Fatalf("revoke di = %d %s", revoke.Code, revoke.Body.String())
	}
	diBegin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": diToken})
	if diBegin.Code != http.StatusUnauthorized || cookieOf(t, diBegin) != nil {
		t.Errorf("revoked link begin = %d (%s), want 401", diBegin.Code, diBegin.Body.String())
	}
	diFinish := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": diToken,
	}, "{}"))
	if diFinish.Code != http.StatusUnauthorized || cookieOf(t, diFinish) != nil {
		t.Errorf("revoked link finish = %d (%s), want 401", diFinish.Code, diFinish.Body.String())
	}
}

func TestResetPasskeyClearsOldCredentialsAndSessions(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	withWorkspaces(t, c)
	c.addActiveMember(t, "ana@example.com", testPassword)
	oldPK := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	if _, err := c.gate.People.AddPasskey("ana@example.com", people.Passkey{
		CredentialID: oldPK.cred.ID, PublicKey: []byte("old-public-key"), SignCount: 1, Flags: 0x05,
		Name: "Old", RPID: pkRPID, Created: *c.now,
	}); err != nil {
		t.Fatalf("add old passkey: %v", err)
	}
	device1 := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	device2 := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	if device1 == nil || device2 == nil {
		t.Fatal("ana password login set no cookie")
	}
	resetLink := linkOf(t, c.do(t, http.MethodPost, "/api/people/ana@example.com/reset", "{}", adminCookie))
	token := tokenOf(t, resetLink, "/reset")
	// A failed reset attestation writes nothing, keeps the old credentials and sessions, and keeps the link.
	flakyPK := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{UserNotVerified: true})
	flakyBegin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": token})
	parseBegin(t, flakyBegin)
	flakyCredential := flakyPK.attestation(t, flakyBegin)
	flakyFinish := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": token, "passkey_name": "Bad",
	}, flakyCredential))
	if flakyFinish.Code != http.StatusBadRequest || cookieOf(t, flakyFinish) != nil {
		t.Fatalf("failed reset finish = %d (%s), want 400", flakyFinish.Code, flakyFinish.Body.String())
	}
	unchanged, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || unchanged.State != people.Active || unchanged.Link == nil || unchanged.PasswordHash == "" || len(unchanged.Passkeys) != 1 || unchanged.Passkeys[0].Name != "Old" {
		t.Errorf("failed reset changed ana: %+v found=%v err=%v", unchanged, found, err)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 2 {
		t.Errorf("failed reset changed sessions: %+v", records)
	}
	newPK := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	begin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": token})
	parseBegin(t, begin)
	credential := newPK.attestation(t, begin)
	reset := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": token, "passkey_name": "Fresh",
	}, credential))
	if reset.Code != http.StatusOK {
		t.Fatalf("reset passkey finish = %d (%s)", reset.Code, reset.Body.String())
	}
	freshCookie := cookieOf(t, reset)
	if freshCookie == nil || cookieOf(t, reset) == nil {
		t.Fatal("reset passkey finish set no fresh cookie")
	}
	doc := sessionOf(t, reset)
	if !doc.SignedIn || doc.Email != "ana@example.com" || !doc.Verified {
		t.Errorf("reset session = %+v", doc)
	}
	ana, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || ana.State != people.Active || ana.Role != people.RoleMember || ana.Email != "ana@example.com" {
		t.Errorf("reset changed identity: %+v found=%v err=%v", ana, found, err)
	}
	if ana.PasswordHash != "" || len(ana.Passkeys) != 1 || ana.Passkeys[0].Name != "Fresh" || ana.Passkeys[0].ID() != people.PasskeyID(newPK.cred.ID) {
		t.Errorf("reset credentials = hash %q passkeys %+v", ana.PasswordHash, ana.Passkeys)
	}
	if check, err := c.gate.People.CheckPassword("ana@example.com", testPassword); err != nil || check.Matched {
		t.Errorf("old password survived reset: %+v %v", check, err)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Errorf("reset sessions = %d, want one fresh session: %+v", len(records), records)
	}
	for _, oldCookie := range []*http.Cookie{device1, device2} {
		if reach := c.do(t, http.MethodGet, "/api/state", "", oldCookie); reach.Code != http.StatusUnauthorized {
			t.Errorf("old session after reset = %d, want 401", reach.Code)
		}
	}
	if reach := c.do(t, http.MethodGet, "/api/session", "", freshCookie); sessionOf(t, reach).SignedIn != true {
		t.Errorf("fresh reset session is not signed in: %d %s", reach.Code, reach.Body.String())
	}
	// Old passkey credential cannot log in after reset.
	oldPK.auth.Options.UserHandle = identity.UserHandle("ana@example.com")
	oldPK.cred.Counter = 2
	if login := loginPasskeyFinish(t, c, oldPK, pkOrigin, map[string]any{}); login.Code == http.StatusOK || cookieOf(t, login) != nil {
		t.Errorf("old passkey logged in after reset: %d %s", login.Code, login.Body.String())
	}
	// A second reset setting both a password and a passkey replaces the previous passkey cleanly.
	secondReset := linkOf(t, c.do(t, http.MethodPost, "/api/people/ana@example.com/reset", "{}", adminCookie))
	secondToken := tokenOf(t, secondReset, "/reset")
	bothPK := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	bothBegin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": secondToken})
	parseBegin(t, bothBegin)
	bothCredential := bothPK.attestation(t, bothBegin)
	both := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"token": secondToken, "password": changedPassword, "passkey_name": "Both",
	}, bothCredential))
	if both.Code != http.StatusOK || cookieOf(t, both) == nil {
		t.Fatalf("reset with password+passkey = %d %s", both.Code, both.Body.String())
	}
	withBoth, _, _ := c.gate.People.Find("ana@example.com")
	if withBoth.PasswordHash == "" || len(withBoth.Passkeys) != 1 || withBoth.Passkeys[0].ID() != people.PasskeyID(bothPK.cred.ID) {
		t.Errorf("reset both credentials = %+v", withBoth)
	}
	if check, err := c.gate.People.CheckPassword("ana@example.com", changedPassword); err != nil || !check.Matched {
		t.Errorf("new password after reset = %+v %v", check, err)
	}
	if check, err := c.gate.People.CheckPassword("ana@example.com", testPassword); err != nil || check.Matched {
		t.Errorf("old password after second reset = %+v %v", check, err)
	}
}

func TestPasskeyLoginOriginAndRPIDRefusals(t *testing.T) {
	c := newConsole(t)
	cookie, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	_ = cookie
	beginFields := map[string]any{}

	missing := c.pkRequestTo(t, http.MethodPost, pkOrigin+"/api/session/passkey/begin", "", beginFields)
	if missing.Code != http.StatusBadRequest {
		t.Errorf("missing origin begin = %d %s, want 400", missing.Code, missing.Body.String())
	}
	mismatch := c.pkRequestTo(t, http.MethodPost, pkOrigin+"/api/session/passkey/begin", "https://evil.example.com", beginFields)
	if mismatch.Code != http.StatusForbidden {
		t.Errorf("origin mismatch begin = %d %s, want 403", mismatch.Code, mismatch.Body.String())
	}
	lan := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", "http://console.example.com", beginFields)
	if lan.Code != http.StatusBadRequest {
		t.Errorf("plain HTTP LAN begin = %d %s, want 400", lan.Code, lan.Body.String())
	}
	ip := c.pkRequestTo(t, http.MethodPost, "http://127.0.0.1:7777/api/session/passkey/begin", "http://127.0.0.1:7777", beginFields)
	if ip.Code != http.StatusBadRequest {
		t.Errorf("IP host begin = %d %s, want 400", ip.Code, ip.Body.String())
	}

	// A passkey registered on one RPID does not work on another, even with a valid assertion.
	otherOrigin := "https://other.example.com"
	otherRPID := "other.example.com"
	otherPk := newPKA(t, otherOrigin, otherRPID, virtualwebauthn.AuthenticatorOptions{})
	otherBegin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", otherOrigin, beginFields)
	otherDoc := parseBegin(t, otherBegin)
	otherPk.cred = pk.cred
	otherPk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	otherPk.cred.Counter = 1
	otherCredential := otherPk.assertion(t, otherBegin)
	otherFinish := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", otherOrigin, finishBody(t, map[string]any{
		"ceremony": otherDoc.Ceremony,
	}, otherCredential))
	if otherFinish.Code != http.StatusUnauthorized || cookieOf(t, otherFinish) != nil {
		t.Errorf("RPID mismatch login = %d (%s), want 401", otherFinish.Code, otherFinish.Body.String())
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 1 {
		t.Errorf("RPID mismatch created a session: %+v", records)
	}

	// Plain HTTP on localhost is accepted for passkeys.
	local := newConsole(t)
	localPk := newPKA(t, "http://localhost:7777", "localhost", virtualwebauthn.AuthenticatorOptions{})
	begin := local.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", "http://localhost:7777", map[string]any{
		"code": local.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	credential := localPk.attestation(t, begin)
	finish := local.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", "http://localhost:7777", finishBody(t, map[string]any{
		"code": local.code, "email": "marcelo@example.com", "name": "Marcelo",
	}, credential))
	if finish.Code != http.StatusOK || cookieOf(t, finish) == nil {
		t.Fatalf("localhost claim = %d %s", finish.Code, finish.Body.String())
	}
	localPk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	localPk.cred.Counter = 1
	if login := loginPasskeyFinish(t, local, localPk, "http://localhost:7777", map[string]any{}); login.Code != http.StatusOK {
		t.Errorf("localhost passkey login = %d %s", login.Code, login.Body.String())
	}
}

func TestPasskeyLoginChallengeReplayExpiryAndPresence(t *testing.T) {
	c := newConsole(t)
	_, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})

	// Wrong challenge: finish ceremony A with an assertion made for ceremony B.
	beginA := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	docA := parseBegin(t, beginA)
	beginB := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	parseBegin(t, beginB)
	pk.cred.Counter = 1
	wrongChallenge := pk.assertion(t, beginB)
	wrong := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": docA.Ceremony,
	}, wrongChallenge))
	if wrong.Code != http.StatusUnauthorized || cookieOf(t, wrong) != nil {
		t.Fatalf("wrong challenge = %d (%s), want 401", wrong.Code, wrong.Body.String())
	}
	// The failed finish consumed ceremony A, so retrying it with a valid response also fails.
	retryA := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": docA.Ceremony,
	}, pk.assertion(t, beginA)))
	if retryA.Code != http.StatusUnauthorized || cookieOf(t, retryA) != nil {
		t.Errorf("replayed consumed challenge = %d (%s), want 401", retryA.Code, retryA.Body.String())
	}
	// Replaying the old response against a fresh ceremony fails on its old challenge.
	beginC := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	docC := parseBegin(t, beginC)
	replay := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": docC.Ceremony,
	}, wrongChallenge))
	if replay.Code != http.StatusUnauthorized || cookieOf(t, replay) != nil {
		t.Errorf("replayed response = %d (%s), want 401", replay.Code, replay.Body.String())
	}
	valid := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": docC.Ceremony,
	}, pk.assertion(t, beginC)))
	if valid.Code == http.StatusOK {
		t.Fatal("one-time challenge C succeeded twice")
	}

	// Expired ceremony with the fake clock.
	expiringBegin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	expiringDoc := parseBegin(t, expiringBegin)
	pk.cred.Counter = 2
	expiringCredential := pk.assertion(t, expiringBegin)
	c.advance(identity.PasskeyCeremonyLifetime + time.Second)
	expired := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": expiringDoc.Ceremony,
	}, expiringCredential))
	if expired.Code != http.StatusUnauthorized || cookieOf(t, expired) != nil {
		t.Errorf("expired ceremony = %d (%s), want 401", expired.Code, expired.Body.String())
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 1 {
		t.Errorf("failed ceremonies created sessions: %+v", records)
	}

	// Missing user presence and missing user verification are refused and consume the challenge.
	for _, test := range []struct {
		name  string
		notUp bool
		notUV bool
	}{
		{"missing presence", true, false},
		{"missing verification", false, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			pk.auth.Options.UserNotPresent = test.notUp
			pk.auth.Options.UserNotVerified = test.notUV
			begin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
			doc := parseBegin(t, begin)
			credential := pk.assertion(t, begin)
			recorder := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
				"ceremony": doc.Ceremony,
			}, credential))
			if recorder.Code != http.StatusUnauthorized || cookieOf(t, recorder) != nil {
				t.Errorf("%s = %d (%s), want 401", test.name, recorder.Code, recorder.Body.String())
			}
			pk.auth.Options.UserNotPresent = false
			pk.auth.Options.UserNotVerified = false
		})
	}
	// One valid login still works after all the failures (below the account limit).
	pk.cred.Counter = 3
	if ok := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); ok.Code != http.StatusOK || cookieOf(t, ok) == nil {
		t.Errorf("valid login after failures = %d %s", ok.Code, ok.Body.String())
	}
}

func TestPasskeySignCountCloneWarningAndZeroCounter(t *testing.T) {
	c := newConsole(t)
	_, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{BackupEligible: true, BackupState: true})
	stored, _, _ := c.gate.People.Find("marcelo@example.com")
	wantFlags := uint8(0)
	for _, passkey := range stored.Passkeys {
		wantFlags = passkey.Flags
	}
	if wantFlags&0x08 == 0 || wantFlags&0x10 == 0 {
		t.Fatalf("stored backup flags = %#x, want backup eligible and state", wantFlags)
	}
	for _, counter := range []uint32{1, 2} {
		pk.cred.Counter = counter
		if login := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); login.Code != http.StatusOK {
			t.Fatalf("login with counter %d = %d %s", counter, login.Code, login.Body.String())
		}
	}
	stored, _, _ = c.gate.People.Find("marcelo@example.com")
	if stored.Passkeys[0].SignCount != 2 || stored.Passkeys[0].Flags&0x18 != 0x18 {
		t.Fatalf("stored after two logins = %+v", stored.Passkeys[0])
	}
	beforeRollback, _ := c.gate.Sessions.List("marcelo@example.com")
	if len(beforeRollback) != 3 {
		t.Fatalf("sessions before rollback = %d, want claim plus two logins", len(beforeRollback))
	}
	for _, rollback := range []uint32{1, 0, 2} {
		pk.cred.Counter = rollback
		login := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{})
		if login.Code != http.StatusUnauthorized || cookieOf(t, login) != nil {
			t.Errorf("rollback counter %d = %d (%s), want 401", rollback, login.Code, login.Body.String())
		}
		after, _, _ := c.gate.People.Find("marcelo@example.com")
		if after.Passkeys[0].SignCount != 2 || after.Passkeys[0].Flags != stored.Passkeys[0].Flags {
			t.Errorf("rollback changed stored passkey: %+v", after.Passkeys[0])
		}
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 3 {
		t.Errorf("rollback created sessions: %+v", records)
	}
	pk.cred.Counter = 3
	if login := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); login.Code != http.StatusOK {
		t.Errorf("login after rollback = %d %s", login.Code, login.Body.String())
	}

	// Synced passkeys with a zero counter stay valid on repeated assertions.
	zero := newConsole(t)
	_, zeroPk := claimPasskeyAdmin(t, zero, virtualwebauthn.AuthenticatorOptions{BackupEligible: true, BackupState: true})
	zeroPk.cred.Counter = 0
	for range 2 {
		if login := loginPasskeyFinish(t, zero, zeroPk, pkOrigin, map[string]any{}); login.Code != http.StatusOK {
			t.Fatalf("zero-counter synced login = %d %s", login.Code, login.Body.String())
		}
	}
	afterZero, _, _ := zero.gate.People.Find("marcelo@example.com")
	if afterZero.Passkeys[0].SignCount != 0 || afterZero.Passkeys[0].Flags&0x18 != 0x18 {
		t.Errorf("zero-counter passkey = %+v", afterZero.Passkeys[0])
	}
}

func TestStepUpPasskeyUpdatesVerifiedAtOnlyAndLimits(t *testing.T) {
	c := newConsole(t)
	cookie, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	c.advance(16 * time.Minute)
	stale := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "ana@example.com", "name": "Ana"}), cookie)
	if stale.Code != http.StatusForbidden || !strings.Contains(stale.Body.String(), stepUpCode) {
		t.Fatalf("stale sensitive action = %d %s, want step_up_required", stale.Code, stale.Body.String())
	}
	recordsBefore, _ := c.gate.Sessions.List("marcelo@example.com")
	if len(recordsBefore) != 1 {
		t.Fatalf("sessions before verify = %+v", recordsBefore)
	}
	before := recordsBefore[0]
	pk.cred.Counter = 1
	begin := c.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/begin", pkOrigin, map[string]any{}, cookie)
	doc := parseBegin(t, begin)
	credential := pk.assertion(t, begin)
	finish := c.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": doc.Ceremony,
	}, credential), cookie)
	if finish.Code != http.StatusOK {
		t.Fatalf("passkey verify finish = %d (%s)", finish.Code, finish.Body.String())
	}
	if doc := sessionOf(t, finish); !doc.SignedIn || !doc.Verified || doc.Email != "marcelo@example.com" {
		t.Errorf("verify answer = %+v", doc)
	}
	if cookieOf(t, finish) != nil {
		t.Error("passkey step-up created a new session cookie")
	}
	recordsAfter, _ := c.gate.Sessions.List("marcelo@example.com")
	if len(recordsAfter) != 1 {
		t.Fatalf("step-up created sessions: %+v", recordsAfter)
	}
	after := recordsAfter[0]
	if !after.VerifiedAt.Equal(*c.now) || !after.LastSeen.Equal(before.LastSeen) || !after.ExpiresAt.Equal(before.ExpiresAt) || after.ID != before.ID {
		t.Errorf("step-up record = %+v, want only verified_at at %s", after, *c.now)
	}
	if pass := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "bo@example.com", "name": "Bo"}), cookie); pass.Code != http.StatusOK {
		t.Errorf("sensitive action after passkey step-up = %d %s", pass.Code, pass.Body.String())
	}

	// Failures count toward account and step-up limits.
	c.advance(16 * time.Minute)
	flaky := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{UserNotVerified: true})
	flaky.cred = pk.cred
	flaky.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	for attempt := range limitStepUpFailures {
		begin := c.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/begin", pkOrigin, map[string]any{}, cookie)
		doc := parseBegin(t, begin)
		flaky.cred.Counter = 2 + uint32(attempt)
		credential := flaky.assertion(t, begin)
		failed := c.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/finish", pkOrigin, finishBody(t, map[string]any{
			"ceremony": doc.Ceremony,
		}, credential), cookie)
		if failed.Code != http.StatusUnauthorized {
			t.Fatalf("step-up failure %d = %d (%s), want 401", attempt+1, failed.Code, failed.Body.String())
		}
	}
	blocked := c.pkRequest(t, http.MethodPost, "/api/session/verify/passkey/begin", pkOrigin, map[string]any{}, cookie)
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Errorf("step-up begin after failures = %d %s, want 429 with Retry-After", blocked.Code, blocked.Header().Get("Retry-After"))
	}
	passwordBlocked := c.login(t, "marcelo@example.com", testPassword)
	if passwordBlocked.Code != http.StatusTooManyRequests {
		t.Errorf("password login after step-up passkey failures = %d, want 429", passwordBlocked.Code)
	}
	c.advance(15*time.Minute + time.Second)
	pk.cred.Counter = 3 + limitStepUpFailures
	if ok := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); ok.Code != http.StatusOK {
		t.Errorf("login after pause = %d %s", ok.Code, ok.Body.String())
	}
}

func TestAccountPasskeysListAddRenameRemoveAndDuplicate(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	empty := c.do(t, http.MethodGet, "/api/account/passkeys", "", cookie)
	if empty.Code != http.StatusOK || strings.TrimSpace(empty.Body.String()) != `{"passkeys":[]}` {
		t.Fatalf("empty account passkeys = %d %q", empty.Code, empty.Body.String())
	}
	c.advance(16 * time.Minute)
	stale := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	if stale.Code != http.StatusForbidden || !strings.Contains(stale.Body.String(), stepUpCode) {
		t.Fatalf("stale account passkey begin = %d %s", stale.Code, stale.Body.String())
	}
	if verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), cookie); verify.Code != http.StatusOK {
		t.Fatalf("password verify = %d %s", verify.Code, verify.Body.String())
	}
	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{BackupEligible: true, BackupState: true})
	begin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	doc := parseBegin(t, begin)
	if doc.Ceremony == "" {
		t.Fatal("account begin has no ceremony id")
	}
	credential := pk.attestation(t, begin)
	finish := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": doc.Ceremony, "passkey_name": "Laptop",
	}, credential), cookie)
	if finish.Code != http.StatusOK {
		t.Fatalf("account passkey add = %d (%s)", finish.Code, finish.Body.String())
	}
	if strings.Contains(finish.Body.String(), "credential_id") || strings.Contains(finish.Body.String(), "public_key") || strings.Contains(finish.Body.String(), "password_hash") {
		t.Errorf("account list leaked secrets: %s", finish.Body.String())
	}
	var list struct {
		Passkeys []people.PasskeyView `json:"passkeys"`
	}
	if err := json.Unmarshal(finish.Body.Bytes(), &list); err != nil || len(list.Passkeys) != 1 {
		t.Fatalf("account list = %+v err=%v", list, err)
	}
	view := list.Passkeys[0]
	if view.ID != people.PasskeyID(pk.cred.ID) || view.Name != "Laptop" || view.RPID != pkRPID || !view.Created.Equal(*c.now) {
		t.Errorf("passkey view = %+v", view)
	}
	// Beginning another add excludes the existing credential.
	secondBegin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	parseBegin(t, secondBegin)
	var options struct {
		PublicKey struct {
			ExcludeCredentials []struct {
				ID string `json:"id"`
			} `json:"excludeCredentials"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(secondBegin.Body.Bytes(), &options); err != nil || len(options.PublicKey.ExcludeCredentials) != 1 ||
		options.PublicKey.ExcludeCredentials[0].ID != base64.RawURLEncoding.EncodeToString(pk.cred.ID) {
		t.Errorf("exclude credentials = %+v err=%v", options.PublicKey.ExcludeCredentials, err)
	}
	// Rename while stale is refused; after verifying it renames.
	c.advance(16 * time.Minute)
	if staleRename := c.do(t, http.MethodPost, "/api/account/passkeys/"+view.ID+"/rename", jsonBody(t, map[string]any{"name": "Nope"}), cookie); staleRename.Code != http.StatusForbidden {
		t.Errorf("stale rename = %d %s", staleRename.Code, staleRename.Body.String())
	}
	if verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), cookie); verify.Code != http.StatusOK {
		t.Fatalf("verify for rename = %d %s", verify.Code, verify.Body.String())
	}
	renamed := c.do(t, http.MethodPost, "/api/account/passkeys/"+view.ID+"/rename", jsonBody(t, map[string]any{"name": "Work laptop"}), cookie)
	if renamed.Code != http.StatusOK || !strings.Contains(renamed.Body.String(), `"name":"Work laptop"`) {
		t.Fatalf("rename = %d %s", renamed.Code, renamed.Body.String())
	}
	if emptyName := c.do(t, http.MethodPost, "/api/account/passkeys/"+view.ID+"/rename", jsonBody(t, map[string]any{"name": " "}), cookie); emptyName.Code != http.StatusBadRequest {
		t.Errorf("empty rename = %d %s, want 400", emptyName.Code, emptyName.Body.String())
	}
	if missing := c.do(t, http.MethodPost, "/api/account/passkeys/not-there/rename", jsonBody(t, map[string]any{"name": "X"}), cookie); missing.Code != http.StatusNotFound {
		t.Errorf("missing rename = %d %s, want 404", missing.Code, missing.Body.String())
	}

	// Add a second passkey for the admin, then refuse that same credential id on another person.
	secondPK := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	addBegin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	addDoc := parseBegin(t, addBegin)
	secondCredential := secondPK.attestation(t, addBegin)
	secondFinish := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": addDoc.Ceremony, "passkey_name": "Phone",
	}, secondCredential), cookie)
	if secondFinish.Code != http.StatusOK {
		t.Fatalf("second passkey add = %d (%s)", secondFinish.Code, secondFinish.Body.String())
	}
	if !strings.Contains(secondFinish.Body.String(), `"name":"Phone"`) || !strings.Contains(secondFinish.Body.String(), `"name":"Work laptop"`) {
		t.Errorf("second passkey list = %s", secondFinish.Body.String())
	}
	c.addActiveMember(t, "ana@example.com", testPassword)
	anaLogin := c.login(t, "ana@example.com", testPassword)
	anaCookie := cookieOf(t, anaLogin)
	if anaCookie == nil {
		t.Fatal("ana login set no cookie")
	}
	anaBegin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, anaCookie)
	anaDoc := parseBegin(t, anaBegin)
	duplicateCredential := pk.attestation(t, anaBegin)
	duplicate := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": anaDoc.Ceremony, "passkey_name": "Stolen",
	}, duplicateCredential), anaCookie)
	if duplicate.Code != http.StatusConflict || !strings.Contains(duplicate.Body.String(), "already registered") {
		t.Errorf("duplicate credential across people = %d %s, want 409", duplicate.Code, duplicate.Body.String())
	}
	anaList := c.do(t, http.MethodGet, "/api/account/passkeys", "", anaCookie)
	if strings.TrimSpace(anaList.Body.String()) != `{"passkeys":[]}` {
		t.Errorf("duplicate added a passkey to ana: %s", anaList.Body.String())
	}

	// Removing an admin's passkey works while a password remains.
	ids := []string{view.ID, people.PasskeyID(secondPK.cred.ID)}
	removed := c.do(t, http.MethodDelete, "/api/account/passkeys/"+ids[0], "", cookie)
	if removed.Code != http.StatusOK || strings.Contains(removed.Body.String(), `"name":"Work laptop"`) {
		t.Errorf("remove first = %d %s", removed.Code, removed.Body.String())
	}
	removed = c.do(t, http.MethodDelete, "/api/account/passkeys/"+ids[1], "", cookie)
	if removed.Code != http.StatusOK || strings.TrimSpace(removed.Body.String()) != `{"passkeys":[]}` {
		t.Errorf("remove last with password = %d %s", removed.Code, removed.Body.String())
	}
	if login := c.login(t, "marcelo@example.com", testPassword); login.Code != http.StatusOK {
		t.Errorf("password login after removing all passkeys = %d %s", login.Code, login.Body.String())
	}
}

func TestRemoveLastPasskeyRefusedWithoutPassword(t *testing.T) {
	c := newConsole(t)
	cookie, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	admin, _, _ := c.gate.People.Find("marcelo@example.com")
	id := admin.Passkeys[0].ID()
	refused := c.do(t, http.MethodDelete, "/api/account/passkeys/"+id, "", cookie)
	if refused.Code != http.StatusConflict || !strings.Contains(refused.Body.String(), "password or a passkey") {
		t.Fatalf("remove last passkey without password = %d %s, want 409", refused.Code, refused.Body.String())
	}
	still, _, _ := c.gate.People.Find("marcelo@example.com")
	if len(still.Passkeys) != 1 {
		t.Error("refused removal dropped the only passkey")
	}
	// Add a second passkey, then the first removal is allowed and the second is refused.
	begin := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/begin", pkOrigin, map[string]any{}, cookie)
	doc := parseBegin(t, begin)
	second := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	credential := second.attestation(t, begin)
	if add := c.pkRequest(t, http.MethodPost, "/api/account/passkeys/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": doc.Ceremony, "passkey_name": "Phone",
	}, credential), cookie); add.Code != http.StatusOK {
		t.Fatalf("add second passkey = %d %s", add.Code, add.Body.String())
	}
	if first := c.do(t, http.MethodDelete, "/api/account/passkeys/"+id, "", cookie); first.Code != http.StatusOK {
		t.Errorf("remove first of two = %d %s", first.Code, first.Body.String())
	}
	secondID := people.PasskeyID(second.cred.ID)
	if last := c.do(t, http.MethodDelete, "/api/account/passkeys/"+secondID, "", cookie); last.Code != http.StatusConflict {
		t.Errorf("remove last passkey = %d %s, want 409", last.Code, last.Body.String())
	}
	_ = pk
}

func TestWrongPasswordLimitLeavesPasskeyLoginAvailable(t *testing.T) {
	c := newConsole(t)
	_, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	// The admin has no password, so five password login attempts fail and pause the password path.
	for attempt := range limitWrongPassword {
		if wrong := c.login(t, "marcelo@example.com", "wrong password value"); wrong.Code != http.StatusUnauthorized {
			t.Fatalf("wrong password %d = %d, want 401", attempt+1, wrong.Code)
		}
	}
	if blocked := c.login(t, "marcelo@example.com", testPassword); blocked.Code != http.StatusTooManyRequests {
		t.Fatalf("password login after failures = %d, want 429", blocked.Code)
	}
	pk.cred.Counter = 1
	if ok := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); ok.Code != http.StatusOK {
		t.Fatalf("passkey login while password is paused = %d %s, want 200", ok.Code, ok.Body.String())
	}
}

func TestPasskeyRateLimitsBodyLimitAndNoSecretLogging(t *testing.T) {
	c := newConsole(t)
	_, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	// Five wrong passkey assertions pause the account and answer 429 with Retry-After.
	flaky := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{UserNotVerified: true})
	flaky.cred = pk.cred
	flaky.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	for attempt := range limitWrongPassword {
		begin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
		doc := parseBegin(t, begin)
		flaky.cred.Counter = uint32(attempt + 1)
		credential := flaky.assertion(t, begin)
		failed := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
			"ceremony": doc.Ceremony,
		}, credential))
		if failed.Code != http.StatusUnauthorized {
			t.Fatalf("wrong passkey %d = %d (%s), want 401", attempt+1, failed.Code, failed.Body.String())
		}
	}
	blocked := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{})
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Errorf("passkey login after wrong attempts = %d Retry-After=%q, want 429", blocked.Code, blocked.Header().Get("Retry-After"))
	}
	c.advance(15*time.Minute + time.Second)
	if ok := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{}); ok.Code != http.StatusOK {
		t.Errorf("passkey login after pause = %d %s", ok.Code, ok.Body.String())
	}

	// Begin requests are rate-limited too.
	burst := newConsole(t)
	for index := range limitLoginRequests {
		recorder := burst.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
		if recorder.Code != http.StatusOK {
			t.Fatalf("begin %d = %d %s", index+1, recorder.Code, recorder.Body.String())
		}
	}
	limited := burst.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	if limited.Code != http.StatusTooManyRequests || limited.Header().Get("Retry-After") == "" {
		t.Errorf("begin past request limit = %d Retry-After=%q, want 429", limited.Code, limited.Header().Get("Retry-After"))
	}
	// Wrong link codes are limited as well.
	linkBurst := newConsole(t)
	for attempt := range limitWrongCode {
		recorder := linkBurst.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": "WRONG-TOKEN-2345"})
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("wrong link %d = %d %s", attempt+1, recorder.Code, recorder.Body.String())
		}
	}
	linkLimited := linkBurst.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": "WRONG-TOKEN-2345"})
	if linkLimited.Code != http.StatusTooManyRequests || linkLimited.Header().Get("Retry-After") == "" {
		t.Errorf("link begin after wrong codes = %d Retry-After=%q, want 429", linkLimited.Code, linkLimited.Header().Get("Retry-After"))
	}
	claimBurst := newConsole(t)
	for attempt := range limitWrongCode {
		recorder := claimBurst.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
			"code": "WRONG-CODE-2345", "email": "marcelo@example.com", "name": "Marcelo",
		})
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("wrong claim code %d = %d %s", attempt+1, recorder.Code, recorder.Body.String())
		}
	}
	claimLimited := claimBurst.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": "WRONG-CODE-2345", "email": "marcelo@example.com", "name": "Marcelo",
	})
	if claimLimited.Code != http.StatusTooManyRequests || claimLimited.Header().Get("Retry-After") == "" {
		t.Errorf("claim begin after wrong codes = %d Retry-After=%q, want 429", claimLimited.Code, claimLimited.Header().Get("Retry-After"))
	}

	// The finish body limit is larger than 4 KiB and still bounded at 64 KiB.
	pk.cred.Counter = 1
	begin := c.pkRequest(t, http.MethodPost, "/api/session/passkey/begin", pkOrigin, map[string]any{})
	doc := parseBegin(t, begin)
	credential := pk.assertion(t, begin)
	big := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"ceremony": doc.Ceremony, "padding": strings.Repeat("x", 5000),
	}, credential))
	if big.Code != http.StatusOK || cookieOf(t, big) == nil {
		t.Errorf("5 KiB passkey finish = %d %s, want 200", big.Code, big.Body.String())
	}
	// Password endpoints keep the 4 KiB limit.
	padding := strings.Repeat("x", 5000)
	passwordBig := c.do(t, http.MethodPost, "/api/session", `{"email":"marcelo@example.com","password":"x","padding":"`+padding+`"}`)
	if passwordBig.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("5 KiB password login = %d %s, want 413", passwordBig.Code, passwordBig.Body.String())
	}
	oversized := c.pkRequest(t, http.MethodPost, "/api/session/passkey/finish", pkOrigin, `{"ceremony":"`+doc.Ceremony+`","credential":{},"padding":"`+strings.Repeat("x", passkeyBodyLimit+1)+`"}`)
	if oversized.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("70 KiB passkey finish = %d %s, want 413", oversized.Code, oversized.Body.String())
	}

	// No secret, token, password, credential response or cookie is written to the log.
	var logs bytes.Buffer
	oldWriter := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(oldWriter)
	loggingConsole := newConsole(t)
	loggingPk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	begin = loggingConsole.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/begin", pkOrigin, map[string]any{
		"code": loggingConsole.code, "email": "marcelo@example.com", "name": "Marcelo",
	})
	parseBegin(t, begin)
	credential = loggingPk.attestation(t, begin)
	finish := loggingConsole.pkRequest(t, http.MethodPost, "/api/setup/claim/passkey/finish", pkOrigin, finishBody(t, map[string]any{
		"code": loggingConsole.code, "email": "marcelo@example.com", "name": "Marcelo", "password": testPassword,
	}, credential))
	if finish.Code != http.StatusOK {
		t.Fatalf("logging claim = %d %s", finish.Code, finish.Body.String())
	}
	secretCookie := cookieOf(t, finish)
	loggingPk.auth.Options.UserHandle = identity.UserHandle("marcelo@example.com")
	loggingPk.cred.Counter = 1
	if login := loginPasskeyFinish(t, loggingConsole, loggingPk, pkOrigin, map[string]any{}); login.Code != http.StatusOK {
		t.Fatalf("logging login = %d %s", login.Code, login.Body.String())
	}
	text := logs.String()
	for _, secret := range []string{loggingConsole.code, identity.HashLinkToken(loggingConsole.code), testPassword, credential, secretCookie.Value} {
		if secret != "" && strings.Contains(text, secret) {
			t.Errorf("logs contain secret %q: %s", secret, text)
		}
	}
}

func TestConcurrentPasskeyFinishHasOneWinner(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	workspaces := withWorkspaces(t, c)
	added := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{
		"email": "ana@example.com", "name": "Ana",
	}), adminCookie)
	token := tokenOf(t, linkOf(t, added), "/invite")
	pk := newPKA(t, pkOrigin, pkRPID, virtualwebauthn.AuthenticatorOptions{})
	begin := c.pkRequest(t, http.MethodPost, "/api/links/redeem/passkey/begin", pkOrigin, map[string]any{"token": token})
	parseBegin(t, begin)
	credential := pk.attestation(t, begin)
	body := finishBody(t, map[string]any{
		"token": token, "password": testPassword, "passkey_name": "Laptop",
	}, credential)

	const workers = 8
	results := make(chan int, workers)
	start := make(chan struct{})
	var wait sync.WaitGroup
	for range workers {
		wait.Add(1)
		go func() {
			defer wait.Done()
			<-start
			request := httptest.NewRequest(http.MethodPost, pkOrigin+"/api/links/redeem/passkey/finish", strings.NewReader(body))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Origin", pkOrigin)
			recorder := httptest.NewRecorder()
			c.handler.ServeHTTP(recorder, request)
			results <- recorder.Code
		}()
	}
	close(start)
	wait.Wait()
	close(results)
	wins := 0
	for status := range results {
		if status == http.StatusOK {
			wins++
		}
	}
	if wins != 1 {
		t.Fatalf("%d passkey finishes won, want exactly 1", wins)
	}
	ana, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || ana.State != people.Active || ana.Link != nil || len(ana.Passkeys) != 1 {
		t.Errorf("after race: %+v found=%v err=%v", ana, found, err)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Errorf("after race sessions = %+v, want exactly 1", records)
	}
	personal := 0
	for _, workspace := range workspaces.List() {
		if workspace.Personal() && workspace.Owner() == "ana@example.com" {
			personal++
		}
	}
	if personal != 1 {
		t.Errorf("after race personal workspaces = %d, want 1", personal)
	}
}

func TestPasskeyChallengeStoreExpiryAndCap(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	store := newPasskeyChallenges(func() time.Time { return now }, 2)
	session := identity.PasskeySession{Challenge: "challenge-one", RelyingPartyID: pkRPID}
	store.put("a", session)
	store.put("b", identity.PasskeySession{Challenge: "challenge-two"})
	taken, ok := store.take("a")
	if !ok || taken.Challenge != "challenge-one" || taken.RelyingPartyID != pkRPID {
		t.Fatalf("take a = %+v ok=%v, want whole session verbatim", taken, ok)
	}
	if _, ok := store.take("a"); ok {
		t.Error("second take of a succeeded")
	}
	store.put("a", session)
	store.put("c", identity.PasskeySession{Challenge: "challenge-three"})
	if _, ok := store.take("b"); ok {
		t.Error("cap did not evict the oldest entry b")
	}
	if _, ok := store.take("c"); !ok {
		t.Error("cap evicted the newest entry c")
	}
	now = now.Add(identity.PasskeyCeremonyLifetime)
	store.put("fresh", identity.PasskeySession{Challenge: "fresh"})
	if _, ok := store.take("fresh"); !ok {
		t.Error("fresh entry missing")
	}
	store.put("old", identity.PasskeySession{Challenge: "old"})
	now = now.Add(identity.PasskeyCeremonyLifetime + time.Second)
	store.put("new", identity.PasskeySession{Challenge: "new"})
	if _, ok := store.take("old"); ok {
		t.Error("expired entry was not purged on insert")
	}
	if _, ok := store.take("new"); !ok {
		t.Error("new entry was not kept")
	}
}
