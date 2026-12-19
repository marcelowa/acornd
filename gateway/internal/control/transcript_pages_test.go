package control

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
)

// Paged and legacy subscribers on one conversation ask the worker for separate attachments
// and read separate cached views. The worker is only asked to attach the first time a mode
// has a watcher, and only detached when that mode's last watcher leaves.
func TestPagedAndLegacySubscriptionsUseSeparateWorkerAttachments(t *testing.T) {
	worker := newFakeWorker()
	worker.answer["policy"] = map[string]any{"canAsk": true}
	control := controlWithWorker(t, worker)
	control.active = "other"

	paged, err := control.Subscribe(context.Background(), Caller{}, "7", true)
	if err != nil {
		t.Fatalf("paged subscribe: %v", err)
	}
	var attach protocol.Command
	for _, command := range worker.asked() {
		if command.Type == "attach" {
			attach = command
		}
	}
	if attach.ConversationID != "7" || !attach.Pages {
		t.Fatalf("paged subscribe asked attach %+v, want conversation 7 with pages=true", attach)
	}

	secondPaged, err := control.Subscribe(context.Background(), Caller{}, "7", true)
	if err != nil {
		t.Fatalf("second paged subscribe: %v", err)
	}
	attachCount := 0
	for _, command := range worker.asked() {
		if command.Type == "attach" {
			attachCount++
		}
	}
	if attachCount != 1 {
		t.Fatalf("a second paged watcher asked the worker to attach again: %d attaches", attachCount)
	}

	legacy, err := control.Subscribe(context.Background(), Caller{}, "7")
	if err != nil {
		t.Fatalf("legacy subscribe: %v", err)
	}
	lastAttach := protocol.Command{}
	for _, command := range worker.asked() {
		if command.Type == "attach" {
			lastAttach = command
		}
	}
	if lastAttach.ConversationID != "7" || lastAttach.Pages {
		t.Fatalf("legacy subscribe asked attach %+v, want conversation 7 with pages unset", lastAttach)
	}

	// Each mode caches and serves its own value.
	control.publish(protocol.Frame{Type: "view", ConversationID: "7", Seq: 1, Value: []byte(`{"entries":[1,2]}`)})
	control.publish(protocol.Frame{Type: "view", ConversationID: "7", Seq: 2, Pages: true, Value: []byte(`{"entries":[2],"before":1}`)})
	if got, found := control.CachedView("7"); !found || got.Pages || string(got.Value) != `{"entries":[1,2]}` {
		t.Fatalf("legacy cached view = %+v found=%v", got, found)
	}
	if got, found := control.CachedView("7", true); !found || !got.Pages || string(got.Value) != `{"entries":[2],"before":1}` {
		t.Fatalf("paged cached view = %+v found=%v", got, found)
	}

	// Leaving one paged watcher detaches nothing; the last paged watcher detaches paged only.
	control.Unsubscribe(secondPaged.ID)
	for _, command := range worker.asked() {
		if command.Type == "detach" {
			t.Fatalf("detach sent while one paged watcher remained: %+v", command)
		}
	}
	control.Unsubscribe(paged.ID)
	var detach protocol.Command
	detachCount := 0
	for _, command := range worker.asked() {
		if command.Type == "detach" {
			detach = command
			detachCount++
		}
	}
	if detachCount != 1 || detach.ConversationID != "7" || !detach.Pages {
		t.Fatalf("last paged watcher sent detach %+v count=%d, want pages=true", detach, detachCount)
	}
	// The legacy watcher still holds its attachment.
	for _, command := range worker.asked() {
		if command.Type == "detach" && !command.Pages {
			t.Fatalf("legacy was detached when only paged watchers left: %+v", command)
		}
	}
	control.Unsubscribe(legacy.ID)
	lastDetach := protocol.Command{}
	for _, command := range worker.asked() {
		if command.Type == "detach" {
			lastDetach = command
		}
	}
	if lastDetach.ConversationID != "7" || lastDetach.Pages {
		t.Fatalf("last legacy watcher sent detach %+v, want pages unset", lastDetach)
	}
}

// The remembered fallback stays attached in legacy mode (ADR 0010), but a paged attachment
// exists only while a lazy client watches it, so its last watcher detaches it even when it is
// the active conversation.
func TestPagedAttachmentDetachesEvenOnTheActiveConversation(t *testing.T) {
	worker := newFakeWorker()
	worker.answer["policy"] = map[string]any{}
	control := controlWithWorker(t, worker)
	control.active = "7"
	paged, err := control.Subscribe(context.Background(), Caller{}, "7", true)
	if err != nil {
		t.Fatal(err)
	}
	control.Unsubscribe(paged.ID)
	found := false
	for _, command := range worker.asked() {
		if command.Type == "detach" && command.ConversationID == "7" && command.Pages {
			found = true
		}
	}
	if !found {
		t.Fatalf("last paged watcher on the active conversation did not detach paged: %+v", worker.asked())
	}
}

// Entries reads one page through the worker, defaults to 50, caps at 100 and rejects a bad
// cursor before asking the worker.
func TestEntriesDefaultsCapsAndValidatesTheCursor(t *testing.T) {
	worker := newFakeWorker()
	worker.answer["entries"] = map[string]any{
		"entries": []map[string]any{
			{"id": 11, "kind": "acornd.message"},
			{"id": 12, "kind": "pi.assistant"},
		},
		"next":    "11",
		"hasMore": true,
	}
	control := controlWithWorker(t, worker)

	page, err := control.Entries(context.Background(), "7", "", 0)
	if err != nil {
		t.Fatalf("entries: %v", err)
	}
	if len(page.Entries) != 2 || page.Next != "11" || !page.HasMore {
		t.Fatalf("page = %+v, want two entries, next 11 and hasMore", page)
	}
	var first protocol.Command
	for _, command := range worker.asked() {
		if command.Type == "entries" {
			first = command
			break
		}
	}
	if first.ConversationID != "7" || first.Before != "" || first.Limit != 50 {
		t.Fatalf("default entries command = %+v, want conversation 7, no before, limit 50", first)
	}

	if _, err := control.Entries(context.Background(), "7", "12", 1000); err != nil {
		t.Fatalf("capped entries: %v", err)
	}
	var capped protocol.Command
	for _, command := range worker.asked() {
		if command.Type == "entries" {
			capped = command
		}
	}
	if capped.Before != "12" || capped.Limit != 100 {
		t.Fatalf("capped entries command = %+v, want before 12, limit 100", capped)
	}

	beforeCount := len(worker.asked())
	if _, err := control.Entries(context.Background(), "7", "not-an-id", 50); err == nil || !strings.Contains(err.Error(), "before must be an entry id") {
		t.Fatalf("bad cursor error = %v, want refusal", err)
	}
	if len(worker.asked()) != beforeCount {
		t.Error("a bad cursor reached the worker before being refused")
	}

	// An empty entries list is an empty JSON array, never null.
	worker.answer["entries"] = map[string]any{"entries": []any{}, "hasMore": false}
	empty, err := control.Entries(context.Background(), "7", "", 50)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(empty)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(encoded), `"entries":[]`) || strings.Contains(string(encoded), `"next"`) {
		t.Errorf("empty page JSON = %s, want entries [] and no next", encoded)
	}
}
