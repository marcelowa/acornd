package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/remote"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
	"golang.org/x/crypto/argon2"
)

const testPassword = "correct horse battery staple"

// console is a server with the real door wiring over a temporary install folder and a fake clock.
type console struct {
	gate    Gate
	server  *Server
	dir     string
	token   string
	code    string
	handler http.Handler
	now     *time.Time
}

func newConsole(t *testing.T) *console {
	t.Helper()
	dir := t.TempDir()
	token, _, err := identity.EnsureToken(dir)
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	code, _, err := identity.EnsureSetupCode(dir)
	if err != nil {
		t.Fatalf("setup code: %v", err)
	}
	book, err := people.Open(layout.People(dir))
	if err != nil {
		t.Fatalf("book: %v", err)
	}
	store, err := sessions.Open(layout.Sessions(dir))
	if err != nil {
		t.Fatalf("sessions: %v", err)
	}
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	clock := &now
	store.Now = func() time.Time { return *clock }
	book.Now = func() time.Time { return *clock }
	gate := Gate{
		Door:     identity.Token{Dir: dir},
		People:   book,
		Sessions: store,
		Dir:      dir,
	}
	server := New(nil, fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html>")}}, nil, gate)
	return &console{
		gate:    gate,
		server:  server,
		dir:     dir,
		token:   token,
		code:    code,
		handler: server.Handler(),
		now:     clock,
	}
}

func (c *console) advance(d time.Duration) {
	*c.now = c.now.Add(d)
}

// do sends one request, with whatever cookies the browser would have.
func (c *console) do(t *testing.T, method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, "http://127.0.0.1:7777"+path, strings.NewReader(body))
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	c.handler.ServeHTTP(recorder, request)
	return recorder
}

func (c *console) request(t *testing.T, method, path, body string, headers map[string]string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, "http://127.0.0.1:7777"+path, strings.NewReader(body))
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	c.handler.ServeHTTP(recorder, request)
	return recorder
}

func cookieOf(t *testing.T, recorder *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == SessionCookie {
			return cookie
		}
	}
	return nil
}

type sessionDoc struct {
	Setup    bool   `json:"setup"`
	Owner    string `json:"owner"`
	Email    string `json:"email"`
	SignedIn bool   `json:"signedIn"`
	Verified bool   `json:"verified"`
}

func sessionOf(t *testing.T, recorder *httptest.ResponseRecorder) sessionDoc {
	t.Helper()
	var doc sessionDoc
	if err := json.Unmarshal(recorder.Body.Bytes(), &doc); err != nil {
		t.Fatalf("the answer is not a session document: %v (%s)", err, recorder.Body.String())
	}
	return doc
}

func jsonBody(t *testing.T, value map[string]any) string {
	t.Helper()
	payload, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return string(payload)
}

// claim owns a fresh console as admin with a password and returns the session cookie.
func (c *console) claim(t *testing.T, password string) *http.Cookie {
	t.Helper()
	recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo", "password": password,
	}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("claim = %d (%s)", recorder.Code, recorder.Body.String())
	}
	cookie := cookieOf(t, recorder)
	if cookie == nil {
		t.Fatal("claim did not set a session cookie")
	}
	return cookie
}

func (c *console) login(t *testing.T, email, password string) *httptest.ResponseRecorder {
	t.Helper()
	return c.do(t, http.MethodPost, "/api/session", jsonBody(t, map[string]any{
		"email": email, "password": password,
	}))
}

func (c *console) addActiveMember(t *testing.T, email, password string) {
	t.Helper()
	hash, err := identity.HashPassword(password)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	token, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	if _, err := c.gate.People.AddInvited(email, "Member", token); err != nil {
		t.Fatalf("add invited: %v", err)
	}
	if _, err := c.gate.People.RedeemInvite(email, token, people.Credential{PasswordHash: hash}); err != nil {
		t.Fatalf("redeem: %v", err)
	}
}

func TestAFreshInstallSaysSetupAndHidesAnyOwner(t *testing.T) {
	c := newConsole(t)
	recorder := c.do(t, http.MethodGet, "/api/session", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	doc := sessionOf(t, recorder)
	if !doc.Setup || doc.SignedIn || doc.Email != "" || doc.Owner != "" || doc.Verified {
		t.Fatalf("fresh session = %+v, want setup with nobody", doc)
	}
	if strings.Contains(recorder.Body.String(), "owner@") || strings.Contains(recorder.Body.String(), `"owner"`) {
		t.Errorf("a signed-out session answer carries owner data: %s", recorder.Body.String())
	}
}

func TestAClaimedInstallSignedOutDoesNotRevealTheAdminEmail(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	cookie := &http.Cookie{Name: SessionCookie, Value: "not-a-real-token"}
	recorder := c.do(t, http.MethodGet, "/api/session", "", cookie)
	doc := sessionOf(t, recorder)
	if doc.Setup || doc.SignedIn || doc.Email != "" || doc.Owner != "" {
		t.Fatalf("signed out = %+v, want nobody", doc)
	}
	if strings.Contains(recorder.Body.String(), "marcelo@example.com") {
		t.Errorf("the signed-out answer leaked the admin: %s", recorder.Body.String())
	}
}

func TestClaimWithPasswordCreatesAdminSessionAndDisablesCode(t *testing.T) {
	c := newConsole(t)
	recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": strings.ToLower(c.code), "email": "Marcelo@Example.com", "name": "Marcelo", "password": testPassword,
	}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("claim = %d (%s)", recorder.Code, recorder.Body.String())
	}
	var answer people.PersonView
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("claim answer: %v", err)
	}
	if answer.Email != "marcelo@example.com" || !answer.HasPassword || answer.Role != people.RoleAdmin {
		t.Errorf("claim answer = %+v", answer)
	}
	if strings.Contains(recorder.Body.String(), "argon2") || strings.Contains(recorder.Body.String(), "password_hash") {
		t.Errorf("claim answer exposed the hash: %s", recorder.Body.String())
	}
	admin, found, err := c.gate.People.Admin()
	if err != nil || !found {
		t.Fatalf("admin = %v, %v", found, err)
	}
	if admin.PasswordHash == "" || admin.State != people.Active {
		t.Errorf("admin = %+v, want active with a password hash", admin)
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || !check.Matched {
		t.Errorf("stored password did not verify: %+v, %v", check, err)
	}
	if _, err := identity.ReadSetupCode(c.dir); !errors.Is(err, identity.ErrNoSetupCode) {
		t.Errorf("setup code survived a claim: %v", err)
	}
	cookie := cookieOf(t, recorder)
	if cookie == nil || cookie.Value == "" {
		t.Fatal("claim did not set a session cookie")
	}
	if cookie.MaxAge != int(sessions.Lifetime/time.Second) {
		t.Errorf("cookie MaxAge = %d, want %d", cookie.MaxAge, int(sessions.Lifetime/time.Second))
	}
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" || cookie.Domain != "" || cookie.Secure {
		t.Errorf("claim cookie attributes = %+v", cookie)
	}
	state := c.do(t, http.MethodGet, "/api/session", "", cookie)
	doc := sessionOf(t, state)
	if doc.Setup || !doc.SignedIn || doc.Email != "marcelo@example.com" || !doc.Verified {
		t.Errorf("after claim session = %+v", doc)
	}
	// Claiming twice is refused and changes nothing.
	second := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": c.code, "email": "other@example.com", "name": "Other", "password": testPassword,
	}), cookie)
	if second.Code != http.StatusConflict {
		t.Fatalf("second claim = %d, want 409 (%s)", second.Code, second.Body.String())
	}
	// The admin can sign in with the password they set.
	in := c.login(t, "marcelo@example.com", testPassword)
	if in.Code != http.StatusOK || cookieOf(t, in) == nil {
		t.Fatalf("password login after claim = %d %s", in.Code, in.Body.String())
	}
}

func TestOldEightCharacterSetupCodeStillClaims(t *testing.T) {
	c := newConsole(t)
	if err := os.WriteFile(filepath.Join(c.dir, identity.SetupCodeFile), []byte("ABCD-EFGH\n"), 0o600); err != nil {
		t.Fatalf("write old code: %v", err)
	}
	recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": "abcd efgh", "email": "owner@example.com", "name": "Owner", "password": testPassword,
	}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("old code claim = %d (%s)", recorder.Code, recorder.Body.String())
	}
}

func TestClaimValidatesPasswordAndWrongCodeClaimsNothing(t *testing.T) {
	c := newConsole(t)
	bad := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "name": "Marcelo", "password": "short",
	}))
	if bad.Code != http.StatusBadRequest || !strings.Contains(bad.Body.String(), "at least") {
		t.Fatalf("short password claim = %d %s", bad.Code, bad.Body.String())
	}
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("a bad password left an admin: %v, %v", found, err)
	}
	if cookieOf(t, bad) != nil {
		t.Error("a bad password set a cookie")
	}
	wrong := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": "AAAA-AAAA", "email": "marcelo@example.com", "name": "Marcelo", "password": testPassword,
	}))
	if wrong.Code != http.StatusUnauthorized || cookieOf(t, wrong) != nil {
		t.Fatalf("wrong code claim = %d %s", wrong.Code, wrong.Body.String())
	}
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("a wrong code claimed the install: %v, %v", found, err)
	}
	// The valid code still works after the refused attempts.
	c.claim(t, testPassword)
}

func TestPasswordLoginSetsCookieAndRecordsLastSeen(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	recorder := c.request(t, http.MethodPost, "/api/session",
		jsonBody(t, map[string]any{"email": "Ana@Example.com", "password": testPassword, "client": "desktop", "label": "Laptop"}),
		map[string]string{"User-Agent": "Browser UA"})
	if recorder.Code != http.StatusOK {
		t.Fatalf("login = %d (%s)", recorder.Code, recorder.Body.String())
	}
	doc := sessionOf(t, recorder)
	if !doc.SignedIn || doc.Email != "ana@example.com" || !doc.Verified || doc.Owner != "" {
		t.Errorf("login answer = %+v", doc)
	}
	cookie := cookieOf(t, recorder)
	if cookie == nil || cookie.Value == "" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Secure {
		t.Fatalf("login cookie = %+v", cookie)
	}
	ana, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || ana.LastSeen != "2026-12-23T12:00:00Z" {
		t.Errorf("last_seen after login = %q, found=%v err=%v", ana.LastSeen, found, err)
	}
	records, err := c.gate.Sessions.List("ana@example.com")
	if err != nil || len(records) != 1 {
		t.Fatalf("sessions = %+v, %v", records, err)
	}
	if records[0].Client != sessions.ClientDesktop || records[0].Label != "Laptop" {
		t.Errorf("device metadata = %+v", records[0])
	}
	// A body label wins; User-Agent is the fallback and is display-only.
	second := c.request(t, http.MethodPost, "/api/session",
		jsonBody(t, map[string]any{"email": "ana@example.com", "password": testPassword}),
		map[string]string{"User-Agent": "Phone Browser"})
	if second.Code != http.StatusOK {
		t.Fatalf("second login = %d %s", second.Code, second.Body.String())
	}
	records, _ = c.gate.Sessions.List("ana@example.com")
	foundLabel := false
	for _, record := range records {
		if record.Label == "Phone Browser" && record.Client == sessions.ClientWeb {
			foundLabel = true
		}
	}
	if !foundLabel {
		t.Errorf("User-Agent label not stored: %+v", records)
	}
}

// An idle tab only reads; what a person does changes something. Only the second moves last_seen,
// at most once in five minutes, and never for the install token.
func TestLastSeenMovesForWhatAPersonDoesAndNotForReads(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	login := c.request(t, http.MethodPost, "/api/session",
		jsonBody(t, map[string]any{"email": "ana@example.com", "password": testPassword}), nil)
	cookie := cookieOf(t, login)
	if cookie == nil {
		t.Fatalf("login = %d (%s)", login.Code, login.Body.String())
	}
	expect := func(step, email, want string) {
		t.Helper()
		person, found, err := c.gate.People.Find(email)
		if err != nil || !found || person.LastSeen != want {
			t.Errorf("%s: %s last_seen = %q, want %q (found=%v err=%v)", step, email, person.LastSeen, want, found, err)
		}
	}
	const signedIn = "2026-12-23T12:00:00Z"

	c.advance(48 * time.Hour)
	c.do(t, http.MethodGet, "/api/session", "", cookie)
	c.do(t, http.MethodGet, "/api/session/devices", "", cookie)
	expect("reads", "ana@example.com", signedIn)

	// Any changing request behind the door is an action; this one is refused later by the handler
	// because no such device exists, and the person still did it.
	c.do(t, http.MethodDelete, "/api/session/devices/none", "", cookie)
	expect("action", "ana@example.com", "2026-12-25T12:00:00Z")

	c.advance(4 * time.Minute)
	c.do(t, http.MethodDelete, "/api/session/devices/none", "", cookie)
	expect("action inside the interval", "ana@example.com", "2026-12-25T12:00:00Z")

	c.advance(time.Minute)
	c.do(t, http.MethodDelete, "/api/session/devices/none", "", cookie)
	expect("action after the interval", "ana@example.com", "2026-12-25T12:05:00Z")

	recorder := c.request(t, http.MethodDelete, "/api/session/devices/none", "",
		map[string]string{"Authorization": "Bearer " + c.token})
	if recorder.Code == http.StatusUnauthorized {
		t.Fatalf("token request = %d (%s)", recorder.Code, recorder.Body.String())
	}
	expect("install token", "marcelo@example.com", "2026-12-23T12:00:00Z")
}

func TestUnknownEmailAndWrongPasswordAnswerTheSame(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	unknown := c.login(t, "nobody@example.com", "whatever password")
	wrong := c.login(t, "ana@example.com", "wrong password value")
	if unknown.Code != http.StatusUnauthorized || wrong.Code != http.StatusUnauthorized {
		t.Fatalf("unknown=%d wrong=%d, want both 401", unknown.Code, wrong.Code)
	}
	if unknown.Body.String() != wrong.Body.String() {
		t.Errorf("unknown %q and wrong %q answers differ", unknown.Body.String(), wrong.Body.String())
	}
	if cookieOf(t, unknown) != nil || cookieOf(t, wrong) != nil {
		t.Error("a refused login set a cookie")
	}
	// Invalid email is the same refusal, not a validation oracle.
	invalid := c.login(t, "not-an-address", "whatever password")
	if invalid.Code != http.StatusUnauthorized || invalid.Body.String() != wrong.Body.String() {
		t.Errorf("invalid email answer = %d %q", invalid.Code, invalid.Body.String())
	}
}

func TestInvitedNoPasswordAndRevokedCannotSignIn(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "active@example.com", testPassword)
	invitedHash, err := identity.HashPassword(testPassword)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	token, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	if _, err := c.gate.People.AddInvited("invited@example.com", "Invited", token); err != nil {
		t.Fatalf("add invited: %v", err)
	}
	if _, err := c.gate.People.SetPassword("invited@example.com", invitedHash); err != nil {
		t.Fatalf("invited password: %v", err)
	}
	token2, _ := identity.NewLinkToken()
	if _, err := c.gate.People.AddInvited("empty@example.com", "Empty", token2); err != nil {
		t.Fatalf("add empty: %v", err)
	}
	if err := c.gate.People.Revoke("active@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	for _, email := range []string{"invited@example.com", "empty@example.com", "active@example.com"} {
		recorder := c.login(t, email, testPassword)
		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("%s login = %d (%s), want 401", email, recorder.Code, recorder.Body.String())
		}
		if cookieOf(t, recorder) != nil {
			t.Errorf("%s login set a cookie", email)
		}
	}
}

func TestSuccessfulPasswordLoginRehashesWeakHash(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	weak := weakPasswordHash(t, testPassword)
	if _, err := c.gate.People.SetPassword("marcelo@example.com", weak); err != nil {
		t.Fatalf("set weak: %v", err)
	}
	if recorder := c.login(t, "marcelo@example.com", testPassword); recorder.Code != http.StatusOK {
		t.Fatalf("login = %d %s", recorder.Code, recorder.Body.String())
	}
	admin, _, _ := c.gate.People.Admin()
	if admin.PasswordHash == weak {
		t.Error("login did not rehash the weak password")
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || !check.Matched || check.NeedsRehash {
		t.Errorf("rehashed password check = %+v, %v", check, err)
	}
}

func weakPasswordHash(t *testing.T, password string) string {
	t.Helper()
	salt := []byte("0123456789abcdef")
	digest := argon2.IDKey([]byte(password), salt, 2, 32*1024, 1, 32)
	encoding := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=32768,t=2,p=1$%s$%s",
		encoding.EncodeToString(salt), encoding.EncodeToString(digest))
}

func TestTokenLoginCreatesAdminSessionAndRotationKeepsIt(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	recorder := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("token login = %d (%s)", recorder.Code, recorder.Body.String())
	}
	doc := sessionOf(t, recorder)
	if !doc.SignedIn || doc.Email != "marcelo@example.com" || !doc.Verified || doc.Setup {
		t.Errorf("token login answer = %+v", doc)
	}
	cookie := cookieOf(t, recorder)
	if cookie == nil {
		t.Fatal("token login set no cookie")
	}
	if stored, _, err := c.gate.People.Admin(); err != nil || stored.LastSeen != c.now.UTC().Format(time.RFC3339) {
		t.Errorf("admin last_seen = %q, %v", stored.LastSeen, err)
	}
	if _, err := identity.RotateToken(c.dir); err != nil {
		t.Fatalf("rotate token: %v", err)
	}
	// Rotating the install token does not end the session already created.
	if state := c.do(t, http.MethodGet, "/api/people", "", cookie); state.Code == http.StatusUnauthorized {
		t.Fatalf("a rotated token ended a session: %d %s", state.Code, state.Body.String())
	}
	// The old token no longer signs in; the new one does.
	if old := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token})); old.Code != http.StatusUnauthorized {
		t.Errorf("old install token still signs in: %d", old.Code)
	}
	rotated, _ := identity.ReadToken(c.dir)
	if fresh := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": rotated})); fresh.Code != http.StatusOK {
		t.Errorf("new install token refused: %d %s", fresh.Code, fresh.Body.String())
	}
}

func TestInstallTokenSignsInBeforeAnAdminExists(t *testing.T) {
	c := newConsole(t)
	recorder := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("fresh token login = %d %s", recorder.Code, recorder.Body.String())
	}
	cookie := cookieOf(t, recorder)
	if cookie == nil {
		t.Fatal("fresh token login set no cookie")
	}
	doc := sessionOf(t, recorder)
	if !doc.SignedIn || !doc.Verified || doc.Email != "" || !doc.Setup {
		t.Errorf("fresh token login = %+v", doc)
	}
	if reach := c.do(t, http.MethodGet, "/api/people", "", cookie); reach.Code != http.StatusOK {
		t.Errorf("fresh token session admin route = %d %s", reach.Code, reach.Body.String())
	}
	if out := c.do(t, http.MethodDelete, "/api/session", "", cookie); out.Code != http.StatusOK {
		t.Errorf("fresh token sign out = %d", out.Code)
	}
}

func TestSessionCookieIsSecureOnlyOverTLSAndClearedOnSignOut(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	for _, test := range []struct {
		name  string
		url   string
		proto string
		want  bool
	}{
		{"plain http", "http://127.0.0.1:7777", "", false},
		{"tls here", "https://127.0.0.1:7777", "", true},
		{"behind a proxy", "http://127.0.0.1:7777", "https", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, test.url+"/api/session", strings.NewReader(
				jsonBody(t, map[string]any{"email": "marcelo@example.com", "password": testPassword})))
			if test.proto != "" {
				request.Header.Set("X-Forwarded-Proto", test.proto)
			}
			recorder := httptest.NewRecorder()
			c.handler.ServeHTTP(recorder, request)
			if recorder.Code != http.StatusOK {
				t.Fatalf("login = %d %s", recorder.Code, recorder.Body.String())
			}
			cookie := cookieOf(t, recorder)
			if cookie == nil || cookie.Secure != test.want {
				t.Errorf("cookie = %+v, want Secure %v", cookie, test.want)
			}
		})
	}

	in := c.login(t, "marcelo@example.com", testPassword)
	cookie := cookieOf(t, in)
	out := c.do(t, http.MethodDelete, "/api/session", "", cookie)
	if out.Code != http.StatusOK {
		t.Fatalf("sign out = %d", out.Code)
	}
	cleared := cookieOf(t, out)
	if cleared == nil || cleared.MaxAge >= 0 || cleared.Value != "" || !cleared.HttpOnly || cleared.SameSite != http.SameSiteLaxMode {
		t.Fatalf("clearing cookie = %+v", cleared)
	}
	doc := sessionOf(t, out)
	if doc.SignedIn || doc.Email != "" || doc.Owner != "" || doc.Verified {
		t.Errorf("after sign out = %+v", doc)
	}
	// The old cookie is dead on the next request.
	if reach := c.do(t, http.MethodGet, "/api/people", "", cookie); reach.Code != http.StatusUnauthorized {
		t.Errorf("old cookie after sign out = %d, want 401", reach.Code)
	}
}

func TestOldSignedCookieShapeIsRefused(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	oldStyle := &http.Cookie{Name: SessionCookie, Value: "eyJyb2xlIjoiYSIsImVtYWlsIjoieCJ9.MTgwMDAwMDAwMA.c2lnbmF0dXJl"}
	recorder := c.do(t, http.MethodGet, "/api/state", "", oldStyle)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("old signed cookie = %d, want 401", recorder.Code)
	}
	state := c.do(t, http.MethodGet, "/api/session", "", oldStyle)
	if doc := sessionOf(t, state); doc.SignedIn || doc.Email != "" {
		t.Errorf("old signed cookie named somebody: %+v", doc)
	}
}

func TestSessionCookieRenewsBelowNinetyDays(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	in := c.login(t, "marcelo@example.com", testPassword)
	cookie := cookieOf(t, in)
	// Put the stored record inside the renewal window without touching it, so NeedsRenewal says yes.
	path := layout.Sessions(c.dir)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read sessions: %v", err)
	}
	var doc struct {
		Sessions []sessions.Record `json:"sessions"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode sessions: %v", err)
	}
	now := *c.now
	for index := range doc.Sessions {
		if doc.Sessions[index].TokenHash == sessions.HashToken(cookie.Value) {
			doc.Sessions[index].LastSeen = now
			doc.Sessions[index].ExpiresAt = now.Add(80 * 24 * time.Hour)
		}
	}
	payload, _ := json.Marshal(doc)
	if err := layout.WriteFile(path, append(payload, '\n')); err != nil {
		t.Fatalf("write sessions: %v", err)
	}
	recorder := c.do(t, http.MethodGet, "/api/session", "", cookie)
	if recorder.Code != http.StatusOK {
		t.Fatalf("session = %d %s", recorder.Code, recorder.Body.String())
	}
	renewed := cookieOf(t, recorder)
	if renewed == nil || renewed.Value != cookie.Value || renewed.MaxAge != int(sessions.Lifetime/time.Second) {
		t.Errorf("renewed cookie = %+v, want same token with full Max-Age", renewed)
	}
}

func TestIdleSessionReturningAfterNinetyDaysRenewsCookie(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	in := c.login(t, "marcelo@example.com", testPassword)
	cookie := cookieOf(t, in)
	c.advance(100 * 24 * time.Hour)
	recorder := c.do(t, http.MethodGet, "/api/people", "", cookie)
	if recorder.Code != http.StatusOK {
		t.Fatalf("after 100 days = %d %s", recorder.Code, recorder.Body.String())
	}
	renewed := cookieOf(t, recorder)
	if renewed == nil || renewed.Value != cookie.Value || renewed.MaxAge != int(sessions.Lifetime/time.Second) {
		t.Errorf("idle returning session did not renew cookie: %+v", renewed)
	}
}

func TestDevicesListRevokeAndSignOutAll(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	first := c.login(t, "marcelo@example.com", testPassword)
	firstCookie := cookieOf(t, first)
	c.advance(time.Minute)
	second := c.request(t, http.MethodPost, "/api/session",
		jsonBody(t, map[string]any{"email": "marcelo@example.com", "password": testPassword, "client": "desktop"}),
		map[string]string{"User-Agent": "Laptop"})
	secondCookie := cookieOf(t, second)
	c.advance(time.Minute)
	other := c.login(t, "marcelo@example.com", testPassword)
	otherCookie := cookieOf(t, other)

	// Add another person's session and make sure it never appears or gets revoked.
	c.addActiveMember(t, "ana@example.com", testPassword)
	anaCookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))

	listed := c.do(t, http.MethodGet, "/api/session/devices", "", firstCookie)
	if listed.Code != http.StatusOK {
		t.Fatalf("devices = %d %s", listed.Code, listed.Body.String())
	}
	if strings.Contains(listed.Body.String(), "token_hash") || strings.Contains(listed.Body.String(), "ana@example.com") {
		t.Errorf("devices answer leaked: %s", listed.Body.String())
	}
	if strings.Contains(listed.Body.String(), `"sessions"`) {
		t.Errorf("devices answer kept the duplicate sessions key: %s", listed.Body.String())
	}
	var answer struct {
		Devices []deviceView `json:"devices"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &answer); err != nil {
		t.Fatalf("devices json: %v", err)
	}
	if len(answer.Devices) != 4 {
		t.Fatalf("admin devices = %d, want 4: %+v", len(answer.Devices), answer.Devices)
	}
	currentCount := 0
	for _, view := range answer.Devices {
		if view.Current {
			currentCount++
		}
	}
	if currentCount != 1 {
		t.Errorf("current flags = %d, want 1", currentCount)
	}

	// Revoking another person's id through the admin does nothing.
	var anaID string
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) == 1 {
		anaID = records[0].ID
	}
	if cross := c.do(t, http.MethodDelete, "/api/session/devices/"+anaID, "", firstCookie); cross.Code != http.StatusNotFound {
		t.Errorf("cross-user revoke = %d, want 404", cross.Code)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Error("cross-user revoke ended ana's session")
	}

	// Revoke the current session: cookie cleared and record gone.
	currentID := ""
	for _, view := range answer.Devices {
		if view.Current {
			currentID = view.ID
		}
	}
	revoked := c.do(t, http.MethodDelete, "/api/session/devices/"+currentID, "", firstCookie)
	if revoked.Code != http.StatusOK {
		t.Fatalf("revoke current = %d %s", revoked.Code, revoked.Body.String())
	}
	if cleared := cookieOf(t, revoked); cleared == nil || cleared.MaxAge >= 0 {
		t.Errorf("revoking current did not clear cookie: %+v", cleared)
	}
	if state := c.do(t, http.MethodGet, "/api/state", "", firstCookie); state.Code != http.StatusUnauthorized {
		t.Errorf("revoked current cookie = %d, want 401", state.Code)
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 3 {
		t.Errorf("admin sessions after revoke one = %d, want 3", len(records))
	}

	// Sign out all ends every session for this user only.
	all := c.do(t, http.MethodPost, "/api/session/sign-out-all", "{}", secondCookie)
	if all.Code != http.StatusOK {
		t.Fatalf("sign out all = %d %s", all.Code, all.Body.String())
	}
	if cleared := cookieOf(t, all); cleared == nil || cleared.MaxAge >= 0 {
		t.Errorf("sign out all did not clear cookie: %+v", cleared)
	}
	if records, _ := c.gate.Sessions.List("marcelo@example.com"); len(records) != 0 {
		t.Errorf("admin sessions after sign out all = %+v", records)
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Errorf("ana's session was ended by admin sign out all: %+v", records)
	}
	if state := c.do(t, http.MethodGet, "/api/state", "", secondCookie); state.Code != http.StatusUnauthorized {
		t.Errorf("second cookie after sign out all = %d", state.Code)
	}
	_ = otherCookie
	_ = anaCookie
}

func TestRevocationAndRoleChangeApplyOnTheNextRequest(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	cookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	if recorder := c.do(t, http.MethodGet, "/api/people", "", cookie); recorder.Code != http.StatusForbidden {
		t.Fatalf("member read people = %d, want 403", recorder.Code)
	}
	// Role changes are read from the record on every request: make ana admin in the book directly.
	bookPath := layout.People(c.dir)
	raw, err := os.ReadFile(bookPath)
	if err != nil {
		t.Fatalf("read book: %v", err)
	}
	var doc struct {
		People []people.Person `json:"people"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode: %v", err)
	}
	for index := range doc.People {
		if doc.People[index].Email == "ana@example.com" {
			doc.People[index].Role = people.RoleAdmin
		}
	}
	payload, _ := json.Marshal(doc)
	if err := layout.WriteFile(bookPath, append(payload, '\n')); err != nil {
		t.Fatalf("write book: %v", err)
	}
	if recorder := c.do(t, http.MethodGet, "/api/people", "", cookie); recorder.Code != http.StatusOK {
		t.Fatalf("role change did not apply: %d %s", recorder.Code, recorder.Body.String())
	}
	// Put her back to member, then revoke: revocation applies on the next request.
	for index := range doc.People {
		if doc.People[index].Email == "ana@example.com" {
			doc.People[index].Role = people.RoleMember
		}
	}
	payload, _ = json.Marshal(doc)
	if err := layout.WriteFile(bookPath, append(payload, '\n')); err != nil {
		t.Fatalf("write book back: %v", err)
	}
	if err := c.gate.People.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if recorder := c.do(t, http.MethodGet, "/api/people", "", cookie); recorder.Code != http.StatusForbidden {
		t.Fatalf("revoked request = %d, want 403 (%s)", recorder.Code, recorder.Body.String())
	}
}

func TestStepUpSensitiveRouteRefusesAfterFifteenMinutesAndVerifyUpdates(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	// Fresh session passes.
	first := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "ana@example.com", "name": "Ana"}), cookie)
	if first.Code != http.StatusOK {
		t.Fatalf("fresh sensitive action = %d %s", first.Code, first.Body.String())
	}
	// Normal read never prompts.
	c.advance(16 * time.Minute)
	normal := c.do(t, http.MethodGet, "/api/people", "", cookie)
	if normal.Code != http.StatusOK {
		t.Fatalf("normal route after 16m = %d %s", normal.Code, normal.Body.String())
	}
	state := sessionOf(t, c.do(t, http.MethodGet, "/api/session", "", cookie))
	if state.Verified {
		t.Error("session still says verified after 16 minutes")
	}
	refused := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "bo@example.com", "name": "Bo"}), cookie)
	if refused.Code != http.StatusForbidden {
		t.Fatalf("sensitive after 16m = %d %s", refused.Code, refused.Body.String())
	}
	var refusal struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(refused.Body.Bytes(), &refusal); err != nil || refusal.Error != "step_up_required" || refusal.Message == "" {
		t.Errorf("step-up refusal = %q (%v), want step_up_required JSON", refused.Body.String(), err)
	}
	if list, _ := c.gate.People.List(); len(list) != 2 {
		t.Errorf("refused action changed the book: %+v", list)
	}
	// Wrong password at verify counts toward both limits, then the right one updates verified_at.
	wrong := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": "not right at all"}), cookie)
	if wrong.Code != http.StatusUnauthorized {
		t.Fatalf("wrong verify = %d %s", wrong.Code, wrong.Body.String())
	}
	verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), cookie)
	if verify.Code != http.StatusOK {
		t.Fatalf("verify = %d %s", verify.Code, verify.Body.String())
	}
	if doc := sessionOf(t, verify); !doc.Verified || !doc.SignedIn {
		t.Errorf("verify answer = %+v", doc)
	}
	if state := sessionOf(t, c.do(t, http.MethodGet, "/api/session", "", cookie)); !state.Verified {
		t.Error("verify did not update the session")
	}
	after := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "bo@example.com", "name": "Bo"}), cookie)
	if after.Code != http.StatusOK {
		t.Fatalf("sensitive after verify = %d %s", after.Code, after.Body.String())
	}
	// Fifteen minutes after the verify it passes at the boundary, then refuses.
	c.advance(15 * time.Minute)
	if at := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "cy@example.com", "name": "Cy"}), cookie); at.Code != http.StatusOK {
		t.Errorf("sensitive at exactly 15m = %d %s", at.Code, at.Body.String())
	}
	c.advance(time.Second)
	if late := c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "di@example.com", "name": "Di"}), cookie); late.Code != http.StatusForbidden {
		t.Errorf("sensitive just past 15m = %d %s", late.Code, late.Body.String())
	}
}

func TestStepUpAppliesToTheListedSensitiveRoutesAndNotNormalOnes(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	c.advance(16 * time.Minute)
	cases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"add person", http.MethodPost, "/api/people", `{"email":"ana@example.com","name":"Ana"}`},
		{"revoke", http.MethodPost, "/api/people/ana@example.com/revoke", `{}`},
		{"restore", http.MethodPost, "/api/people/ana@example.com/restore", `{}`},
		{"models", http.MethodPost, "/api/people/ana@example.com/models", `{"models":["faux/faux-1"]}`},
		{"can_create", http.MethodPost, "/api/people/ana@example.com/can_create", `{"can_create":false}`},
		{"workspace create", http.MethodPost, "/api/workspaces", `{"name":"room"}`},
		{"workspace update", http.MethodPost, "/api/workspaces/personal/update", `{}`},
		{"workspace remove", http.MethodPost, "/api/workspaces/personal/remove", `{}`},
		{"remote apply", http.MethodPost, "/api/remote/apply", `{}`},
		{"remote enable", http.MethodPost, "/api/remote/enable", `{}`},
		{"update apply", http.MethodPost, "/api/update/apply", `{}`},
		{"update restart", http.MethodPost, "/api/update/restart", `{}`},
		{"update rollback", http.MethodPost, "/api/update/rollback", `{}`},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			recorder := c.do(t, test.method, test.path, test.body, cookie)
			if recorder.Code != http.StatusForbidden || !strings.Contains(recorder.Body.String(), "step_up_required") {
				t.Fatalf("%s %s = %d %s, want 403 step_up_required", test.method, test.path, recorder.Code, recorder.Body.String())
			}
		})
	}
	// Normal reads and conversation routes are not sensitive and answer without a prompt.
	for _, path := range []string{"/api/session", "/api/people", "/api/remote", "/api/update/status"} {
		recorder := c.do(t, http.MethodGet, path, "", cookie)
		if recorder.Code == http.StatusForbidden && strings.Contains(recorder.Body.String(), "step_up_required") {
			t.Errorf("normal GET %s asked for step-up", path)
		}
	}
}

func TestTokenProofPassesSensitiveActionsWithoutStepUp(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:7777/api/people",
		strings.NewReader(`{"email":"ana@example.com","name":"Ana"}`))
	request.Header.Set("Authorization", "Bearer "+c.token)
	recorder := httptest.NewRecorder()
	c.handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("token sensitive action = %d %s", recorder.Code, recorder.Body.String())
	}
	// Verify with token proof is already verified.
	verify := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:7777/api/session/verify", strings.NewReader(`{}`))
	verify.Header.Set("Authorization", "Bearer "+c.token)
	out := httptest.NewRecorder()
	c.handler.ServeHTTP(out, verify)
	if out.Code != http.StatusOK || !sessionOf(t, out).Verified {
		t.Errorf("token verify = %d %s", out.Code, out.Body.String())
	}
}

func TestWrongPasswordLimitAndGrowingPause(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	for attempt := range limitWrongPassword {
		recorder := c.login(t, "marcelo@example.com", "wrong password value")
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	first := c.login(t, "marcelo@example.com", testPassword)
	if first.Code != http.StatusTooManyRequests {
		t.Fatalf("after five failures = %d, want 429 (%s)", first.Code, first.Body.String())
	}
	firstRetry := first.Header().Get("Retry-After")
	if firstRetry == "" || firstRetry == "0" {
		t.Errorf("Retry-After = %q, want a positive number of seconds", firstRetry)
	}
	// Even the right password is paused until the window ends.
	c.advance(15*time.Minute + time.Second)
	if ok := c.login(t, "marcelo@example.com", testPassword); ok.Code != http.StatusOK {
		t.Fatalf("after the pause = %d %s", ok.Code, ok.Body.String())
	}
	// A successful login clears the account's failure bucket, so the next round starts again at
	// the base pause. A second round with no success in between grows.
	for attempt := range limitWrongPassword {
		if recorder := c.login(t, "marcelo@example.com", "wrong password value"); recorder.Code != http.StatusUnauthorized {
			t.Fatalf("round two attempt %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	second := c.login(t, "marcelo@example.com", testPassword)
	if second.Code != http.StatusTooManyRequests {
		t.Fatalf("second pause = %d, want 429 (%s)", second.Code, second.Body.String())
	}
	firstSeconds := 0
	if _, err := fmt.Sscanf(firstRetry, "%d", &firstSeconds); err != nil {
		t.Fatalf("Retry-After: %v", err)
	}
	secondSeconds := 0
	if _, err := fmt.Sscanf(second.Header().Get("Retry-After"), "%d", &secondSeconds); err != nil {
		t.Fatalf("second Retry-After: %v", err)
	}
	if secondSeconds != firstSeconds {
		t.Errorf("a successful login should reset the failure pause: second %ds vs first %ds", secondSeconds, firstSeconds)
	}
	c.advance(time.Duration(secondSeconds)*time.Second + time.Second)
	// Now two failure rounds without a success: the second pause doubles.
	for attempt := range limitWrongPassword {
		if recorder := c.login(t, "marcelo@example.com", "wrong password value"); recorder.Code != http.StatusUnauthorized {
			t.Fatalf("round three attempt %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	third := c.login(t, "marcelo@example.com", testPassword)
	if third.Code != http.StatusTooManyRequests {
		t.Fatalf("third pause = %d, want 429", third.Code)
	}
	thirdSeconds := 0
	if _, err := fmt.Sscanf(third.Header().Get("Retry-After"), "%d", &thirdSeconds); err != nil {
		t.Fatalf("third Retry-After: %v", err)
	}
	if thirdSeconds <= secondSeconds {
		t.Errorf("growing pause did not grow: second %ds third %ds", secondSeconds, thirdSeconds)
	}
	// After the longer pause a fresh failure round and then a success still work eventually.
	c.advance(time.Duration(thirdSeconds)*time.Second + time.Second)
	if ok := c.login(t, "marcelo@example.com", testPassword); ok.Code != http.StatusOK {
		t.Fatalf("after longer pause = %d %s", ok.Code, ok.Body.String())
	}
}
func TestLoginRequestAndAddressFailureLimits(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	// The per-address failed login limit: 20 wrong tokens then 429.
	for attempt := range limitFailedLogin {
		recorder := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": "wrong"}))
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("failed token %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	if blocked := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token})); blocked.Code != http.StatusTooManyRequests {
		t.Fatalf("after 20 failed logins = %d, want 429", blocked.Code)
	}
	// A different client address has its own bucket, and draining the first address's feed
	// eventually hits the 60-request login limit.
	c.advance(15*time.Minute + time.Second)
	for attempt := range limitLoginRequests {
		recorder := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token}))
		if recorder.Code != http.StatusOK {
			t.Fatalf("login %d = %d %s", attempt+1, recorder.Code, recorder.Body.String())
		}
	}
	tooMany := c.do(t, http.MethodPost, "/api/session/token", jsonBody(t, map[string]any{"secret": c.token}))
	if tooMany.Code != http.StatusTooManyRequests || tooMany.Header().Get("Retry-After") == "" {
		t.Fatalf("login request 61 = %d, want 429 with Retry-After", tooMany.Code)
	}
}

func TestSetupCodeAndRedemptionLimits(t *testing.T) {
	c := newConsole(t)
	for attempt := range limitWrongCode {
		recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
			"code": "AAAA-AAAA", "email": "marcelo@example.com", "password": testPassword,
		}))
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("wrong code %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	blocked := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "password": testPassword,
	}))
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Fatalf("wrong code limit = %d, want 429", blocked.Code)
	}
	// After the pause, a fresh install's redemption requests are capped at 10 even with the right code.
	c.advance(15*time.Minute + time.Second)
	second := newConsole(t)
	for attempt := range limitLinkRedemption {
		recorder := second.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
			"code": second.code, "email": "marcelo@example.com", "password": "short",
		}))
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("redemption %d = %d, want 400 validation", attempt+1, recorder.Code)
		}
	}
	over := second.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": second.code, "email": "marcelo@example.com", "password": testPassword,
	}))
	if over.Code != http.StatusTooManyRequests || over.Header().Get("Retry-After") == "" {
		t.Fatalf("redemption 11 = %d, want 429", over.Code)
	}
}

func TestArgonConcurrencyCapReturns429(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the first argon slot")
	}
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the second argon slot")
	}
	recorder := c.login(t, "marcelo@example.com", testPassword)
	if recorder.Code != http.StatusTooManyRequests || recorder.Header().Get("Retry-After") == "" {
		t.Fatalf("login with both slots busy = %d, want 429", recorder.Code)
	}
	c.server.releaseArgon()
	c.server.releaseArgon()
	if ok := c.login(t, "marcelo@example.com", testPassword); ok.Code != http.StatusOK {
		t.Fatalf("login after slots free = %d %s", ok.Code, ok.Body.String())
	}
}

func TestCredentialRoutesHaveSecurityHeadersBodyLimitAndNoStore(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	page := c.do(t, http.MethodGet, "/", "")
	if page.Header().Get("Referrer-Policy") != "no-referrer" ||
		page.Header().Get("X-Content-Type-Options") != "nosniff" ||
		!strings.Contains(page.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Errorf("baseline headers missing: %v", page.Header())
	}
	if page.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("a route opened CORS")
	}
	session := c.do(t, http.MethodGet, "/api/session", "")
	if session.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("session Cache-Control = %q, want no-store", session.Header().Get("Cache-Control"))
	}
	claimNoStore := c.do(t, http.MethodPost, "/api/setup/claim", `{}`)
	if claimNoStore.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("claim Cache-Control = %q, want no-store", claimNoStore.Header().Get("Cache-Control"))
	}
	big := `{"email":"marcelo@example.com","password":"` + strings.Repeat("a", credentialBodyLimit) + `"}`
	oversized := c.do(t, http.MethodPost, "/api/session", big)
	if oversized.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized login = %d, want 413", oversized.Code)
	}
}

func TestClientAddressKeysIPv6By64AndTrustsForwardedHeaderOnlyForLoopback(t *testing.T) {
	dir := t.TempDir()
	gate := Gate{Dir: dir}
	server := New(nil, nil, nil, gate)
	makeRequest := func(remote, forwarded string) *http.Request {
		request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/", nil)
		request.RemoteAddr = remote
		if forwarded != "" {
			request.Header.Set("CF-Connecting-IP", forwarded)
		}
		return request
	}
	one := server.clientAddress(makeRequest("[2001:db8:1:2::1]:1234", ""))
	two := server.clientAddress(makeRequest("[2001:db8:1:2:ffff::2]:9999", ""))
	other := server.clientAddress(makeRequest("[2001:db8:1:3::1]:1234", ""))
	if one != two {
		t.Errorf("two addresses in one /64 keyed as %q and %q", one, two)
	}
	if one == other {
		t.Errorf("different /64s collided as %q", one)
	}
	// Without remote access configured a loopback request ignores a forged header.
	if got := server.clientAddress(makeRequest("127.0.0.1:1234", "203.0.113.9")); got != "127.0.0.1" {
		t.Errorf("CF header was trusted without remote access: %q", got)
	}
	// The old Access environment variable no longer configures remote access, so a forged header is still ignored.
	t.Setenv("ACORND_IDENTITY", "access")
	if got := server.clientAddress(makeRequest("127.0.0.1:1234", "203.0.113.9")); got != "127.0.0.1" {
		t.Errorf("CF header was trusted from an old environment variable: %q", got)
	}
	if err := remote.Save(dir, remote.Setup{
		Desired: remote.Desired{Hostname: "console.example.com", ZoneID: "z", AccountID: "a"},
	}, time.Now()); err != nil {
		t.Fatalf("save remote: %v", err)
	}
	// A non-loopback request ignores it too, even with remote access configured.
	if got := server.clientAddress(makeRequest("192.0.2.5:1234", "203.0.113.9")); got != "192.0.2.5" {
		t.Errorf("CF header was trusted from a non-loopback socket: %q", got)
	}
	if got := server.clientAddress(makeRequest("127.0.0.1:1234", "203.0.113.9")); got != "203.0.113.9" {
		t.Errorf("loopback through the configured proxy keyed as %q, want the forwarded address", got)
	}
}
