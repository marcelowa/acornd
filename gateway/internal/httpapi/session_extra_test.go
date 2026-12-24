package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// A token login accepts the token in the "token" field and in a bearer header too, so scripts and
// the single-secret form do not have to agree on one spelling.
func TestTokenLoginAcceptsTokenFieldAndBearerHeader(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	for _, test := range []struct {
		name   string
		body   string
		header string
	}{
		{"token field", `{"token":"` + c.token + `"}`, ""},
		{"bearer header", `{}`, "Bearer " + c.token},
	} {
		t.Run(test.name, func(t *testing.T) {
			recorder := c.request(t, http.MethodPost, "/api/session/token", test.body, map[string]string{"Authorization": test.header})
			if recorder.Code != http.StatusOK || cookieOf(t, recorder) == nil {
				t.Fatalf("token login = %d %s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestTokenLoginValidatesPresenceAndTokenFile(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	empty := c.do(t, http.MethodPost, "/api/session/token", `{}`)
	if empty.Code != http.StatusBadRequest {
		t.Fatalf("empty token = %d, want 400", empty.Code)
	}
	removed := newConsole(t)
	if err := os.Remove(filepath.Join(removed.dir, identity.TokenFile)); err != nil {
		t.Fatalf("remove token: %v", err)
	}
	missing := removed.do(t, http.MethodPost, "/api/session/token", `{"secret":"anything"}`)
	if missing.Code != http.StatusInternalServerError || !strings.Contains(missing.Body.String(), "token") {
		t.Fatalf("missing token file = %d %s", missing.Code, missing.Body.String())
	}
	noBook := newConsole(t)
	noBook.gate.People = nil
	noBook.server.gate.People = nil
	if recorder := noBook.do(t, http.MethodPost, "/api/session/token", `{"secret":"`+noBook.token+`"}`); recorder.Code != http.StatusConflict {
		t.Fatalf("token login without a book = %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestInvalidClientAndLongLabels(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	bad := c.do(t, http.MethodPost, "/api/session", jsonBody(t, map[string]any{
		"email": "marcelo@example.com", "password": testPassword, "client": "television",
	}))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid client login = %d %s", bad.Code, bad.Body.String())
	}
	longLabel := strings.Repeat("x", maxLabelLength+20)
	in := c.do(t, http.MethodPost, "/api/session", jsonBody(t, map[string]any{
		"email": "marcelo@example.com", "password": testPassword, "label": longLabel,
	}))
	if in.Code != http.StatusOK {
		t.Fatalf("long label login = %d %s", in.Code, in.Body.String())
	}
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) == 0 {
		t.Fatalf("sessions: %+v %v", records, err)
	}
	truncated := false
	for _, record := range records {
		if len([]rune(record.Label)) == maxLabelLength {
			truncated = true
		}
	}
	if !truncated {
		t.Errorf("long label was not truncated: %+v", records)
	}
	badClaim := newConsole(t)
	recorder := badClaim.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": badClaim.code, "email": "marcelo@example.com", "password": testPassword, "client": "television",
	}))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("invalid client claim = %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestStepUpFailureLimitBlocksVerifyAndPasswordLogin(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	c.advance(16 * time.Minute)
	for attempt := 0; attempt < limitStepUpFailures; attempt++ {
		recorder := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": "wrong password value"}), cookie)
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("verify failure %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	blocked := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), cookie)
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Fatalf("verify after failures = %d, want 429 with Retry-After", blocked.Code)
	}
	login := c.login(t, "marcelo@example.com", testPassword)
	if login.Code != http.StatusTooManyRequests {
		t.Fatalf("password login after step-up failures = %d, want 429", login.Code)
	}
	c.advance(15*time.Minute + time.Second)
	if verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), cookie); verify.Code != http.StatusOK {
		t.Fatalf("verify after pause = %d %s", verify.Code, verify.Body.String())
	}
}

func TestVerifyRefusesMissingPasswordAndStaleSession(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	advanceRequest := c.do(t, http.MethodPost, "/api/session/verify", `{}`, cookie)
	if advanceRequest.Code != http.StatusBadRequest {
		t.Fatalf("empty verify = %d, want 400", advanceRequest.Code)
	}
	// Auth context says there is a session, but the record is gone before SetVerified.
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) == 0 {
		t.Fatalf("sessions: %+v %v", records, err)
	}
	record := records[0]
	c.gate.Sessions.RevokeAll("marcelo@example.com")
	server := c.server
	server.initRuntime()
	auth := requestAuth{
		caller:   control.Caller{Email: "marcelo@example.com", Admin: true},
		session:  &record,
		rawToken: cookie.Value,
		proof:    proofSession,
		verified: false,
	}
	request := httptest.NewRequest(http.MethodPost, "/api/session/verify", strings.NewReader(`{"password":"`+testPassword+`"}`))
	request = request.WithContext(withCaller(withAuth(request.Context(), auth), auth.caller))
	recorder := httptest.NewRecorder()
	server.sessionVerify(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("verify stale session = %d %s", recorder.Code, recorder.Body.String())
	}
	if cleared := cookieOf(t, recorder); cleared == nil {
		t.Error("stale verify did not clear the cookie")
	}
	// refuseSetVerified's other error keeps the server-error status.
	recorder = httptest.NewRecorder()
	server.refuseSetVerified(recorder, request, errors.New("disk broke"))
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("set verified error = %d, want 500", recorder.Code)
	}
	// A verify without a session proof is a 401 rather than a password check.
	request = httptest.NewRequest(http.MethodPost, "/api/session/verify", strings.NewReader(`{}`))
	request = request.WithContext(withAuth(request.Context(), requestAuth{proof: proofNone}))
	recorder = httptest.NewRecorder()
	server.sessionVerify(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("verify without session = %d, want 401", recorder.Code)
	}
}

func TestSessionHelpersWithoutAStoreAndEmptyEmails(t *testing.T) {
	server := New(nil, nil, nil, Gate{})
	server.initRuntime()
	if _, _, err := server.createSession("a@example.com", sessions.ClientWeb, ""); err == nil {
		t.Error("createSession without a store succeeded")
	}
	if _, _, err := server.createInstallAdminSession(sessions.ClientWeb, ""); err == nil {
		t.Error("createInstallAdminSession without a store succeeded")
	}
	recorder := httptest.NewRecorder()
	server.writeDevices(recorder, "a@example.com", "")
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("writeDevices without store = %d, want 500", recorder.Code)
	}
	request := httptest.NewRequest(http.MethodDelete, "/api/session/devices/x", nil)
	request.SetPathValue("id", "x")
	request = request.WithContext(withCaller(request.Context(), control.Caller{Email: "a@example.com"}))
	recorder = httptest.NewRecorder()
	server.sessionDeviceRevoke(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Errorf("device revoke without store = %d, want 404", recorder.Code)
	}
	recorder = httptest.NewRecorder()
	server.sessionSignOutAll(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Errorf("sign out all without store = %d, want 200", recorder.Code)
	}
	// Verify with a token proof answers verified without checking a password.
	request = httptest.NewRequest(http.MethodPost, "/api/session/verify", nil)
	request = request.WithContext(withAuth(request.Context(), requestAuth{proof: proofDoor, caller: control.Caller{Email: "a@example.com", Admin: true}, verified: true}))
	recorder = httptest.NewRecorder()
	server.sessionVerify(recorder, request)
	if recorder.Code != http.StatusOK || !sessionOf(t, recorder).Verified {
		t.Errorf("token verify = %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestClaimHelpersCoverRefusalsAndArgonBusy(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	server := c.server
	server.initRuntime()
	// Creating another admin is refused by the book, not just the pre-check.
	recorder := httptest.NewRecorder()
	if _, ok := server.createClaimedAdmin(recorder, "other@example.com", "Other", "hash"); ok || recorder.Code != http.StatusConflict {
		t.Errorf("second claimed admin = %d %v", recorder.Code, ok)
	}
	// An invalid address goes through peopleStatus.
	recorder = httptest.NewRecorder()
	if _, ok := server.createClaimedAdmin(recorder, "not-an-address", "Bad", "hash"); ok || recorder.Code != http.StatusConflict {
		t.Errorf("bad address claimed admin = %d %v", recorder.Code, ok)
	}
	// Both argon slots held: hashing a claim password answers 429.
	if !server.acquireArgon() {
		t.Fatal("could not occupy the first argon slot")
	}
	if !server.acquireArgon() {
		t.Fatal("could not occupy the second argon slot")
	}
	recorder = httptest.NewRecorder()
	if _, ok := server.hashPasswordWithGate(recorder, testPassword); ok || recorder.Code != http.StatusTooManyRequests {
		t.Errorf("busy claim hash = %d %v", recorder.Code, ok)
	}
	server.releaseArgon()
	server.releaseArgon()
	// finishSetupClaim with a missing person fails at RecordLogin, leaving the code disabled.
	fresh := newConsole(t)
	fresh.server.initRuntime()
	recorder = httptest.NewRecorder()
	fresh.server.finishSetupClaim(recorder, httptest.NewRequest(http.MethodPost, "/", nil),
		people.Person{Email: "nobody@example.com"}, sessions.ClientWeb, "", "code:test")
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("finish claim for missing person = %d, want 500", recorder.Code)
	}
	// finishSetupClaim without a session store fails at the session step.
	noStore := newConsole(t)
	noStore.claim(t, testPassword)
	noStore.server.gate.Sessions = nil
	recorder = httptest.NewRecorder()
	noStore.server.finishSetupClaim(recorder, httptest.NewRequest(http.MethodPost, "/", nil),
		people.Person{Email: "marcelo@example.com"}, sessions.ClientWeb, "", "code:test")
	if recorder.Code != http.StatusInternalServerError {
		t.Errorf("finish claim without session store = %d, want 500", recorder.Code)
	}
}

func TestFreshClaimWithBusyArgonAnswers429(t *testing.T) {
	c := newConsole(t)
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the first argon slot")
	}
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the second argon slot")
	}
	recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code": c.code, "email": "marcelo@example.com", "password": testPassword,
	}))
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("claim with busy argon = %d, want 429 (%s)", recorder.Code, recorder.Body.String())
	}
	c.server.releaseArgon()
	c.server.releaseArgon()
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("busy claim left an admin: %v, %v", found, err)
	}
}

func TestLimiterHelpersAndSecurityRouteMatches(t *testing.T) {
	if failurePause(1, rateWindow) != rateWindow {
		t.Errorf("first pause = %s, want %s", failurePause(1, rateWindow), rateWindow)
	}
	if got := failurePause(99, rateWindow); got != maxFailurePause {
		t.Errorf("capped pause = %s, want %s", got, maxFailurePause)
	}
	if got := failurePause(0, rateWindow); got != rateWindow {
		t.Errorf("zero strike pause = %s, want %s", got, rateWindow)
	}
	long := strings.Repeat("a", 300) + "@example.com"
	if got := accountKey(long); len(got) != 64 {
		t.Errorf("long account key = %q, want a 64-character hash", got)
	}
	l := newLimiter(func() time.Time { return time.Unix(0, 0) })
	if ok, _ := l.allowRequest("k", 1, rateWindow); !ok {
		t.Fatal("first request refused")
	}
	if ok, wait := l.allowRequest("k", 1, rateWindow); ok || wait <= 0 {
		t.Errorf("second request = %v wait %s, want refused with wait", ok, wait)
	}
	if ok, _ := l.ready("none"); !ok {
		t.Error("unknown failure key not ready")
	}
	l.fail("f", 1, rateWindow)
	if ok, wait := l.ready("f"); ok || wait <= 0 {
		t.Errorf("blocked key = %v wait %s", ok, wait)
	}
	c := newConsole(t)
	server := New(nil, nil, nil, Gate{Dir: t.TempDir()})
	for _, path := range []string{"/api/session", "/api/session/token", "/api/session/devices", "/api/setup/claim", "/api/links/redeem", "/api/account/password"} {
		if !credentialRoute(path) {
			t.Errorf("credentialRoute(%q) = false", path)
		}
	}
	if credentialRoute("/api/people") {
		t.Error("credentialRoute(/api/people) = true")
	}
	if server.isVerified(requestAuth{proof: proofNone}) {
		t.Error("proofNone verified")
	}
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "not-an-address"
	if got := server.clientAddress(request); got != "not-an-address" {
		t.Errorf("invalid remote address = %q", got)
	}
	_ = c
}

func TestRevokingAPersonEndsTheirSessions(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	anaCookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Fatalf("ana sessions before revoke = %+v", records)
	}
	// A fresh admin session passes step-up for the people mutation.
	recorder := c.do(t, http.MethodPost, "/api/people/ana@example.com/revoke", "{}", adminCookie)
	if recorder.Code != http.StatusOK {
		t.Fatalf("revoke = %d %s", recorder.Code, recorder.Body.String())
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 0 {
		t.Errorf("ana sessions after revoke = %+v, want none", records)
	}
	if state := c.do(t, http.MethodGet, "/api/people", "", anaCookie); state.Code != http.StatusUnauthorized {
		t.Errorf("ana cookie after revoke = %d, want 401", state.Code)
	}
}
