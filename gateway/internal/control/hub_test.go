package control

import (
	"slices"
	"strconv"
	"sync"
	"testing"

	"github.com/marcelowa/acornd/gateway/internal/protocol"
)

// The update hub on its own, with no Control and no worker. Each test is one of the reasons the
// hub has three roads instead of one queue: events queue, views coalesce, and the state is a
// signal.

func newTestHub() *updateHub {
	hub := &updateHub{}
	hub.prepare()
	return hub
}

func signalled(signal <-chan struct{}) bool {
	select {
	case <-signal:
		return true
	default:
		return false
	}
}

func viewFrame(conversationID string, seq int64) protocol.Frame {
	return protocol.Frame{Type: "view", ConversationID: conversationID, Seq: seq, Value: []byte(`{"seq":` + strconv.FormatInt(seq, 10) + `}`)}
}

// A client that reads nothing loses the middle of a run, never its end. Its event queue drops the
// oldest frame when full, and the view that says the run ended does not go through that queue at
// all: the signal is raised and the cache holds it.
func TestHubASlowClientLosesTheMiddleNeverTheEnd(t *testing.T) {
	hub := newTestHub()
	slow, _ := hub.subscribe("a")

	for index := range subscriberQueue + 5 {
		hub.publish(protocol.Frame{Type: "auth", AuthID: "flow", ID: string(rune('A' + index))})
		hub.publish(viewFrame("a", int64(index%9)+1))
	}
	hub.publish(protocol.Frame{Type: "auth", AuthID: "flow", ID: "last"})
	hub.publish(viewFrame("a", 9))

	if len(slow.Frames) != subscriberQueue {
		t.Fatalf("queue holds %d frames, want it full at %d", len(slow.Frames), subscriberQueue)
	}
	queued := make([]protocol.Frame, 0, subscriberQueue)
	for len(slow.Frames) > 0 {
		frame := <-slow.Frames
		if frame.Type == "view" {
			t.Fatal("a view travelled through the event queue")
		}
		queued = append(queued, frame)
	}
	if queued[0].ID == "A" {
		t.Error("the oldest event survived a full queue; the middle should have gone")
	}
	if newest := queued[len(queued)-1]; newest.ID != "last" {
		t.Errorf("newest queued event = %q, want the last one", newest.ID)
	}
	if !signalled(slow.View) {
		t.Fatal("the slow client was never told its view moved")
	}
	if signalled(slow.View) {
		t.Error("views did not coalesce: a second signal was waiting")
	}
	if view, found := hub.cachedView("a"); !found || view.Seq != 9 {
		t.Errorf("the cached view is %+v (found %v), want the run's end at seq 9", view, found)
	}
}

// A state change while a view is waiting must not replace it, and the view must not swallow the
// state: they are two channels so that neither can push the other out.
func TestHubAStateChangeWhileAViewIsQueued(t *testing.T) {
	hub := newTestHub()
	client, _ := hub.subscribe("a")

	hub.publish(viewFrame("a", 1))
	hub.announce("busy")
	hub.publish(viewFrame("a", 2))
	hub.announce("idle")

	if !signalled(client.View) {
		t.Error("the queued view signal was lost to a state change")
	}
	if !signalled(client.State) {
		t.Error("the state change was lost behind a queued view")
	}
	if signalled(client.State) || signalled(client.View) {
		t.Error("a signal did not coalesce")
	}
	if len(client.Frames) != 0 {
		t.Errorf("signals leaked into the event queue: %d frames", len(client.Frames))
	}
	if view, _ := hub.cachedView("a"); view.Seq != 2 {
		t.Errorf("cached seq = %d, want the newest view", view.Seq)
	}
	if hub.stale("idle") {
		t.Error("the state just announced reads as stale")
	}
	if !hub.stale("busy") {
		t.Error("a state other than the announced one reads as current")
	}
}

// A conversation's events and views stay in that conversation. An event with no conversation, a
// login step, is for everyone.
func TestHubRoutesByConversation(t *testing.T) {
	hub := newTestHub()
	inA, _ := hub.subscribe("a")
	inB, _ := hub.subscribe("b")

	hub.publish(protocol.Frame{Type: "submission", ConversationID: "a", Status: "done"})
	hub.publish(protocol.Frame{Type: "secret", ConversationID: "a"})
	hub.publish(viewFrame("a", 1))
	if len(inA.Frames) != 2 || len(inB.Frames) != 0 {
		t.Errorf("conversation events reached a=%d b=%d, want 2 and 0", len(inA.Frames), len(inB.Frames))
	}
	if !signalled(inA.View) || signalled(inB.View) {
		t.Error("a view woke the wrong conversation")
	}

	hub.publish(protocol.Frame{Type: "submission", Status: "done"})
	hub.publish(protocol.Frame{Type: "auth", ConversationID: "a"})
	if len(inA.Frames) != 4 || len(inB.Frames) != 2 {
		t.Errorf("shared events reached a=%d b=%d, want 4 and 2", len(inA.Frames), len(inB.Frames))
	}
}

// The first watcher of a conversation is what asks the worker to attach, and the last one out is
// what lets it detach. A late joiner starts from the cached view.
func TestHubCountsWatchersPerConversation(t *testing.T) {
	hub := newTestHub()
	hub.publish(viewFrame("a", 3))

	one, first := hub.subscribe("a")
	if !first {
		t.Error("the first watcher of a was not reported as first")
	}
	if one.Initial == nil || one.Initial.Seq != 3 {
		t.Errorf("a late joiner's initial view = %+v, want seq 3", one.Initial)
	}
	two, first := hub.subscribe("a")
	if first {
		t.Error("the second watcher of a was reported as first")
	}
	if two.ID == one.ID {
		t.Error("two subscribers got one id")
	}
	if ticket := hub.ticket(); ticket == one.ID || ticket == two.ID {
		t.Errorf("ticket %d collides with a subscriber id", ticket)
	}
	none, _ := hub.subscribe("b")
	if none.Initial != nil {
		t.Error("a conversation with no view yet handed out an initial one")
	}
	if !testHubWatching(hub, "a") || testHubWatching(hub, "c") || !hub.attached() {
		t.Error("watching or attached disagree with the subscriptions")
	}
	if got := hub.watched(); !slices.Contains(got, "a") || !slices.Contains(got, "b") || len(got) != 2 {
		t.Errorf("watched = %v, want a and b", got)
	}

	if key, watched, empty := hub.release(one.ID); !watched || key.conversation != "a" || empty {
		t.Errorf("first release = %+v watched=%v empty=%v, want a with a watcher left", key, watched, empty)
	}
	if key, watched, empty := hub.release(two.ID); !watched || key.conversation != "a" || !empty {
		t.Errorf("last release = %+v watched=%v empty=%v, want a and empty", key, watched, empty)
	}
	if key, watched, empty := hub.release(two.ID); watched || key != (viewKey{}) || empty {
		t.Errorf("a second release of one id = %+v watched=%v empty=%v, want nothing", key, watched, empty)
	}
	if got := hub.watched(); len(got) != 1 || got[0] != "b" {
		t.Errorf("watched after release = %v, want only b", got)
	}
	hub.release(none.ID)
	if hub.attached() {
		t.Error("attached with nobody subscribed")
	}
}

// A cached view is copied out: the frame a client holds is not the cache, and the cache is not the
// frame the worker sent.
func TestHubCachedViewIsACopy(t *testing.T) {
	hub := newTestHub()
	sent := protocol.Frame{Type: "view", ConversationID: "a", Seq: 4, Value: []byte(`{"x":1}`), Acornd: []byte(`{"by":"me"}`)}
	hub.publish(sent)
	sent.Value[0] = 'X'

	view, found := hub.cachedView("a")
	if !found || string(view.Value) != `{"x":1}` || string(view.Acornd) != `{"by":"me"}` {
		t.Fatalf("cached view = %s %s (found %v)", view.Value, view.Acornd, found)
	}
	view.Value[0] = 'Y'
	if again, _ := hub.cachedView("a"); string(again.Value) != `{"x":1}` {
		t.Errorf("changing a read view changed the cache: %s", again.Value)
	}
	if hub.seq("a") != 4 || hub.seq("none") != 0 {
		t.Errorf("seq = %d and %d, want 4 and 0", hub.seq("a"), hub.seq("none"))
	}
	if _, found := hub.cachedView("none"); found {
		t.Error("a conversation with no view has a cached one")
	}
}

// Publishing never waits for a client. Many publishers and a client that never reads finish, and
// with -race (in CI) this is where a send outside the lock would show.
func TestHubPublishNeverBlocksOnAStalledClient(t *testing.T) {
	hub := newTestHub()
	stalled, _ := hub.subscribe("a")
	var group sync.WaitGroup
	for worker := range 8 {
		group.Go(func() {
			for index := range 200 {
				hub.publish(protocol.Frame{Type: "auth", ID: "step"})
				hub.publish(viewFrame("a", int64(worker+index%2)))
				hub.announce("s")
				extra, _ := hub.subscribe("a")
				hub.release(extra.ID)
			}
		})
	}
	group.Wait()
	if len(stalled.Frames) != subscriberQueue || !signalled(stalled.State) || !signalled(stalled.View) {
		t.Errorf("the stalled client holds %d frames; its signals should be up", len(stalled.Frames))
	}
}

// A lazy desktop client and an old browser tab can watch the same conversation together:
// each mode has its own cache, wakeup and watcher count, and one mode's view never replaces
// the other's.
func TestHubSeparatesPagedAndLegacyViews(t *testing.T) {
	hub := newTestHub()
	legacy := protocol.Frame{Type: "view", ConversationID: "a", Seq: 1, Value: []byte(`{"entries":[1,2]}`)}
	paged := protocol.Frame{Type: "view", ConversationID: "a", Seq: 2, Pages: true, Value: []byte(`{"entries":[2],"before":1}`)}
	hub.publish(legacy)
	hub.publish(paged)

	old, firstOld := hub.subscribe("a")
	if !firstOld || old.Initial == nil || old.Initial.Seq != 1 || string(old.Initial.Value) != `{"entries":[1,2]}` {
		t.Fatalf("legacy subscriber initial = %+v first=%v, want seq 1 legacy view", old.Initial, firstOld)
	}
	lazy, firstLazy := hub.subscribe("a", true)
	if !firstLazy || lazy.Initial == nil || lazy.Initial.Seq != 2 || lazy.Initial.Pages != true || string(lazy.Initial.Value) != `{"entries":[2],"before":1}` {
		t.Fatalf("paged subscriber initial = %+v first=%v, want seq 2 paged view", lazy.Initial, firstLazy)
	}
	if !lazy.Pages || old.Pages {
		t.Fatalf("subscription modes = legacy %v paged %v", old.Pages, lazy.Pages)
	}
	if _, found := hub.cachedView("a"); !found {
		t.Fatal("legacy cached view went missing")
	}
	if got, found := hub.cachedView("a", true); !found || got.Seq != 2 {
		t.Fatalf("paged cached view = %+v found=%v, want seq 2", got, found)
	}
	if got := hub.seq("a"); got != 2 {
		t.Errorf("seq = %d, want the higher of both modes (2)", got)
	}

	// A later paged view wakes only the lazy watcher; a later legacy view wakes only the old one.
	hub.publish(protocol.Frame{Type: "view", ConversationID: "a", Seq: 3, Pages: true, Value: []byte(`{"entries":[3]}`)})
	if signalled(old.View) {
		t.Error("a paged view woke the legacy watcher")
	}
	if !signalled(lazy.View) {
		t.Error("a paged view did not wake the paged watcher")
	}
	hub.publish(protocol.Frame{Type: "view", ConversationID: "a", Seq: 4, Value: []byte(`{"entries":[1,3]}`)})
	if !signalled(old.View) {
		t.Error("a legacy view did not wake the legacy watcher")
	}
	if signalled(lazy.View) {
		t.Error("a legacy view woke the paged watcher")
	}
}

// The last watcher of one mode detaches that mode's worker attachment; another mode still
// watching keeps the conversation attached, and its own attachment count is independent.
func TestHubCountsWatchersPerMode(t *testing.T) {
	hub := newTestHub()
	legacy, first := hub.subscribe("a")
	if !first {
		t.Fatal("first legacy watcher was not first")
	}
	paged, first := hub.subscribe("a", true)
	if !first {
		t.Fatal("the first paged watcher was not first even though only legacy was watching")
	}
	secondPaged, first := hub.subscribe("a", true)
	if first {
		t.Fatal("a second paged watcher was reported as first")
	}

	key, watched, empty := hub.release(paged.ID)
	if !watched || key.conversation != "a" || !key.pages || empty {
		t.Fatalf("first paged release = %+v watched=%v empty=%v, want a paged watcher left", key, watched, empty)
	}
	if !testHubWatching(hub, "a") || !hub.attached() {
		t.Error("the conversation should still be watched by legacy and the other paged client")
	}
	key, watched, empty = hub.release(secondPaged.ID)
	if !watched || key.conversation != "a" || !key.pages || !empty {
		t.Fatalf("last paged release = %+v watched=%v empty=%v, want paged empty", key, watched, empty)
	}
	if !testHubWatching(hub, "a") {
		t.Error("releasing paged watchers detached the legacy watcher too")
	}
	key, watched, empty = hub.release(legacy.ID)
	if !watched || key.conversation != "a" || key.pages || !empty {
		t.Fatalf("legacy release = %+v watched=%v empty=%v, want legacy empty", key, watched, empty)
	}
	if testHubWatching(hub, "a") || hub.attached() {
		t.Error("after both modes left, the conversation is still watched")
	}
}

func testHubWatching(hub *updateHub, conversationID string) bool {
	return slices.Contains(hub.watched(), conversationID)
}
