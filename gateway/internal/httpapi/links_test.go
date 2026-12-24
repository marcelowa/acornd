package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

type linkDoc struct {
	URL     string    `json:"url"`
	Code    string    `json:"code"`
	Expires time.Time `json:"expires"`
	People  []struct {
		Email       string `json:"email"`
		State       string `json:"state"`
		HasPassword bool   `json:"has_password"`
		Link        *struct {
			Kind    string    `json:"kind"`
			Expires time.Time `json:"expires"`
		} `json:"link"`
	} `json:"people"`
}

func linkOf(t *testing.T, recorder *httptest.ResponseRecorder) linkDoc {
	t.Helper()
	if recorder.Code != http.StatusOK {
		t.Fatalf("link answer = %d %s", recorder.Code, recorder.Body.String())
	}
	var doc linkDoc
	if err := json.Unmarshal(recorder.Body.Bytes(), &doc); err != nil {
		t.Fatalf("decode link answer: %v (%s)", err, recorder.Body.String())
	}
	return doc
}

var groupedCode = regexp.MustCompile(`^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){3}$`)

func tokenOf(t *testing.T, link linkDoc, path string) string {
	t.Helper()
	prefix := path + "#"
	if !strings.HasPrefix(link.URL, prefix) {
		t.Fatalf("link URL = %q, want prefix %q", link.URL, prefix)
	}
	token := strings.TrimPrefix(link.URL, prefix)
	if len(token) != 16 {
		t.Fatalf("link token = %q, want 16 characters", token)
	}
	if !groupedCode.MatchString(link.Code) {
		t.Errorf("display code = %q, want four groups of four", link.Code)
	}
	if identity.NormalizeLinkToken(link.Code) != token {
		t.Errorf("code %q does not normalize to the URL token %q", link.Code, token)
	}
	if link.Expires.IsZero() {
		t.Errorf("link expiry is missing")
	}
	return token
}

func withWorkspaces(t *testing.T, c *console) *control.Workspaces {
	t.Helper()
	workspaces := control.NewWorkspaces(control.WorkspacesOptions{
		DataDir:       t.TempDir(),
		WorkspacesDir: t.TempDir(),
		AdminEmail:    "marcelo@example.com",
	})
	if err := workspaces.Open(context.Background()); err != nil {
		t.Fatalf("open workspaces: %v", err)
	}
	c.server.workspaces = workspaces
	t.Cleanup(workspaces.Close)
	return workspaces
}

func TestOwnerAddsPersonWithInviteLinkAndRedeemsIt(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.gate.People.Now = func() time.Time { return *c.now }
	workspaces := withWorkspaces(t, c)

	added := c.do(t, http.MethodPost, "/api/people",
		jsonBody(t, map[string]any{"email": "ana@example.com", "name": "Ana"}), adminCookie)
	doc := linkOf(t, added)
	token := tokenOf(t, doc, "/invite")
	if !doc.Expires.After(*c.now) || doc.Expires.Sub(*c.now) != 24*time.Hour {
		t.Errorf("invite expiry = %s, want 24 hours after %s", doc.Expires, *c.now)
	}
	if len(doc.People) != 2 {
		t.Fatalf("add answer people = %d, want the whole book", len(doc.People))
	}
	var ana *struct {
		Email       string `json:"email"`
		State       string `json:"state"`
		HasPassword bool   `json:"has_password"`
		Link        *struct {
			Kind    string    `json:"kind"`
			Expires time.Time `json:"expires"`
		} `json:"link"`
	}
	for index := range doc.People {
		if doc.People[index].Email == "ana@example.com" {
			ana = &doc.People[index]
		}
	}
	if ana == nil || ana.State != "invited" || ana.HasPassword || ana.Link == nil || ana.Link.Kind != "invite" {
		t.Errorf("added person = %+v, want invited with an invite link metadata", ana)
	}
	// The list answer carries only metadata: never the token or URL.
	listed := c.do(t, http.MethodGet, "/api/people", "", adminCookie)
	if listed.Code != http.StatusOK {
		t.Fatalf("list = %d %s", listed.Code, listed.Body.String())
	}
	for _, secret := range []string{token, doc.Code, identity.HashLinkToken(token), "url", "code"} {
		if strings.Contains(listed.Body.String(), secret) {
			t.Errorf("list answer exposed %q: %s", secret, listed.Body.String())
		}
	}
	if !strings.Contains(listed.Body.String(), `"kind":"invite"`) {
		t.Errorf("list answer dropped the open link metadata: %s", listed.Body.String())
	}

	// A GET never consumes the link.
	get := c.do(t, http.MethodGet, "/api/links/redeem", "")
	if get.Code == http.StatusOK {
		t.Fatalf("GET /api/links/redeem answered 200")
	}
	page := c.do(t, http.MethodGet, "/invite", "")
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), "<!doctype html>") {
		t.Fatalf("GET /invite = %d %q", page.Code, page.Body.String())
	}
	if found, _, err := c.gate.People.Find("ana@example.com"); err != nil || found.State != people.Invited || found.Link == nil {
		t.Fatalf("GET consumed the link: %+v err=%v", found, err)
	}

	// A wrong token is refused and counted as a wrong code.
	wrong := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": "WRONG-TOKEN-2345", "password": testPassword}))
	if wrong.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token = %d %s, want 401", wrong.Code, wrong.Body.String())
	}
	// A short password is refused before the link is consumed.
	short := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": "short"}))
	if short.Code != http.StatusBadRequest || !strings.Contains(short.Body.String(), "at least") {
		t.Fatalf("short password = %d %s", short.Code, short.Body.String())
	}
	if found, _, _ := c.gate.People.Find("ana@example.com"); found.State != people.Invited || found.Link == nil {
		t.Fatalf("a refused password consumed the link: %+v", found)
	}

	redeemed := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": " " + strings.ToLower(doc.Code) + " ", "password": testPassword, "client": "desktop", "label": "Laptop"}))
	if redeemed.Code != http.StatusOK {
		t.Fatalf("redeem = %d %s", redeemed.Code, redeemed.Body.String())
	}
	session := sessionOf(t, redeemed)
	if !session.SignedIn || session.Email != "ana@example.com" || !session.Verified {
		t.Errorf("redeem session = %+v", session)
	}
	if strings.Contains(redeemed.Body.String(), `"owner"`) {
		t.Errorf("redeem session exposed an owner field: %s", redeemed.Body.String())
	}
	cookie := cookieOf(t, redeemed)
	if cookie == nil || cookie.Value == "" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("redeem cookie = %+v", cookie)
	}
	active, found, err := c.gate.People.Find("ana@example.com")
	if err != nil || !found || active.State != people.Active || active.Link != nil || active.PasswordHash == "" {
		t.Errorf("redeemed person = %+v found=%v err=%v", active, found, err)
	}
	if check, err := c.gate.People.CheckPassword("ana@example.com", testPassword); err != nil || !check.Matched {
		t.Errorf("redeemed password did not verify: %+v %v", check, err)
	}
	records, err := c.gate.Sessions.List("ana@example.com")
	if err != nil || len(records) != 1 || records[0].Client != sessions.ClientDesktop || records[0].Label != "Laptop" {
		t.Errorf("redeem sessions = %+v err=%v", records, err)
	}
	foundPersonal := false
	for _, workspace := range workspaces.List() {
		if workspace.Personal() && workspace.Owner() == "ana@example.com" {
			foundPersonal = true
		}
	}
	if !foundPersonal {
		t.Errorf("redeem did not create ana's personal workspace: %+v", workspaces.List())
	}
	// The same link cannot be used twice.
	again := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword}))
	if again.Code != http.StatusUnauthorized || cookieOf(t, again) != nil {
		t.Errorf("second redeem = %d %s", again.Code, again.Body.String())
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 1 {
		t.Errorf("second redeem created a session: %+v", records)
	}
	// The member can sign in with the credential they set.
	if login := c.login(t, "ana@example.com", testPassword); login.Code != http.StatusOK {
		t.Errorf("password login after invite = %d %s", login.Code, login.Body.String())
	}
}

func TestOwnerCreatesInviteAndResetLinksAndEndsSessions(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	anaLogin := c.login(t, "ana@example.com", testPassword)
	anaCookie := cookieOf(t, anaLogin)
	if anaCookie == nil {
		t.Fatal("ana login set no cookie")
	}

	// Invite on an active person is refused; reset on an invited person is refused.
	inviteActive := c.do(t, http.MethodPost, "/api/people/ana@example.com/invite", "{}", adminCookie)
	if inviteActive.Code != http.StatusConflict {
		t.Errorf("invite active = %d %s, want 409", inviteActive.Code, inviteActive.Body.String())
	}
	first := linkOf(t, c.do(t, http.MethodPost, "/api/people", jsonBody(t, map[string]any{"email": "bo@example.com", "name": "Bo"}), adminCookie))
	resetInvited := c.do(t, http.MethodPost, "/api/people/bo@example.com/reset", "{}", adminCookie)
	if resetInvited.Code != http.StatusConflict {
		t.Errorf("reset invited = %d %s, want 409", resetInvited.Code, resetInvited.Body.String())
	}

	// Replace an existing invite link on an invited person: the old token stops working.
	second := linkOf(t, c.do(t, http.MethodPost, "/api/people/bo@example.com/invite", "{}", adminCookie))
	firstToken := tokenOf(t, second, "/invite")
	if first.URL == second.URL {
		t.Fatal("invite link was not replaced")
	}
	old := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": strings.TrimPrefix(first.URL, "/invite#"), "password": testPassword}))
	if old.Code != http.StatusUnauthorized {
		t.Errorf("old invite link = %d %s, want 401", old.Code, old.Body.String())
	}
	if redeemed := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": firstToken, "password": testPassword})); redeemed.Code != http.StatusOK {
		t.Errorf("new invite link = %d %s", redeemed.Code, redeemed.Body.String())
	}

	// Reset link response is one-time; the list does not contain it.
	resetDoc := linkOf(t, c.do(t, http.MethodPost, "/api/people/ana@example.com/reset", "{}", adminCookie))
	resetToken := tokenOf(t, resetDoc, "/reset")
	listed := c.do(t, http.MethodGet, "/api/people", "", adminCookie)
	for _, secret := range []string{resetToken, resetDoc.Code, identity.HashLinkToken(resetToken)} {
		if strings.Contains(listed.Body.String(), secret) {
			t.Errorf("people list exposed reset secret %q", secret)
		}
	}

	// End sessions for ana: her cookie stops working, and the admin's cookie keeps working.
	ended := c.do(t, http.MethodPost, "/api/people/ana@example.com/sessions/revoke", "{}", adminCookie)
	if ended.Code != http.StatusOK {
		t.Fatalf("sessions revoke = %d %s", ended.Code, ended.Body.String())
	}
	if records, _ := c.gate.Sessions.List("ana@example.com"); len(records) != 0 {
		t.Errorf("ana sessions after revoke = %+v, want none", records)
	}
	if state := c.do(t, http.MethodGet, "/api/people", "", anaCookie); state.Code != http.StatusUnauthorized {
		t.Errorf("ana cookie after sessions revoke = %d, want 401", state.Code)
	}
	// The reset link still works after sessions were ended.
	resetSession := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": resetToken, "password": "a fresh long password"}))
	if resetSession.Code != http.StatusOK || cookieOf(t, resetSession) == nil {
		t.Fatalf("reset redeem = %d %s", resetSession.Code, resetSession.Body.String())
	}
	if unknown := c.do(t, http.MethodPost, "/api/people/nobody@example.com/sessions/revoke", "{}", adminCookie); unknown.Code != http.StatusNotFound {
		t.Errorf("revoke sessions for unknown = %d, want 404", unknown.Code)
	}
	if bad := c.do(t, http.MethodPost, "/api/people/not-an-address/sessions/revoke", "{}", adminCookie); bad.Code != http.StatusBadRequest {
		t.Errorf("revoke sessions for invalid address = %d, want 400", bad.Code)
	}
}

func TestResetLinkReplacesCredentialsRevokesOldSessionsAndKeepsRole(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	oldCookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	secondCookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	if oldCookie == nil || secondCookie == nil {
		t.Fatal("ana login cookies missing")
	}
	before, _, _ := c.gate.People.Find("ana@example.com")

	resetDoc := linkOf(t, c.do(t, http.MethodPost, "/api/people/ana@example.com/reset", "{}", adminCookie))
	resetToken := tokenOf(t, resetDoc, "/reset")
	redeemed := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": " " + strings.ToLower(resetDoc.Code) + " ", "password": "a different long password"}))
	if redeemed.Code != http.StatusOK {
		t.Fatalf("reset redeem = %d %s", redeemed.Code, redeemed.Body.String())
	}
	freshCookie := cookieOf(t, redeemed)
	if freshCookie == nil || freshCookie.Value == oldCookie.Value {
		t.Fatalf("reset fresh cookie = %+v", freshCookie)
	}
	if doc := sessionOf(t, redeemed); !doc.SignedIn || doc.Email != "ana@example.com" || !doc.Verified {
		t.Errorf("reset session = %+v", doc)
	}
	// Every old device session is gone; only the fresh one remains.
	records, err := c.gate.Sessions.List("ana@example.com")
	if err != nil || len(records) != 1 {
		t.Fatalf("sessions after reset = %+v err=%v, want one fresh", records, err)
	}
	if records[0].TokenHash != sessions.HashToken(freshCookie.Value) {
		t.Errorf("remaining session is not the fresh cookie")
	}
	for _, stale := range []*http.Cookie{oldCookie, secondCookie} {
		if state := c.do(t, http.MethodGet, "/api/people", "", stale); state.Code != http.StatusUnauthorized {
			t.Errorf("old cookie after reset = %d, want 401", state.Code)
		}
	}
	// A member's fresh cookie passes the door and reaches the admin-only refusal, not a 401.
	if state := c.do(t, http.MethodGet, "/api/people", "", freshCookie); state.Code != http.StatusForbidden {
		t.Errorf("fresh cookie door = %d, want 403 from the admin check", state.Code)
	}
	if state := c.do(t, http.MethodGet, "/api/session", "", freshCookie); !sessionOf(t, state).SignedIn {
		t.Errorf("fresh cookie session = %d %s", state.Code, state.Body.String())
	}
	after, _, _ := c.gate.People.Find("ana@example.com")
	if after.Email != before.Email || after.Role != before.Role || after.State != people.Active {
		t.Errorf("reset changed identity: before=%+v after=%+v", before, after)
	}
	if check, _ := c.gate.People.CheckPassword("ana@example.com", testPassword); check.Matched {
		t.Error("old password still matches after reset")
	}
	if check, _ := c.gate.People.CheckPassword("ana@example.com", "a different long password"); !check.Matched {
		t.Error("new password does not match after reset")
	}
	// The reset link is single use.
	again := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": resetToken, "password": "another long password"}))
	if again.Code != http.StatusUnauthorized {
		t.Errorf("second reset = %d %s, want 401", again.Code, again.Body.String())
	}
}

func TestLinkRedemptionRateLimitsAndExpiry(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.gate.People.Now = func() time.Time { return *c.now }
	doc := linkOf(t, c.do(t, http.MethodPost, "/api/people",
		jsonBody(t, map[string]any{"email": "ana@example.com", "name": "Ana"}), adminCookie))
	token := tokenOf(t, doc, "/invite")

	// Five wrong codes pause the code key; the right token is refused until the window passes.
	for attempt := range limitWrongCode {
		recorder := c.do(t, http.MethodPost, "/api/links/redeem",
			jsonBody(t, map[string]any{"token": "WRONG-TOKEN-2345", "password": testPassword}))
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("wrong code %d = %d, want 401", attempt+1, recorder.Code)
		}
	}
	blocked := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword}))
	if blocked.Code != http.StatusTooManyRequests || blocked.Header().Get("Retry-After") == "" {
		t.Fatalf("wrong-code pause = %d, want 429 with Retry-After", blocked.Code)
	}
	if found, _, _ := c.gate.People.Find("ana@example.com"); found.State != people.Invited || found.Link == nil {
		t.Fatalf("paused redemption consumed the link: %+v", found)
	}
	c.advance(15*time.Minute + time.Second)
	// A valid token with a short password counts toward the redemption request limit, not wrong codes.
	for attempt := range limitLinkRedemption {
		recorder := c.do(t, http.MethodPost, "/api/links/redeem",
			jsonBody(t, map[string]any{"token": token, "password": "short"}))
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("redemption %d = %d, want 400 (%s)", attempt+1, recorder.Code, recorder.Body.String())
		}
	}
	over := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword}))
	if over.Code != http.StatusTooManyRequests || over.Header().Get("Retry-After") == "" {
		t.Fatalf("redemption 11 = %d, want 429 with Retry-After", over.Code)
	}
	c.advance(15*time.Minute + time.Second)
	// Expiry is checked under the book's clock and says so.
	c.advance(24*time.Hour + time.Second)
	expired := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword}))
	if expired.Code != http.StatusGone || !strings.Contains(expired.Body.String(), "expired") {
		t.Fatalf("expired link = %d %s, want 410 expired sentence", expired.Code, expired.Body.String())
	}
	if found, _, _ := c.gate.People.Find("ana@example.com"); found.State != people.Invited || found.Link == nil {
		t.Fatalf("expired redemption consumed the link: %+v", found)
	}
}

func TestLinkRedemptionRespectsArgonCapAndClientErrors(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	doc := linkOf(t, c.do(t, http.MethodPost, "/api/people",
		jsonBody(t, map[string]any{"email": "ana@example.com", "name": "Ana"}), adminCookie))
	token := tokenOf(t, doc, "/invite")
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the first argon slot")
	}
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the second argon slot")
	}
	busy := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword}))
	if busy.Code != http.StatusTooManyRequests || busy.Header().Get("Retry-After") == "" {
		t.Fatalf("redeem with busy argon = %d, want 429", busy.Code)
	}
	c.server.releaseArgon()
	c.server.releaseArgon()
	if found, _, _ := c.gate.People.Find("ana@example.com"); found.State != people.Invited || found.Link == nil {
		t.Fatalf("busy argon consumed the link: %+v", found)
	}
	badClient := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"token": token, "password": testPassword, "client": "television"}))
	if badClient.Code != http.StatusBadRequest {
		t.Fatalf("bad client redeem = %d, want 400", badClient.Code)
	}
	empty := c.do(t, http.MethodPost, "/api/links/redeem", jsonBody(t, map[string]any{"password": testPassword}))
	if empty.Code != http.StatusBadRequest {
		t.Fatalf("empty token redeem = %d, want 400", empty.Code)
	}
	// The code field is accepted as an alias for token.
	ok := c.do(t, http.MethodPost, "/api/links/redeem",
		jsonBody(t, map[string]any{"code": token, "password": testPassword}))
	if ok.Code != http.StatusOK {
		t.Fatalf("redeem with code field = %d %s", ok.Code, ok.Body.String())
	}
}

func TestOwnerLinkRoutesRequireAdminAndStepUp(t *testing.T) {
	c := newConsole(t)
	adminCookie := c.claim(t, testPassword)
	c.addActiveMember(t, "ana@example.com", testPassword)
	memberCookie := cookieOf(t, c.login(t, "ana@example.com", testPassword))
	// Ana is active; create an invited person for invite route.
	if _, err := c.gate.People.Add("bo@example.com", "Bo"); err != nil {
		t.Fatalf("add bo: %v", err)
	}
	routes := []struct {
		name string
		path string
	}{
		{"invite", "/api/people/bo@example.com/invite"},
		{"reset", "/api/people/ana@example.com/reset"},
		{"sessions revoke", "/api/people/bo@example.com/sessions/revoke"},
		{"add", "/api/people"},
	}
	for _, route := range routes {
		t.Run(route.name+" as member", func(t *testing.T) {
			body := `{}`
			if route.name == "add" {
				body = `{"email":"cy@example.com","name":"Cy"}`
			}
			recorder := c.do(t, http.MethodPost, route.path, body, memberCookie)
			if recorder.Code != http.StatusForbidden {
				t.Fatalf("%s as member = %d %s, want 403", route.path, recorder.Code, recorder.Body.String())
			}
		})
		t.Run(route.name+" stale step-up", func(t *testing.T) {
			body := `{}`
			if route.name == "add" {
				body = `{"email":"di@example.com","name":"Di"}`
			}
			c.advance(16 * time.Minute)
			recorder := c.do(t, http.MethodPost, route.path, body, adminCookie)
			if recorder.Code != http.StatusForbidden || !strings.Contains(recorder.Body.String(), "step_up_required") {
				t.Fatalf("%s stale admin = %d %s, want 403 step_up_required", route.path, recorder.Code, recorder.Body.String())
			}
			// Verify resets step-up for the next route.
			verify := c.do(t, http.MethodPost, "/api/session/verify", jsonBody(t, map[string]any{"password": testPassword}), adminCookie)
			if verify.Code != http.StatusOK {
				t.Fatalf("verify = %d %s", verify.Code, verify.Body.String())
			}
		})
		t.Run(route.name+" admin", func(t *testing.T) {
			body := `{}`
			if route.name == "add" {
				body = `{"email":"ef@example.com","name":"Ef"}`
			}
			recorder := c.do(t, http.MethodPost, route.path, body, adminCookie)
			if recorder.Code != http.StatusOK {
				t.Fatalf("%s as admin = %d %s", route.path, recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestClaimAcceptsFragmentTokenAndKeepsOldCode(t *testing.T) {
	c := newConsole(t)
	token := identity.NormalizeLinkToken(c.code)
	recorder := c.do(t, http.MethodPost, "/api/setup/claim", jsonBody(t, map[string]any{
		"code":  "#" + strings.ToLower(identity.DisplayLinkToken(token)),
		"email": "marcelo@example.com", "name": "Marcelo", "password": testPassword,
	}))
	if recorder.Code != http.StatusOK {
		t.Fatalf("fragment claim = %d %s", recorder.Code, recorder.Body.String())
	}
}
