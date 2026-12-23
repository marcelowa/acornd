package e2e

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/layout"
	"github.com/marcelowa/acornd/gateway/internal/sessions"
)

// A guest is a member of one room and not its owner: they speak in the conversations it already has, and the
// routes that change the room or its conversations refuse them. The table is tested in control; this is the
// proof that every handler asks it (ADR 0034 §4). A guest signs in through acornd's own session cookie — no
// Cloudflare assertion and no address proves anybody.
func TestAGuestSpeaksAndCannotChangeTheRoom(t *testing.T) {
	t.Parallel()
	notSandbox(t)
	var adminSession, guestSession string
	s := start(t,
		withSetup(func(t *testing.T, s *system) {
			book := `{"people":[
  {"email":"admin@example.com","name":"Admin","role":"admin","state":"active"},
  {"email":"ana@example.com","name":"Ana","role":"member","state":"active","can_create":true}]}`
			if err := os.WriteFile(filepath.Join(s.DataDir, "people.json"), []byte(book), 0o600); err != nil {
				t.Fatalf("write the book: %v", err)
			}
			store, err := sessions.Open(layout.Sessions(s.DataDir))
			if err != nil {
				t.Fatalf("open sessions: %v", err)
			}
			if _, adminSession, err = store.Create("admin@example.com", sessions.ClientWeb, "Admin"); err != nil {
				t.Fatalf("admin session: %v", err)
			}
			if _, guestSession, err = store.Create("ana@example.com", sessions.ClientWeb, "Guest"); err != nil {
				t.Fatalf("guest session: %v", err)
			}
		}),
	)

	admin := s.client()
	admin.session = adminSession
	admin.createWorkspace("house")
	if status, body := admin.postStatus("/api/workspaces/house/members", map[string]string{"email": "ana@example.com"}); status != http.StatusOK {
		t.Fatalf("the owner invited the guest: %d %s", status, body)
	}
	conversation := admin.create("house")

	guest := s.client()
	guest.session = guestSession
	base := "/api/workspaces/house"
	refused := []struct {
		name string
		path string
		body any
	}{
		{"create a conversation", base + "/conversations", nil},
		{"fork the conversation", base + "/conversations/" + conversation.ID + "/fork", map[string]string{"at": "1"}},
		{"hide the conversation", base + "/conversations/" + conversation.ID + "/hide", map[string]bool{"hidden": true}},
		{"rename the conversation", base + "/conversations/" + conversation.ID + "/rename", map[string]string{"title": "mine now"}},
		{"change the model", base + "/conversations/" + conversation.ID + "/agent", map[string]string{"provider": "faux", "modelId": "faux-1"}},
	}
	for _, test := range refused {
		t.Run(test.name, func(t *testing.T) {
			if status, body := guest.postStatus(test.path, test.body); status != http.StatusForbidden {
				t.Errorf("a guest was allowed to %s: %d %s", test.name, status, body)
			}
		})
	}

	// And the part a guest is for: speaking in the conversation the room already has.
	if status, body := guest.postStatus(base+"/conversations/"+conversation.ID+"/messages", map[string]string{"text": "hello"}); status != http.StatusAccepted {
		t.Errorf("a guest could not speak: %d %s", status, body)
	}
}
