# Desktop plan — real gateway to basic chat

Status: slices 1-8 implemented 2026-12-17; happy flow, onboarding, session actions, drafts, RTL, optimistic send, queue/steer, attachments/images (100 MB per file, 500 MB per message), tool depth, real inspector, and real Workspaces / Settings / Runs windows done; Mac smoke pending for slices 4-8. Own login and device sessions landed later (ADR 0044, 2026-12-24): desktop stores a session cookie in keychain slot `session:<gateway id>` under `dev.acornd.console.session`, never reads old `gateway:<id>` items, and passkeys are unavailable on desktop; where this slice history says install token or older setup flow, ADR 0044 and `desktop/README.md` are current. The next architecture direction across desktop, iOS/Android Tauri and gateway web, with work packages for agents, is in `docs/multi-platform-plan.md`; P3-P8 completed 2026-12-19, the frontend lives at root `frontend/` and old `ui/` is retired. This file remains the desktop slice history. Plan proposed 2026-12-16. Direction: `docs/desktop-direction.md`. Current mock and review
surface: Storybook in `frontend/` (rules in `frontend/.storybook/README.md`, ADR 0049); the old
HTML mocks were removed. Spike: `desktop/` (Tauri v2 + Rust core + React view).

The goal is to reach the basic happy flow first:

**install gateway → provider and allowed models → open a session → type a message → read the reply**

Every slice below is a small end-to-end change. Each slice ships:

- the Rust client/command, the view code and the real routes behind it;
- automated checks: Rust tests against a loopback fake gateway, Vitest, Playwright
  snapshots (fixture stays for the browser preview and visual tests);
- a smoke test on the Mac against a real gateway;
- updated `desktop/README.md` and `docs/desktop-direction.md` when behaviour changes;
- a new spike tarball until `desktop/` lands in git.

No slice leaves a screen half wired in the Tauri app. The browser preview keeps the
recorded fixture (`?preview=1`); inside Tauri the fixture is never used as a fallback.

## Stack (pinned latest, 2026-12-16)

- **View**: React 19.3.1, React DOM 19.3.1, TypeScript 7.0.2 strict (T1-T4 plus
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), Vite 8.4.4,
  `@vitejs/plugin-react` 6.3.1, oxlint 1.98.0 / oxfmt 0.83.0.
- **UI system**: Tailwind CSS 4.3.5 + `@tailwindcss/vite` 4.3.5; shadcn 4.24.1 `base-nova`
  style using Base UI (`@base-ui/react` 1.9.0), `class-variance-authority` 0.7.1, `cn` 0.5.2,
  `lucide-react` 1.93.0, `tw-animate-css` 1.5.0. **No Radix in the desktop app.** Latest shadcn
  defaults to Base UI; the retired old `ui/` is gone.
- **Theme**: Tailwind theme variables map to the Slate + teal tokens in `src/styles/tokens.css`;
  no shadcn default theme and no colour literals outside the token file. New shadcn components
  live in `frontend/src/components/ui/`; the old spike primitives are temporarily in
  `src/components/primitives.tsx` and are replaced as screens move.
- **Shell**: Tauri 2 (`@tauri-apps/api` 2.13.0, `@tauri-apps/cli` 2.13.1), Rust core in
  `desktop/core`.
- **Tests**: Vitest 5.1.2, Testing Library 16.3.3, jsdom 31.3.0, Playwright 1.66.0 (WebKit on
  Mac, Chromium on Linux CI), plus Rust tests and the Go gateway suites.

## Transcript loading

ADR 0010 records that each view frame carries the whole transcript and names the limit: a
121-entry conversation is about 270 KB and a running turn emits about ten frames a second.
`worker/src/views.ts` currently makes it worse: before publishing it loops over every
`earlier` marker and loads the rest of the conversation, so opening or reconnecting to a long
session fetches and sends the whole transcript.

The new pattern (new ADR before code; it replaces the whole-frame part of ADR 0010):

1. **Live view = newest page only.** A view frame carries the newest entries (50 by default,
   100 max), the `before` cursor, `seq` and live documents (run, partial output, usage). It never
   preloads older pages.
2. **Older pages are a separate read.** A worker command and gateway route return one page
   before a cursor (`conversation.entries` with bounds/cursor), e.g.
   `GET /api/workspaces/{ws}/conversations/{id}/entries?before=<entryId>&limit=50`, with entries
   and the next cursor/`hasMore`. Nothing loads the whole conversation into the gateway or view.
3. **View keeps what it loaded.** The transcript store merges the latest window with pages,
   opens on the newest page, loads an earlier page when the top is near (or on `Load earlier`),
   keeps the scroll anchor when prepending, and bounds memory. Rendering is virtualized with
   `@tanstack/react-virtual`; virtualization is for drawing, paging is for data.
4. **Reconnect stays small.** Reconnect asks only for what is after the newest known entry; when
   it fits the window it appends only those entries, otherwise it receives the newest window and
   a gap the view fills from the page route. No reconnect sends the whole transcript.
5. **Paged frames are the default.** The stream/attach option chooses paged mode for the desktop
   client; the retired old `ui/` compatibility mode is gone. The wire fixture and Go/Rust/TS
   contract tests cover the paged mode.

Tests for this pattern: a 500+ entry conversation proves the first frame holds only the newest
page (payload bound), the page request fetches one page at a time, scrolling loads earlier pages
without a scroll jump, reconnect sends only the missed window, and the loaded DOM stays bounded.

## Slices

### 1. Connect to a real gateway and open transcripts lazily (size L)

**You can:** open the app, enter a gateway address and install token, and see that
gateway's real workspaces and session list. Opening a session shows its newest transcript
page read-only; scrolling up loads earlier pages from the gateway on demand. The token
goes into the Mac Keychain; restarting restores the connection. Bad token, unreachable
address and SSE disconnect show real states.

- Worker + gateway: implement the transcript paging pattern above (stop preloading every
  earlier page, add the page route/command; the old `ui/` compatibility mode was retired in P8). Add the
  long-session tests and update protocol fixtures in Go, Rust and TS in one change.
- Extend `acornd-core` with session check, workspace list, workspace state, entry pages
  and a streaming SSE loop with reconnect. Keep all HTTP outside the UI layer.
- Tauri state: one active client, background stream emitting events to the view.
  Commands stay thin; testable logic lives in `acornd-core` plus a credential store
  trait (Keychain on macOS, in-memory in tests).
- Replace the Tauri path in `api.ts` (`invoke("snapshot")` fixture) with real commands;
  map real workspace/session/transcript state through `wire.ts`.
- Connect form calls the real session routes; keep the error text as the gateway
  writes it. Fix the auth decision here: install token as `Authorization: Bearer`,
  and test what `GET /api/session` returns with it. Setup codes and claim wait for
  slice 5.

**Checks:** loopback fake gateway covers auth, 401 text, state, SSE frames, paging,
disconnect/reconnect; long-session test proves only one page is requested and sent at
open; journey opens a long session, scrolls to load earlier pages; Mac smoke against the
`coding` gateway over Tailscale.

### 2. Save and switch gateways (size M)

**You can:** keep several gateways, switch between them from the status bar or the
Gateways window, check, replace token and forget. Switching is app-wide; the old view
is cleared while connecting. Settings, Workspaces and Runs follow the active gateway.

- Persist the gateway list (id, label, address) in the app config folder; store each
  token in the Keychain by gateway id. No tokens in the config file or local storage.
- Real commands for add/update/remove/check/switch/replace token. Switching tears down
  the old SSE stream and opens the new one; cancel any late frames from the old id.
- Remove the spike rules (`studio`, `unreachable`, token `wrong`); every state now
  comes from a real request or stream error.
- Connect form adds a gateway and triggers a real switch.

**Checks:** two fake gateways, one offline and one with a rejected token; tests for
stream teardown and cross-window events; Mac smoke switching between two instances.
Depends on slice 1. Critical path to chat skips this slice; it can also run in parallel
with slice 3 once the command contract is fixed.

### 3. Providers and models (size L)

**You can:** open Settings → Models & providers, see real providers and model catalog,
connect a provider (API key prompt and OAuth device flow), allow models, and set the
default model and thinking level. The composer is blocked until a model is allowed.

- Wire provider state from workspace state, provider catalog, allowlist and defaults
  routes.
- Provider login: start login, follow `device_code`, `auth_url`, `prompt`, `progress`,
  `done`, `error` frames on the active stream, answer secret prompts and cancel.
- Allowlist and default writes update the console's chip/picker data on the next state
  frame. Agents stay as read/choice from state; full Agents pane waits for slice 8.
- If this slice grows, split after "read + allow + default" and before "OAuth login";
  API-key login is enough for the first happy flow.

**Checks:** fake gateway auth frames for API key, OAuth, prompt, done, error, cancel;
Vitest for allowlist/default; Mac smoke connecting one real provider and allowing a
model.

### 4. Simple chatting — happy flow complete (size L)

**You can:** pick a workspace and session (or New session), type a message and send it;
the assistant reply streams into the transcript; Stop aborts; reload/reconnect returns
to the same transcript. Works with the real allowed model and defaults.

- Real workspace switch, conversation create/select, messages doc and view mapping
  from the gateway state.
- Stream frames update the open transcript and session list; state frames update
  header/inspector values that already exist.
- Composer sends plain text to `.../messages` with the resolved model/agent/thinking;
  live run shows Stop (`POST .../abort`). Model/agent/effort chips read real defaults
  and allowed lists; pins wait until slice 6.
- Errors stay visible as the worker/gateway wrote them.

**Checks:** fake gateway emits state + view frames for a run (start, assistant text,
tool entry, finish, stopped, failed); unit tests for the wire adapter; Playwright
snapshot of transcript states still uses the fixture; Mac smoke sends a real prompt and
reads the real answer.

At the end of this slice the basic happy flow works end to end on the Mac.

### 5. First-run onboarding (size L)

**You can:** start with no saved gateway, connect a fresh install using its setup
code, claim the admin account, optionally set up remote access, connect a provider and
allow models (reusing slice 3), or skip optional steps and land on the right empty or
blocked state.

- Resolve setup-code auth: claim with `POST /api/setup/claim`; either persist the
  session cookie in the Keychain for the Rust client or use the install token path
  chosen in slice 1, whichever the gateway supports cleanly for a desktop client.
- Wire remote access preview/apply/enable/check; short errors from the
  gateway.
- Empty console and blocked composer states come from real workspace state.

**Checks:** fresh fake gateway for setup/claim states and errors (401 wrong code, 400
bad email, 409 already claimed); Mac smoke on a fresh local install.

### 6. Session actions and saved drafts (size M)

**You can:** rename and archive sessions, use the Archived filter, fork at a message,
compact (preview then apply), pin agent/model/effort per session and reset to defaults,
and restore/send drafts.

- Wire the session menu, message actions (Copy, Fork with `at`), compact preview/apply,
  draft save/clear and per-session pins to the existing routes.
- Archived filter uses the gateway's hidden state.

### 7. Composer while running and transcript depth (size M–L)

**You can:** send follow-up and steer messages while a run is live, see queued rows and
cancel them, add/remove attachments and images, open thinking and tool blocks, and see
notices, author names and provider errors. Inspector shows real run and usage values.

- Queue (`followUp`), Steer (`steer`), Stop placement, queued row cancel.
- Attachments via `/attachments`; upload/remove chips; image thumbnails.
- Transcript adapter for every wire entry kind: user, assistant, thinking, tool and
  tool result (running, done, open, failed, diagnostics), notices, compactions,
  resets, another conversation sender, provider errors.
- Real inspector values from state/view.

### 8. Secondary windows with real data (size M each, parallel)

Each window is its own slice once the command and event contract is fixed:

- **8a Workspaces:** list/create/update/kind/engine/sandbox switches/members/support/
  remove.
- **8b Settings panes:** Defaults (real scope chain), Agents trace, Secrets, People,
  Remote access, Updates.
- **8c Runs:** real run table and filters from the gateway state. Verify whether the
  gateway has a cross-workspace runs answer first; if not, derive only what is stored
  and change the mock if needed.

### 9. Shell finish and release (size M–L)

> Superseded in scope by `docs/multi-platform-plan.md`: one view on Tauri desktop, Tauri mobile
> (iOS + Android) and gateway-served web, with compact/wide shells, single frontend build and
> agent work packages P1–P9. Keep this section as the desktop slice history.

**You can:** use menus, shortcuts, tray and notifications with real actions; check and
apply updates; install a signed and notarised Mac app. Mobile layout is a separate pass
on the same view.

- Wire menu events to real actions, tray menu, run-finished notifications, update
  status/apply/restart.
- Packaging, app id, icon, version from the build, signing and notarisation.
- Mobile/phone layout and touch targets after the desktop flow is stable.
- The old `ui/` console was replaced by `frontend/` in P8.

## Testing and change confidence

**Journeys are the first class.** Every slice adds or changes Playwright journey tests for
the user-visible path; a bug fix starts with a failing journey. Unit tests cover rules
under the journeys; contract tests hold the wire.

1. **Journey suite (primary)**: Playwright drives the built React app through a
   `DesktopBridge` seam. In production that seam is Tauri invoke/events. In journeys it is
   a test bridge talking to either:
   - a deterministic fake gateway replaying wire fixtures and scripted SSE frames (every
     check; covers connect/switch, errors, offline, paging, provider login, send/stream,
     stop, reconnect, session actions, onboarding); or
   - the real Go gateway with `ACORND_DEV_PROVIDER=1` on the host engine for the happy path
     (connect -> provider/models -> new session -> send -> reply -> stop) on Linux CI and
     the Mac smoke.
2. **Rust core tests**: auth, routes, SSE reconnect, paging, command argument/result shapes
   against a loopback fake gateway; credential store with an in-memory implementation.
3. **Go/worker tests**: transcript paging, window bounds, cursor pages, reconnect/gap,
   legacy full-history mode; fixtures written by Go and read by Rust and TS.
4. **Frontend unit/component tests** (Vitest + Testing Library): adapter, reducers, form
   rules, keyboard and focus.
5. **Visual regression**: every gallery component state plus key screen states, dark and
   light, with fonts bundled and frozen clock; updated for each UI slice.
6. **Native smoke on Mac**: build the Tauri app; connect Keychain, open secondary windows,
   menus, tray and notification. Run before each slice is called done.

**Gates:** `make desktop-check` (typecheck, lint, format check, Vitest, Rust core, fake
gateway journeys, visual snapshots) must pass on every change. `make desktop-e2e` runs the
real gateway happy-path journey and Go worker/gateway tests. CI runs both on Linux; the Mac
smoke runs before a spike tarball is announced. A slice is not done until its journeys and
checks are green.

## Dependency order

```
1 real gateway ──► 2 gateway switching ──► 3 providers/models ──► 4 simple chat ✅ happy flow
       │                                          │
       └──────────────────────────────────────────┴──► 5 onboarding
                                                      6 session actions
                                                      7 composer live + transcript depth
                                                      8a/8b/8c windows
                                                      9 shell + release
```

Critical path to a working chat: **1 → 3 → 4**. Slice 2 is approved UI and small, so
do it after 1 unless chat is wanted sooner; it can run in parallel with 3 once the
gateway command contract exists.

## Where Herdr agents fit

Use a Herdr agent only when the work is decoupled and only the result is needed:

- after slice 4, **8a Workspaces**, **8b Settings panes** and **8c Runs** can run in
  separate panes once the command/event contract and shared types are fixed;
- journey test suites for isolated screens, visual-snapshot updates, fixture generation and
  the later mobile pass can be delegated after the bridge contract is fixed;
- do not delegate slices 1–4 core wiring: they share the Rust client, Tauri state,
  stream events and wire types, so they stay in one pane.
