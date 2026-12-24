package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/control"
	"github.com/marcelowa/acornd/gateway/internal/identity"
	"github.com/marcelowa/acornd/gateway/internal/people"
)

// The book is the admin's screen, and every mutation answers with the whole book so the screen never shows a
// state between a write and a read (ADR 0032 §3).
func TestTheAdminManagesTheBook(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	handler := admitted(t, Gate{Door: stubDoor{caller: identity.Caller{Admin: true}}, People: opened})

	listed := do(t, handler, http.MethodGet, "/api/people", "")
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), "me@example.com") {
		t.Fatalf("the book: %d %s", listed.Code, listed.Body.String())
	}

	added := do(t, handler, http.MethodPost, "/api/people", `{"email":"ana@example.com","name":"Ana"}`)
	if added.Code != http.StatusOK || !strings.Contains(added.Body.String(), "ana@example.com") {
		t.Fatalf("the add: %d %s", added.Code, added.Body.String())
	}
	if !personIn(t, added.Body.Bytes(), "ana@example.com").CanCreate {
		t.Error("a new member cannot make a room")
	}

	narrowed := do(t, handler, http.MethodPost, "/api/people/ana@example.com/can_create", `{"can_create":false}`)
	if narrowed.Code != http.StatusOK || personIn(t, narrowed.Body.Bytes(), "ana@example.com").CanCreate {
		t.Errorf("the narrowing: %d %s", narrowed.Code, narrowed.Body.String())
	}

	modelled := do(t, handler, http.MethodPost, "/api/people/ana@example.com/models", `{"models":["anthropic/fast"]}`)
	if modelled.Code != http.StatusOK || len(personIn(t, modelled.Body.Bytes(), "ana@example.com").Models) != 1 {
		t.Errorf("the models: %d %s", modelled.Code, modelled.Body.String())
	}

	revoked := do(t, handler, http.MethodPost, "/api/people/ana@example.com/revoke", "")
	if revoked.Code != http.StatusOK || personIn(t, revoked.Body.Bytes(), "ana@example.com").State != people.Revoked {
		t.Errorf("the revoke: %d %s", revoked.Code, revoked.Body.String())
	}

	restored := do(t, handler, http.MethodPost, "/api/people/ana@example.com/restore", "")
	if restored.Code != http.StatusOK || personIn(t, restored.Body.Bytes(), "ana@example.com").State != people.Invited {
		t.Errorf("the restore: %d %s", restored.Code, restored.Body.String())
	}
}

func personIn(t *testing.T, payload []byte, email string) people.Person {
	t.Helper()
	var answer struct {
		People []people.Person `json:"people"`
	}
	if err := json.Unmarshal(payload, &answer); err != nil {
		t.Fatalf("the answer is not the book: %v", err)
	}
	for _, person := range answer.People {
		if person.Email == email {
			return person
		}
	}
	t.Fatalf("%s is not in the answer: %s", email, payload)
	return people.Person{}
}

// The admin's book answer never carries a password hash, a link hash or a token: the screen only
// needs to know whether a credential or a link exists (plan D3/D5).
func TestTheBookAnswerHidesCredentialSecrets(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	invite, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("invite token: %v", err)
	}
	if _, err := opened.AddInvited("ana@example.com", "Ana", identity.DisplayLinkToken(invite)); err != nil {
		t.Fatalf("add: %v", err)
	}
	hash, err := identity.HashPassword("a long enough password")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	passkey := people.Passkey{CredentialID: []byte("cred-secret"), PublicKey: []byte("pub-secret"), SignCount: 1, Name: "Laptop", RPID: "example.com"}
	if _, err := opened.RedeemInvite("ana@example.com", invite, people.Credential{PasswordHash: hash, Passkeys: []people.Passkey{passkey}}); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	reset, err := identity.NewLinkToken()
	if err != nil {
		t.Fatalf("reset token: %v", err)
	}
	if _, err := opened.ReplaceLink("ana@example.com", people.LinkReset, reset); err != nil {
		t.Fatalf("reset link: %v", err)
	}
	handler := admitted(t, Gate{Door: stubDoor{caller: identity.Caller{Admin: true}}, People: opened})
	recorded := do(t, handler, http.MethodGet, "/api/people", "")
	if recorded.Code != http.StatusOK {
		t.Fatalf("book = %d %s", recorded.Code, recorded.Body.String())
	}
	body := recorded.Body.String()
	for _, secret := range []string{
		hash, identity.HashLinkToken(reset), identity.HashLinkToken(invite), reset, invite,
		"password_hash", `"hash"`, `"credential_id"`, `"public_key"`, "cred-secret", "pub-secret",
	} {
		if strings.Contains(body, secret) {
			t.Errorf("the book answer carries %q: %s", secret, body)
		}
	}
	if !strings.Contains(body, `"has_password":true`) || !strings.Contains(body, `"kind":"reset"`) {
		t.Errorf("the book answer lost its credential metadata: %s", body)
	}
}

// A person asking for the book is refused: the install's list is the admin's (ADR 0032 §5).
func TestAPersonCannotReadTheBook(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	handler := admitted(t, Gate{Door: stubDoor{caller: identity.Caller{Email: "ana@example.com"}}, People: opened})
	if refused := do(t, handler, http.MethodGet, "/api/people", ""); refused.Code != http.StatusForbidden {
		t.Errorf("a person read the book: %d %s", refused.Code, refused.Body.String())
	}
}

// `can_create` is the install's answer to "may this person lead a room": the admin always may, a member only
// when the record says so (ADR 0034 §3).
func TestOnlyAMemberWhoseRecordAllowsItMayMakeARoom(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	server := &Server{gate: Gate{People: opened}}
	as := func(caller control.Caller) *http.Request {
		request := httptest.NewRequest(http.MethodPost, "/api/workspaces", nil)
		return request.WithContext(withCaller(context.Background(), caller))
	}
	if recorder := httptest.NewRecorder(); !server.mayMakeRoom(recorder, as(control.Caller{Admin: true, Email: "me@example.com"})) {
		t.Errorf("the admin could not make a room: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := httptest.NewRecorder(); !server.mayMakeRoom(recorder, as(control.Caller{Email: "ana@example.com"})) {
		t.Fatalf("a member who may make rooms was refused: %d %s", recorder.Code, recorder.Body.String())
	}
	if _, err := opened.SetCanCreate("ana@example.com", false); err != nil {
		t.Fatalf("narrow: %v", err)
	}
	if recorder := httptest.NewRecorder(); server.mayMakeRoom(recorder, as(control.Caller{Email: "ana@example.com"})) {
		t.Error("a member whose record says no made a room")
	} else if recorder.Code != http.StatusForbidden {
		t.Errorf("status = %d, want 403", recorder.Code)
	}
}

// The state answers the two install-level questions the interface asks: am I the admin (show People), and may I
// lead a room (show Create). Both come from the book, which control cannot read (ADR 0002, 0034 §3).
func TestTheStateSaysWhoMayMakeRooms(t *testing.T) {
	opened := book(t)
	if _, err := opened.Claim("me@example.com", "Me"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := opened.Add("ana@example.com", "Ana"); err != nil {
		t.Fatalf("add: %v", err)
	}
	ctl := control.New(control.Options{Workspace: control.Workspace{Name: "house", Kind: control.KindRoom}})
	server := &Server{gate: Gate{People: opened}}

	member := server.stateOf(ctl, control.Caller{Email: "ana@example.com"}, "")
	if member.Admin || !member.Can.MakeRoom {
		t.Errorf("a new member: admin %v, make room %v", member.Admin, member.Can.MakeRoom)
	}
	if _, err := opened.SetCanCreate("ana@example.com", false); err != nil {
		t.Fatalf("narrow: %v", err)
	}
	member = server.stateOf(ctl, control.Caller{Email: "ana@example.com"}, "")
	if member.Can.MakeRoom {
		t.Error("a member whose record says no may still make a room")
	}
	admin := server.stateOf(ctl, control.Caller{Admin: true, Email: "me@example.com"}, "")
	if !admin.Admin || !admin.Can.MakeRoom {
		t.Errorf("the admin: admin %v, make room %v", admin.Admin, admin.Can.MakeRoom)
	}
}
