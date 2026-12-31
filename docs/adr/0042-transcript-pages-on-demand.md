# ADR 0042 — Transcript pages on demand

Status: accepted
Date: 2026-12-16

## Problem

This ADR replaces the "whole transcript in every view frame" part of ADR 0010. ADR 0010
named that limit itself: each frame carried the **whole transcript**. A
121-entry conversation was about 270 KB, and a run emits a frame on every commit — around ten a
second. Under load that is a large payload for every attached client, on every view change.

`worker/src/views.ts` made it worse. On attach it created a `ConversationTranscript` and, before
publishing each view, looped over every `earlier` marker:

```ts
while (merged.items[0]?.kind === "earlier") {
    merged = await transcript.loadEarlier(context);
}
```

So opening a long conversation, or reconnecting to one, fetched every older page from durable and
sent the whole transcript in the first frame. The interface could not show the newest part until
that loop finished.

Durable already gives a view a window over the transcript (default newest 50 entries, dropping its
oldest in one splice to 50 past 100) and exposes the entry just before the window as `before`. It
also has `conversation.entries(query, limit, cursor, context)` for one page of history. The
gateway's `/api/workspaces/{ws}/conversations/{id}/...` routes and the worker's `Command`/`Frame`
protocol already carry the view and the conversation id. What was missing was a way to stream the
window alone and a route to read one older page.

## Decision

### 1. A paged live view is the newest window only

When an attachment asks for paged mode, the worker forwards durable's `ConversationView` as it
comes: `conversation`, `docs`, `entries` (newest 50, max 100) and, when there is an older entry,
`before`. No `ConversationTranscript` merge, no `loadEarlier`, no whole transcript. The view frame
carries `seq`, the value, the `acornd` annotation, and `pages: true` so the gateway can route it
apart from a legacy frame.

The worker's `attach` and `detach` commands take an optional `pages: boolean`. Attachments are
keyed by conversation **and** mode, with their own sequence counter and watch chain, so a legacy
attachment and a paged attachment on one conversation can be live at the same time without one
disposing the other.

### 2. Legacy mode stays the default, for the old browser interface

The retired old `ui/` expected a view's `entries` to hold the whole history. The legacy path
keeps working without a frontend change:

- `attach` without `pages` (or `pages: false`) is the old path. It still pages the history into
  the whole-transcript frame exactly as before. That path is the only place that preloads, and it
  is kept only until the old interface is retired.
- `GET /api/stream` defaults to that legacy mode. Only the explicit query `pages=1` asks for the
  newest-window stream. Any other or absent value keeps legacy mode.
- The flag travels `httpapi.stream` → `control.Subscribe(ctx, caller, conversation, pages)` →
  worker `attach` / `detach`. `Subscription.Pages` tells the stream which cached view to read
  when a view signal fires.

The update hub now keeps one cache, one watcher count and one view wakeup per
`(conversation, pages)` pair. Its existing per-conversation attachment count stays for eviction
and state. A lazy desktop client and an old browser tab can watch the same conversation together:
each gets its own initial cached view and only wakes for frames of its own mode. The remembered
active conversation stays pinned in legacy mode as ADR 0010 chose; a paged attachment is released
when its last watcher leaves, even if it is active, because nothing else is waiting to open it.

### 3. Older pages are a separate one-page read

Worker command:

```json
{ "id": "c1", "type": "entries", "conversationId": "7", "before": "12", "limit": 50 }
```

`before` is optional; absent returns the newest page. `limit` defaults to 50 and caps at 100. The
handler calls durable's `conversation.entries` with a descending query bounded by
`maxEntryId = before - 1` (or no upper bound when `before` is absent), reads `limit` entries, then
reverses them so the answer is oldest-first like a view's `entries`. `page.next` is whether older
entries exist; the cursor returned is the oldest returned entry id. A non-positive or non-numeric
`before` is refused as an error, and a non-positive or missing limit uses 50.

Response, the same shape the gateway route writes:

```json
{
  "entries": [ /* EntryRecord objects, same wire shape as view.value.entries */ ],
  "next": "12",
  "hasMore": true
}
```

`next` is the entry id to pass as `before` for the next older page and is omitted when `hasMore`
is `false`. `entries` is always an array, `[]` when empty. Entry ids are stable, so a cursor stays
valid when newer entries land.

Gateway route, registered under both workspace-scoped and legacy bases like its neighbours:

```
GET /api/workspaces/{ws}/conversations/{id}/entries?before=<entryId>&limit=<n>
GET /api/conversations/{id}/entries?before=<entryId>&limit=<n>
```

The route uses the same door and room-membership rules as the other conversation reads
(`withControl` / `view`): no proof is refused by the door, a caller outside the room gets the
same 404 as a missing room, and there is no admin bypass. A bad `limit` or `before` is a 400
before the workspace opens. Control validates and clamps again before calling the worker, so
direct control callers get the same bounds.

Nothing in the paged path loads the whole conversation into the gateway or the view.

## Alternatives

**Delta or cursor stream instead of a page read.** ADR 0010 suggested sending only entries after a
client cursor. Rejected: it requires the server to remember a per-client cursor and reconcile
first attach, reconnect, compaction, forks and sequence gaps; a frame would stop being a complete
view (S7). Durable already owns the window and the bounded scan, and the window plus a page read
is enough for the interface to merge pages itself. Reconnect still gets a complete newest window
and can fill a gap through the same page route.

**Trim the whole frame in the gateway.** Rejected: the worker would still load and send the whole
history to the gateway on every commit, so the expensive work and the round trip would remain.

**Have the desktop client fetch the full view and keep only a page.** Rejected: the payload and
the worker preload are the problem; filtering after transfer does not remove them.

**Drop legacy mode.** Rejected for this change: the old UI reads whole transcripts, and the task
is to add the lazy path without editing it. An explicit option that defaults to legacy lets both
clients share a workspace.

## Consequences

- A paged first frame carries at most the newest 100 entries, and a normal attach is 50 with a
  `before` cursor. A live run's paged frame is bounded the same way.
- A page request reads one durable page of at most 100 entries. Pages are not cached in the
  gateway; repeated reads go to durable, which is cheap for a bounded scan.
- Legacy stream frames remain whole and heavy until the old interface is replaced. That is the
  known cost of keeping it working unchanged.
- The wire grew optional fields (`pages` on attach/detach and view frames, `before` and `limit` on
  the `entries` command), and the Go fixture test writes the new command and view marker for the
  worker's contract test.
- Tests: `worker/test/protocol.test.ts` (long talk: legacy whole, paged window, paging,
  stable cursor, reconnect), `worker/test/worker.test.ts` (both modes at once, live 100/50 window
  bound), `gateway/internal/control/hub_test.go` and `transcript_pages_test.go` (separate caches,
  counts, worker attach/detach per mode, entries bounds), `gateway/internal/httpapi/entries_test.go`
  (route auth, membership, 400 refusals, route table), and
  `gateway/internal/e2e/transcript_pages_test.go` (stream `pages=1`, legacy stream, page route).
