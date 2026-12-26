# Multi-platform plan — one view on desktop, mobile and web

Status: architecture decided 2026-12-17; P0–P6 and P8 implemented by 2026-12-19. Desktop slices
1–8 and the wide and compact web hosts are green on the Linux server (desktop `src-tauri` Mac
compile/smoke and device smoke still pending). P3 compact shell, P4 web host, P8 parity ports,
single build and old `ui/` retirement are complete; the gateway serves `frontend/` at `/` and
`/next` redirects to `/`. Own login and long-lived device sessions landed 2026-12-24 (ADR 0044):
acornd is the only login (email/password, passkey where available, or install-token break-glass),
Cloudflare Tunnel is exposure only with no Cloudflare Access, desktop stores its device session
cookie in keychain service `dev.acornd.console.session` under `session:<gateway id>`, and mobile
uses the web bridge with client label `mobile`. P5 mobile foundation is implemented, including ADR 0043, the mobile
runtime bootstrap (first run shows a local `MobileGatewaySetup` page, probes an https gateway
before saving it via `mobile_gateway_set`, then loads `<origin>/` in the webview; later runs read
the saved origin through `mobile_gateway_get`, show a local opening state, and probe the gateway
before loading it or showing an error with Retry and Change gateway; saved-config read or
validation failures are logged and shown on setup instead of being treated as first run), mobile capabilities, `SecretStore` adapters, native commands, notifications, share
sheet and lifecycle; the Android debug APK is built here, while `gen/apple`, iOS build, release
signing and device smoke remain. P6 lifecycle, deep links and back navigation are implemented; device verification
is pending. P7 push is skipped by the owner for now: nothing is implemented and there is no stub
code. P9 Windows/Linux packaging and release signing are later per the owner; tablet layouts are
later; the three transcript follow-up tasks (turn grouping, "Latest" pill, virtualization) are
required, not yet done, and sequenced one at a time in the order: "Latest" jump pill, turn
grouping, virtualization (owner decision 2026-12-19). This document is the handoff: settled architecture decisions, contracts,
current state, and work packages for the next agents. An ADR can be cut from Part 1 once the
work settles (S12: ADR after the work, not instead of the plan).

## 1. Goal

A full acornd app on:

- Tauri desktop: macOS first, Windows and Linux next.
- Tauri mobile: iOS and Android, both treated as first-class.
- Gateway-served web: one browser app that works on wide screens (desktop browser) and small
  screens (phone browser).

One frontend codebase, one Rust client core, one gateway HTTP/SSE API. No second mobile app and no
second web UI. Tauri desktop, Tauri mobile and the gateway web are three hosts of the same view.

Non-goals for this plan: dedicated tablet layouts (later per the owner), a public push relay
while push is skipped for now (nothing implemented, no stub code), and replacing old `ui/`
before feature parity (done in P8).

## 2. Settled architecture decisions

### D1 — One Tauri project targets desktop, iOS and Android

- One repo, one `src-tauri` Rust crate, one frontend build, one app identifier.
- `lib.rs` is the shared entry point with `#[cfg_attr(mobile, tauri::mobile_entry_point)]`;
  `main.rs` is the desktop entry. Desktop-only code stays under `#[cfg(desktop)]`.
- Tauri generates separate native projects for iOS (Xcode/Swift) and Android (Gradle/Kotlin).
  They are packaging/signing shells around the same crate and bundle.
- Builds are separate artifacts: macOS `.app`/`.dmg`, iOS `.ipa`, Android `.apk`,
  Windows/Linux later. Signed artifacts and builds come later. One binary does not cover all
  hosts.
- `src-tauri` is not compiled on the Linux server; macOS builds require a Mac with Xcode. Android
  builds need Android Studio/SDK/NDK plus Java.

### D2 — One frontend for every host

- The new React/Vite frontend is the only UI source. It runs inside Tauri desktop, Tauri mobile,
  and the browser served by the gateway.
- The gateway embeds the same built output; Tauri bundles the same built output. Final state:
  one build, two consumers (gateway embed and Tauri bundle).
- **Historical decision (2026-12-18, completed 2026-12-19):** old `ui/` stayed temporarily
  while the new view lacked parity. The new app ran at `/next/` while old `ui/` kept `/`; the
  `/` switch and deletion of old `ui/` landed with the P8 parity ports. The gateway now serves
  `frontend/` at `/` and `/next` and `/next/*` redirect to `/`; old `ui/` and
  `tools/check-ui.mjs` are gone.

### D3 — Gateway owns state and rules; Rust is a client shell

- All business state and validation stay in the gateway/worker. Every client uses existing HTTP
  and SSE routes; Tauri and web get the same answers.
- Rust holds only client concerns: gateway list, active connection, credentials, SSE stream,
  local files, platform capabilities.
- No rule is reimplemented in Tauri when the gateway already enforces it.

### D4 — Hosts, bridges and shells are three different things

- **Host**: Tauri desktop, Tauri mobile, or web browser.
- **Bridge**: implementation of the `AppBridge` contract:
  - `bridgeTauri.ts` for Tauri desktop: `invoke` + events, plus native commands on mobile
    (secret store, notifications, lifecycle, share sheet).
  - `bridgeWeb.ts` for the gateway browser app and the Tauri mobile webview (ADR 0043):
    `fetch` + SSE + cookies + browser APIs.
  - `bridgeMobile.ts` for Tauri mobile remote: the web bridge plus native capability commands
    (`platform_capabilities`, lifecycle, notifications, share sheet/bundle, `secret_store_*`,
    `open_url`, back events); no Rust gateway client is called on mobile.
  - `bridgePreview.ts` for fixtures, preview and visual tests.
- **Shell**: layout class, not operating system:
  - **Wide shell**: rail, transcript, inspector side pane, desktop chrome.
  - **Compact shell**: screen stack, bottom sheets, phone header, fixed composer.
- Mapping:
  - Tauri desktop → wide shell.
  - Tauri mobile → compact shell on a phone; wide shell on a tablet when its width allows. Input
    stays touch on both.
  - Browser → compact or wide shell from viewport size; both use `bridgeWeb`.
- Shell choice is a layout mode. A 390px browser uses the compact shell; a large browser uses
  the wide shell. The view picks the shell from layout + capabilities, never from user-agent
  sniffing deep inside features.
- Three independent axes every UI change must support:
  1. **Layout mode**: `wide` or `compact` — screen structure and navigation shape.
  2. **Input capability**: touch, hover, pointer precision, keyboard/shortcut availability —
     touch targets, visible actions, hover behaviour, composer keys, safe areas.
  3. **Host capability**: the platform record — native windows, tray, multi-gateway, picker,
     share sheet, push, secure store, background streams.
- Never infer one axis from another: wide does not mean mouse or desktop; compact does not mean
  touch-only or phone-only; a tablet can use wide layout with touch input and mobile-host
  capabilities. Features check the relevant capability, not a device name.
- Route state, loaded gateway data, composer text and drafts live above the shell so resizing or
  switching shells does not reload or lose state.

### D5 — App bridge contract

- Rename/extend the current `DesktopBridge` contract into `AppBridge` (temporary alias is fine
  during the migration). All view code calls the interface through `desktopBridge()`-style
  access; only bridge implementations call `fetch` or Tauri `invoke`/`listen`.
- Keep current methods working. New contract pieces:
  - `capabilities()` or a capability record from the host.
  - lifecycle subscription (`foreground`/`background`/network/deep-link).
  - navigation/host methods replacing window-specific calls (`openWindow`, back handling).
  - file/upload methods whose source adapts per host (see D16).
  - push registration methods when push lands.
- Preview and test bridges implement the same contract and can simulate every host/layout.

### D6 — Layout, input and host capabilities drive feature availability

The UI has three separate capability sources, all available to features:

```ts
type Host = "desktop" | "mobile" | "web";
type LayoutMode = "wide" | "compact";

interface HostCapabilities {
  host: Host;
  nativeWindows: boolean;      // Tauri desktop only
  multiGateway: boolean;       // saved gateway list + connect address (Tauri desktop/mobile)
  shortcuts: boolean;          // keyboard shortcut layer
  tray: boolean;               // desktop tray/menu
  nativeFilePicker: boolean;   // native picker; false on web (browser input)
  shareSheet: boolean;         // mobile share; web downloads
  push: boolean;               // APNs/FCM notifications when enabled
  backgroundStreams: boolean;  // false on mobile/web; stream stops on background
  secureStore: "keychain" | "credential-manager" | "secret-service" | "android-keystore" | "cookie";
}

interface InputCapabilities {
  touch: boolean;
  hover: boolean;
  pointer: "coarse" | "fine";
}
```

- **Layout mode** is dynamic: a browser switches wide/compact with the viewport; a tablet can
  switch with width/split view; a phone stays compact. It controls structure, not input or host.
- **Input capability** is dynamic too: browser derives it from pointer/hover media features
  (`pointer: coarse`, `hover: none`, `any-pointer: coarse`); Tauri mobile reports touch, no
  hover, coarse pointer; Tauri desktop reports mouse/keyboard defaults. Touch wide layout still
  needs touch targets and visible actions; mouse compact layout still works with a pointer.
- **Host capabilities** are the platform facilities above. Features check the relevant
  capability, not platform names.
- For every UI change, state which layout mode(s), input capability(ies) and host
  capability(ies) it affects, and test the combinations. Preview/journey fake bridges accept
  overrides for all three axes so tests can boot simulated hosts/layouts/inputs.
- P3 landed `InputCapabilities` and its bridge source: browsers derive it from pointer/hover
  media features, Tauri mobile and desktop use host defaults, and preview/journey fake bridges
  accept overrides. P5 supplies the mobile host capabilities and secure-store record.

### D7 — Shared navigation targets and window host

- Define one set of route targets shared by shells and hosts, for example:
  `console` (workspace/conversation), `sessions`, `inspector`, `settings` (+ pane), `workspaces`,
  `workspace` (+ name), `runs`, `gateways`, `onboarding` (+ step).
- A small navigation/window host maps a target:
  - Tauri desktop: open/focus a native window at that target.
  - Web: URL route (`/c/...`, `/w/...`, `/settings`, `/workspaces`, `/runs`, `/gateways`,
    `/setup`); browser history and back work.
  - Compact shell (mobile and narrow web): push a screen on the stack; page header back pops it;
    Android system back and iOS back gesture call the same pop; browser back maps to history.
- Gateway page routes and SPA fallbacks are live at `/` (P8), including `/runs`, `/gateways`
  and `/update` (`/update/<tag>`).

### D8 — Wide shell

- Same information architecture as desktop today: rail, transcript, inspector side pane, status
  bar, composer.
- Tauri desktop: native windows, menus, tray, overlay titlebar/traffic lights, keyboard shortcuts,
  command palette.
- Web wide: same console layout in the browser; Settings/Workspaces/Runs/Gateways are page routes
  instead of OS windows; no traffic lights, drag regions, menus or tray; keyboard shortcuts use
  `⌘`/`Ctrl` per OS through the command registry.

### D9 — Compact shell

- Based on approved mobile mock round 11 (`docs/ui-workflow/rethink-desktop/mob-*.html`),
  including the dark pass and ScanSearch Inspector. Landed in P3 on 2026-12-19; compact
  journeys and dark/light snapshots cover the paths.
- One screen at a time, stack navigation, no multi-window.
- Console header: sessions button, title + workspace, `Inspector` chip, `···` session menu.
- Sessions replaces the rail: full-screen list with workspace switcher, gateway chip, search,
  Hidden filter, New session.
- Overlays become bottom sheets: session menu (Rename, Compact…, Hide, Stop run), model/effort
  picker, agent picker, Inspector (Run / Usage / This session).
- Composer stays above the home indicator; queued row with cancel `×`; running actions Stop /
  Queue / Steer; attachment chips; keyboard opens above composer.
- Touch rules: 40–44px controls, 52px sheet rows, 15px reading text, safe areas via CSS env(),
  visible actions instead of hover-only menus. Works in narrow browser with mouse too.
- No keyboard shortcut hints or shortcut-only actions. No hover dependency.
- Safe areas and keyboard: use visual viewport/native keyboard handling; do not cover the composer.
- Device back: Android back closes sheet/screen first; iOS back gesture pops; browser history
  handles narrow web.

### D10 — Web host

- Served by the gateway at its origin; one current gateway per browser origin. Capabilities:
  `multiGateway: false`, no saved gateway list, no connect-address field in onboarding (the
  origin is the gateway). Gateway switcher screen is hidden or read-only on web.
- Auth: host-only `acornd_session` cookie from acornd email/password or passkey sign-in, claim or
  link redemption (ADR 0044); the 2026-12-24 own-login change adds 180-day sliding device sessions
  and step-up. Cloudflare Tunnel only carries traffic, with no Cloudflare Access door. No tokens
  in browser storage.
- `bridgeWeb`: same-origin `fetch` with credentials and SSE streaming (cookies included).
  Covers all existing routes, including stream events, provider auth events, remote access,
  updates, support bundle, people/secrets/workspaces/runs.
- Uploads: browser file input/File object → direct multipart upload (no byte-array IPC).
  Downloads: browser download/anchor; support bundle download works through cookie auth.
- Lifecycle: `visibilitychange` stops/resumes the SSE stream; `online`/`offline` triggers
  reconnect/state refresh. No background streaming or push initially (P6 stops streams on
  background; P7 push is skipped).
- Both wide and compact shells run in the browser with deep-linkable URLs.
- No Keychain, tray, native menus, native windows, native file picker/share, or push in the web
  host. Capabilities hide or replace those controls (e.g. download instead of share).

### D11 — Commands and keyboard shortcuts

- One command registry owns actions and availability: new session, stop run, compact, fork,
  rename, hide, open settings/workspaces/runs/inspector, pick model/agent, upload, etc.
- Buttons, menu items, palette entries, sheet rows and keyboard shortcuts all run the same
  command with the same disabled/availability rule.
- Desktop shortcut bindings are a separate layer. Mobile and narrow web show no shortcut hints
  and bind no shortcuts; hardware keyboards are optional, not required.
- No feature is reachable only by shortcut. Every command has a visible control on touch.
- Native text editing shortcuts (copy/paste/undo/select) stay with the OS/WebView.
- Composer input: desktop Enter sends, Shift+Enter newline. On mobile, Enter inserts newline
  and the send button sends. Both guard IME composition (no send mid-composition).

### D12 — Lifecycle and background

- Lifecycle contract: `foreground`, `background`, cold start/terminated. The host emits events;
  shared providers react above the shell.
- Background:
  - Stop/detach SSE in Rust/host; no background stream or polling.
  - Flush current draft and route/last session to local settings (no tokens).
- Foreground:
  - Reconnect SSE with existing backoff and refresh current state/transcript; lazy paging stays.
  - Network change triggers reconnect.
- Runs live in the gateway/worker, never in the phone app. Cold start restores last gateway,
  workspace, session and route from local settings; gateway is the truth for data.
- Uploads: foreground-only initially. Fail/pause clearly if the app backgrounds; do not rely on
  OS background transfer for 100 MB uploads.
- Offline send: keep text and attachments, show gateway/network error; no offline outbox in this
  phase.
- **Status 2026-12-19:** implemented for the frontend and Rust core; real-device verification is
  pending.

### D13 — Push notifications for a full app

- Local notifications work while the app runs. Notifications while closed/backgrounded require
  APNs (iOS) and FCM (Android).
- App registers a device token with the gateway; gateway sends push for run finished/failed,
  action required (e.g. secret request), and update available if enabled.
- Push payload carries only type + IDs (gateway/workspace/conversation/run/event), never
  message text, prompt text, secret names/values or tokens. Opening push routes to the session
  or relevant screen; app then fetches current state.
- Ask notification permission at a useful point (after onboarding or when enabling updates),
  not at first launch. Android notification channels and runtime permission handled natively.
- Push service ownership was skipped by the owner (2026-12-18; confirmed 2026-12-19): nothing
  is implemented, no stub code was added, and no gateway push sender or device registration is
  designed. P7 stays skipped/blocked until the owner unblocks it and decides ownership. If push
  resumes later, the choice is self-hosted owner APNs/FCM credentials or an acornd-operated
  relay; a self-hosted gateway cannot safely ship app vendor secrets.

### D14 — Platform boundaries and Rust adapters

- Platform capabilities go through Rust traits/adapters; commands and core call traits, never
  OS APIs directly. Tauri plugins live inside adapters; missing mobile capabilities become small
  Swift/Kotlin Tauri plugins behind the same trait.
- Adapters:
  - `SecretStore`: one adapter per host; Keychain (macOS/iOS), Credential Manager (Windows),
    Secret Service (Linux, report a clear error if absent), Android Keystore/secure store.
  - `FilePicker` / `UploadSource`: native file picker returning path on desktop, security-scoped
    file URL on iOS, content URI streamed via Android helper.
  - `Sharer` / `DownloadStore`: save dialog/Downloads on desktop, share sheet on mobile;
    browser download on web (handled in `bridgeWeb`).
  - `Notifier` / `PushRegistrar`: local notifications on all Tauri hosts; APNs/FCM on mobile.
  - `WindowHost` / `MenuHost` / `Tray`: desktop native windows, menus, shortcuts, tray; mobile
    uses route stack and no menus/tray.
  - `Lifecycle`: foreground/background, network, deep-link handling.
- Tauri capability/ACL files stay minimal. Platform operations needed by UI can be our commands
  rather than granting the webview broad filesystem/shell/plugin access.
- **Status 2026-12-19:** `SecretStore` is in `desktop/core` with `KeyringSecretStore` on desktop
  and `MobileSecretStore` on mobile (iOS Keychain / Android Keystore via JNI). Desktop keeps its
  keyring adapter; notifications, share sheet/bundle receipt, lifecycle/back/network hooks and
  mobile upload via the gateway webview bridge are implemented. Device smoke is pending.

### D15 — Credentials per platform

- `SecretStore` adapters: macOS Keychain, Windows Credential Manager, Linux Secret Service, iOS
  Keychain, Android Keystore/secure store.
- Mobile and web use the gateway session cookie in the webview at the gateway origin; the
  cookie is never copied into Rust, app config, events, or logs. Desktop tokens stay in
  `SecretStore`.
- Config holds gateway metadata (id, name, address, active id), not secrets.

### D16 — Files, attachments and bundles

- Per-file cap is 100 MB (per-message total 500 MB, 20 files), unchanged.
- **Implemented 2026-12-19 (ADR 0043):** mobile loads the gateway-served frontend in its
  webview, so uploads use the web bridge's browser `File` + same-origin multipart `fetch` with
  cookies; no 100 MB byte arrays cross JSON IPC. Desktop keeps `upload_attachment` with bytes.
  The earlier native-picker/streaming-Rust-upload plan is not used on mobile.
- Support bundle: desktop saves under Downloads, web downloads via browser anchor, mobile
  fetches the bundle with cookies in the webview and opens the system share sheet (receipt says
  `Shared bundle`).
- Attachment chips, drafts, image thumbnails and thumbnails stay shared UI.

### D17 — Platform differences stay at edges

- WebView engines: iOS/macOS WKWebView, Windows WebView2, Linux WebKitGTK, Android WebView.
  Test real WebViews per platform; Playwright Chromium/WebKit is not a full substitute for
  WebView2/WebKitGTK/Android WebView.
- Packaging/signing/updates: macOS Developer ID + notarization; Windows code signing; Linux
  packages; iOS Apple Developer/TestFlight; Android APK file. Signed artifacts and builds come
  later. Mobile updates come from TestFlight/APK installs; desktop self-update stays; web updates
  with the gateway. Add a client/gateway version compatibility check.
- Network: iOS ATS and Android cleartext policies require HTTPS (e.g. `tailscale serve` or a
  Cloudflare Tunnel with acornd's own HTTPS login). iOS local network permission may be prompted
  for LAN gateways. On mobile the Tauri webview loads the gateway-served web frontend at the
  gateway origin and uses the existing web bridge (same-origin fetch, cookies, SSE), so acornd's
  password login and passkey login happen in the webview (no Cloudflare Access) and no cookie is
  copied into Rust. iOS WKWebView only runs WebAuthn for associated domains, so the mobile bridge
  reports passkeys unavailable there for self-hosted gateway hosts. The Rust reqwest gateway
  client is not used on mobile; native capabilities are Tauri commands (ADR 0043); own login and
  sessions are ADR 0044.
- Android system back/gesture, notification channels/runtime permission, OEM background limits,
  content URIs; iOS document URLs, app suspension, APNs, back swipe, safe areas.
- Desktop quirks: Linux Secret Service/tray/Wayland, Windows WebView2 runtime/signing, macOS
  menus/overlay titlebar/notarization.

### D18 — Security boundaries

- Platform capabilities stay behind Rust commands with minimal Tauri ACL permissions.
- OS permission manifests/Info.plist/AndroidManifest declare only needed permissions; ask at
  point of use.
- Push carries no content/secrets. Support bundles are redacted by gateway as today.
- Do not expose raw filesystem/shell/process plugins to the view.
- Optional mobile hardening later: biometric lock, hide transcript in app switcher.

### D19 — Testing strategy

- Existing checks stay green: frontend build/lint/format/Vitest/Playwright journeys/visual
  snapshots; Rust `acornd-core` tests; worker/Go suites; `make check`/`make test` where make is
  available.
- Fake bridge tests simulate all host capabilities and both shells.
- New compact-shell journeys at 390×844 (or agreed phone viewport) for every path in mock round
  10; visual snapshots for compact dark/light plus existing wide snapshots.
- Same journey suite runs in browser with `bridgeWeb` against a real gateway for cookie auth,
  SSE, uploads, downloads and SPA routes.
- Rust tests: core client/wire, command handlers, adapters with fakes; loopback fake gateway.
- Tauri tests stay thin: command registration/args, platform capabilities, lifecycle events,
  picker/upload, credentials, push registration.
- Per-platform smoke: macOS app, iOS simulator/device, Android emulator/device, Windows/Linux
  when enabled. Real WebView and device checks are required before release.
- Lifecycle tests: background stops stream, foreground refreshes, route/draft restore, network
  reconnect, upload background interruption. Push tests: registration, payload IDs only, tap
  routing.
- **Status 2026-12-19:** frontend 318 unit tests, 175 journeys passed + 3 env-gated
  real-gateway tests skipped by default, 25 visual snapshots unchanged; gateway and worker
  unchanged, `acornd-core` 145 tests; Android debug APK built; device smoke and Mac
  compile/smoke pending.

### D20 — Old `ui/` retirement

**Completed 2026-12-19 (P8).** The parity audit (`docs/ui-parity-audit.md`, now historical) and
owner-confirmed bar landed in `frontend/` with tests: rich markdown pipeline, mid-run secret
request card, slash list, settings/workspace/update/remote gaps and the six small wired gaps.
The gateway serves the single frontend build from `gateway/web/dist` at `/` with SPA fallback
and missing-asset 404s; `/next` and `/next/*` redirect to `/`. Old `ui/`, `tools/check-ui.mjs`,
old UI Makefile/CI targets and the `/next` embed are deleted; `frontend/` moved from
`desktop/frontend` to the repo root. Unwired old components were not counted for parity.
Turn grouping, "Latest" jump pill and transcript virtualization are required follow-up tasks, not yet done, sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization (owner decision 2026-12-19).

## 3. Target boundaries at a glance

```text
Shared React view (`frontend/`)
  core: gateway data, parsers, state, commands, connection logic
  features: transcript, composer, sessions, settings, workspaces, runs, onboarding
  ui: tokens, primitives, responsive sheets/dialogs
  shells: wide (rail/windows/inspector pane) | compact (stack/sheets/safe areas)
      │
      │ AppBridge (TypeScript interface)
      ├── bridgeTauri ── invoke/events ── Tauri desktop shell (Rust)
      │                                    ├── acornd-core: HTTP/SSE to gateway
      │                                    └── platform adapters (Rust traits):
      │                                        SecretStore, Notifier, bundle/download,
      │                                        lifecycle/back events
      │                                    → macOS · Windows · Linux
      │
      ├── bridgeWeb ── fetch/SSE/cookies (browser and Tauri mobile webview, ADR 0043)
      │                    ├── browser: gateway-served frontend at gateway origin,
      │                    │   browser File upload/anchor download
      │                    └── Tauri mobile shell: same gateway-origin webview + native
      │                        Tauri commands (secret store, lifecycle/network/back,
      │                        local notifications, share-sheet bundle receipt)
      │                    → iOS · Android
      │
      └── bridgePreview ── fixtures/preview for tests and mock journeys

Gateway (Go): owns workspaces, conversations, state, routes, hub, auth, updates
Worker (bun): agent loop, transcript storage, attachments
```

## 4. Current state (2026-12-19)

Done and green on this server:

- Desktop Tauri slices 1-8 implemented in `desktop/core`, `desktop/src-tauri`, `frontend/`:
  real gateway, lazy transcripts, multi-gateway, providers/models, chat, onboarding,
  sessions/drafts/pickers/RTL/optimistic send, queue/steer, attachments/images, transcript
  depth, real Workspaces/Settings/Runs windows, 100 MB per file / 20 files / 500 MB per
  message, `GET /api/runs`. Mac smoke of desktop slices 4-8 is still pending.
- P0 mobile mock round 11 complete with dark-only pass and ScanSearch Inspector; owner approved
  the mocks on 2026-12-18. Gallery at `http://coding.tailed76ef.ts.net:7780/` is organized into
  current Wide / Compact / Side by side tabs plus the round archive, and every current card
  carries layout · input · host labels. The three axes are written into `AGENTS.md`,
  `docs/engineering/standards.md` (T15), plan D4/D6, and the mock AGENTS rules.
- P1 foundation: `bridgeContract.ts` (`AppBridge`, `HostCapabilities`, `InputCapabilities`,
  `layoutMode`, `LifecycleEvent`), shared routes/navigation host, preview/journey-fake
  overrides, Rust `platform_capabilities`/`subscribe_lifecycle` and `acornd-core::platform`
  desktop/mobile capabilities with tests.
- P2 command registry + wide shell extraction: `commands.ts` shared by buttons, menus, palette
  and desktop shortcuts; `shells/WideShell.tsx`; touch hosts get visible actions and no
  shortcut bindings.
- P3 compact shell complete: `InputCapabilities` in the bridge contract and every source;
  compact shell, screens and bottom sheets for sessions, console, settings, workspaces, runs,
  gateways and onboarding; compact journeys and dark/light visual snapshots; wide-touch tests;
  browser shell switching keeps route, session and composer/draft state.
- P4 web bridge + gateway hosting complete: `bridgeWeb.ts` covers the full AppBridge over
  same-origin fetch/cookies/SSE, session claim/sign-in/sign-out/lost, workspaces,
  conversations/entries/drafts, provider auth, settings, remote, runs, multipart browser File
  uploads, browser bundle downloads and visibility/online lifecycle; `WebSessionGate` handles
  browser sessions. The gateway serves the single `frontend/` build from `gateway/web/dist` at
  `/` with SPA fallback and missing-asset 404s; `/next` and `/next/*` redirect to the matching
  `/` path; page routes include `/runs`, `/gateways`, `/sessions`, `/inspector`, `/update` and
  `/setup/<step>`. Real-gateway wide and compact browser journeys pass when enabled; each
  needs its own fresh gateway install. Web `/setup` onboarding and compact bundle receipt
  wording were fixed.
- P5 mobile foundation implemented 2026-12-19 on this Linux server: core `SecretStore`
  traits/adapters and tests (desktop keyring; mobile Keychain/Android Keystore), Tauri mobile
  capabilities and secure-store commands, real run-finished notifications, lifecycle events,
  network/back hooks, share-sheet bundle receipt, mobile uploads through the gateway webview
  with same-origin multipart fetch and cookies, and minimal mobile capability ACL with remote
  allowlist. ADR 0043 records that the mobile Tauri webview loads the gateway-served frontend
  and uses the web bridge (cookies/SSE; acornd login in the webview, no Cloudflare Access per
  ADR 0044), with no Rust
  reqwest gateway client on mobile. Tauri commands added: `fetch_commands`,
  `answer_secret_request`, `cancel_secret_request`, `update_releases`, `update_release`,
  `update_notes`, `sign_out`. Android toolchain is installed at
  `/home/marcelo/tools/android-sdk` (platform 37, build-tools 37.0.0, NDK 29.0.13846066;
  JDK 25 at `/home/marcelo/tools/jdk-25.0.5.1+2`); Rust Android targets are installed;
  `gen/android` is generated and committed-ready. Mobile runtime bootstrap is implemented: first
  run shows a local `MobileGatewaySetup` page that validates and probes an https gateway address
  before saving it via `mobile_gateway_set`, then navigates the main webview to `<origin>/` so
  the web bridge (same-origin fetch/cookies/SSE) and acornd login take over (no Cloudflare
  Access; ADR 0044); later runs read the saved origin asynchronously, probe the gateway and
  open it or show an error with Retry and Change gateway; saved-config read/validation failures
  are logged and shown on setup. Android flushes WebView cookies from a background worker on pause/stop/destroy
  so a close keeps the gateway session without blocking the main thread. Mobile remote uses a mobile bridge (web bridge plus native capability
  commands); changing gateway accepts an https address without a token. Desktop and web are
  unchanged. New frontend tests: `mobileGateway.test.ts`, `bridgeMobile.test.ts`,
  `mobileBootstrap.test.tsx`, `journeys/mobile-bootstrap.spec.ts`. Android debug APK built at
  `desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
  (761,309,242 bytes, SHA-256 `84eb5a61af0467e8883206e0446d3a5902c9890d1195fdb677ce306cdb994aeb`,
  built 2026-12-19 03:30 UTC with the default debug key). `gen/apple`, iOS build, release
  signing and device smoke remain for a Mac/phone.
- P6 lifecycle/navigation implemented: foreground/background/resume/network/deep-link events
  in frontend and Rust; background detaches/stops streams and flushes drafts; foreground/resume
  reconnects and refreshes; cold start restores gateway/workspace/session/route; pending deep
  links queue until subscription; native back event plus compact stack and sheet-close-first;
  browser history and back on narrow web; Android `ConnectivityManager` and iOS `NWPathMonitor`/
  edge-swipe code are written and type-checked. Device verification is pending.
- P8 complete 2026-12-19: parity ports landed in `frontend/` with tests; gateway serves the
  single build at `/` with SPA fallback and missing-asset 404s; `/next` and `/next/*` redirect
  to `/`; old `ui/`, its tests, `tools/check-ui.mjs` and old UI Makefile/CI targets are
  deleted; Makefile, CI, release and docs build and describe `frontend/` at the repo root
  (moved from `desktop/frontend`). `docs/ui-parity-audit.md` is historical. Turn grouping, "Latest" jump pill and transcript virtualization are required follow-up tasks,
  not yet done, sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization (owner decision 2026-12-19).
- Current test baseline (2026-12-19): frontend 318 unit tests in 44 files; build, typecheck,
  lint and format:check green; 175 journeys passed + 3 env-gated real-gateway journeys skipped
  by default (1 wide + 2 compact; all pass against fresh gateway installs); 25 visual
  snapshots unchanged. Gateway and worker unchanged; `acornd-core` 145 tests + fmt clean;
  `acornd-desktop` compiles for `aarch64-linux-android`; Linux desktop crate still cannot
  compile here (no GTK/WebKit dev libs); desktop Mac smoke pending.

Skipped or left for later:

- P7 push: skipped by owner; nothing implemented, no stub code, no gateway push sender.
- P9 Windows/Linux desktop, packaging, release signing and CI matrix: later per owner; signed
  artifacts and builds remain open. Android debug APK is unsigned; iOS/macOS builds and
  signing need a Mac.
- Tablet/landscape layouts: later per owner; the three axes already support wide/compact,
  touch/mouse and host capability without a tablet-specific layout.
- Required transcript follow-up tasks: turn grouping, "Latest" jump pill and transcript virtualization
  are required, not yet done, and sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization (owner decision 2026-12-19).
- Device smoke on Android/iOS (background/resume, network loss/return, native back, deep
  links, notification permission/channel, Keystore/Keychain, share sheet, file upload) and Mac
  desktop smoke remain pending.
- Current `desktop/`, `docs/desktop-plan.md`, `docs/desktop-direction.md`, mobile mocks and
  frontend changes are uncommitted; do not commit unless the owner asks.

Environment notes for agents on the current Linux server:

- `make` is absent; run commands directly. Go is at `~/.local/go/bin` (1.27.5); Bun at
  `~/.bun/bin` (1.5.0); Node via nvm at `~/.nvm/versions/node/v26.15.1/bin` (npm 11.21.3);
  Rust via `~/.cargo/bin` (1.100.1).
- Rust core: `PATH="$HOME/.cargo/bin:$PATH" CC=/tmp/toolchain/cc RUSTFLAGS="-C linker=/tmp/toolchain/cc" cargo test --manifest-path desktop/Cargo.toml -p acornd-core`.
- Playwright needs `FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu`.
- Android: `source /tmp/android-env.sh` sets `JAVA_HOME`, `ANDROID_HOME`, `NDK_HOME` and PATH.
  For standalone cargo checks add `NDK_BIN="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"`
  to PATH and set `CC_aarch64_linux_android`, `AR_aarch64_linux_android` and
  `CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER` to the NDK clang/ar wrappers, or run
  `cd desktop && npx tauri android build --debug --apk` (runs the frontend build).
- Linux desktop crate cannot compile here (no GTK/WebKit dev libs); desktop/iOS compile and
  smoke tests happen on a Mac. Android toolchain is installed here and the debug APK builds.

## 5. Work packages for the next agents

General rules for every work package:

- Start from green tests; preserve existing desktop behavior and visual snapshots unless the
  package explicitly changes them.
- Do not copy feature logic into a second shell. Shells own layout/navigation/chrome; features
  and core stay shared.
- Use existing tokens and components; no explanatory copy inside product UI or mocks.
- Small changes; failing test with each behavior fix/feature; update `docs/features.md` for
  product features; update this plan/status after delivery.
- Shared contract files (`bridge.ts`, capabilities, routes, commands) have one owner at a time.
  Parallel packages must use the contract as written or report needed changes instead of
  editing another package's files.
- Run `/deslop` (`.agents/prompts/deslop.md`) per package and run the checks listed below.

Dependency order:

```text
P0 complete and approved mobile mocks (round 11 + dark pass + ScanSearch Inspector)
P1 contract + capabilities + route/window host (frontend + Rust)
  ├── P2 command registry + wide shell extraction (frontend)
  │      └── P3 compact shell (done 2026-12-19)
  ├── P4 web bridge + gateway hosting at / (done 2026-12-19; compact too)
  └── P5 Tauri mobile foundation (done on Linux 2026-12-19; iOS/Mac build + device smoke open)
        ├── P6 lifecycle/background/navigation integration (done 2026-12-19; device smoke pending)
        └── P7 push notifications (skipped by owner; nothing implemented, no stub code)
P8 old UI parity + single build + retire old ui/ (done 2026-12-19; frontend/ at repo root)
P9 Windows/Linux desktop + release/signing/CI (later per owner; signed builds/signing open)
P10 build workflow + PR/version release channels (build.yml green on PR #102, PR
    channel live 2026-12-19, CI green; version tag path, PR-close and signing secrets open)
```

### P0 — Complete the mobile mocks

Status: round 11 complete and dark-only pass applied 2026-12-18; gallery reorganized into
current Wide / Compact / Side by side + archive round pages with three-axis labels. Owner
approved the mocks (round 11 + dark pass + ScanSearch Inspector) on 2026-12-18; P3 proceeds.

Owner: one dedicated mocks/design agent (separate from implementation agents). No app code.
Edits stay in `docs/ui-workflow/rethink-desktop/` (mock HTML/CSS, `shots/`, `README.md`,
`index.html`). Follow `docs/ui-workflow/rethink-desktop/AGENTS.md`: no explanatory text inside a
mock, product labels/values/states/errors only, one short destructive line max, only stored
fields, every action maps to a real route. Use existing tokens/fonts and phone sheet layout
(390×844 phones, 1440×900 sheets). Keep existing round 10 screens; extend and refine them.

Round 10 currently covers: console at rest/running with queued row, sessions, session menu,
model/effort picker, Inspector, Settings list, Defaults detail, Runs cards, Workspaces list/
detail, Gateways list, Connect/Claim/Connect a provider. Missing coverage to complete:

- **Console and composer states:** new/empty session; blocked composer (`No provider connected`,
  `No model allowed`); workspace waking (`Opening …` with stage); worker stopped; stream
  reconnecting/offline; error strips with Retry/Dismiss; optimistic send (`Sending…`,
  `Working…`); queued/steer rows with cancel pending; attachment chips (uploading, ready, failed,
  remove), attachment-only send, large-file error; draft restored with stamp; image thumbnails;
  sender/author/notice/compaction/reset/provider error/RTL samples; tool folded/open/failed with
  diagnostics; message actions without hover (long-press/overflow sheet with Copy/Fork).
- **Sheets and prompts:** agent picker sheet (same contents as desktop P2); rename/in-place or
  rename sheet; compact preview/confirm sheet with entries/turns; hide/restore + Hidden screen;
  file/photo picker sheet or system picker state (native iOS/Android look simplified); secret
  request card above composer; key/value secret answer sheet; restart-required state; keyboard-
  open compact composer layout (composer above keyboard, transcript short).
- **Settings panes (phone forms):** Models & providers (provider list + filter, allow models,
  login dialog/device code/API key prompt, errors); Agents (list + resolved detail/layers/guards);
  Secrets (list + add/rotate/delete forms); People (list + add/person models/revoke/restore);
  Remote access (status, preview zones, apply, enable/restart, check door, errors; no stored
  token or forget-token control per ADR 0044);
  Updates (available/checking/install confirm with active runs list, restarting, rollback,
  failed); loading/error/retry states.
- **Workspaces:** loading/error/empty; creating conflict error; opening/failed/stopped statuses;
  members add/remove errors; support preview sheet and bundle saved/share path; read-only
  (guest) state.
- **Runs:** loading/error/empty; search no-match; workspace filter change; refresh pending;
  subagent row; session opening from run? (only if route exists).
- **Gateways:** gateway detail/edit/Replace token/Check/Forget; connect gateway form (name,
  address, token or setup code); connecting/offline/unauthorized/switch states; claim/setup link.
- **Onboarding continuation:** Remote access step (preview/apply/enable/check/error); provider
  connect prompts (API key, device code, waiting/cancel/error); allow models + default model
  step; finish; connect/claim errors (wrong token, no answer, wrong setup code, bad email,
  already claimed); sign-in instead.
- **Mobile system states:** notification permission prompt; push notification/lock-screen
  preview with tap target (payload IDs only, no message/secret content); foreground banner;
  background/foreground resume/reconnect; share sheet for support bundle; dark and light coverage
  for every new screen; safe areas/home indicator on all.
- **Gallery:** update `index.html` mobile section and `README.md` round notes; regenerate all
  mobile screenshots with `shot.mjs`; verify live mock links; report scope and open design
  questions to the owner. Do not change app code or the architecture decisions.

Exit criteria: every flow above has phone mock screens (or a concise state sheet) with only real
product copy and stored fields; all screenshots regenerated; owner approval recorded 2026-12-18
before P3 implementation.

### P1 — Contract, capabilities, lifecycle types, route/window host

Status: implemented 2026-12-18. Frontend contract/capabilities/routes and Rust core command
foundation are green; `desktop/src-tauri` compile and Mac smoke remain pending.

Owner: one frontend agent + one Rust agent/contract pair. Blocks the rest.

Deliverables:

- Frontend: split `AppBridge` contract from implementations; add host capabilities
  (`host`, capabilities flags, layout mode source), lifecycle event subscription
  (foreground/background/network/deep-link), shared route targets and a window/navigation host
  interface; `bridgeTauri` desktop returns desktop capabilities; `bridgePreview` and journey
  fake bridge accept capability/layout overrides.
- Rust: add `platform_capabilities` command (desktop values; mobile values will follow in P5)
  and a no-op/desktop-appropriate lifecycle subscription foundation; keep existing commands
  untouched. Respect existing `#[tauri::command(async)]` pattern for blocking work.
- Keep current App behavior exactly (wide shell, Tauri desktop, preview fixtures); no visual
  change.
- Tests: unit tests for capability shape, route mapping, fake overrides; existing frontend,
  Rust, journey, visual tests pass.

Exit criteria: all existing checks green; a journey can boot the app with simulated `mobile`,
`web-compact`, and `web-wide` capability records without touching feature code.

### P2 — Command registry and wide shell extraction

Status: implemented 2026-12-18 (121 Vitest, 115 journeys, 13 visual snapshots unchanged).

Owner: frontend agent. Depends on P1.

Deliverables:

- Central command registry with ids, labels, availability rules, and handlers. Existing actions
  (new session, stop, queue/steer, compact, fork, rename, hide, settings/workspaces/runs/
  gateways/inspector, pickers, attach, send) call commands from buttons, menus, palette and
  shortcuts. Shortcut bindings are a desktop-attached layer only.
- Extract the current wide console/shell chrome from `App.tsx` into a wide shell component
  driven by route targets/window host; keep native window behavior on desktop, preview mock
  behavior, and visual snapshots unchanged.
- Hover-only actions get a visible menu/button counterpart in shared features (needed by compact
  shell; verify transcript/message actions, rail/kebab, chips).
- Tests: commands called once from each entry point, availability gating; shortcuts no-op when
  disabled/mobile; existing journeys/snapshots pass.

Exit criteria: wide shell renders from shared routes/commands; desktop tests remain green.

### P3 — Compact shell implementation

Status: complete 2026-12-19. Compact shell, screens and bottom sheets, `InputCapabilities` in the
contract and every source, compact journeys and dark/light visual snapshots, wide-touch tests
and browser shell switching with route/session/draft state preserved are green.

Owner: frontend agent. Depends P1, completes after P2. Approved mock round 11 is the design;
owner feedback may adjust.

Deliverables:

- Compact shell: stack navigation/back, header, safe areas, screen/sheet primitives, bottom
  sheets, fixed composer; route/state survives shell switches/resizes.
- Port mock screens as real components using real AppBridge data and commands:
  - Sessions list + workspace/gateway header + Hidden + New session.
  - Console at rest and running (queued row cancel, Stop/Queue/Steer, chips line, attachments).
  - Sheets: session menu, model/effort picker, agent picker, Inspector.
  - Settings list + all existing Settings panes as pushed screens (reuse real panes).
  - Workspaces list + detail; Runs cards; Gateways list; Onboarding single-column screens.
- Layout selector and input capability: add `InputCapabilities` (`touch`, `hover`, `pointer`)
  to the bridge contract/source and preview/fake overrides; Tauri phone stays compact, browser
  switches compact/wide by viewport with state preserved; input capabilities come from
  `matchMedia` in browsers and host defaults in Tauri. Never infer touch from compact or mouse
  from wide; verify wide-touch controls (visible actions, touch targets) as well as compact.
- Keyboard/touch: visible actions, touch targets, visual viewport/composer handling, Enter
  newline + send button on compact, IME composition guard; no hover-only controls, no shortcut
  labels.
- Tests: Playwright compact journeys (empty/loading/error, sessions, console run/queue/steer,
  attachments upload/draft/send, sheets, inspector, settings panes, workspaces, runs, gateways,
  onboarding); visual snapshots compact dark/light; existing wide journeys/snapshots unchanged;
  narrow and wide browser shell switch test with fake bridge.

Exit criteria: compact shell works end-to-end with the fake bridge in browser at phone size and
with simulated mobile capabilities; no desktop regressions.

### P4 — Web bridge and gateway hosting

Status: complete 2026-12-19 for the wide and compact web hosts. The gateway serves the single
`frontend/` build at `/` from `gateway/web/dist` with SPA fallback and missing-asset 404s;
`/next` and `/next/*` redirect to `/`. `bridgeWeb` covers the full AppBridge. Real-gateway wide
and compact browser journeys pass when enabled, each against its own fresh gateway install.
Web `/setup` onboarding and compact bundle receipt wording were fixed. `make` was unavailable
on the server, so build/copy commands were verified directly.

Owner: frontend agent + gateway agent. Depends P1. Can run parallel with P2/P3.

Deliverables:

- `bridgeWeb.ts` implementing the full AppBridge over same-origin HTTP + cookies + SSE:
  session/claim/sign-in, workspaces, conversations/entries/streams (lazy), send/abort/queue/
  withdraw/attachments (browser File multipart), drafts, provider auth events, defaults,
  settings panes (secrets, people, agents, updates), remote access, runs, support preview and
  bundle download, open URL, version/gateway info as available.
- Web host capabilities: single gateway/current origin, cookies, no multi-gateway saved list or
  connect-address field, no tray/native windows/shortcuts; browser upload/download/lifecycle.
- Gateway: serve the single frontend build from `gateway/web/dist` at `/` with SPA fallback
  routes and missing-asset 404s; `/next` and `/next/*` redirect to `/`; page routes include
  `/runs`, `/gateways`, `/update` (`/update/<tag>`); cookie auth and SSE unchanged; support
  bundle download works with cookie auth. (Historical 2026-12-18 plan served `/next/` while old
  `ui/` kept `/`; P8 switched `/` and retired old `ui/`.)
- Tests: unit tests for URL/body/response parsing and cookie/credentials behavior; real-gateway
  browser journeys through the web bridge (auth/claim, state/SSE, send, lazy paging, upload,
  download, settings, runs, both wide and compact widths); gateway route tests; no change to
  old ui tests.

Exit criteria: the new view runs in a browser against a real gateway through `bridgeWeb` with
real cookies, SSE and uploads, on both shells; the single build is served at `/` (old `ui/`
retired in P8).

### P5 — Tauri mobile foundation (iOS + Android)

Status: implemented 2026-12-19 on this Linux server; Android debug APK built and
`acornd-desktop` compiles for `aarch64-linux-android`. `desktop/core` has `SecretStore`
traits/adapters (desktop keyring; mobile Keychain/Android Keystore) and tests. Tauri shell has
mobile capabilities (`android-keystore`/`keychain`), secure-store commands, real run-finished
notifications, lifecycle events, network/back hooks, share-sheet bundle receipt, mobile upload
through the gateway webview (same-origin multipart fetch/cookies) and a minimal mobile
capability ACL with remote allowlist. Tauri commands added: `fetch_commands`,
`answer_secret_request`, `cancel_secret_request`, `update_releases`, `update_release`,
`update_notes`, `sign_out`, `mobile_gateway_set`; mobile uploads never call
`upload_attachment`. Mobile runtime bootstrap: first run shows a local `MobileGatewaySetup` page
that validates and probes an https gateway address before saving it via `mobile_gateway_set`,
then navigates the main webview to `<origin>/` so the web bridge (same-origin fetch/cookies/SSE)
takes over and acornd's own login happens in the webview (Cloudflare Access is removed by ADR
0044); later runs read the saved origin through the async `mobile_gateway_get` command, probe
the gateway, and open it or show Retry and Change gateway. Saved-config read or validation failures are logged
and shown on setup instead of being treated as first run; Android flushes WebView cookies on a
background worker on pause/stop/destroy. Mobile
remote uses a mobile bridge composed of the web bridge plus native capability commands
(`platform_capabilities`, lifecycle, notifications, share sheet/bundle, `secret_store_*`,
`open_url`, back events); no Rust gateway client is called on mobile. Changing gateway on mobile
remote accepts an https address without a token. Desktop and web unchanged. `gen/android` is
generated and committed-ready (build output/caches/secrets ignored). Debug APK:
`desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
(761,309,242 bytes, SHA-256 `84eb5a61af0467e8883206e0446d3a5902c9890d1195fdb677ce306cdb994aeb`,
2026-12-19 03:30 UTC, default debug key). `gen/apple`, iOS build, release signing and Android/
iOS device smoke remain for a Mac/phone.

Owner: Rust/mobile agents; iOS subtask needs Mac. Depends P1. P5a/P5b can run in parallel after
the adapter trait shapes are fixed. P5 splits into core (`desktop/core`), Tauri shell + mobile
projects (`desktop/src-tauri`), and frontend bridge (`frontend/`).

Deliverables:

- Mobile host architecture (ADR 0043): the Tauri webview loads the gateway-served web frontend
  at the gateway origin and uses the existing web bridge (same-origin fetch, cookies, SSE), so
  acornd's password/passkey login happens as a normal browser login in the webview (no Cloudflare
  Access; ADR 0044) and no cookie is copied into Rust. The Rust reqwest gateway client is not used on mobile. Native capabilities
  (secure storage, notifications, share/bundle save, lifecycle/back/network, `open_url`, back
  events) are Tauri commands; uploads use the webview File input through the web bridge. On
  first run a local `MobileGatewaySetup` page validates and saves an https gateway with
  `mobile_gateway_set`, then loads `<origin>/`; later runs load the saved origin directly.
- Generate and commit `gen/apple` and `gen/android` (`tauri ios init`, `tauri android init`),
  with template ignores (build output, Gradle caches) plus repo ignores for `*.jks`,
  `*.keystore`, `*.p12`, `*.mobileprovision`, `*.provisionprofile`, `*.apk`, `*.aab`, `*.ipa`,
  `local.properties`, `key.properties`, `keystore.properties`, `Pods/`, `DerivedData/` and
  `desktop/target/`. Configure app identifier, icons, capabilities/ACL, Info.plist/AndroidManifest
  permissions. **Status:** `gen/android` generated and committed-ready on 2026-12-19; `gen/apple`
  still needs a Mac (`tauri ios init`).
- Target cfg: `platform_capabilities` returns `host: "mobile"` and mobile host capabilities
  (and desktop reports touch/hover/pointer input defaults); phone layout is compact, tablet
  may choose wide by width later; desktop menu/tray/titlebar code stays under `cfg(desktop)`;
  update desktop download path behind adapter.
- Platform adapter traits + implementations:
  - Credentials: Rust `SecretStore` layer with one adapter per host; desktop keyring stays for
    desktop; iOS Keychain and Android Keystore adapters are implemented as Tauri commands.
  - File picker/upload: **as implemented (ADR 0043)** mobile loads the gateway-served frontend
    in its webview and uploads with browser File + same-origin multipart fetch/cookies, so no
    byte array crosses JSON IPC; desktop keeps `upload_attachment` with bytes. Native picker/
    streaming Rust upload is the earlier plan and is not used on mobile.
  - Share/save bundle: mobile fetches the bundle with cookies and opens the native share sheet;
    desktop Downloads preserved; web downloads via browser anchor.
  - Local notifications: real platform notification permission and `notify_run_finished` with
    real outcome/title/duration fields; fixture notification copy is gone.
  - WindowHost/lifecycle basics: compact/native back hooks; lifecycle event emission for P6.
- Boot/build:
  - Android SDK/NDK/JDK are installed on this Linux server at `/home/marcelo/tools/android-sdk`
    (platform 37, build-tools 37.0.0, NDK 29.0.13846066) and `/home/marcelo/tools/jdk-25.0.5.1+2`;
    `source /tmp/android-env.sh` sets the environment. `gen/android` is generated and the debug
    APK builds here. Xcode and WebKit dev libs remain absent: `gen/apple` and iOS build need a
    Mac.
  - iOS build on Mac with Xcode/signing (simulator first, device second).
  - Android device/emulator smoke pending; debug APK is not installed or run here.
- Tests: Rust adapter tests with fakes; capacity/upload streaming tests; mobile smoke checklist
  (connect over Tailscale HTTPS or a Cloudflare Tunnel with acornd's own login, open
  workspace/session, send, upload, compact shell, share bundle, credential restore). Keep desktop
  Rust tests green.

Exit criteria: both mobile targets build; app boots in simulator/emulator/device, connects to a
gateway, runs compact shell, uploads a large file without memory blow-up, and stores
credentials in the platform store. No desktop regressions. **Status 2026-12-19:** Android target
compiles and debug APK builds; iOS build, release signing and device smoke remain.

### P6 — Lifecycle, background, deep links and navigation integration

Status: implemented 2026-12-19; device verification pending. Frontend and Rust lifecycle events
stop/detach streams and flush drafts on background, reconnect/refresh on foreground/resume,
react to network online/offline, restore gateway/workspace/session/route on cold start, queue
deep links until subscription, close sheets before stack/screen on native back, and use browser
history/back on narrow web. Android ConnectivityManager and iOS NWPathMonitor/edge-swipe code
are written and type-checked; real-device/WebView smoke remains.

Owner: Rust + frontend agents. Depends P3 + P5.

Deliverables:

- Foreground/background events wired on mobile; background stops/detaches SSE, flushes draft/
  route; foreground reconnects and refreshes state/transcript; network change reconnects;
  visibility/online/offline equivalent on web.
- Cold start restores last gateway/workspace/session/route; push/deep-link route entry point.
- Android system back + iOS back swipe integrated with compact stack; browser history on narrow
  web; sheets close first.
- Keyboard/composer behavior on device; safe areas; uploads foreground-only behavior; clear
  state when switching gateways/background.
- Optional security hardening (app switcher privacy) only if owner asks.
- Tests: fake lifecycle journeys (background/foreground/network/route restore/back), Rust
  lifecycle/stream stop-start tests, device smoke on iOS/Android, web visibility tests.

Exit criteria: backgrounding the app drops the stream, returning refreshes state, drafts/routes
restore after kill, back gestures work, and no background polling/streams remain.

### P7 — Push notifications

Status: skipped by the owner (2026-12-18; confirmed 2026-12-19). Nothing was implemented and no
stub code was added; no gateway push sender or device registration is built. P7 stays
skipped/blocked until the owner unblocks it and decides ownership. The deliverables below are
the plan if push resumes.

Owner: gateway + mobile agents. Depends P5 + P6; blocked until the owner unblocks push.

Deliverables:

- Gateway device registration/unregistration routes + storage (tokens, platform, gateway id,
  notification prefs), APNs/FCM sender or relay client, event triggers (run finished/failed,
  action required, update available if enabled), no message/secret content in payloads.
- App: ask permission at sensible point; register/refresh/delete tokens; handle foreground vs
  background; iOS APNs entitlements, Android FCM service + notification channels/runtime
  permission; tap routes to session/screen via deep link; local foreground notifications.
- Protocol/fixtures/docs/features/tests; fake gateway push tests; device push tests (needs real
  APNs/FCM credentials).
- Security review: tokens never in logs/events; payload IDs only.

Exit criteria: closing the app and finishing a run delivers a notification on real iOS and
Android devices; tapping opens the right session; no sensitive content crosses push.
Not implemented (P7 skipped, no stub code).

### P8 — Old UI parity, one build, retire `ui/`

Status: complete 2026-12-19. Parity audit (2026-12-18, `docs/ui-parity-audit.md`, now
historical) and owner-confirmed bar landed in `frontend/` with tests. Gateway `/` serves the
single frontend build from `gateway/web/dist` with SPA fallback and missing-asset 404s; `/next`
and `/next/*` redirect to the matching `/` path. Old `ui/`, `tools/check-ui.mjs`, old UI
Makefile/CI targets, and the `/next` embed are removed; release CI builds `frontend/` into
`gateway/web/dist`. Checks at P8 completion: 294 unit tests, 167 journeys (1 skipped by
default), 25 visual snapshots, and gateway `go test -short ./...` green; final baseline after
P3-P6 is in section 4.

Owner: frontend + gateway agents. Audit and implementation complete.

Deliverables:

- Parity audit old `ui/` vs new view; port missing flows in the accepted parity bar (minimum:
  rich markdown pipeline with sanitization/highlight/mermaid as used today, mid-run secret
  request card; plus the six small wired gaps recorded in section 6; commands/slash list,
  provider auth, draft/attachments, workspace/person flows, update/remote flows, RTL,
  keyboard/palette behavior). Each port gets tests. Unwired old components do not count for
  parity; turn grouping, "Latest" jump pill and transcript virtualization are required
  follow-up tasks, not yet done, sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization (owner decision 2026-12-19),
  as a separate item.
- Single build: new frontend build embedded at `/` by gateway and bundled by Tauri. The `/`
  switch and deletion of old `ui/` ride in one change with the P8 parity ports because old
  `ui/` cannot be served under a prefix cheaply. Update `Makefile`, Tauri `frontendDist`, gateway
  embed path, `tools/check-ui.mjs`, old ui tests and docs; remove old `ui/` source/build wiring
  after green.
- Update `ARCHITECTURE.md` (UI layer/description), `docs/features.md`, README and tests; the
  frontend lives at root `frontend/` (moved from `desktop/frontend` as one small standalone
  mechanical change right after P3 landed, before P8 parity work), with all checks green.

Exit criteria: gateway `/` serves the new view, no old `ui/` build/runtime dependency remains,
all browser/Go/frontend tests green, Tauri and gateway use one frontend output.

### P9 — Windows/Linux desktop and release/update pipeline

Status: not started; Windows/Linux desktop and packaging are later per the owner; release
signing and signed artifacts remain open. Android debug APK is built unsigned; iOS/macOS builds
and signing need a Mac.

Owner: release/platform agents. Depends P6/P8. Signed builds/signing and Windows/Linux priority
remain open; iOS is TestFlight and Android is an APK file. This server cannot build iOS or
Windows.

Deliverables:

- Windows adapter/packaging (WebView2 bootstrapping, Credential Manager, installer/signing) and
  Linux packaging (WebKitGTK deps, Secret Service fallback/error, tray/Wayland differences,
  `.deb`/AppImage), subject to owner priority.
- macOS signing/notarization, app icon/version from build, updater; iOS TestFlight and Android
  APK builds/signing; TestFlight metadata/privacy declarations; signed artifacts and builds come
  later.
- Client/gateway version compatibility check; CI matrix (macOS/iOS, Linux/Android, Windows
  when enabled, tracked as P10 and specified in `docs/engineering/builds.md`); smoke/device test
  scripts.
- Release docs and rollback plan; no self-update on mobile; gateway still self-updates.

Exit criteria: signed artifacts for agreed platforms; smoke green; version compatibility
surfaced in app; old ui retired; CI covers agreed targets.

### P10 — Build workflows and release channels

Status: in progress (2026-12-19). The policy is in `docs/engineering/builds.md`.
`.github/workflows/build.yml` owns the shared frontend/worker/gateway jobs and one job per
platform target, creates the draft PR or version release, writes `sha256sums.txt` and runs the
cleanup job; `.github/workflows/pr-close.yml` removes a closed PR's release, tag and caches.
`release.yml` is retired and folded into the build workflow. `build.yml` is green on PR #102
and the PR channel is live, with CI green on PR #102. Open items: Android signing done; version tag path still to be exercised with the next tag;
`pr-close.yml` untested; remaining signing secrets. Owner decision (2026-12-19): there is no Apple Developer Program account, so
macOS builds stay unsigned/ad-hoc and iOS stays an unsigned simulator `.zip`; signing secrets
for other platforms are still collected one at a time.

Owner: release/platform agents. Depends on P5/P9 for the platform packaging and signing inputs;
the shared build jobs and PR test releases can start before every platform package exists.

Tasks:

1. Add one build workflow, separate from `ci.yml`, with one job per target: Linux desktop,
   Windows desktop, macOS desktop (arm64 and Intel), Android and iOS. Follow the rules in
   `docs/engineering/builds.md`: native runners, parallel jobs, one job per platform, failed legs
   re-runnable alone.
2. Reuse shared output: build `frontend/dist` once and pass it to client jobs; cross-compile the
   Go gateway binaries on Ubuntu and build `worker.tar.gz` once. Cache only toolchains and
   dependencies, keyed by lockfile and OS. Never cache `desktop/src-tauri/target`,
   `node_modules` or `frontend/dist`.
3. Add the pull-request channel: on client-input changes, build every platform and publish a
   pre-release tagged `pr-<number>`, marked pre-release and never latest. Upload into a draft;
   publish only after every leg passes. Delete the release, tag and caches when the PR closes.
4. Keep the manual version release: a `make release V=...` tag on `main` builds all platforms
   under one version, signed where keys exist, with installers, `worker.tar.gz` and
   `sha256sums.txt`. Keep the existing gateway binaries and worker release working.
5. Enforce the artifact rules in every workflow: handoff artifacts use `retention-days: 1`,
   failure debug output uses `retention-days: 3` and uploads only on failure, and a cleanup job
   deletes the run's artifacts after a successful publish. Set repository retention to 14 days
   or less. Never upload signing keys or tokens.
6. Collect signing inputs one platform at a time and put them in GitHub Actions secrets, never in
   the repository or an artifact. The checklist is in the "Signing: what we need" section of
   `docs/engineering/builds.md`.
7. Smoke-test the PR test build and the version release on each target, then update this plan
   and `docs/engineering/builds.md` with what changed.

Exit criteria: a pull request produces downloadable test builds on every agreed platform and
its release is removed when the PR closes; a version tag produces one signed release with all
platform assets and a checksum file; successful runs leave no artifacts; platform builds run in
parallel and meet the speed rules in `docs/engineering/builds.md`.

## 6. Owner decisions needed before/during work

### Decisions (recorded 2026-12-18)

**Decided**

1. **Push service ownership** (blocks P7): self-hosted gateway configured with owner APNs/FCM credentials, or an acornd-operated relay. Needed before gateway push sender design. — **SKIPPED for now.** Stub the push hook; no gateway push sender design yet. P7 stays blocked.
2. **Phone connectivity outside Tailscale** (affects P5 usability): if the Tauri app is used away from Tailscale, add an OAuth/Cloudflare Access flow or another remote auth; otherwise require Tailscale/LAN plus HTTPS (`tailscale serve`). Web host already works through Cloudflare Access in a browser. — **Cloudflare Access**, same as the web app. No separate OAuth flow. **Superseded 2026-12-24 (ADR 0044):** the web and mobile webview reach the gateway through Cloudflare Tunnel when configured and sign in with acornd's own password/passkey login; no Cloudflare Access app or separate OAuth flow exists.
3. **Android secure storage** (P5): choose a Tauri plugin/store or a small native Keystore helper; current `keyring` dependency has no Android backend. — **A Rust SecretStore layer with one adapter per host**; Android adapter wraps the Android Keystore (use a maintained Tauri v2 plugin behind the adapter if one exists, otherwise a small native helper). Keyring stays for desktop.
4/9. **Desktop OS priority** (P9) / **App store distribution** (P5/P9): Windows/Linux now or after macOS/iOS/Android; affects adapters, CI, signing. TestFlight/internal distribution vs public store for iOS; Play/internal APK vs store for Android; Apple Developer account/signing. — **iOS via TestFlight, Android as an APK file.** Signed artifacts and builds come later; this server cannot build iOS or Windows.
5. **Generated mobile projects** (P5): commit `gen/apple`/`gen/android` or generate per build; choose before agents scaffold them. — **COMMIT `gen/apple` and `gen/android`.** Ignore only build output (`gen/android/app/build`, Gradle caches, Pods) and secrets/keys/certs.
6. **Old UI parity list** (P8): confirm the parity bar in `docs/ui-parity-audit.md` (minimum: rich markdown pipeline, mid-run secret prompt, slash list, settings/workspace/update/remote gaps) and whether unwired old component surfaces count; decide temporary gateway path name and when to switch `/`. — **Parity bar:** ACCEPTED the minimum bar, plus the six small wired gaps: (a) composer context meter + Compact threshold + dialog context text, (b) coarse-pointer Enter rule, (c) harness-down/reconnecting pill + disabled composer, (d) provider login details (copy address/code, Try again, single-method auto-start, forget/disconnect confirm, provider search), (e) session rail extras (Secrets row action, unread marks, stale-run age, date grouping, hide New conversation for guests), (f) rail width/collapse persistence. **Unwired old components:** do NOT count for parity. **Gateway path switch:** the `/` switch and deletion of old `ui/` ride in one change with the P8 parity ports; old `ui/` cannot be served under a prefix cheaply. **Required follow-up tasks (owner decision 2026-12-19), not yet done, sequenced one at a time:** turn grouping, "Latest" jump pill and transcript virtualization — in the order: "Latest" jump pill, turn grouping, virtualization.
7. **Frontend location/name** (P8): keep `desktop/frontend` until retirement, or move to a neutral path (`web/`/`frontend/`) as a standalone change. — **Move `desktop/frontend` to root `frontend/`** as one small standalone change right after P3 lands, before P8 parity work.
8. **Mobile mocks** (P0/P3): owner review/approval of the completed P0 mobile mocks before finalizing compact shell; tablet/landscape support timing later. — **APPROVED** (round 11 + dark pass + ScanSearch Inspector), so P3 proceeds. **Tablet/landscape:** later.

**Open (still undecided: hardware builds and signing)**

- **Hardware builds and signing**: signed artifacts and builds come later; they need the target
  machines (Mac with Xcode for iOS/macOS, Windows when enabled). There is no Apple Developer
  Program account (owner decision 2026-12-19), so macOS and iOS stay unsigned/ad-hoc and
  simulator-only. This server cannot build iOS or Windows. Android debug APK is built here with
  the debug key.
- **Required transcript follow-up tasks (owner decision 2026-12-19)**: turn grouping, "Latest" jump pill and transcript
  virtualization are required, not yet done, and sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization; not part of the required P8 parity bar.

### Status updates (2026-12-19)

The 2026-12-18 decisions above stand as history. Owner decision (2026-12-19): there is no Apple
Developer Program account, so Apple signing remains blocked and macOS/iOS stay unsigned/ad-hoc
and simulator-only. Current state: P3-P6 and P8 landed; the
frontend is at root `frontend/`; the gateway serves it at `/`; old `ui/` is retired; `gen/android`
is generated and the Android debug APK builds; `gen/apple` still needs a Mac. P7 push is
skipped with nothing implemented and no stub code (push ownership is only needed if the owner
resumes it). P9 Windows/Linux desktop and packaging are later per the owner; release signing
and iOS/Mac builds remain open. P10 `build.yml` is green on PR #102 and the PR channel is live; CI is green on PR #102.
Android signing is done; the version tag path, `pr-close.yml` and other signing secrets remain
open. Tablet/landscape layouts are
later. The three transcript
follow-up tasks (turn grouping, "Latest" jump pill, virtualization) are required, not yet done,
and sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization
(owner decision 2026-12-19).

## 7. Verification commands for agents

From repo root (direct commands when `make` is unavailable; `make` is absent on the current
server):

```bash
# Frontend (root frontend/, default base /)
cd frontend
npm run build
npm run typecheck
npm run lint
npm run format:check
npm test
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu npm run test:journeys
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium

# Gateway and worker
cd gateway && PATH="$HOME/.local/go/bin:$PATH" go test -short ./...
cd worker && PATH="$HOME/.bun/bin:$PATH" bun test

# Rust core
PATH="$HOME/.cargo/bin:$PATH" CC=/tmp/toolchain/cc RUSTFLAGS="-C linker=/tmp/toolchain/cc" \
  cargo test --manifest-path desktop/Cargo.toml -p acornd-core

# Android target check and debug APK
source /tmp/android-env.sh
NDK_BIN="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
export PATH="$NDK_BIN:$PATH"
export CC_aarch64_linux_android="$NDK_BIN/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$NDK_BIN/llvm-ar"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$NDK_BIN/aarch64-linux-android24-clang"
PATH="$HOME/.cargo/bin:$PATH" \
  cargo check --manifest-path desktop/Cargo.toml -p acornd-desktop --target aarch64-linux-android
cd desktop && npx tauri android build --debug --apk
```

Android environment notes: `source /tmp/android-env.sh` sets `JAVA_HOME` (JDK 25 at
`/home/marcelo/tools/jdk-25.0.5.1+2`), `ANDROID_HOME`
(`/home/marcelo/tools/android-sdk`), `NDK_HOME` (`.../ndk/29.0.13846066`) and PATH, but it does
not put the NDK LLVM bin on PATH. The `NDK_BIN` and `CC_*`/`AR_*`/linker exports above are what
let a standalone cargo check find the Android clang wrapper; the `tauri android build` command
sets these itself. Use `NDK_BIN="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"` from the
NDK path above.
`cd desktop && npx tauri android build --debug --apk` runs the frontend build before packaging;
pass `-c '{"build":{"beforeBuildCommand":""}}'` when reusing an existing `frontend/dist`.
Output: `desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`.

Real-gateway browser journeys use the build at `/` (default base):

1. `cd frontend && npm run build`, then copy `frontend/dist` into `gateway/web/dist` (keep
   `.gitkeep`).
2. Build a gateway binary from `gateway/cmd/acornd` (for example `/tmp/acornd-web-test`).
3. Start a fresh install on a free loopback port with a short temp data dir and a
   `--workspaces-dir` under `/tmp`, with env `ACORND_DEV_PROVIDER=1 ACORND_MODEL=faux/faux-1
   ACORND_SANDBOX_ENGINE=host ACORND_TEST_HOST=1
   ACORND_WORKER=/home/marcelo/workspace/acornd/worker`.
4. Create its token with `/tmp/acornd-web-test token --data-dir DIR > tmpfile` and copy the
   result to `DIR/token` (do not redirect directly into `DIR/token`; it truncates the file).
5. From `frontend/`, run one spec against its own fresh install:
   `ACORND_WEB_GATEWAY_URL=http://127.0.0.1:PORT ACORND_WEB_GATEWAY_DIR=DIR npx playwright test
   --config playwright.journeys.config.ts --project=chromium tests/journeys/web-gateway.spec.ts`
   (wide) or `tests/journeys/web-gateway-compact.spec.ts` (compact). Each needs its own fresh
   gateway install because the specs expect to claim or sign in against a fresh install.

Mobile/iOS builds and real-WebView/device smoke tests run on their target machines, not this
server. Do not claim a mobile/platform feature is done until it passes on that platform.
