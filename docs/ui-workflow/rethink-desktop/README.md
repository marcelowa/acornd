# rethink-desktop

> Historical design mocks (2026-12). Own login and device sessions (ADR 0044, 2026-12-24)
> replaced the Cloudflare Access login, eight-character setup code and install-token keychain slot
> shown in some mocks. Current behavior is in the root `README.md` and `ARCHITECTURE.md`.
>
> Storybook in `frontend/` is now the mock and review surface for UI work: see
> `frontend/.storybook/README.md` and ADR 0049. New mocks are React stories under `Changes` or
> `Screens`, not HTML files in this folder; this folder stays as the historical record.

Acornd UI mocks: current wide and compact design surfaces, a side-by-side pairing view, and the
round archive. Nothing here is wired to a gateway and nothing here follows `ui/`: the old rules are
not the baseline for this pass.

```
index.html            current gallery: Wide / Compact / Side by side tabs — open this one
side-by-side.html     redirect alias to index.html#side-by-side
rounds.html           archive index: Rounds 1–9 + Colors
rounds/*.html         archived round pages, old cards and notes preserved
gallery.css           shared styling for the gallery pages
mock/app.css          tokens and layout for the wide mocks
mock/mobile.css       compact phone sheet tokens and layout
mock/*.html           live mocks, openable and resizable
mock/fonts.js         loads Inter, JetBrains Mono and the RTL fallback as FontFace objects
shots/*.png           screenshots at 2x, 1440x900
serve.ts              static server, port 7780
```

Gallery structure:

- `index.html` is the current design gallery only, in three tabs: **Wide**, **Compact** and
  **Side by side** (the default tab). The **Wide** tab groups current wide specs by journey/state
  (Console & transcript; Composer, drafts & prompts; Sessions & actions; Settings; Workspaces &
  runs; Gateways; Onboarding; Shell & system). The **Compact** tab groups the 32 dark-only phone
  sheets by journey (Console and composer; Sheets and prompts; Settings; Workspaces, runs and
  gateways; Onboarding; System states). Top navigation is the three tabs plus Archive; tab hashes
  (`#wide`, `#compact`, `#side-by-side`) are deep-linkable. Clicking any shot focuses it in an
  overlay with Previous / Next / Close controls and ←/→/Esc keys, in all three tabs (Side by side
  focuses a journey row with both columns). `side-by-side.html` redirects to the Side by side tab.
- Clicking **open live mock** from any tab opens the mock with the same previous / count / next / ×
  Gallery controls. From the Wide tab, wide live mocks follow the 41-card Wide order and close to
  `index.html#wide`; from the Compact tab, compact live mocks follow the 32-card Compact order and
  close to `index.html#compact`. From a Side by side row, navigation follows the side-by-side order:
  the row-major sequence of all wide and compact shots (wide shots then compact shots for each
  journey), with its own count and close to `index.html#side-by-side`. All rails stay hidden from
  Playwright screenshots.
- Every current card carries its three-axis label: `wide · mouse/keyboard · desktop host` or
  `compact · touch · mobile host`. The reviewer legend on `index.html` explains the three independent
  axes — layout mode, input capability, host capability — and that wide does not mean mouse and
  compact does not mean phone-only. The “Not mocked yet” note records wide + touch (tablet) and web
  host wide/compact as combinations that still need their own mocks.
- The Side by side tab pairs existing wide and compact shots by journey/state in two columns, with
  both axis labels on every row. Runs shows compact shots and a `wide mock pending` placeholder
  because no wide Runs-window mock exists yet.
- `rounds.html` is the archive index for Rounds 1–9 and Colors, with one-line notes and links to
  `rounds/round-1.html` … `rounds/round-9.html` and `rounds/colors.html`. All old cards, shots and
  reviewer notes are preserved; old live mock links are kept on the archive index. Dropped
  experiments (directions A/B, palettes, D2 rail formats) live only in the archive.

Round 1, directions:

A — Inspector: rail, transcript, facts column. Linear, Xcode, Zed. **Picked**: rail, inspector, composer.
B — Blocks: one block per step, header carries state and cost. Warp, GitHub diff, Postico.
C — Runs: a table of every run plus tray, notification and menu bar. **Picked**: the notification.

Round 2, the picked direction:

D — Console: the rail says how long ago each session moved while it is today, and the clock time once it
is older. Subagents sit under their parent.
D2 — Rail formats: relative, clock, or both, side by side.
E — Switcher: a popover on the rail head, one row per workspace with kind, engine, members and status.
No folder paths anywhere: they are the install's business, not the reader's.
F — Workspaces window: create, rename, sandbox settings, kind, members, support, forget. The folder path
is not shown, and neither is anything the gateway does not store.

Round 3, session actions:

G — Session menu: `···` on a rail row. Rename, Compact with the entry count, Hide, then Stop run (only while running).
G2 — Action states: rename in place, the message menu that carries Fork, and hidden as a filter in the rail head.
H — Compact: a dialog that shows what folds, and points at fork for keeping the original readable.
I — Compact, three ways: the rail row menu, the `···` beside Inspector, and `/compact` in the composer.

`compose.py` rebuilds E, G and H from `d-console.html`; edit the console once. `shot.mjs` crops a
page to its `[data-crop]` element, which is how the state sheets stay short.

Round 4, settings:

J — Settings, Defaults: a separate window; install defaults, the scope chain (install, workspace, session pin),
default sandbox engine with what the machine can run.
K — Models & providers: providers on the left as a filter (plus All providers), models on the right with search,
context, thinking levels and the install allowlist.
L — Secrets, People, Remote access, Updates: the four smaller panes. Secrets shows substitution
locations and format hint/placeholder suggestions.
M — Agents: the list of definitions with layer tags, and one resolved view: delegation, guards, and the
trace of which layer set each field.

Round 5, composer:

N — At rest: attachments as chips inside the card, Attach button, slash list from `GET .../commands`
(custom `/review` plus builtin `/compact`, `/clear`), model chip opens the picker.
O — While running: Stop in the composer bar, a queued message row above it (cancel with ×), and
Queue (`followUp`) / Steer (`steer`) once text is typed. Stop moved out of the live tool card.
P — Model and effort picker: one popover, a filter field for long model lists, provider groups that
scroll, effort pinned below the list. Pinned to the session via `POST .../conversations/{id}/agent`.
P2 — Agent picker: a separate popover. The composer bar shows all three chips: agent, model, effort.
`Reset to defaults` clears the pin back to inherit.
Q — Mid-run prompts in the composer area, not a modal: secret request (name, description, hosts,
substitute in checkboxes, destination summary, query/body warning, format hint and placeholder
suggestions, workspace or every-workspace scope, value, restart tag) and provider sign-in
(device code, URL, waiting).
The pin file is per session, so a changed default never moves a session that chose.

Round 6, transcript:

R — Message actions: one rule for every entry — hover, then Copy and Fork at the bottom right.
A tool or code block keeps its own Copy button in the header. Fork is `POST .../conversations/{id}/fork` with
`at` = entry id; the worker titles it "Fork of <title>", copies the parent bindings and clears subagents.
There is no retry, edit or undo call in the worker.
S — Tool shapes: running, done quiet (one row), done open with "N more lines", failed with a red border,
red output and the diagnostics count from `WireToolSlot.diagnostics`.
T — Blocks and states: image thumbnails in a user turn, thinking folded (line count) or open, the stopped
notice ("<name> stopped the run" from the worker), a room author name, an entry sent by another
conversation (name, kind, source session), and a provider error (`errorMessage`).

Round 7, onboarding:

U — Connect to an install: install address and a token or setup code. GET /api/session answers setup,
owner, email, signedIn; POST /api/session signs in with the install token or the setup code.
U2 — Connect errors: the server's 401 sentence when the token or code is wrong; no answer at the address.
V — Claim the install: code, admin email, name. POST /api/setup/claim; the first admin claims the book
and rooms made before the claim are handed over. The code stops working once an admin exists.
V2 — Claim errors: wrong code (401), bad email (400 from people.Address), already claimed (409).
Y — Remote access (optional): open the door during onboarding — POST /api/remote/preview checks the
Cloudflare token and shows zones and the team domain; choose zone and hostname; Apply makes the door.
Y2 — Remote access states: door made and waiting for the restart (Open the door restarts via
POST /api/remote/enable), then door open with status from GET /api/remote and Check from outside.
W — Connect a provider (optional): state lists providers with authTypes; POST .../providers/login starts a
login and auth frames carry device_code, auth_url, prompt, progress, done, error. Skip is allowed.
W2 — API key prompt (prompt frame type secret, POST .../auth/answer) and the allowlist (optional): nothing is
allowed until the admin names it (PUT /api/providers/allowlist), then a default model
(POST /api/defaults/model). Skip leaves the install on the blocked states in X2.
X — First session: the personal workspace exists on first run; no sessions; POST .../conversations.
X2 — Empty states: new conversation, no provider connected, no model allowed. The composer is disabled
and the strip says which one, with a button to Settings at Models & providers.

Round 8, palette, shell and drafts:

Z — Command palette: ⌘K over any window. Sessions, actions and workspaces in one list; each action
calls the same route as its button. Rail search shortcut is ⌘F from now on.
Z2 — Palette states: filtered by text; no matches.
AA — acornd app menu only: About, Settings…, Hide, Hide Others, Show All, Quit. The menubar is acornd,
Window, Help; every other action lives in the UI or the ⌘K palette.
AA2 — The three menus: acornd, Window (standard), Help (Keyboard shortcuts).
BB — Keyboard shortcuts sheet (⌘/): sessions, composer, windows.
CC — Tray (window closed), notifications (run finished, update available), worker stopped, update
available then restart (POST /api/update/apply, /restart).
DD — Saved draft: text and files restore in the composer with the draft stamp (POST .../draft); sending
clears it; drafts are per person and session.

Round 9, gateways:

EE — Gateway switcher: the status bar left segment is the current gateway and connection state
(`● coding · connected ▾`). Clicking it opens a popover above the status bar: saved gateways
with name, address, state, a check on the active one, then Connect gateway… and Manage gateways…
The list is client-side; the token lives in the Mac Keychain. Only the active gateway holds an
SSE connection. Secondary windows (Settings, Workspaces, Runs) follow the active gateway and
carry its name in the title bar.
EE2 — Gateways window: saved gateways on the left with active or offline state, detail on the
right (name, address, Check, token stored in Keychain with Replace token…, signed-in email from
GET /api/session, Switch, Forget gateway). Connect gateway… opens the same detail with the form.
EE3 — Connect and switch states: connect form (name, address, token or setup code), wrong token
(401 sentence from POST /api/session), no answer, switching (`connecting…` in the status bar
and transcript area, GET /api/session), and offline after switching (strip with Retry and
Gateways…). Switching is app-wide; the old view is replaced while connecting so sessions from
two gateways can never mix. A connect that needs setup opens the existing claim flow for that
gateway.

Picked palette: Slate + teal (dark bg #101418, accent #2fb8a6; light bg #f4f6f8, accent #0e7c70).
The .t-dark and .t-light tokens in app.css carry it; all mocks use it.
Palettes (exploration, dark and light): pal-teal (cool slate + teal), pal-violet (ink + periwinkle),
pal-blue (graphite + blue), pal-green (pitch + mint), pal-cyan (graphite + cyan), pal-mono (graphite +
white), pal-rose (ink + rose), pal-olive (olive + lime). Tokens are scoped under .p-teal / .p-violet /
.p-blue / .p-green so the same .pc crop renders every one.

Archive round pages keep the old links unchanged except for `../shots/` and `../mock/` relative paths. Every control maps to a route that exists today: `GET /api/workspaces`, `POST /api/workspaces`,
`.../update`, `.../remove`, `.../members`, `.../support/*`, and on the session side
`POST .../conversations`, `.../select`, `.../rename`, `.../hide`, `.../fork` (needs `at`), `.../compact`,
`.../compact-preview`, `.../abort`.

Round 10, mobile layout:

M1 — `mob-console.html`: 390x844 phone screens. Console at rest, console while running
(queued row with ×, Stop / Queue / Steer, chips on their own row), and Sessions as a full-screen
screen replacing the rail. Header: sessions button, title and workspace, Inspector chip, session
menu. Composer stays above the home indicator. Round 11 sets every mobile mock to the dark theme.
M2 — `mob-sheets.html`: session menu sheet (Rename, Compact…, Hide, Stop run), model + effort
picker sheet (same contents as P, bottom sheet), and Inspector as a tall bottom sheet (Run,
Usage, This session from stored values).
M3 — `mob-windows.html`: Settings as a pushed screen with real counts, Defaults detail with the
scope chain and single-column controls, and Runs as stacked cards (state, session, workspace,
updated, model, cost, tokens; workspace filters, search, refresh).
M4 — `mob-workspaces.html`: Workspaces list + create, workspace detail (title, engine, network,
sandbox switches, members, support preview/bundle, forget/save), and Gateways list with active
gateway facts and Connect gateway….
M5 — `mob-onboarding.html`: Connect to an install, Claim this install, Connect a provider as
phone forms.
Touch targets: 40px header/actions, 52px sheet rows, 47px settings rows; transcript prose 15px,
UI 13-14px, meta 11.5-12px. No multi-window on phone: Settings, Workspaces, Runs and Gateways are
pushed screens with a back button; popovers and dialogs become bottom sheets. Round 11 below
completes the P0 coverage that round 10 left open (including photo/file picker, keyboard-open
layout, permission and push previews). Tablet widths remain out of scope.

Round 11, mobile P0 completion (26 new sheets, 31 mobile sheets total):

All sheets keep three 390x844 phones inside 406x860 frames on 1440x900. **Dark-only pass**
(2026-12-17): every phone screen uses the `.t-dark` Slate + teal tokens; clicking a gallery image or live link opens the sheet with a floating gallery rail (previous, count, next, × back to gallery; ←/→ and Esc work too) hidden from Playwright shots; the session menu opens under the header ··· button; light tokens stay in
`app.css` for a later pass and are not rendered in the current mobile shots. New state sheets carry
short panel labels only in the dark sheet background; product screens contain only product labels,
values, states and errors. Every screen keeps the status bar and home indicator, and all product
colours come from tokens. The Inspector control is a ScanSearch icon in the header (sheet title remains
`Inspector`). `fonts.js` adds Noto Sans Hebrew as a
fallback only for the RTL sample because Inter has no Hebrew glyphs in this environment.

Coverage map (see `index.html` compact section for every live link and screenshot):

- Console: `mob-console-states` (new/empty, No provider connected, No model allowed),
  `mob-console-live` (Opening stage, Worker stopped, Reconnecting with Retry and a Dismiss
  action error), `mob-console-send` (Sending…, Working…, queued/steer rows and cancelling row),
  `mob-console-files` (uploading/ready/failed/remove chips with the 100 MB error, attachment-only
  send, restored draft stamp with `draft · 14:02`, image thumbnails), `mob-transcript`
  (sender/author/image/RTL/stopped/compaction/reset notices, folded/open/failed tools with
  diagnostics, provider error, long-press action sheet Copy/Fork).
- Sheets and prompts: `mob-sheets-actions` (rename sheet, compact preview 41 entries / 18 turns,
  Hidden screen with Restore), `mob-sheets-input` (agent picker with P2 list, simplified native
  photo/file picker, keyboard-open composer with uploading chip), `mob-sheets-secret` (secret
  request card above composer with substitute in checkboxes and destination summary, answer sheet
  with description/value/hosts/substitute in/query-body warning/destination/placeholder/format hint/scope,
  saved state with restart required).
- Settings: `mob-settings-models` (provider filter, allow switches, device code, API key error),
  `mob-settings-agents-secrets` (Agents list, resolved detail with skills/guards/layer trace,
  Secrets list with substitution locations, format hint/placeholder suggestions, rotate form and delete
  confirmation), `mob-settings-secrets-people` (Add secret sheet with Substitute in checkboxes,
  query/body warning, format hint/placeholder suggestions and sandbox value, People list with inline
  models editor, revoke/restore, Add person sheet),
  `mob-settings-remote` (preview zones and apply error, restart required/Opening…, Check the
  door), `mob-settings-updates` (available/checking, install confirmation with active runs,
  restarting), `mob-settings-states` (Loading…, error strip with Retry, failed update with rollback
  confirmation). Panes share the `PaneLoading`/`PaneErrorStrip` pattern; the states sheet shows it.
- Workspaces: `mob-workspaces-states` (loading, error + Retry, empty), `mob-workspaces-detail`
  (opening/failed/stopped list plus create conflict, guest read-only detail, support preview sheet
  with Share bundle), `mob-workspaces-members` (member add error, member remove error, failed
  workspace detail).
- Runs: `mob-runs-states` (Loading runs…, error + Retry and Refreshing…, empty), `mob-runs-gateways`
  (workspace filter + search no-match; gateway detail/edit/replace token/Check/Forget; connect form
  with Setup required → Claim this install). Subagent row stays in round 10 `mob-windows`.
- Gateways: `mob-gateways-switch` (Connecting, Offline, Unauthorized with Retry and Gateways…).
- Onboarding: `mob-onboarding-remote` (token/zone preview, apply error, restart required with
  Opening… + Check + Forget token, Sign in screen), `mob-onboarding-provider-models` (API key error,
  device code waiting/Cancel sign-in, Allow models + Default model), `mob-onboarding-errors` (wrong
  token, no answer, wrong setup code), `mob-onboarding-errors2` (bad email, already claimed,
  Connected finish).
- Mobile system states: `mob-system-notifications` (notification permission prompt, lock-screen
  preview with type and IDs only, foreground banner), `mob-system-lifecycle` (foreground resume +
  reconnect strip, native share sheet for `acornd-support.tar.gz`, and the Saved to Files state).

Console shell fixes (2026-12-26):

- Wide `ff-rail-controls`: Settings in the rail head beside the workspace switcher; open rail X and closed rail hamburger at the same top-left position; session menu with Rename, Compact…, Secrets, Hide and Stop run, and no Gateways entry. `wide · mouse/keyboard · desktop host`.
- Compact `mob-rail-controls`: console header hamburger and sessions rail X at the same top-left; Settings in the sessions rail; session menu with the same session controls and no Gateways entry. `compact · touch · mobile host`.

Shared conventions: header is sessions button + title/workspace + ScanSearch icon (aria-label `Inspector`) + ··· on console;
pushed screens carry back; bottom sheets carry the grabber and home indicator; touch targets are
40-44px, sheet rows 52px, reading text 15px, UI 12-14px. No screen uses invented counts, paths,
commands, durations or history; errors use the gateway's sentences and fixtures match the desktop
mocks (`GITHUB_TOKEN`, `NPM_TOKEN`, `OPENAI_API_KEY`, `marcelo@waisman.dev`, `sofia@example.com`,
`old@example.com`, `v0.14.2` → `v0.14.4`, `3 runs across acornd, site`).

Open questions for the owner:

1. Push service ownership (D-Open 1): self-hosted APNs/FCM credentials or an acornd relay. The
   lock-screen mock therefore carries only type + IDs (`Run finished` / `Action required`,
   workspace/gateway/conversation IDs) and no message or secret content.
2. Support bundle action label on phone: the round 10 workspace detail and the new support preview
   both say `Share bundle` and then open the native share sheet (`Save to Files` / `Copy` / etc).
   Confirm `Share bundle` over the desktop `Download bundle` word on mobile.
3. Provider login dialog: Settings and Onboarding both reuse the same device-code/API-key sheet;
   confirm method choice (`Sign in` vs `API key`) and `Cancel sign-in` wording.
4. Offline/unauthorized mobile gateway switching is mocked as a full screen with no console header;
   confirm whether the gateway strip should sit under the normal compact header instead.
5. Settings pane loading/error/retry is shown as one shared state sheet (Loading…, error+Retry,
   failed update/rollback) because every pane reuses `PaneLoading`/`PaneErrorStrip`. Confirm
   whether per-pane empty copy is needed.
6. Keyboard-open composer is a simplified iOS keyboard; Android will use its own system keyboard.
   Confirm the 52px sheet rows and 40px controls remain the target sizes on device.
7. Tablet/landscape layouts are still not mocked (P0 is phone only).

## Look at them

```bash
bun serve.ts        # then http://coding.tailed76ef.ts.net:7780/
```

## Redraw after an edit

```bash
bun install                         # playwright, once
bunx playwright install chromium    # the browser, once
bun shot.mjs a-inspector b-blocks c-runs
```

Headless Chromium here needed system libraries it did not have. They are unpacked under
`/tmp/xlibs` and reached with `LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu`.
Re-create that if the browser refuses to start.

`shots/` is regenerated, `index.html` picks it up. Fonts are registered in `fonts.js` instead of
`@font-face`: the headless Chromium here cannot load webfonts over the network.

## The direction

All rounds are settled in `docs/desktop-direction.md`: shell and layout, journeys, routes, states,
colour tokens (slate + teal) and the stack pick (Tauri v2: Rust shell + TypeScript view + Playwright WebKit tests, mobile-ready). This gallery stays as the record.
