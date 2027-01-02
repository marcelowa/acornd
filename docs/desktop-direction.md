# Desktop console — direction

The console as a desktop app. Storybook in `frontend/` is the mock and review surface (rules in
`frontend/.storybook/README.md`, ADR 0049); the old HTML mocks were removed. This document settles
the direction. Once the desktop app exists, it replaces `design.md` for the
console shell. `design.md` and ADR-0016 still describe the shipped web UI.

## What it is

A desktop client for one or more acornd installs (gateways). The gateway and worker stay on the
machine that runs them. The app talks to the active gateway over HTTP and SSE and keeps a
client-side list of saved gateways, with each device session cookie in the Mac Keychain (service
`dev.acornd.console.session`, key `session:<gateway id>`; ADR 0044). Old `gateway:<id>` install-token
items in `dev.acornd.console` are never read or deleted.

The operator is one technical person. The console must show: which session is working, what the
model saw and did, what it cost, and how to step in (stop, steer, queue). Multi-user rooms and
shared installs come later with the same screens.

Rules that hold everywhere:

- The transcript is a list of entries, not blocks invented by the client.
- Show only what the gateway stores. No folder paths, no branch names, no sizes the client did
  not receive.
- A session is called a session.
- Every control names the route behind it.
- Product copy stays in the product: labels, values, states, errors, and one short line before a
  destructive click (T16). No explanatory copy inside the product or a mock.
- Actions the worker cannot do are not offered. There is no retry, edit or undo.

## The shell

One console window, `1440 × 900` at the desk.

- **Titlebar**: macOS traffic lights, window title `acornd — <session>`.
- **Menubar**: `acornd`, `Edit`, `Window`, `Help`.
  - `acornd`: About, Settings ⌘,, Hide, Hide Others, Show All, Quit ⌘Q.
  - `Edit`: Undo, Redo, Cut, Copy, Paste, Select All. The native Edit menu is required on macOS
    for the standard text shortcuts to work in webview inputs.
  - `Window`: Minimise, Zoom, Full Screen, Close window, window list.
  - `Help`: Keyboard shortcuts ⌘/.
- **Rail** (left, 256 px):
  - Workspace bar at the top. Click opens the workspace popover: switch workspace, New workspace,
    Manage workspaces.
  - Search field (⌘F), then the `Archived N` filter chip when archived sessions exist. The chip shows
    archived sessions only and is off by default.
  - Session rows grouped by day: `Today`, `Yesterday`, `Mon 8 Dec`. Age is relative while the
    session is from today (`2m`, `1h 12m`), clock time once older (`18:11`, `09:22`).
  - A row carries: state dot, title, age, cost. Every session row starts at the same edge, subagent sessions included.
  - Row hover kebab: Rename, Compact… (with entry count), Archive, then Stop run when a run is live.
  - `New session` pinned at the bottom.
- **Transcript** (center column, fills the available width with side padding):
  - Entries in order: user message, assistant text, thinking, tool call, tool result, notice.
  - Message actions: one row per entry, bottom right, on hover: `Copy`, `Fork`. Right-click opens
    the same. Fork calls `POST .../conversations/{id}/fork` with `at` = entry id. New session is
    titled `Fork of <title>`, copies the parent bindings, drops subagents.
  - Tool and code blocks carry `Copy` in their header.
  - Tool states: running (accent dot, elapsed), done quiet (one row, command truncated), done open
    with `N more lines`, failed (red border, red output, diagnostics count).
  - Thinking: folded to one row with a line count, or open. Italic, hairline left border.
  - Images ride in the user entry as thumbnails with name and size.
  - A stopped run leaves the worker's notice: `<name> stopped the run`.
  - Another conversation's message carries sender name, kind (`task`, `report`, `send`) and the
    source session title.
  - A shared room shows the author name above the bubble. A personal room shows none.
  - Provider error: the `errorMessage` in red, `Copy` only.
- **Inspector** (right, toggle ⌘I):
  - Run: state, started, elapsed, engine, worker pid.
  - Usage: input, output, cost, bar, context.
  - This session: runs ok/failed, subagents, files touched.
- **Composer** (bottom of the transcript column):
  - Attachments as chips inside the card: name, size, remove ×. `Attach` button in the bar.
  - Slash list from `GET .../commands`: workspace commands and builtins `/compact`, `/clear`.
  - Three chips show the session choices: agent · model · effort. Model and effort share one
    popover (filter field, scrolling provider groups, effort pinned below). Agent has its own
    popover. Choosing pins the field to this session via `POST .../conversations/{id}/agent`.
    `Reset to defaults` clears the pin.
  - Idle: send arrow. Live run: `Stop` in the bar; typing swaps the arrow for `Queue` (`followUp`)
    and `Steer` (`steer`).
  - Queued messages sit in a slim row above the composer, cancel ×.
  - Saved drafts restore text and files with a `draft · HH:MM` stamp (`POST .../draft`). Sending
    clears the draft for its author.
  - Mid-run prompts sit above the composer, not in the transcript: secret request (name,
    description, hosts, scope `This workspace` / `Install`, value, `restart required` tag) and
    provider sign-in (device code, URL, waiting, cancel).
- **Statusbar**: gateway switcher on the left (state dot, gateway name, connection state, caret),
  workspace; runs; today's cost; clock. Clicking the gateway opens a popover above the statusbar:
  saved gateways (name, address, state, check on the active one), then `Connect gateway…` and
  `Manage gateways…`.
- **Gateways**: one active gateway at a time; switching is app-wide, clears the old sessions while
  it connects and replaces the view once `GET /api/session` answers. Offline switches show a strip
  with `Retry` and `Gateways…`. Settings, Workspaces and Runs follow the active gateway and put
  its name in the title bar (`Settings — coding`).
- **Other windows and surfaces**:
  - Workspaces window: real workspace list and engines from the gateway; create, rename, engine,
    network and sandbox switches, members, support preview and bundle download, forget. Kind is
    shown from the stored record; no folder paths.
  - Settings window (⌘,): real Defaults scope chain (effective values and origins, install and
    workspace edits), Models & providers, Agents with resolved layers, Secrets, People, Account,
    Devices, Remote access and Updates. Nine panes, left list, right detail.
  - Runs window (⌥⌘R): real running conversations across started workspaces from `GET /api/runs`
    (stored title, workspace, updated time, model, cost, tokens; no invented command, duration
    or history), workspace filter and search.
  - Gateways window: saved gateways on the left with active/offline states; detail with name,
    address + Check, session stored in Keychain (Replace token…), signed-in email, Switch, Forget
    gateway. Connect gateway… opens the form: name, address, email/password, invite/reset code,
    or install-token break-glass; errors keep the server's 401 sentence or show `No answer from
    this address`. Setup opens the claim flow.
  - Command palette (⌘K): sessions, actions, workspaces; arrow keys, enter, esc.
  - Keyboard shortcuts sheet (⌘/).
  - Onboarding windows: Connect, Claim, Remote access, Connect a provider, Allow models.
  - Tray popover and notifications; the window can be closed while runs continue.

## Screens

| Letter | File | What it settles |
|---|---|---|
| A | `a-inspector.html` | Shell: rail + transcript + inspector + composer (direction picked) |
| C | `c-runs.html` | Runs window, notification, tray |
| D | `d-console.html` | Console with rail age rules |
| E | `e-switcher.html` | Workspace popover on the rail head |
| F | `f-workspaces.html` | Workspaces window |
| G, G2 | `g-menu.html`, `g2-actions.html` | Session menu, rename, fork entry point, archived filter |
| H, I | `h-compact.html`, `i-compact-ways.html` | Compact dialog, its three entry points |
| J–M | `j-settings.html` … `m-agents.html` | Settings: Defaults, Models, four panes, Agents |
| N, O | `n-composer.html`, `o-running.html` | Composer at rest, composer while running |
| P, P2 | `p-picker.html`, `p2-agent-picker.html` | Model + effort popover, agent popover |
| Q | `q-prompts.html` | Secret prompt, provider sign-in prompt |
| R | `r-actions.html` | Entry actions: Copy, Fork, bottom right |
| S | `s-tools.html` | Tool shapes: running, quiet, folded, failed |
| T | `t-blocks.html` | Images, thinking, stopped notice, author, sender, error |
| U–X | `u-*`, `v-*`, `w-*`, `x-*` | Onboarding: connect, claim, provider, models, empty states |
| Y | `y-remote.html`, `y2-remote-states.html` | Remote access, optional |
| Z | `z-palette.html`, `z2-palette-states.html` | Command palette |
| AA | `aa-menus.html`, `aa2-menus.html` | The three menus |
| BB | `bb-shortcuts.html` | Shortcuts sheet |
| CC | `cc-shell.html` | Tray, notifications, worker stopped, update strips |
| DD | `dd-draft.html` | Saved draft |
| EE | `ee-gateway-switch.html`, `ee2-gateways.html`, `ee3-gateway-states.html` | Gateway switcher, Gateways window, connect and switch states |
| Palette | `pal-teal.html` | Slate + teal |

## Journeys

1. **First open.** Connect window asks for install address, then email/password, passkey where
   available, or install-token break-glass. `GET /api/session` answers setup, email, signedIn,
   verified. Setup true opens Claim; a claimed install asks for a sign-in.
2. **Claim (fresh install).** Setup code, admin email, name, password (optionally a passkey on
   HTTPS or localhost). `POST /api/setup/claim` records the first admin, hands over rooms made
   before the claim, sets the 180-day device session cookie. The code stops working once an admin
   exists.
3. **Onboarding steps, all skippable after claim.**
   - Remote access: Cloudflare API token, `Check the token`, zone + hostname, `Make the tunnel`
     (`/api/remote/preview`, `/apply`), then `Open the door` (`/api/remote/enable`, restart).
   - Connect a provider: OAuth code in place or API key prompt (`/providers/login`, auth frames,
     `/auth/answer`, `/auth/cancel`).
   - Allow models: toggles per provider, `Allow all`, default model. Nothing is allowed until the
     admin names it (`PUT /api/providers/allowlist`, `POST /api/defaults/model`).
4. **First session.** The install's personal workspace exists on first run. Empty rail says `No
   sessions yet` with one `New session` button (`POST .../conversations`). The session is `New
   conversation` until the first prompt names it.
5. **A run.** Type, attach files, pick agent/model/effort, send. A live tool shows dot and elapsed.
   `Stop` aborts. Typing with a live run offers `Queue` or `Steer`. Mid-run secrets and sign-ins
   ask above the composer. A finished run notifies if the window is not focused.
6. **Review and branch.** Hover an entry for `Copy` and `Fork`. Compact folds old entries into one
   summary note after a dialog that shows entries and turns folded. Archive removes a session from the
   rail; the `Archived N` chip brings it back.
7. **Settings.** Window with panes, scope order: install default, workspace override, session pin.
8. **Keyboard.** ⌘K palette, ⌘F search, ⌘N new session, ⌘I inspector, ⌘, settings, ⌘/ shortcuts,
   ⌘. stop run, ⌥⌘R runs, ⇧⌘W workspaces.

## Routes

Every action maps to an existing route:

| Action | Route |
|---|---|
| State, stream | `GET /api/workspaces/{ws}/state`, `GET .../stream` |
| New session | `POST .../conversations` |
| Select, rename, archive | `POST .../select`, `.../rename`, `.../hide` |
| Fork | `POST .../fork` with `at` |
| Compact | `POST .../compact`, `POST .../compact-preview` |
| Prompt, stop | `POST .../messages` (`whenBusy`: `steer`, `followUp`, `reject`), `POST .../abort` |
| Draft | `POST .../draft` |
| Attachment | `POST .../attachments` (100 MB per file, 20 files / 500 MB per message) |
| Pin agent/model/effort | `POST .../agent` |
| Secret request answer | `POST .../conversations/{id}/secrets/{request}` |
| Provider login | `POST .../providers/login`, `.../auth/answer`, `.../auth/cancel` |
| Models and allowlist | `GET /api/providers/catalog`, `PUT /api/providers/allowlist`, `POST .../defaults/*` |
| Workspaces | `GET/POST /api/workspaces`, `.../update`, `.../remove`, `.../members`, `.../support/*` |
| Runs | `GET /api/runs` (running conversations across started workspaces) |
| People | `GET/POST /api/people`, `.../invite`, `.../reset`, `.../sessions/revoke`, `.../revoke`, `.../restore`, `.../models`, `.../can_create` |
| Secrets | `/api/secrets`, `/api/workspaces/{ws}/secrets`, rotate, delete |
| Agents | `GET .../agents`, `POST .../agents/reload` |
| Remote access | `GET /api/remote`, `POST .../preview`, `/apply`, `/enable`, `/check` |
| Updates | `GET /api/update/status`, `POST /api/update/check`, `/apply`, `/restart`, `/rollback`, `/settings` |
| Session | `GET/POST/DELETE /api/session`, `POST /api/session/token`, `POST /api/session/verify`, `/api/session/devices`, `/api/account/*`, `POST /api/setup/claim`, `POST /api/links/redeem` and passkey begin/finish routes |
| Gateways | client-side saved list; session cookie in Keychain service `dev.acornd.console.session`; connect/check/switch calls `GET /api/session` then `POST /api/session`; switch opens the SSE stream on the active gateway |

Not offered because the worker has no call for them: retry, edit, undo, rewind.

## States

- **Empty install**: personal workspace, no sessions, `New session`.
- **New session**: title `New conversation`, empty transcript, focused composer.
- **No provider connected**: strip `No provider connected` with `Connect a provider`; composer
  dimmed; chips `general` and `No model`.
- **No model allowed**: strip `No model allowed` with `Choose models`; composer dimmed.
- **Worker stopped**: strip `Worker stopped` plus the worker error; statusbar `worker stopped`.
- **Update**: strip `Update vX available` with `Notes` and `Install`, then `installed` with
  `Restart`.
- **Workspace opening / failed**: status, stage and error from the workspace record (F).
- **Archived sessions**: off by default; on shows archived rows only, with `unarchive`.
- **Compact**: dialog lists entries folded, turns, tokens in context, one note; nothing deleted.
- **Queue**: queued message row above the composer with cancel ×.
- **Mid-run prompt**: above the composer, no modal, nothing added to the transcript.
- **Draft**: composer restores text and files with a `draft · HH:MM` stamp.
- **Tray**: running, finished, needs you, update ready; window can be closed while runs continue.

## Visual system

**Slate + teal.** Cool blue-gray neutrals, teal accent.

| Token | Dark | Light |
|---|---|---|
| bg | `#101418` | `#f4f6f8` |
| chrome | `#141a1f` | `#e9eef2` |
| panel | `#161d23` | `#ffffff` |
| rail | `#11161b` | `#eff3f6` |
| raised | `#202a33` | `#f3f6f9` |
| line | `#2b3742` | `#cfd9e0` |
| line-soft | `#1e2830` | `#e2e9ee` |
| fg | `#eaf1f6` | `#14202a` |
| fg-dim | `#a8b7c4` | `#4a5a66` |
| fg-faint | `#7f91a1` | `#65747f` |
| accent | `#2fb8a6` | `#0e7c70` |
| accent-fg | `#07211d` | `#ffffff` |
| ok | `#4fbf8a` | `#2f8a5c` |
| warn | `#d9a441` | `#a4681a` |
| err | `#e2685f` | `#b4453f` |
| info | `#6aa9e9` | `#3f6bbd` |

- Type: Inter for UI, JetBrains Mono for commands, paths, model names, numbers. Sizes follow
  desktop conventions, not mock-screenshot scale: 15 px for transcript text, 14 px UI chrome
  (rail, buttons, inputs, composer), 13 px table cells and labels, 12 px meta, 11 px uppercase
  section labels. Nothing below 11 px. Line height 1.4 for UI, 1.6 for reading text.
- Density: rail 272 px, inspector 284 px, 26-36 px rows, 30-32 px controls. These are the sizes
  desktop developer tools use at 1:1 (macOS body text is 13 pt; Linear, VS Code and Xcode sit at
  13-14 px UI, 15-16 px reading text).
- Borders: hairlines are 0.5 CSS px (one physical pixel on Retina) for separators, cards and
  table rows; interactive controls keep a 1 px border. Focus uses a 1 px accent line plus a soft
  ring. Faint text sits at 4.5:1 or better on panels so small meta stays readable.
- Text rendering: bundled Inter and JetBrains Mono, grayscale smoothing
  (-webkit-font-smoothing: antialiased), normal kerning, no synthetic weights (400 / 500 / 600),
  ligatures off in code.
- Shape: 5-7 px radii on controls, 9-12 px on cards, windows and popovers.
- Glyphs are CSS/drawn shapes, not an icon font: dots for state, triangle carets, kebab dots,
  cross for add, arrows for send.
- Accent is reserved for live state, selection, primary action and focus ring.

## Stack

**Tauri v2** (Rust shell, system webview) with a **TypeScript + React** view layer (Vite), CSS
custom properties for tokens, **Vitest** + Testing Library for component tests, and
**Playwright WebKit** for visual regression. Shell tests use `cargo test`.

Why Tauri v2:

- **Mobile uses the same shell and view.** Tauri v2 ships iOS and Android targets: the Rust core
  (gateway client, token handling, SSE) is shared and the view runs in the mobile webview. The
  desktop spike keeps desktop-only code (menus, tray) behind `#[cfg(desktop)]` and starts from the
  `mobile_entry_point` layout, so the mobile app is a target, not a rewrite.
- **The transcript is the hard part, and the browser engine already solved it.** Entry blocks are
  DOM components: paragraphs, code blocks, tool output, images, thinking, notices. Text layout,
  selection, copy, IME and accessibility come from the engine. A new block kind is a new
  component plus fixtures. Long lists use a virtualized list when needed.
- **UI testing and visual regression are mature.** Vitest and Testing Library cover components
  and interactions headless. Playwright's WebKit engine matches WKWebView closely enough to
  baseline snapshots, dark and light. Storybook stories and Playwright snapshots are the review
  surface; the old HTML mock screenshots are gone.
- **Tokens are plain CSS custom properties.** The slate + teal table above lives in one
  `tokens.css`; dark and light are two blocks. No raw colours outside it.
- **Rust core separate from the view.** `desktop/core` is a plain crate: gateway HTTP + SSE,
  session cookie credentials, parsed wire JSON. It tests against a loopback fake gateway with
  `cargo test`, and the same crate compiles into the mobile app.
- **Native pieces come from Tauri plugins.** Notification, tray and menus; overlay titlebar keeps
  native traffic lights. The device session token lives in the OS keychain service
  `dev.acornd.console.session` under `session:<gateway id>`; old `gateway:<id>` install-token items
  in `dev.acornd.console` are never read or deleted (ADR 0044).

What it costs:

- The view is HTML/CSS in the system webview. Tauri is not Electron (no bundled Chromium), but it
  is still a webview. The earlier "no web UI" rule was dropped for this reason.
- The shell is Rust, a third language after Go and TypeScript. The core crate is small and has
  no UI code.
- Webviews differ by OS (WKWebView, WebView2, WebKitGTK, iOS WKWebView, Android WebView).
  Playwright WebKit approximates WKWebView; a macOS smoke pass covers the rest. OS WebKit
  updates can move pixels, so bundle fonts, fix sizes and keep a small pixel tolerance.
- Mobile layout and interaction (touch, safe areas, keyboard) are not designed yet.

Runner-up:

- **Wails v3** (Go shell + same webview view layer): same frontend and testing story, and keeps
  the shell in Go. Rejected because Wails is desktop-only; the mobile app would need Tauri or a
  second shell.

Rejected:

- **Fyne** 2.8: 29k stars, native Go canvas, good golden-image tests. But selectable rich
  transcripts, hover rows and anchored popovers are much more work, and matching the approved design
  is harder.
- **Gio**: native immediate-mode Go, small ecosystem and testing tooling.
- **GPUI** 0.3: great raw performance and `gpui-component` 1.0, and Discord picked it. Pre-1.0 with
  breaking changes; UI testing and screenshot comparison are not first class; no mobile target.
- **iced** 0.14: `iced_test` simulator and snapshots are good, but the rich transcript and IME
  still need building in Rust; no mobile target.
- **egui** 0.38 / **Slint** 1.19: weaker typography (egui); GPLv3 or commercial license (Slint).
- **SwiftUI / AppKit**: best Mac-only polish and XCUITest; Mac-only and a separate language.
- **Electron**: bundles Chromium, heavy; Claude and Slack pay that cost only because they started
  as web clients.

Who else uses what (checked December 2026):

- **Slack**: Electron (4.52 on Mac runs Electron 44 with Chromium 152; the UI is the React web
  client loaded from Slack's servers). It never left Electron.
- **Discord**: rewriting desktop and mobile around a shared Rust core; desktop UI in GPUI. In
  testing with users, not shipped yet. Early reports claim far less RAM and faster loads.
- **ChatGPT**: native per platform. The macOS app is Swift/SwiftUI with OS integrations; the
  Windows app is native too.
- **Claude**: Electron. The desktop app wraps the web UI and bundles the local agent features.

## Engineering patterns

### Transcript

The transcript is the part that will change most, so it gets the narrowest seams:

1. **Wire to view model.** One adapter (`src/wire.ts`) turns gateway `WireView` entries into
   `EntryView` values: blocks, author, sender, stopped notice, error, timestamp. Components never
   read transport JSON. Adapter tests run against recorded gateway JSON frames.
2. **Blocks.** An entry is a list of blocks: `Paragraph`, `Code`, `ToolCall`, `ToolResult`,
   `Thinking`, `Image`, `Notice`, `Error`. One component per block kind.
3. **Registry.** A map from block kind to component. A new block kind adds a type, a component
   and snapshot fixtures. The transcript column changes only if layout changes.
4. **Entry frame.** Copy and Fork sit on the entry frame, not inside blocks. A block declares
   whether its header carries its own `Copy` (tools, code).
5. **Long transcripts.** Use a virtualized list (for example TanStack Virtual). Block components
   stay the same.
6. **Fixtures.** Save real view frames (one long tool turn, a fork, a stopped run, an error, an
   image turn, a shared-room turn, a compacted turn) under `desktop/testdata/`. They drive
   adapter tests, component tests and snapshots.

### Components and tokens

- `frontend/src/styles/tokens.css`: palette (the table above), spacing scale, radii, type scale,
  shadows.
  No colour literals outside this file.
- `frontend/src/components/`: `Button`, `Chip`, `Dot`, `Tag`, `Kbd`, `Input`, `Select`, `Popover`, `Menu`,
  `Tooltip`, `Dialog`, `Scrollbar`, `Row`. Screens compose components; components take variants
  and state, never raw colours.
- `frontend/src/styles/`: Tailwind CSS v4 + shadcn `base-nova` on Base UI (`@base-ui/react`), mapped
  to the Slate + teal tokens. Components use shadcn/Base UI primitives; Radix is not used in the
  desktop app. Storybook in `frontend/src/stories/` draws every component and screen state, dark
  and light, and is the catalogue and review source (`frontend/.storybook/README.md`).
- Transcript pages: the live view carries only the newest window; older entries come from a
  page route on demand, and the view keeps only loaded pages. See `docs/desktop-plan.md`.

### The Rust shell

- `desktop/core` is a plain crate: HTTP + SSE to the gateway (`reqwest` blocking), session
  cookie credentials, error mapping, parsed wire JSON. `snapshot` and `subscribe`; tests against
  a loopback fake gateway with `cargo test`. The webview never holds the install token or session
  cookie.
- `desktop/src-tauri` wires it to the view: Tauri commands and events (`snapshot`, `connect`,
  `subscribe`, `send`, `stop`, `fork`, `compact`, `hide`, `draft`, `set_agent`, ...). One command
  per route in the table above, no UI logic. Desktop-only menus and tray sit behind
  `#[cfg(desktop)]` so mobile builds use the same crate.
- Stores the gateway list and active address in app config and each device session token in the
  OS keychain service `dev.acornd.console.session` under `session:<gateway id>`; the install
  token is only exchanged at login and never stored.
- Wire contract tests decode the recorded gateway JSON fixtures in both Rust and TypeScript.

### Automated regression testing

Layers, cheap to slow:

1. **Rust core tests** (`cargo test -p acornd-core`): gateway client, SSE parsing, frame merge
   (seq gaps, reconnect), bearer token handling, error mapping. Shell logic for queue and steer,
   draft stamp echo, picker pin/reset and route mapping joins them as the commands land.
2. **Wire contract tests**: Rust and TypeScript adapter tests over recorded gateway JSON. A refresh
   script (`desktop/scripts/fetch-fixtures.sh` or a gateway test that writes them) keeps fixtures
   equal to real gateway responses. Wire drift fails here, not in the UI.
3. **Frontend unit tests** (`vitest`): reducers, view-model adapter, palette filter, formatters
   (age, cost, tokens).
4. **Component and interaction tests** (Vitest + Testing Library): click by role/text, type,
   press keys; assert DOM and callbacks. Journeys: first open, send, queue, steer, stop, fork,
   compact dialog, archive/unarchive, pin model, restore draft, palette jump.
5. **Visual regression** (Playwright WebKit): baselines for every gallery component state and for
   a short list of screen states, dark and light. Rules for determinism:
   - fonts bundled in the app assets (Inter, JetBrains Mono), no system font fallback
   - fixed viewport and device scale factor
   - animations off, frozen clock, fixed scroll position
   - pixel compare with a small tolerance; CI keeps baseline PNGs and uploads diff images on
     failure
6. **Native smoke** on macOS: real Tauri window opens, the three menus fire, tray icon appears,
   notification shows, session stored. Manual or a small script; not pixel-compared.

CI:

- Linux job runs `cargo test -p acornd-core`, `vitest`, and Playwright WebKit snapshots (headless).
- macOS job builds the Tauri app and runs the native smoke checks.
- Mobile targets build on their own runners once the view has a phone layout.
- Repo targets: the gateway and worker stay on `make check` / `make test`. The desktop gets
  `make desktop-check` (frontend build, vitest, Playwright, cargo test) and `make desktop-gallery`.

The gallery is the single place to review visuals. A visual change updates its snapshot
baselines in the same commit; a change that only moves pixels by accident fails the job.

## Spike

One Tauri v2 desktop window with mock data, plus the test seams proved early:

- shell: rail, transcript sample (user bubble, text, tool block, thinking), composer with three
  chips and popovers, ⌘K palette
- dark and light from `tokens.css`
- transcript block components driven by a recorded JSON fixture
- Rust core tests (fake gateway: connect, stream frames), one Vitest interaction test (type, send,
  assert), one Playwright WebKit snapshot per theme
- manual checks: native menus, tray, notification; composer selection, paste, undo, IME
- verify the Tauri pieces we rely on: overlay titlebar with native traffic lights, tray,
  notification, capability file; desktop code behind `#[cfg(desktop)]` for the mobile entry point
