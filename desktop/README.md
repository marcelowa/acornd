# acornd desktop

The Tauri v2 desktop shell around the shared view in `frontend/` at the repository root; the
gateway serves the same build at `/`. The direction is `docs/desktop-direction.md`. For current
status see `docs/multi-platform-plan.md` and the 2026-12-19 handover in
`docs/orchestrator-handover.md`.

Tauri v2 is picked over Wails because it targets mobile too (iOS and Android) with the same Rust
shell and the same view layer. The Rust entry point uses the mobile entry attribute and the
desktop menus/tray are behind `#[cfg(desktop)]`.

## What is here

- `src-tauri/`: the Tauri v2 app.
  - `src/lib.rs`: `snapshot` (the recorded view frame) and `notify_run_finished` commands; the
    notification plugin.
  - `src/menu.rs`: the three menus (`acornd`, `Window`, `Help`) and the tray icon, desktop only.
  - `tauri.conf.json`: window 1380×860 with overlay titlebar (native traffic lights over the
    drag titlebar), before-dev/build commands, notification capability.
  - `icons/icon.png`: app and tray icon (spike placeholder).
- `core/`: `acornd-core`, the gateway client used by the shell, with no UI dependencies:
  `snapshot`, `subscribe` (SSE parser), login helpers and the `acornd_session` session cookie;
  tests against a loopback fake gateway. Built without TLS for the fake-gateway tests; the app
  enables the `tls` feature (rustls).
- `testdata/view.json`: a recorded gateway view frame (trimmed for the window) driving both
  Rust tests and the TypeScript adapter.
- `../frontend/` (repository root): Vite + React + TypeScript view.
  - Stack (latest pinned): React 19.3.1, TypeScript 7.1.2 strict, Vite 8.4.5, Tailwind CSS
    4.3.5, shadcn 4.24.1 (`base-nova`) on Base UI (`@base-ui/react` 1.10.0), oxlint/oxfmt,
    Vitest 5.1.2, Playwright 1.66.1. No Radix in the desktop app.
  - `src/styles/tokens.css`: the slate + teal tokens, dark and light, the type scale (15 reading,
    14 UI, 12 meta, 11 micro labels), layout widths, and the 0.5 px hairline. No colour literal
    outside it. `src/styles/tailwind.css` maps the Tailwind/shadcn theme variables to these
    tokens; `src/components/ui/` holds generated shadcn Base UI components, while the original
    spike primitives stay in `src/components/primitives.tsx` until replaced.
  - `src/components/`, `src/transcript/`, `src/composer/`, `src/palette/`, `src/Gallery.tsx`.
  - `src/views/Settings.tsx`: nine panes (Defaults, Models & providers, Agents, Secrets, People,
    Account, Devices, Remote access, Updates); real gateway data in Tauri, local state (allowlist,
    revoke/restore, filters) in preview.
  - `src/views/Workspaces.tsx`: list, detail, create and forget; real gateway routes in Tauri,
    local state in preview.
  - `src/views/Runs.tsx`: run table with status filters and search, backed by `/api/runs`.
  - `src/views/Gateways.tsx`: saved gateways, detail fields, connect form and states, forget.
  - `src/gateways.ts`: active gateway, switch/connecting/offline flow. Tauri stores gateways
    in `gateways.json` and each device session token in the Keychain service
    `dev.acornd.console.session` under key `session:<gateway id>`; browser preview keeps local
    rules. Old `gateway:<id>` items in `dev.acornd.console` are never read or deleted.
  - `src/components/ShortcutsSheet.tsx`: the ⌘/ sheet; menus and palette open the windows.
  - `src/wire.ts`: gateway wire types and the adapter to block view models.
  - `src/bridge.ts` selects the host bridge: `bridgeTauri.ts` (invoke/events) for Tauri,
    `bridgeWeb.ts` (same-origin fetch/cookies/SSE) for the gateway web host and Tauri mobile, and
    `bridgePreview.ts` (recorded fixture) for browser preview.
  - `?view=gallery` draws every component state; `?view=gateways` opens the Gateways window.
  - Status bar left segment opens the gateway switcher popover; secondary window titles carry
    the active gateway name.
  - Tests: `src/tests/` (Vitest + Testing Library), journeys under `tests/journeys/`, and
    Playwright visual snapshots in `tests/visual.spec.ts`, `tests/compact-visual.spec.ts`,
    `tests/parity-visual.spec.ts` and `tests/parity2-visual.spec.ts` in dark and light.

## Own login and sessions (2026-12-24, ADR 0044)

- **Login.** The onboarding and Gateways connect forms sign in with email and password, or with an
  install token/setup code as break-glass (a setup code opens Claim). `connect_gateway_password`
  sends `client: "desktop"` with the saved label, verifies the device cookie, updates any saved
  gateway at the same address, and stores the cookie in the fresh keychain slot. A refused
  password saves nothing and keeps the gateway's sentence. Claim asks for the setup code, name,
  email and password. Invite and reset links redeem on the gateway-served web/mobile pages; the
  desktop core still exposes `redeem_link`. It never stores or sends the install token as the
  normal credential.
- **Fresh keychain slot.** The core keys per-gateway tokens as `session:<gateway id>` and the
  Tauri shell uses service `dev.acornd.console.session`. Old unsigned builds stored install
  tokens in `dev.acornd.console` under `gateway:<id>`; those items are never read or deleted, so
  one sign-in is needed after upgrading (also avoids a macOS keychain prompt).
- **Passkeys unavailable.** The Tauri origin and Rust HTTP path cannot complete WebAuthn, so
  `passkeysAvailable()` is false and passkey commands reject with a plain sentence. Password and
  install-token login remain first-class; passkey controls hide in the view and the connect forms
  and Account pane show where to add one in a browser.
  - **Exact blocker.** WebAuthn binds credentials to the page's secure origin (`https://` or
    `http://localhost` hostname) and the browser runs the ceremony. Tauri serves the bundled view
    from its own custom-protocol origin (for example `tauri://localhost` on macOS), not the
    gateway's origin, and the desktop client talks to the gateway through Rust `reqwest`, which
    has no `navigator.credentials` and sends no browser `Origin` header. The gateway requires an
    `http`/`https` `Origin` whose host equals `Host`, rejects IP literals, and derives the RP ID
    from that origin. macOS `WKWebView` also does not expose platform passkeys to arbitrary web
    pages without app entitlements and associated domains, and this project has no Apple
    Developer Program account. Loading the gateway in an embedded webview or system browser would
    be a different session/origin architecture, not a patch to the current bridge.
  - **Concrete options** (each needs its own ADR/security review): (1) open the gateway in the
    default system browser on its HTTPS/localhost origin, complete the passkey there, and hand the
    resulting session back to desktop with a short-lived one-time device code or custom-URL
    callback; (2) embed/serve the gateway view itself from its HTTPS origin (for example a local
    loopback proxy with a trusted certificate and matching hostname) so the webview has the right
    origin; or (3) adopt native platform passkey APIs (AuthenticationServices on macOS) with an
    associated-domain/RP-ID binding, an app-to-gateway passkey verification exchange, and an Apple
    Developer account for macOS associated domains. Until one lands, desktop keeps password and
    install-token login and passkeys remain on HTTPS/localhost in the browser and mobile webview.
- **Settings.** Account changes the password and manages passkeys; Devices lists sessions and
  revokes one or signs out all; People creates one-time invite/reset links and ends a person's
  sessions. Sensitive routes return `403 step_up_required` and the shared dialog verifies and
  retries once.
- **Signing.** macOS builds sign with the stable self-signed certificate when its three secrets
  exist (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`) and are
  not notarized; Gatekeeper still warns on first open. Local Mac builds need the same certificate
  in the login keychain. See `docs/engineering/builds.md`.
- Tests: `desktop/core/tests/own_login.rs` (desktop login metadata and cookie capture, legacy
  keychain items untouched, password/token/link login storing the new slot, password connect
  updating the same address and refusing without saving, account/device/people cookie commands),
  `frontend/src/tests/bridgeTauri.test.ts`, `frontend/src/tests/bridgePreview.test.ts`,
  `frontend/src/tests/settingsAccountDevices.test.tsx`, and
  `frontend/tests/journeys/own-login-desktop.spec.ts` (onboarding and Gateways connect password
  login, fresh-install Claim, token option, compact sheet, wide-touch sizing, passkey note).

## Slice 8: real Workspaces, Settings and Runs windows

- **Workspaces:** real listing and engines via `list_workspaces`, create/update/remove and member
  routes, support preview and bundle download (`download_workspace_support` saves the tar.gz under
  Downloads and returns its path), real status/stage/error and `can_administer` read-only state.
  Preview keeps the seed mock.
- **Settings:** every pane is real in Tauri mode. Defaults shows the resolved scope chain with
  origin tags and edits install and workspace defaults (`set_workspace_default_*`); Agents shows
  resolved definitions and layer traces via `workspace_agents`/`reload_agents`; Secrets supports
  list/add/rotate/delete; People supports list/add/revoke/restore/models/can_create (and later
  one-time links and end sessions); Account and Devices were added by ADR 0044; Remote access
  uses the existing `remote_*` commands; Updates reads status, checks, toggles auto-check, installs
  (with the runs-active stop confirmation), restarts and rolls back.
- **Runs:** new gateway route `GET /api/runs` returns stored running conversations across started
  workspaces without waking any workspace (conversation rows only; no command/duration history).
  Real Runs window shows state, session (subagent tag when parented), workspace, updated time,
  model/thinking, cost and tokens, with workspace filters, search, refresh and 5s auto-refresh.
- **Attachments:** per-file cap raised to 100 MB and per-message total to 500 MB in worker,
  gateway (104 MB transport allowance) and `frontend/`. GIF/PNG/etc. image blocks still work.
- `bridge.ts` adds typed slice 8 methods and `slice8Data.ts` parsers; the fake journey gateway has
  a `slice8` config with deterministic fixtures, mutations, call recording and per-method errors.
- Checks: Rust `acornd-core` 103 tests; frontend 92 Vitest, 104 journeys, 13 visual snapshots;
  worker 284 tests; Go affected packages and attachment/runs e2e tests pass. Preview snapshots
  unchanged; agent panes cleaned up.

## Slice 7: live composer and transcript depth

Real composer adds Queue (`followUp`) and Steer (`steer`, disabled when not steerable) beside Stop
while running; Enter steers when steerable and queues otherwise. `docs["pi.inbox"]` follow-up/steer
items render as queued rows above the composer with a cancel `×`; optimistic running sends merge
oldest-first with inbox echoes, and cancel calls the new
`POST .../conversations/{id}/inbox/{submissionId}/withdraw` route (`withdraw` worker command,
`withdraw_submission` Tauri command). Attachments upload through `upload_attachment` (multipart
`file` field, reqwest `multipart` feature), render as chips with sizes/upload/error states, join
drafts (`save_draft` metadata), and send as attachment IDs. Transcript now renders safe raster image
thumbnails with `Attached:` captions, sender rows from frame `acornd.senders` with source session
title, tool diagnostics and fold/expand for settled tools (running/failed open), plus settled
thinking defaults. Real Inspector appears in Tauri mode with Run/Usage/This session values derived
only from stored state/view documents (missing fields omitted), and toggles via the header chip.
Preview mode and visual snapshots stay unchanged.

## Slice 6: session actions, drafts, pickers, RTL, send feedback

Real console adds rename in place, hide/restore with `Hidden` filter, compact preview/apply dialog, fork from entry actions with `at`=entry id, Copy entry/tool/error text, per-session agent/model/thinking pickers (Use the default / Reset to defaults -> `set_conversation_agent`, empty clears pins), and server drafts (restore from state, 700 ms debounced save, flush on switch, draft stamp, clear on send). Transcript supports RTL: user/prose/thinking/notice/error text use `dir="auto"` and logical start alignment; inline code and tool blocks stay LTR isolated; composer textarea `dir="auto"` while gateway/token/URL inputs stay LTR. Sending is optimistic: the user bubble appears immediately with a pending state, composer clears and shows `Sending…`, then `Stop` plus `Working…` indicators appear as soon as accepted before backend state confirms running; the committed user entry replaces the pending bubble without duplicates, and failure removes it and restores the text with the gateway error. Backend commands: `rename_conversation`, `hide_conversation`, `fork_conversation`, `compact_conversation`, `compact_preview`, `save_draft`, `set_conversation_agent`.

## Slice 5: first-run onboarding

No saved gateway opens the onboarding window (`?view=onboarding` / Tauri window `onboarding`).
Connect probes `/api/session` anonymously: a fresh install routes to Claim (setup code, admin email,
name, password; later own login adds passkeys on HTTPS) via `POST /api/setup/claim`; the session
cookie is captured and stored in the Keychain as a cookie credential (`credential: "cookie"` in
config; tokens/cookies never reach the view), then the gateway is saved active. A claimed install
signs in with email/password, passkey where available, or the install token as break-glass. Optional
steps:
remote access (`remote_status`, `preview`, `apply`, `enable`, `check`), provider
connect (reuses the provider auth flow/dialog), allow models + default model (writes allowlist and
default only on Done). Finishing emits `onboarding-finished`, refreshes the main console state, and
closes the onboarding window. Main empty state says `No sessions yet`; blocked composer actions say
`Connect a provider` / `Choose models`. Preview mode keeps the mock behaviour.

## Slice 4: simple chat (basic happy flow)

Real console in Tauri mode has session create/select (`create_conversation`, `select_conversation`),
message send (`send_message`, follow-up), and Stop (`abort_conversation`). The real composer
auto-grows 3-8 rows, shows read-only effective agent/model/thinking chips, clears only after send is
accepted, keeps text on failure and shows gateway error sentences. While a run is active Stop
replaces send. Blocked states show `No provider connected` or `No model allowed` with a Settings
button until state updates unlock it. Live view docs render streaming partial assistant text,
thinking, live tools and errors; committed tool results suppress live duplicates. Transcript follows
newest output when near bottom, keeps scroll anchors for older pages, and auto-reconnects with
backoff (plus manual Retry) on stream errors/close. Preview composer remains the local mock.

## Slice 3: providers and models

Settings in Tauri mode loads the real provider catalog, install allowlist, workspace state and
install defaults (`personal`). Models & providers lists the full unfiltered catalog, toggles or
allows all models via `PUT /api/providers/allowlist`, connects providers with API key/OAuth auth
frames on a dedicated SSE stream (`provider-auth-event`, separate from the transcript stream),
answers/cancels prompts, opens auth URLs with the OS browser, refreshes and signs out. Defaults
edits install default model (only from allowed models), thinking level (from the model's levels)
and agent. Preview Settings stays the local mock. The other Settings panes (Agents, Secrets,
People, Remote access, Updates) landed in slice 8.

## Slice 2: saved gateways and switching

Tauri stores multiple gateways in `gateways.json` with one Keychain device-session token per
gateway id. The switcher and Gateways window use real commands: `gateways_state`, `connect_gateway`,
`restore_gateway`, `switch_gateway`, `check_gateway`, `update_gateway`, `replace_token`,
`forget_gateway`. The shell emits `gateways-changed` with the full store view; switching cancels the
old stream and verifies the target; failures keep the saved list and show offline/unauthorized.
Name/address edits commit on blur/Enter; session-token replacement verifies before saving. Browser
preview still keeps the seeded mock gateways.

## Slice 1: real gateway connection

The Tauri shell now connects to a real gateway: a device session cookie saved in the Mac Keychain
(service `dev.acornd.console.session`, key `session:<gateway id>`; ADR 0044 replaced the original
install-token slot), gateway address in `gateways.json` under the app config folder, workspace/session list read from
`GET /api/workspaces/{ws}/state`, and a read-only transcript from the SSE stream. Transcript
frames carry only the newest page; older pages load on scroll/`Load earlier` from
`GET /api/workspaces/{ws}/conversations/{id}/entries?before=&limit=50` (ADR 0042). The browser
preview still uses the recorded fixture.

Commands tested on the server: `npm run build`, `npm run lint`, `npm run format:check`,
`npm test`, `npm run test:journeys`, visual Playwright (chromium), `cargo test -p acornd-core`
(with `CC=/tmp/toolchain/cc`), and Go/worker protocol tests. `desktop/src-tauri` needs the Mac
build/GTK environment and is compiled on the Mac.

## Run it on the Mac

Needs Rust (stable), Node 22+ and Xcode command line tools. After changing frontend packages, run
`npm install` in the root `frontend/`; the journey tests need Chromium (`npx playwright install
chromium`).

```bash
cd desktop
npm install
cd ../frontend && npm install && npm run build && cd ../desktop
npm run dev        # tauri dev
```

`npm run build` from `desktop/` makes the app bundle and installer (`tauri build`): the `.app`
lands in `src-tauri/target/release/bundle/macos/` and the `.dmg` in
`src-tauri/target/release/bundle/dmg/`. That `.dmg` is the file to copy around and double-click on a
Mac. CI signs macOS builds with the self-signed certificate when the three secrets in
`docs/engineering/builds.md` exist; local builds are unsigned/ad-hoc unless the same certificate
and `APPLE_SIGNING_IDENTITY` are in the login keychain. Builds are not notarized, so Gatekeeper
still warns on first open: right-click the app and choose Open, or run
`xattr -dr com.apple.quarantine /Applications/acornd.app`.

### Without cloning the repo

Copy `frontend/` and `desktop/` from the server and build the same `.dmg`:

```bash
# on the server
cd /home/marcelo/workspace/acornd
tar --exclude='frontend/node_modules' --exclude='frontend/dist' \
  --exclude='desktop/node_modules' --exclude='desktop/src-tauri/target' \
  --exclude='desktop/src-tauri/gen' -czf /tmp/acornd-desktop.tar.gz frontend desktop

# on the Mac
scp marcelo@coding.tailed76ef.ts.net:/tmp/acornd-desktop.tar.gz ~/
mkdir -p ~/acornd-desktop && tar -xzf ~/acornd-desktop.tar.gz -C ~/acornd-desktop
cd ~/acornd-desktop
npm install --prefix frontend && npm run build --prefix frontend
cd desktop
npm install
npm run build        # produces the .app and .dmg on this Mac
```

A macOS installer can only be built on macOS (it needs the Apple SDK and the system linker); this
server cannot cross-compile one. The Tauri bridge calls `invoke("snapshot")` over Tauri IPC;
outside a Tauri window (Vite dev, preview/tests) `bridgePreview.ts` reads the same fixture directly.

Manual checks for the desktop shell:

- window opens with native traffic lights over the drag titlebar
- the three menus fire; tray icon shows; `Open acornd` shows the window
- notification: `window.__TAURI_INTERNALS__.invoke("notify_run_finished", { workspace: "personal", conversation: "c1", sessionTitle: "Test session", outcome: "finished", durationSeconds: 3 })` from the web inspector
- composer: starts at three rows, grows to eight, then scrolls; type, select, paste, undo,
  shift+enter, IME in a second language
- ⌘K palette (Open Settings, Open Workspaces, Open Runs, Keyboard shortcuts), ⌘I inspector,
  Escape closes popovers
- `acornd` menu → Settings opens its window; Help → Keyboard shortcuts opens the sheet (⌘/); the
  windows share the same view bundle and titlebar
- dark/light toggle in the statusbar

## Checks

```bash
make desktop-check     # frontend build, lint/format, vitest, journeys, snapshots, core cargo tests
make desktop-gallery   # build, then tests/visual.spec.ts snapshots only
```

On macOS the Playwright project picked by the Makefile is `webkit`; on Linux it is `chromium`. The
baselines beside each visual spec in `../frontend/tests/` are per browser and OS: generate them on
a new target with `npx playwright test --project=<name> --update-snapshots`.

On this server (headless Debian without system fonts or WebKit libraries), the snapshots were
generated with Chromium using the bundled fonts loaded from bytes (`../frontend/src/fonts.ts`),
which keeps text identical on every machine. `cargo test -p acornd-core` ran with a local C
toolchain extracted under `/tmp/toolchain`; on a normal machine plain `cargo test` works.

## What the spike proves

- Tauri v2 builds a native window with overlay titlebar, menus, tray and notifications; desktop
  code is separated from the mobile entry point.
- The Rust core talks HTTP and SSE to a fake gateway with the device session cookie (the install token is only exchanged at login).
- The transcript is block components driven by one adapter over recorded gateway JSON; adding a
  block is a component plus fixtures.
- Tokens drive dark and light from one file.
- Interaction tests (Vitest) and visual snapshots (Playwright) run headless.
- The composer, pickers and palette work with keyboard and pointer.

## Current state and what is left

The compact shell exists and is selected from `InputCapabilities` (`touch`, `hover`, `pointer`),
not from a device name or width alone. Mid-run secret request cards are implemented. Old `ui/` is
retired; the single frontend lives at the repository root `frontend/` and is served by the
gateway at `/`. See `docs/multi-platform-plan.md` and the 2026-12-19 handover in
`docs/orchestrator-handover.md` for the full current state.

- Mobile builds: the Android debug APK is built and the mobile foundation is implemented;
  on-device smoke and the iOS build/signing remain.
- macOS builds are signed with a self-signed certificate (not notarized; Gatekeeper warning remains); app icon/version wiring and updater apply restart polish still need work.
- Pending desktop macOS smoke for slices 4-8, own login/step-up and P5/P6 (native window, menus,
  tray, notifications, shortcuts, Keychain fresh slot and self-signed identity).
- Windows/Linux desktop and tablet layouts are later per the multi-platform plan.
