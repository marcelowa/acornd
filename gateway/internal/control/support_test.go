package control

import (
	"context"
	"errors"
	"testing"
)

// A bundle is the room owner's or an install admin who is in the room. A guest is in the room
// and can read it, but the machine's logs and process groups are not the room's to give; owning
// the install is not membership, so an admin outside the room gets the same not-found as one
// asking for a room that does not exist (ADR 0032 §4, ADR 0034 §1).
func TestSupportBundleIsTheOwnersAct(t *testing.T) {
	control := New(Options{
		Workspace: Workspace{
			Name: "room",
			Path: t.TempDir(),
			Kind: KindRoom,
			Members: []Member{
				{Email: "owner@example.com", Role: RoleOwner},
				{Email: "guest@example.com", Role: RoleGuest},
				{Email: "invited-admin@example.com", Role: RoleGuest},
			},
		},
		DataDir: t.TempDir(),
	})
	for _, test := range []struct {
		name   string
		caller Caller
		ok     bool
		want   error
	}{
		{"owner", Caller{Email: "owner@example.com"}, true, nil},
		{"the admin invited to the room", Caller{Admin: true, Email: "invited-admin@example.com"}, true, nil},
		{"the admin outside the room", Caller{Admin: true, Email: "admin@example.com"}, false, ErrNoWorkspace},
		{"guest", Caller{Email: "guest@example.com"}, false, ErrNotAllowed},
		{"stranger", Caller{Email: "nobody@example.com"}, false, ErrNoWorkspace},
	} {
		t.Run(test.name, func(t *testing.T) {
			preview, err := control.SupportPreview(context.Background(), test.caller)
			if test.ok {
				if err != nil {
					t.Fatalf("preview: %v", err)
				}
				if preview.Workspace != "room" || len(preview.Files) == 0 {
					t.Fatalf("preview = %+v", preview)
				}
				found := false
				for _, file := range preview.Files {
					if file.Name == "workspace/state.json" {
						found = true
					}
				}
				if !found {
					t.Fatalf("a console bundle should carry the live state: %+v", preview.Files)
				}
				return
			}
			if !errors.Is(err, test.want) {
				t.Fatalf("want %v, got %v", test.want, err)
			}
		})
	}
}

// The rail only offers a bundle on a room the caller can open: owning the install does not make
// somebody a member of another person's room (ADR 0034 §1), so the console route would 404.
func TestSupportIsOfferedOnlyOnRoomsTheCallerCanOpen(t *testing.T) {
	room := Workspace{Name: "room", Path: t.TempDir(), Kind: KindRoom, Members: []Member{{Email: "owner@example.com", Role: RoleOwner}}}
	views := ViewsFor([]Workspace{room}, Caller{Admin: true, Email: "admin@example.com"}, nil)
	if len(views) != 1 || views[0].CanAdminister {
		t.Fatalf("the admin is not in this room: %+v", views)
	}
	views = ViewsFor([]Workspace{room}, Caller{Email: "owner@example.com"}, nil)
	if len(views) != 1 || !views[0].CanAdminister {
		t.Fatalf("the owner runs this room: %+v", views)
	}
}
