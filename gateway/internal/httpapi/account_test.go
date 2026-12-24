package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/marcelowa/acornd/gateway/internal/people"
)

const changedPassword = "a completely new passphrase"

// Changing your own password is sensitive (plan D6): a stale session is refused with the same
// step_up_required code the web and desktop dialogs read, and a fresh verify lets it through.
func TestAccountPasswordRequiresRecentStepUpAndChangesOnlyThePassword(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	c.advance(16 * time.Minute)

	stale := c.do(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": changedPassword}), cookie)
	if stale.Code != http.StatusForbidden {
		t.Fatalf("stale password change = %d %s, want 403", stale.Code, stale.Body.String())
	}
	var refusal struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(stale.Body.Bytes(), &refusal); err != nil || refusal.Error != "step_up_required" || refusal.Message == "" {
		t.Fatalf("stale refusal = %q (%v), want step_up_required JSON", stale.Body.String(), err)
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || !check.Matched {
		t.Fatalf("a stale change modified the password: %+v, %v", check, err)
	}

	verify := c.do(t, http.MethodPost, "/api/session/verify",
		jsonBody(t, map[string]any{"password": testPassword}), cookie)
	if verify.Code != http.StatusOK {
		t.Fatalf("verify = %d %s", verify.Code, verify.Body.String())
	}
	changed := c.do(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": changedPassword}), cookie)
	if changed.Code != http.StatusOK {
		t.Fatalf("password change = %d %s", changed.Code, changed.Body.String())
	}
	doc := sessionOf(t, changed)
	if !doc.SignedIn || doc.Email != "marcelo@example.com" || !doc.Verified {
		t.Errorf("password change answer = %+v, want the current session still signed in", doc)
	}
	if state := sessionOf(t, c.do(t, http.MethodGet, "/api/session", "", cookie)); !state.SignedIn || state.Email != "marcelo@example.com" {
		t.Errorf("current session after password change = %+v, want still signed in", state)
	}
	admin, found, err := c.gate.People.Find("marcelo@example.com")
	if err != nil || !found || admin.Email != "marcelo@example.com" || admin.Role != people.RoleAdmin {
		t.Errorf("admin record after password change = %+v found=%v err=%v", admin, found, err)
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || check.Matched {
		t.Errorf("old password still verifies: %+v %v", check, err)
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", changedPassword); err != nil || !check.Matched {
		t.Errorf("new password does not verify: %+v %v", check, err)
	}
	old := c.login(t, "marcelo@example.com", testPassword)
	if old.Code != http.StatusUnauthorized {
		t.Errorf("login with old password = %d %s, want 401", old.Code, old.Body.String())
	}
	fresh := c.login(t, "marcelo@example.com", changedPassword)
	if fresh.Code != http.StatusOK || cookieOf(t, fresh) == nil {
		t.Fatalf("login with new password = %d %s", fresh.Code, fresh.Body.String())
	}
	// Changing a password is not a reset link: other devices stay signed in.
	records, err := c.gate.Sessions.List("marcelo@example.com")
	if err != nil || len(records) != 2 {
		t.Errorf("sessions after password change = %d (%v), want the claim and fresh login", len(records), err)
	}
}

func TestAccountPasswordRefusesWeakPasswordsAndBusyArgon(t *testing.T) {
	c := newConsole(t)
	cookie := c.claim(t, testPassword)
	weak := c.do(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": "short"}), cookie)
	if weak.Code != http.StatusBadRequest || !strings.Contains(weak.Body.String(), "at least") {
		t.Fatalf("weak password change = %d %s, want 400 with the policy sentence", weak.Code, weak.Body.String())
	}
	common := c.do(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": "password1234"}), cookie)
	if common.Code != http.StatusBadRequest || !strings.Contains(common.Body.String(), "common-password") {
		t.Fatalf("common password change = %d %s, want 400", common.Code, common.Body.String())
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", testPassword); err != nil || !check.Matched {
		t.Fatalf("a refused change modified the password: %+v, %v", check, err)
	}
	c.server.initRuntime()
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the first argon slot")
	}
	if !c.server.acquireArgon() {
		t.Fatal("could not occupy the second argon slot")
	}
	busy := c.do(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": changedPassword}), cookie)
	c.server.releaseArgon()
	c.server.releaseArgon()
	if busy.Code != http.StatusTooManyRequests {
		t.Fatalf("change with busy argon = %d %s, want 429", busy.Code, busy.Body.String())
	}
}

// The install token proves the admin, but it names no person until a record exists: changing a
// password through it without a person email is refused rather than guessing whose record to change.
func TestAccountPasswordRefusesTokenWithoutAPersonEmail(t *testing.T) {
	c := newConsole(t)
	request := c.request(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": changedPassword}),
		map[string]string{"Authorization": "Bearer " + c.token})
	if request.Code != http.StatusForbidden {
		t.Fatalf("unclaimed token password change = %d %s, want 403", request.Code, request.Body.String())
	}
	if _, found, err := c.gate.People.Admin(); err != nil || found {
		t.Fatalf("token password change created an admin: found=%v err=%v", found, err)
	}
	if records, err := c.gate.People.List(); err != nil || len(records) != 0 {
		t.Fatalf("token password change wrote the book: %+v err=%v", records, err)
	}

	// After the claim the token resolves to the admin record, so break-glass can change that admin's password.
	c.claim(t, testPassword)
	request = c.request(t, http.MethodPost, "/api/account/password",
		jsonBody(t, map[string]any{"password": changedPassword}),
		map[string]string{"Authorization": "Bearer " + c.token})
	if request.Code != http.StatusOK {
		t.Fatalf("admin token password change = %d %s, want 200", request.Code, request.Body.String())
	}
	if check, err := c.gate.People.CheckPassword("marcelo@example.com", changedPassword); err != nil || !check.Matched {
		t.Errorf("token change did not set the admin password: %+v %v", check, err)
	}
}
