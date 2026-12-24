package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/descope/virtualwebauthn"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

const testHandoffVerifier = "test-handoff-verifier-with-enough-entropy-0123456789"

func testHandoffHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

type handoffCreateDoc struct {
	RequestID string    `json:"request_id"`
	Path      string    `json:"path"`
	ExpiresAt time.Time `json:"expires_at"`
}

type handoffPollDoc struct {
	Status    string    `json:"status"`
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expires_at"`
}

type handoffInfoDoc struct {
	Label     string    `json:"label"`
	Status    string    `json:"status"`
	ExpiresAt time.Time `json:"expires_at"`
}

type handoffDecisionDoc struct {
	Status string `json:"status"`
}

func decodeHandoff(t *testing.T, recorder *httptest.ResponseRecorder, out any) {
	t.Helper()
	if recorder.Code != http.StatusOK {
		t.Fatalf("handoff = %d (%s)", recorder.Code, recorder.Body.String())
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), out); err != nil {
		t.Fatalf("decode handoff answer: %v (%s)", err, recorder.Body.String())
	}
}

func createTestHandoff(t *testing.T, c *console, verifier, label string) handoffCreateDoc {
	t.Helper()
	recorder := c.do(t, http.MethodPost, "/api/desktop/handoff", jsonBody(t, map[string]any{
		"verifier_hash": testHandoffHash(verifier),
		"label":         label,
	}))
	var doc handoffCreateDoc
	decodeHandoff(t, recorder, &doc)
	return doc
}

func approveTestHandoff(t *testing.T, c *console, cookie *http.Cookie, id string) {
	t.Helper()
	recorder := c.do(t, http.MethodPost, "/api/desktop/handoff/decision", jsonBody(t, map[string]any{
		"request_id": id,
		"decision":   "approve",
	}), cookie)
	var doc handoffDecisionDoc
	decodeHandoff(t, recorder, &doc)
	if doc.Status != "approved" {
		t.Fatalf("decision status = %q, want approved", doc.Status)
	}
}

func pollTestHandoff(t *testing.T, c *console, id, verifier string) *httptest.ResponseRecorder {
	t.Helper()
	return c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": id, "verifier": verifier,
	}))
}

func redeemTestHandoff(t *testing.T, c *console, id, code, verifier string) *httptest.ResponseRecorder {
	t.Helper()
	return c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": id, "code": code, "verifier": verifier,
	}))
}

func approveAndPollTestHandoff(t *testing.T, c *console, cookie *http.Cookie, id string) handoffPollDoc {
	t.Helper()
	approveTestHandoff(t, c, cookie, id)
	var approved handoffPollDoc
	decodeHandoff(t, pollTestHandoff(t, c, id, testHandoffVerifier), &approved)
	if approved.Status != "approved" || len(approved.Code) != 43 {
		t.Fatalf("approved poll = %+v", approved)
	}
	return approved
}

func assertHandoffGone(t *testing.T, recorder *httptest.ResponseRecorder) {
	t.Helper()
	if recorder.Code != http.StatusGone || !strings.Contains(recorder.Body.String(), "start again") {
		t.Fatalf("handoff refusal = %d %q, want 410 start again", recorder.Code, recorder.Body.String())
	}
}

func assertHandoffStoreHashesOnly(t *testing.T, c *console, code string) {
	t.Helper()
	c.server.handoffs.mu.Lock()
	stored := fmt.Sprintf("%+v %+v", c.server.handoffs.requests, c.server.handoffs.codes)
	_, hasCode := c.server.handoffs.codes[testHandoffHash(code)]
	c.server.handoffs.mu.Unlock()
	if !hasCode {
		t.Fatal("code hash not stored")
	}
	if strings.Contains(stored, code) || strings.Contains(stored, testHandoffVerifier) {
		t.Fatalf("handoff store contains a raw secret: %s", stored)
	}
}

func assertRedeemedDesktopSession(t *testing.T, c *console, redeem *httptest.ResponseRecorder, code string) {
	t.Helper()
	if redeem.Code != http.StatusOK {
		t.Fatalf("redeem = %d (%s)", redeem.Code, redeem.Body.String())
	}
	doc := sessionOf(t, redeem)
	if !doc.SignedIn || !doc.Verified || doc.Email != "marcelo@example.com" {
		t.Fatalf("redeemed session = %+v", doc)
	}
	cookie := cookieOf(t, redeem)
	if cookie == nil || cookie.Value == "" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" || cookie.Domain != "" || cookie.MaxAge != int(sessions.Lifetime/time.Second) {
		t.Fatalf("redeemed cookie = %+v", cookie)
	}
	for _, secret := range []string{code, testHandoffVerifier, cookie.Value} {
		if secret != "" && strings.Contains(redeem.Body.String(), secret) {
			t.Fatalf("redeem answer leaked %q: %s", secret, redeem.Body.String())
		}
	}
	after, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(after) != 3 {
		t.Fatalf("sessions after redeem = %+v, %v", after, err)
	}
	desktop := after[len(after)-1]
	for _, record := range after {
		if record.Client == sessions.ClientDesktop {
			desktop = record
		}
	}
	if desktop.Client != sessions.ClientDesktop || desktop.Label != "Studio Mac" {
		t.Fatalf("desktop session record = %+v", desktop)
	}
}

func TestDesktopHandoffApprovesInBrowserWithPasskeyAndRedeemsOnce(t *testing.T) {
	c := newConsole(t)
	_, pk := claimPasskeyAdmin(t, c, virtualwebauthn.AuthenticatorOptions{})
	pk.cred.Counter = 1
	login := loginPasskeyFinish(t, c, pk, pkOrigin, map[string]any{
		"client": "web", "label": "Browser",
	})
	if login.Code != http.StatusOK {
		t.Fatalf("browser passkey login = %d (%s)", login.Code, login.Body.String())
	}
	browserCookie := cookieOf(t, login)
	if browserCookie == nil {
		t.Fatal("browser passkey login set no cookie")
	}
	before, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(before) != 2 {
		t.Fatalf("sessions before handoff = %+v, %v", before, err)
	}
	created := createTestHandoff(t, c, testHandoffVerifier, "Studio Mac")
	if len(created.RequestID) < 43 || created.Path != "/desktop/connect#"+created.RequestID {
		t.Fatalf("created handoff = %+v", created)
	}
	if !created.ExpiresAt.Equal((*c.now).Add(handoffLifetime)) {
		t.Fatalf("handoff expiry = %v, want %v", created.ExpiresAt, (*c.now).Add(handoffLifetime))
	}
	unauthInfo := c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": created.RequestID,
	}))
	if unauthInfo.Code != http.StatusUnauthorized {
		t.Fatalf("unauth info = %d, want 401", unauthInfo.Code)
	}
	var info handoffInfoDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": created.RequestID,
	}), browserCookie), &info)
	if info.Label != "Studio Mac" || info.Status != "pending" || !info.ExpiresAt.Equal(created.ExpiresAt) {
		t.Fatalf("info = %+v", info)
	}
	var pending handoffPollDoc
	decodeHandoff(t, pollTestHandoff(t, c, created.RequestID, testHandoffVerifier), &pending)
	if pending.Status != "pending" || pending.Code != "" {
		t.Fatalf("pending poll = %+v", pending)
	}
	approved := approveAndPollTestHandoff(t, c, browserCookie, created.RequestID)
	if approved.Code == testHandoffVerifier || approved.Code == created.RequestID || strings.Contains(approved.Code, "marcelo") {
		t.Fatalf("approved poll leaked or reused a value: %+v", approved)
	}
	assertHandoffStoreHashesOnly(t, c, approved.Code)
	redeem := redeemTestHandoff(t, c, created.RequestID, approved.Code, testHandoffVerifier)
	assertRedeemedDesktopSession(t, c, redeem, approved.Code)
}

func TestDesktopHandoffRefusesWrongVerifierCrossSiteAndReplay(t *testing.T) {
	c := newConsole(t)
	browserCookie := c.claim(t, testPassword)
	created := createTestHandoff(t, c, testHandoffVerifier, "Studio Mac")
	wrongPoll := pollTestHandoff(t, c, created.RequestID, "wrong-verifier")
	unknownPoll := pollTestHandoff(t, c, "unknown-request", testHandoffVerifier)
	if wrongPoll.Code != http.StatusGone || unknownPoll.Code != http.StatusGone || wrongPoll.Body.String() != unknownPoll.Body.String() {
		t.Fatalf("wrong/unknown poll answers differ: %q vs %q", wrongPoll.Body.String(), unknownPoll.Body.String())
	}
	assertHandoffGone(t, wrongPoll)
	if strings.Contains(wrongPoll.Body.String(), testHandoffVerifier) {
		t.Fatalf("wrong poll leaked the verifier: %q", wrongPoll.Body.String())
	}
	crossSite := c.request(t, http.MethodPost, "/api/desktop/handoff/decision", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "decision": "approve",
	}), map[string]string{"Origin": "https://evil.example"}, browserCookie)
	if crossSite.Code != http.StatusForbidden {
		t.Fatalf("cross-site decision = %d, want 403", crossSite.Code)
	}
	approved := approveAndPollTestHandoff(t, c, browserCookie, created.RequestID)
	for _, body := range []map[string]any{
		{"request_id": created.RequestID, "code": "wrong-code", "verifier": testHandoffVerifier},
		{"request_id": created.RequestID, "code": approved.Code, "verifier": "wrong-verifier"},
		{"request_id": "unknown-request", "code": approved.Code, "verifier": testHandoffVerifier},
	} {
		refused := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, body))
		assertHandoffGone(t, refused)
	}
	redeem := redeemTestHandoff(t, c, created.RequestID, approved.Code, testHandoffVerifier)
	if redeem.Code != http.StatusOK {
		t.Fatalf("redeem = %d (%s)", redeem.Code, redeem.Body.String())
	}
	replay := redeemTestHandoff(t, c, created.RequestID, approved.Code, testHandoffVerifier)
	assertHandoffGone(t, replay)
	if cookieOf(t, replay) != nil {
		t.Fatal("replayed redeem set a cookie")
	}
	lateInfo := c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": created.RequestID,
	}), browserCookie)
	assertHandoffGone(t, lateInfo)
}

func TestDesktopHandoffCancelDenyExpiryAndRetry(t *testing.T) {
	c := newConsole(t)
	browserCookie := c.claim(t, testPassword)

	// Browser cancel is a clear cancelled state and creates no session.
	first := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	denied := c.do(t, http.MethodPost, "/api/desktop/handoff/decision", jsonBody(t, map[string]any{
		"request_id": first.RequestID, "decision": "cancel",
	}), browserCookie)
	var decision handoffDecisionDoc
	decodeHandoff(t, denied, &decision)
	if decision.Status != "cancelled" {
		t.Fatalf("cancel decision = %+v", decision)
	}
	var poll handoffPollDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": first.RequestID, "verifier": testHandoffVerifier,
	})), &poll)
	if poll.Status != "cancelled" || poll.Code != "" {
		t.Fatalf("cancelled poll = %+v", poll)
	}

	// Desktop cancel removes a pending request and is idempotent.
	second := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	cancel := c.do(t, http.MethodPost, "/api/desktop/handoff/cancel", jsonBody(t, map[string]any{
		"request_id": second.RequestID, "verifier": testHandoffVerifier,
	}))
	if cancel.Code != http.StatusOK {
		t.Fatalf("desktop cancel = %d (%s)", cancel.Code, cancel.Body.String())
	}
	if again := c.do(t, http.MethodPost, "/api/desktop/handoff/cancel", jsonBody(t, map[string]any{
		"request_id": second.RequestID, "verifier": testHandoffVerifier,
	})); again.Code != http.StatusOK {
		t.Fatalf("second cancel = %d, want 200", again.Code)
	}
	if afterCancel := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": second.RequestID, "verifier": testHandoffVerifier,
	})); afterCancel.Code != http.StatusGone {
		t.Fatalf("poll after cancel = %d, want 410", afterCancel.Code)
	}

	// Expiry refuses info, poll and redeem, and retry with a fresh request works.
	third := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, third.RequestID)
	var approved handoffPollDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": third.RequestID, "verifier": testHandoffVerifier,
	})), &approved)
	c.advance(handoffLifetime + time.Second)
	expiredInfo := c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": third.RequestID,
	}), browserCookie)
	if expiredInfo.Code != http.StatusGone || !strings.Contains(expiredInfo.Body.String(), "expired") {
		t.Fatalf("expired info = %d %q", expiredInfo.Code, expiredInfo.Body.String())
	}
	if expiredPoll := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": third.RequestID, "verifier": testHandoffVerifier,
	})); expiredPoll.Code != http.StatusGone {
		t.Fatalf("expired poll = %d, want 410", expiredPoll.Code)
	}
	if expiredRedeem := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": third.RequestID, "code": approved.Code, "verifier": testHandoffVerifier,
	})); expiredRedeem.Code != http.StatusGone {
		t.Fatalf("expired redeem = %d, want 410", expiredRedeem.Code)
	}
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) != 1 {
		t.Fatalf("sessions after cancel/expiry = %+v, %v", records, err)
	}

	retry := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, retry.RequestID)
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": retry.RequestID, "verifier": testHandoffVerifier,
	})), &approved)
	redeem := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": retry.RequestID, "code": approved.Code, "verifier": testHandoffVerifier,
	}))
	if redeem.Code != http.StatusOK {
		t.Fatalf("retry redeem = %d (%s)", redeem.Code, redeem.Body.String())
	}
}

func TestDesktopHandoffApprovalNeedsFreshStepUpAndActiveAccount(t *testing.T) {
	c := newConsole(t)
	c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	login := c.login(t, "ana@example.com", testPassword)
	if login.Code != http.StatusOK {
		t.Fatalf("browser login = %d (%s)", login.Code, login.Body.String())
	}
	browserCookie := cookieOf(t, login)
	c.advance(stepUpWindow + time.Second)
	created := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	stale := c.do(t, http.MethodPost, "/api/desktop/handoff/decision", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "decision": "approve",
	}), browserCookie)
	if stale.Code != http.StatusForbidden || !strings.Contains(stale.Body.String(), `"step_up_required"`) {
		t.Fatalf("stale decision = %d (%s), want 403 step_up_required", stale.Code, stale.Body.String())
	}
	verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{
		"password": testPassword,
	}), browserCookie)
	if verify.Code != http.StatusOK {
		t.Fatalf("verify = %d (%s)", verify.Code, verify.Body.String())
	}
	approveTestHandoff(t, c, browserCookie, created.RequestID)
	var poll handoffPollDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "verifier": testHandoffVerifier,
	})), &poll)

	// Revoking the person after approval refuses the redemption and saves no session.
	if err := c.gate.People.Revoke("ana@example.com"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	redeem := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "code": poll.Code, "verifier": testHandoffVerifier,
	}))
	if redeem.Code != http.StatusForbidden || cookieOf(t, redeem) != nil {
		t.Fatalf("revoked redeem = %d cookie=%v (%s)", redeem.Code, cookieOf(t, redeem), redeem.Body.String())
	}
	records, err := c.gate.Sessions.List("ana@example.com")
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	for _, record := range records {
		if record.Client == sessions.ClientDesktop {
			t.Fatalf("revoked person got a desktop session: %+v", record)
		}
	}
}

func TestDesktopHandoffInputSetupAndRateLimits(t *testing.T) {
	setup := newConsole(t)
	setupBlocked := setup.do(t, http.MethodPost, "/api/desktop/handoff", jsonBody(t, map[string]any{
		"verifier_hash": testHandoffHash(testHandoffVerifier),
	}))
	if setupBlocked.Code != http.StatusConflict || !strings.Contains(setupBlocked.Body.String(), "claim") {
		t.Fatalf("setup create = %d %q, want 409", setupBlocked.Code, setupBlocked.Body.String())
	}

	c := newConsole(t)
	browserCookie := c.claim(t, testPassword)
	for _, body := range []map[string]any{
		{},
		{"verifier_hash": "short"},
		{"verifier_hash": strings.Repeat("A", 42)},
		{"verifier_hash": strings.Repeat("!", 43)},
		{"verifier_hash": testHandoffHash(testHandoffVerifier), "label": strings.Repeat("x", maxLabelLength+10)},
	} {
		recorder := c.do(t, http.MethodPost, "/api/desktop/handoff", jsonBody(t, body))
		if body["label"] == nil {
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("bad create %v = %d (%s), want 400", body, recorder.Code, recorder.Body.String())
			}
		} else if recorder.Code != http.StatusOK {
			t.Fatalf("long label create = %d (%s)", recorder.Code, recorder.Body.String())
		}
	}
	if recorder := c.do(t, http.MethodPost, "/api/desktop/handoff/info", `{}`, browserCookie); recorder.Code != http.StatusBadRequest {
		t.Fatalf("info without id = %d, want 400", recorder.Code)
	}
	created := createTestHandoff(t, c, testHandoffVerifier, strings.Repeat("y", maxLabelLength+10))
	var info handoffInfoDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": created.RequestID,
	}), browserCookie), &info)
	if len([]rune(info.Label)) != maxLabelLength || len(info.Label) != maxLabelLength {
		t.Fatalf("long label kept %d runes", len([]rune(info.Label)))
	}

	for _, body := range []map[string]any{
		{"request_id": created.RequestID, "decision": "maybe"},
		{"request_id": created.RequestID},
	} {
		recorder := c.do(t, http.MethodPost, "/api/desktop/handoff/decision", jsonBody(t, body), browserCookie)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("bad decision %v = %d (%s), want 400", body, recorder.Code, recorder.Body.String())
		}
	}

	// Repeated wrong verifiers pause the address failure bucket after the wrong-code limit.
	for attempt := range limitWrongHandoff {
		wrong := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
			"request_id": created.RequestID, "verifier": "wrong-verifier",
		}))
		if wrong.Code != http.StatusGone {
			t.Fatalf("wrong poll %d = %d (%s), want 410", attempt+1, wrong.Code, wrong.Body.String())
		}
	}
	paused := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "verifier": testHandoffVerifier,
	}))
	if paused.Code != http.StatusTooManyRequests || paused.Header().Get("Retry-After") == "" {
		t.Fatalf("paused poll = %d Retry-After=%q, want 429", paused.Code, paused.Header().Get("Retry-After"))
	}
	if infoPause := c.do(t, http.MethodPost, "/api/desktop/handoff/info", jsonBody(t, map[string]any{
		"request_id": created.RequestID,
	}), browserCookie); infoPause.Code != http.StatusOK {
		t.Fatalf("browser info while desktop address paused = %d (%s)", infoPause.Code, infoPause.Body.String())
	}
	c.advance(rateWindow + time.Second)
	if verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{
		"password": testPassword,
	}), browserCookie); verify.Code != http.StatusOK {
		t.Fatalf("verify after pause = %d (%s)", verify.Code, verify.Body.String())
	}
	fresh := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, fresh.RequestID)
	var approved handoffPollDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": fresh.RequestID, "verifier": testHandoffVerifier,
	})), &approved)
	// Wrong redeem codes pause the same failure bucket and are limited per address.
	for attempt := range limitWrongHandoff {
		wrong := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
			"request_id": fresh.RequestID, "code": "wrong-code", "verifier": testHandoffVerifier,
		}))
		if wrong.Code != http.StatusGone {
			t.Fatalf("wrong redeem %d = %d (%s), want 410", attempt+1, wrong.Code, wrong.Body.String())
		}
	}
	redeemPaused := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": fresh.RequestID, "code": approved.Code, "verifier": testHandoffVerifier,
	}))
	if redeemPaused.Code != http.StatusTooManyRequests || redeemPaused.Header().Get("Retry-After") == "" {
		t.Fatalf("paused redeem = %d Retry-After=%q, want 429", redeemPaused.Code, redeemPaused.Header().Get("Retry-After"))
	}
	c.advance(rateWindow + time.Second)
	if verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{
		"password": testPassword,
	}), browserCookie); verify.Code != http.StatusOK {
		t.Fatalf("second verify after pause = %d (%s)", verify.Code, verify.Body.String())
	}
	retried := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, retried.RequestID)
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": retried.RequestID, "verifier": testHandoffVerifier,
	})), &approved)
	redeem := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": retried.RequestID, "code": approved.Code, "verifier": testHandoffVerifier,
	}))
	if redeem.Code != http.StatusOK {
		t.Fatalf("redeem after pause = %d (%s)", redeem.Code, redeem.Body.String())
	}

	// Create bursts are limited too.
	burst := newConsole(t)
	burst.claim(t, testPassword)
	for attempt := range limitHandoffCreate {
		ok := burst.do(t, http.MethodPost, "/api/desktop/handoff", jsonBody(t, map[string]any{
			"verifier_hash": testHandoffHash(fmt.Sprintf("verifier-%d", attempt)),
		}))
		if ok.Code != http.StatusOK {
			t.Fatalf("create %d = %d (%s)", attempt+1, ok.Code, ok.Body.String())
		}
	}
	overCreate := burst.do(t, http.MethodPost, "/api/desktop/handoff", jsonBody(t, map[string]any{
		"verifier_hash": testHandoffHash("one-too-many"),
	}))
	if overCreate.Code != http.StatusTooManyRequests || overCreate.Header().Get("Retry-After") == "" {
		t.Fatalf("create past limit = %d, want 429", overCreate.Code)
	}
}

func TestDesktopHandoffSecurityHeadersBodyLimitAndNoSecretLogging(t *testing.T) {
	c := newConsole(t)
	browserCookie := c.claim(t, testPassword)
	created := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, created.RequestID)

	var logs bytes.Buffer
	oldWriter := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(oldWriter)
	var poll handoffPollDoc
	pollRecorder := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "verifier": testHandoffVerifier,
	}))
	decodeHandoff(t, pollRecorder, &poll)
	redeem := c.do(t, http.MethodPost, "/api/desktop/handoff/redeem", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "code": poll.Code, "verifier": testHandoffVerifier,
	}))
	if redeem.Code != http.StatusOK {
		t.Fatalf("redeem = %d (%s)", redeem.Code, redeem.Body.String())
	}
	cookie := cookieOf(t, redeem)
	for _, recorder := range []*httptest.ResponseRecorder{pollRecorder, redeem} {
		if recorder.Header().Get("Referrer-Policy") != "no-referrer" ||
			recorder.Header().Get("X-Content-Type-Options") != "nosniff" ||
			!strings.Contains(recorder.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") ||
			recorder.Header().Get("Cache-Control") != "no-store" ||
			recorder.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("handoff headers = %v", recorder.Header())
		}
	}
	big := `{"request_id":"x","verifier":"` + strings.Repeat("a", credentialBodyLimit) + `"}`
	if oversized := c.do(t, http.MethodPost, "/api/desktop/handoff/poll", big); oversized.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized poll = %d, want 413", oversized.Code)
	}
	text := logs.String()
	for _, secret := range []string{testHandoffVerifier, testHandoffHash(testHandoffVerifier), poll.Code, cookie.Value, testPassword} {
		if strings.Contains(text, secret) {
			t.Errorf("logs leaked secret %q: %s", secret, text)
		}
	}
}

func TestDesktopHandoffConcurrentRedeemHasOneWinner(t *testing.T) {
	c := newConsole(t)
	browserCookie := c.claim(t, testPassword)
	created := createTestHandoff(t, c, testHandoffVerifier, "Studio")
	approveTestHandoff(t, c, browserCookie, created.RequestID)
	var poll handoffPollDoc
	decodeHandoff(t, c.do(t, http.MethodPost, "/api/desktop/handoff/poll", jsonBody(t, map[string]any{
		"request_id": created.RequestID, "verifier": testHandoffVerifier,
	})), &poll)
	body := jsonBody(t, map[string]any{
		"request_id": created.RequestID, "code": poll.Code, "verifier": testHandoffVerifier,
	})
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:7777/api/desktop/handoff/redeem", strings.NewReader(body))
			request.Header.Set("Content-Type", "application/json")
			recorder := httptest.NewRecorder()
			c.handler.ServeHTTP(recorder, request)
			codes <- recorder.Code
		}()
	}
	wg.Wait()
	close(codes)
	won, gone := 0, 0
	for code := range codes {
		switch code {
		case http.StatusOK:
			won++
		case http.StatusGone:
			gone++
		}
	}
	if won != 1 || gone != 1 {
		t.Fatalf("concurrent redeem winners = %d, gone = %d, want 1/1", won, gone)
	}
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) != 2 {
		t.Fatalf("sessions after concurrent redeem = %+v, %v", records, err)
	}
}

func TestDesktopHandoffStoreExpiryCapAndSingleActiveCode(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	store := newHandoffStore(func() time.Time { return now }, 2)
	store.add("a", testHandoffHash(testHandoffVerifier), "A")
	store.add("b", testHandoffHash(testHandoffVerifier), "B")
	if _, ok := store.info("a"); !ok {
		t.Fatal("request a missing before cap")
	}
	store.add("c", testHandoffHash(testHandoffVerifier), "C")
	if _, ok := store.info("a"); ok {
		t.Fatal("cap did not evict oldest a")
	}
	if _, ok := store.info("b"); !ok {
		t.Fatal("cap evicted neighbor b")
	}
	if _, ok := store.info("c"); !ok {
		t.Fatal("cap evicted newest c")
	}
	if status, ok := store.decide("c", "approve", "ada@example.com"); !ok || status != "approved" {
		t.Fatalf("decide = %q ok=%v", status, ok)
	}
	first, err := store.poll("c", testHandoffHash(testHandoffVerifier), "first-code")
	if err != nil || first.Code != "first-code" {
		t.Fatalf("first poll = %+v err=%v", first, err)
	}
	second, err := store.poll("c", testHandoffHash(testHandoffVerifier), "second-code")
	if err != nil || second.Code != "second-code" {
		t.Fatalf("second poll = %+v err=%v", second, err)
	}
	if _, ok := store.redeem("c", "first-code", testHandoffHash(testHandoffVerifier)); ok {
		t.Fatal("superseded code still redeems")
	}
	grant, ok := store.redeem("c", "second-code", testHandoffHash(testHandoffVerifier))
	if !ok || grant.Email != "ada@example.com" || grant.Label != "C" {
		t.Fatalf("redeem second code = %+v ok=%v", grant, ok)
	}
	if _, ok := store.redeem("c", "second-code", testHandoffHash(testHandoffVerifier)); ok {
		t.Fatal("single-use code redeemed twice")
	}
	store.add("d", testHandoffHash(testHandoffVerifier), "D")
	now = now.Add(handoffLifetime + time.Second)
	if _, ok := store.info("d"); ok {
		t.Fatal("expired request survived info")
	}
	store.add("e", testHandoffHash(testHandoffVerifier), "E")
	if _, ok := store.info("d"); ok {
		t.Fatal("expired request survived purge on insert")
	}
	if _, ok := store.info("e"); !ok {
		t.Fatal("fresh request missing after purge")
	}
	// Canonical hash validator rejects wrong lengths and non-base64url input.
	if validHandoffHash(testHandoffHash(testHandoffVerifier)) != true ||
		validHandoffHash("short") || validHandoffHash(strings.Repeat("!", 43)) || validHandoffHash("") {
		t.Fatal("hash validation mismatch")
	}
}
