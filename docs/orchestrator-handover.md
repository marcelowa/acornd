# Orchestrator handover — 2026-12-18

> Historical handover (2026-12-18). P8 has since switched the gateway to serve `frontend/` at
> `/` and retired old `ui/`; see the [Handover 2026-12-19](#handover-2026-12-19) at the end of
> this file, `docs/multi-platform-plan.md` and `ARCHITECTURE.md` for current state. Own login
> and device sessions landed 2026-12-24 (ADR 0044): where this history says Cloudflare Access
> login, read acornd's own password/passkey login served by the gateway; Cloudflare Tunnel is
> exposure only.

You are taking over as orchestrator for acornd in `/home/marcelo/workspace/acornd` on the
`coding` headless Debian server. Next work is multi-platform, not more desktop-only slices.

Read before acting:

1. Root `AGENTS.md` and `docs/engineering/standards.md` (including T15: the three UI axes).
2. `docs/multi-platform-plan.md` — authoritative architecture D1–D20, contracts, current state,
   work packages P0–P9, owner decisions, checks. Status lines inside it are current.
3. `ARCHITECTURE.md` (still describes gateway + old `ui/`), `docs/desktop-plan.md`,
   `docs/desktop-direction.md`, `desktop/README.md`.
4. `docs/ui-parity-audit.md` (P8 audit) and
   `docs/ui-workflow/rethink-desktop/{AGENTS.md,README.md}`.

## Status at handoff

Done and green on this server:

- **Desktop slices 1–8** in `desktop/core`, `desktop/src-tauri`, `frontend/`. Mac smoke
  for slices 4–8 is still pending.
- **P0 mobile mocks**: round 11 (26 new sheets, 31 mobile sheets total) + dark-only pass.
  Gallery reorganized into current `index.html` (Wide + Compact by journey/state),
  `side-by-side.html` (wide/compact pairs), `rounds.html` + `rounds/*.html` archive, shared
  `gallery.css`. Every current card labelled layout · input · host. Inspector uses the
  ScanSearch icon in the mocks. Gallery: `http://coding.tailed76ef.ts.net:7780/` (Bun
  `serve.ts` running in `docs/ui-workflow/rethink-desktop/`). Owner approval of the mocks
  before P3 starts is still open; gallery structure is approved and done.
- **Three UI axes written**: layout mode (wide/compact), input capability (touch/hover/pointer)
  and host capability are independent. Written in root `AGENTS.md`, standards rule T15,
  plan D4/D6 (including proposed `InputCapabilities`), and mock `AGENTS.md`. **Code still lacks
  `InputCapabilities`**: P3 must add it to the bridge contract/source (browser `matchMedia`,
  Tauri defaults, preview/journey-fake overrides) before touch/shell work finalizes. Current
  P2 code uses `capabilities.host === "mobile" || layout === "compact"` for touch actions and
  host/layout checks for shortcuts; rework to use input capability where behaviour differs.
- **P1 foundation**: `bridgeContract.ts` (AppBridge, temporary DesktopBridge alias,
  HostCapabilities, LayoutMode, LifecycleEvent), `capabilities.ts`, `routes.ts` (RouteTarget,
  path/window mapping, NavigationHost), preview/journey-fake capability and layout overrides;
  Rust `desktop/core/src/platform.rs`, `desktop/src-tauri` commands `platform_capabilities` and
  `subscribe_lifecycle` (no-op foundation); lifecycle event name `lifecycle-event`.
- **P2**: `commands.ts` central command registry shared by buttons, menus, palette and desktop
  shortcuts; wide shell extracted to `shells/WideShell.tsx`; touch hosts get visible action
  controls without hover; shortcuts gated by capabilities/layout.
- **P4**: `bridgeWeb.ts` implements full AppBridge over same-origin fetch/cookies/SSE, session
  claim/sign-in/sign-out/session-lost, workspaces/conversations/lazy entries/drafts/provider
  auth/settings/remote/runs, browser File multipart upload, browser bundle download,
  visibility/online lifecycle. `WebSessionGate.tsx` handles browser claim/sign-in; web
  capabilities hide multi-gateway controls; `desktopBridge()` picks injected test bridge,
  Tauri runtime, preview when `?preview=1`, else web. Gateway serves the new frontend at
  `/next/` with SPA fallback (`gateway/web/next` embed, placeholder `.gitkeep`), keeps old
  `ui/` at `/`, adds page routes `/runs` and `/gateways`; `Makefile ui-build` builds both old
  `ui/` and `frontend/` (using `ACORND_BASE=/next/`). `Makefile` exists but `make` is not
  installed on this server; commands were verified directly.
- **P8 audit only**: `docs/ui-parity-audit.md` lists old `ui/` parity gaps and a recommended
  parity bar. No parity ports implemented yet.

Not started / blocked:

- **P3 compact shell**: waits for and includes the three-axis/input-capability update. Mock
  round 11 is the phone design. After P3, add compact-width real-gateway browser journeys (P4
  wide real-gateway journey already passes) and keep wide snapshots unchanged.
- **P5 Tauri mobile foundation**: blocked on owner decisions below (Android secure storage,
  generated projects committed, phone connectivity, distribution/signing, Android toolchain).
- **P6 lifecycle/background/navigation**: needs P3 + P5.
- **P7 push**: blocked on push-service ownership decision.
- **P8 parity ports + single build + retire old `ui/`**: needs owner parity-bar confirmation and
  P3/P4.
- **P9 Windows/Linux desktop + release/signing/CI**: needs owner priority/signing decisions.
- No generated `gen/apple`/`gen/android`, no push, no mobile adapters, no Windows/Linux packaging.

## Test baseline (current)

- Frontend (`frontend/`): build, lint, format:check; **142 Vitest**; **117 journeys
  passed** + 1 env-gated real-gateway journey skipped by default (**it passed when run against a
  fresh gateway** for the wide web host); **13 visual snapshots**, byte-identical to before.
  `ACORND_BASE=/next/ npm run build` verified; default build uses base `/`.
- Gateway: `cd gateway && PATH="$HOME/.local/go/bin:$PATH" go test -short ./...` green; gofmt
  clean. Gateway `httpapi` tests include `/next/` serving/SPA/auth/cookie support-bundle tests.
- Rust: `acornd-core` **107 tests** green; cargo fmt clean. `desktop/src-tauri` cannot compile
  on this server (no GTK/WebKit dev libs); Mac compile/smoke remains pending.
- Worker: last known 284 tests (1 skipped sandbox test); no worker changes since slice 8.
- Old `ui/` stays at `/`; new frontend at `/next/`; old ui tests unchanged.
- Gallery: 13 gallery HTML files, 702 local file references checked, 0 broken; pages return 200;
  Playwright at 1440×900 found no overflow, broken images or page errors.

## Checks and environment

```bash
# Frontend
cd frontend
npm run build
npm run lint
npm run format:check
npm test
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu npm run test:journeys
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium
ACORND_BASE=/next/ npm run build    # check index asset URLs start with /next/

# Rust core
PATH="$HOME/.cargo/bin:$PATH" CC=/tmp/toolchain/cc RUSTFLAGS="-C linker=/tmp/toolchain/cc" \
  cargo test --manifest-path desktop/Cargo.toml -p acornd-core

# Gateway and worker
cd gateway && PATH="$HOME/.local/go/bin:$PATH" go test -short ./...
cd worker && PATH="$HOME/.bun/bin:$PATH" bun test
```

Real-gateway web journey (already passed once): build frontend with `ACORND_BASE=/next/`, copy
`dist/` into `gateway/web/next/` (keep `.gitkeep`), build `/tmp/acornd-web-test` from
`gateway/cmd/acornd`, start a fresh install with a short temp data dir and
`ACORND_DEV_PROVIDER=1 ACORND_MODEL=faux/faux-1 ACORND_SANDBOX_ENGINE=host ACORND_TEST_HOST=1
ACORND_WORKER=/home/marcelo/workspace/acornd/worker`, create its token with
`/tmp/acornd-web-test token --data-dir DIR` (write the output to a temp file, then copy into
`DIR/token`; redirecting straight to `DIR/token` truncates it), then run:
`ACORND_WEB_GATEWAY_URL=http://127.0.0.1:PORT ACORND_WEB_GATEWAY_DIR=DIR npx playwright test
--config playwright.journeys.config.ts --project=chromium tests/journeys/web-gateway.spec.ts`.
The spec itself is `frontend/tests/journeys/web-gateway.spec.ts`; it expects a fresh
setup-mode install and a `faux` provider allowlist it writes with the token.

Other environment facts:

- `HERDR_ENV=1`. Herdr agent `mobile-mocks` is idle/done in pane `w4:pP`; old idle panes
  `w4:p2`, `w4:p4` exist. No implementation task is running. Spawn new agents in the current
  tab's right column with `--no-focus --cwd "$PWD"` per the herdr-agent skill; close
  implementation panes when done.
- Repo is uncommitted: `desktop/`, new docs, mocks, gateway/worker edits. Never revert or commit
  unless the owner asks. Shared contract files (`bridge.ts`/`bridgeContract.ts`, capabilities,
  routes, commands) have one owner at a time; parallel packages need disjoint file ownership.
- `make` is not available; run commands directly. Go is at `~/go`/`~/.local/go`; Bun at
  `~/.bun/bin`; Node via nvm; Rust via `~/.cargo/bin`.

## Owner decisions still needed

1. **Approve mobile mocks** (round 11 + dark pass + ScanSearch Inspector) so P3 can start.
   Mock `README.md` has open design questions (push content, `Share bundle` wording, provider
   login wording, offline gateway screen shape, per-pane empty copy, keyboard sheet sizes,
   tablet later).
2. **P7 push ownership**: self-hosted owner APNs/FCM credentials or an acornd relay.
3. **Phone connectivity outside Tailscale**: add OAuth/Cloudflare Access flow or require
   Tailscale/LAN HTTPS (`tailscale serve`).
4. **Android secure storage**: choice of Tauri plugin/store or native Keystore helper (current
   `keyring` has no Android backend).
5. **Generated mobile projects**: commit `gen/apple`/`gen/android` or generate per build?
6. **Distribution/signing**: TestFlight/internal vs public store for iOS; APK/Play for Android;
   Apple Developer account/signing; Windows/Linux desktop priority and release/signing choices.
7. **P8 parity bar**: confirm `docs/ui-parity-audit.md` (minimum rich markdown pipeline,
   mid-run secret card, slash list, settings/workspace/update/remote gaps), whether unwired old
   component surfaces count; temporary gateway path is `/next/` — confirm when to switch `/`;
   whether/when to move frontend path from `desktop/frontend` (done: moved to `frontend/`
   after P3).
8. **Tablet/landscape timing**: axes are now written (tablet = mobile host + touch input + wide
   or compact layout); no tablet mocks/code yet.

## Next steps

1. On mock approval, start **P3 compact shell** (frontend): add `InputCapabilities` contract
   source first, then compact shell, phone journeys/snapshots, wide-touch checks, browser shell
   switch. Keep wide journeys/snapshots unchanged; preserve touch-aware visible actions.
2. After P3: add compact-width real-gateway browser journeys, then **P6** once P5 lands.
3. On decisions 3–6, start **P5** mobile foundation with separate iOS/Android ownership; close
   finished panes.
4. **P8** after parity-bar confirmation and P3/P4; **P7** after push decision; **P9** after
   priority/signing decisions.
5. Keep `docs/multi-platform-plan.md` status/current state updated after each package, run
   deslop per package, add tests, and update `docs/features.md` for observable features.

# Handover 2026-12-19

Current handover for acornd at `/home/marcelo/workspace/acornd` on the `coding` headless
Debian server. The `Orchestrator handover — 2026-12-18` above is history.

## Current state

Done and green on this server (2026-12-19):

- **P0-P6 and P8 implemented.** Desktop slices 1-8, P1 contract/capabilities, P2 command
  registry + wide shell, P3 compact shell, P4 web host, P5 mobile foundation, P6 lifecycle/
  navigation, P8 parity/single build/old `ui/` retirement. P7 push is skipped with nothing
  implemented and no stub code. P9 Windows/Linux and tablet layouts are later per the owner.
- **Single frontend:** `frontend/` at the repo root is the only UI source and lives at `/` in
  the gateway embed (`gateway/web/dist`) and in the Tauri bundle. SPA fallback and explicit page
  routes cover `/settings`, `/workspaces`, `/runs`, `/gateways`, `/setup`, `/c`, `/w/...`,
  `/sessions`, `/inspector`, `/update`, `/update/<tag>`; missing assets are 404; `/next` and
  `/next/*` 301-redirect to the matching `/` path. Old `ui/`, its tests, `tools/check-ui.mjs`
  and old UI Makefile/CI targets are deleted; `docs/ui-parity-audit.md` is historical.
- **P3 compact shell:** `InputCapabilities` (`touch`, `hover`, `pointer`) is in the bridge
  contract and every source; compact shell, screens and bottom sheets cover sessions, console,
  settings, workspaces, runs, gateways and onboarding; compact journeys and dark/light visual
  snapshots; wide-touch actions/touch targets; browser shell switching preserves route,
  session and draft.
- **P4 web host:** `bridgeWeb` implements the full AppBridge over same-origin fetch/cookies/SSE
  with `WebSessionGate` (claim/sign-in/expired/sign-out, no token storage), JSON/multipart
  uploads, browser bundle downloads and lifecycle. Real-gateway wide and compact browser
  journeys pass when enabled, each against its own fresh gateway install. Web `/setup`
  onboarding and compact bundle receipt wording were fixed.
- **P5 mobile foundation:** ADR 0043 (mobile webview loads gateway-served frontend and uses
  the web bridge; acornd login in the webview per ADR 0044, no Cloudflare Access; no Rust reqwest client on mobile).
  Mobile runtime bootstrap implemented: first run shows a local `MobileGatewaySetup` page that
  validates an https gateway address and saves it via `mobile_gateway_set`, then navigates the
  main webview to `<origin>/` so the web bridge (same-origin fetch/cookies/SSE) takes over and
  acornd login happens in the webview; later runs load the saved gateway origin
  directly. Mobile remote uses a mobile bridge composed of the web bridge plus native capability
  commands (`platform_capabilities`, lifecycle, notifications, share sheet/bundle,
  `secret_store_*`, `open_url`, back events); no Rust gateway client is called on mobile.
  Changing gateway on mobile remote accepts an https address without a token. Desktop and web
  unchanged. New frontend tests: `mobileGateway.test.ts`, `bridgeMobile.test.ts`,
  `mobileBootstrap.test.tsx`, `journeys/mobile-bootstrap.spec.ts`.
  Core `SecretStore` traits/adapters/tests (desktop keyring; mobile Keychain/Android Keystore),
  mobile capabilities (`android-keystore`/`keychain`), secret-store commands, real
  `notify_run_finished` local notifications, lifecycle events, network/back hooks, share-sheet
  bundle receipt, mobile uploads via same-origin multipart fetch/cookies, minimal mobile ACL
  with remote allowlist. Tauri commands added: `fetch_commands`, `answer_secret_request`,
  `cancel_secret_request`, `update_releases`, `update_release`, `update_notes`, `sign_out`,
  `mobile_gateway_set`. `gen/android` generated and committed-ready; Android debug APK built at
  `desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
  (761,309,242 bytes, SHA-256
  `84eb5a61af0467e8883206e0446d3a5902c9890d1195fdb677ce306cdb994aeb`, 2026-12-19 03:30 UTC,
  universal, default debug key). `gen/apple`, iOS build, release signing and device smoke
  remain.
- **P6 lifecycle/navigation:** foreground/background/resume/network/deep-link events in
  frontend and Rust; background stops/detaches SSE and provider-auth streams and flushes drafts
  (fails in-flight uploads); foreground/resume reconnects and refreshes; offline/online toggles
  reconnect; cold start restores gateway/workspace/session/route; pending deep links queue
  until a listener subscribes; native back closes an open sheet before popping the compact
  screen; narrow web uses browser history/back with sheet-first guard. Android
  `ConnectivityManager` and iOS `NWPathMonitor`/edge-swipe code are written and typechecked;
  device verification pending.
- **P8 parity:** rich Markdown pipeline (marked/DOMPurify/highlight.js, custom fences,
  callouts, checklists, steps, matrix/stats/tree/chart/spark, lazy Mermaid + SVG guard, Raw/
  Formatted, sender Markdown), mid-run secret request card + masked `SecretInput`, slash list,
  attachment caps, draft conflict + keepalive flush, context meter/Compact threshold,
  coarse-pointer Enter rule, ambient/harness-down pill, active-workspace Settings scoping,
  People admin, Secrets validation/override, General checklist/session/theme persistence,
  provider login details, workspace create engine choice/can_make_room/open, sandbox settings,
  sharing rules, Updates release page + ReleaseMark + `/update` route + drain dialog, Remote
  polling/fallback/link, session rail extras and rail persistence. Turn grouping,
  "Latest" pill and transcript virtualization are required follow-up tasks, not yet done,
  sequenced one at a time in the order: "Latest" jump pill, turn grouping, virtualization
  (owner decision 2026-12-19).
- **Test baseline:** frontend 318 unit tests in 44 files (build, typecheck, lint,
  format:check green); 175 journeys passed + 3 env-gated real-gateway journeys skipped by
  default (1 wide + 2 compact; all pass against fresh gateway installs); 25 visual snapshots
  unchanged. Gateway and worker unchanged; `acornd-core` 145 tests + fmt clean;
  `acornd-desktop` compiles for `aarch64-linux-android`. Linux desktop crate still cannot
  compile here (no GTK/WebKit dev libs); desktop Mac smoke pending.

## What is left

- **Mac / iOS:** run `cd desktop && npx tauri ios init` (creates `gen/apple` that is not in the
  repo yet), configure signing/capabilities/Info.plist, build in Xcode for simulator then
  device, TestFlight. Verify Keychain, document picker/upload, share sheet, notifications,
  NWPathMonitor, left-edge swipe, warm/cold deep links and lifecycle on iOS. Also run the
  pending desktop macOS smoke for slices 4-8 and P5/P6 (native window, menus, tray,
  notifications, Keychain, bridgeTauri commands). Full iOS crate check needs a Mac;
  `aws-lc-sys`/`objc2` need the Apple SDK (a temporary harness typechecked the iOS Rust code
  only).
- **Android device/emulator smoke:** install and launch the debug APK (it has not been
  installed or launched here). Check HTTPS (Tailscale serve or a Cloudflare Tunnel with acornd
  login) login in the webview, cookie/session, SSE streaming, compact shell, background stops streams and resume
  reconnects, network loss/return, native back (sheet-first then compact stack), deep links
  warm/cold, notification permission/channel and real notification fields, Android Keystore
  secret storage, share sheet/FileProvider bundle receipt, file upload multipart, sign-out.
  The lifecycle bridge pins Tauri's internal listener map to 2.13.1; verify on device and
  revisit on Tauri upgrades.
- **Release signing:** Android release keystore (APK or AAB), iOS Apple Developer/provisioning/
  TestFlight, macOS Developer ID/notarization, signed CI/release artifacts. Current APK is an
  unsigned debug build with the default debug key.
- **P7 push:** skipped by owner; nothing implemented and no stub code. If resumed, first decide
  push-service ownership (owner APNs/FCM credentials or an acornd-operated relay), then gateway
  device registration/sender and mobile APNs/FCM.
- **P9 Windows/Linux:** later per owner. Linux desktop crate cannot compile on this server (no
  GTK/WebKit dev libraries); Windows WebView2/packaging/signing also later. No release CI
  matrix, version compatibility check or signed artifacts yet.
- **Tablet/landscape layouts:** later per owner. The three axes support wide/compact,
  touch/mouse and host capability, but there is no tablet-specific layout or mock.
- **Required transcript follow-up tasks (owner decision 2026-12-19):** turn grouping, "Latest" jump pill and transcript
  virtualization are required, not yet done, and sequenced one at a time in the order:
  "Latest" jump pill, turn grouping, virtualization.
- **Repo state:** uncommitted changes across `desktop/`, `frontend/`, `gateway/`, `worker/`,
  docs and deleted old `ui/`; do not commit or revert unless the owner asks.

## Build the Android debug APK

`gen/android` already exists; do not rerun `tauri android init` unless it must be regenerated.

```bash
source /tmp/android-env.sh
cd /home/marcelo/workspace/acornd/desktop
npx tauri android build --debug --apk
```

This runs the frontend build before packaging. To reuse an existing `frontend/dist`, add
`-c '{"build":{"beforeBuildCommand":""}}'`. Output:
`desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`.

For a standalone Android target check, source the NDK toolchain explicitly because
`/tmp/android-env.sh` sets `NDK_HOME` but does not add the NDK LLVM bin to PATH:

```bash
source /tmp/android-env.sh
NDK_BIN="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
export PATH="$NDK_BIN:$PATH"
export CC_aarch64_linux_android="$NDK_BIN/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$NDK_BIN/llvm-ar"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$NDK_BIN/aarch64-linux-android24-clang"
cd /home/marcelo/workspace/acornd
PATH="$HOME/.cargo/bin:$PATH" \
  cargo check --manifest-path desktop/Cargo.toml -p acornd-desktop --target aarch64-linux-android
```

## Test suites and checks

Run commands directly: `make` is absent on this server even though the `Makefile` exists.

```bash
# Frontend (root frontend/, default base /)
cd /home/marcelo/workspace/acornd/frontend
npm run build
npm run typecheck
npm run lint
npm run format:check
npm test
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu \
  npm run test:journeys
FONTCONFIG_FILE=/tmp/fonts/fonts.conf LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu \
  npx playwright test --project=chromium

# Gateway and worker
cd /home/marcelo/workspace/acornd/gateway
PATH="$HOME/.local/go/bin:$PATH" gofmt -l .
PATH="$HOME/.local/go/bin:$PATH" go test -short ./...

cd /home/marcelo/workspace/acornd/worker
PATH="$HOME/.bun/bin:$PATH" bun test
PATH="$HOME/.bun/bin:$PATH" bun run typecheck
PATH="$HOME/.bun/bin:$PATH" bun run lint
PATH="$HOME/.bun/bin:$PATH" bun run format:check

# Rust core
cd /home/marcelo/workspace/acornd
PATH="$HOME/.cargo/bin:$PATH" CC=/tmp/toolchain/cc \
  RUSTFLAGS="-C linker=/tmp/toolchain/cc" \
  cargo test --manifest-path desktop/Cargo.toml -p acornd-core
PATH="$HOME/.cargo/bin:$PATH" \
  cargo fmt --manifest-path desktop/Cargo.toml -p acornd-core -- --check
PATH="$HOME/.cargo/bin:$PATH" \
  cargo fmt --manifest-path desktop/Cargo.toml -p acornd-desktop -- --check
```

Real-gateway browser journeys (each spec needs its own fresh gateway install; wide and compact
cannot share one):

1. Build frontend at default base `/` (`cd frontend && npm run build`) and copy
   `frontend/dist` into `gateway/web/dist` (keep `.gitkeep`).
2. Build a gateway binary from `gateway/cmd/acornd` (for example `/tmp/acornd-web-test`).
3. Start a fresh install on a free loopback port with a short temp data dir and
   `--workspaces-dir` under `/tmp`, env `ACORND_DEV_PROVIDER=1 ACORND_MODEL=faux/faux-1
   ACORND_SANDBOX_ENGINE=host ACORND_TEST_HOST=1
   ACORND_WORKER=/home/marcelo/workspace/acornd/worker`.
4. Write its token with `/tmp/acornd-web-test token --data-dir DIR > tmpfile` and copy it to
   `DIR/token` (do not redirect straight into `DIR/token`; that truncates the file).
5. From `frontend/`, run one spec:
   `ACORND_WEB_GATEWAY_URL=http://127.0.0.1:PORT ACORND_WEB_GATEWAY_DIR=DIR
   FONTCONFIG_FILE=/tmp/fonts/fonts.conf
   LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu
   npx playwright test --config playwright.journeys.config.ts --project=chromium
   tests/journeys/web-gateway.spec.ts` (wide) or
   `tests/journeys/web-gateway-compact.spec.ts` (compact).

## Environment facts

- Android SDK: `/home/marcelo/tools/android-sdk` — cmdline-tools, platform-tools, platform
  `android-37.0` (API 37), build-tools `37.0.0` (and `36.0.0`), NDK `29.0.13846066`.
  `/tmp/android-env.sh` exports `JAVA_HOME=/home/marcelo/tools/jdk-25.0.5.1+2`,
  `ANDROID_HOME`/`ANDROID_SDK_ROOT`, `NDK_HOME`, and PATH entries for cmdline-tools/latest,
  platform-tools, build-tools/37.0.0 and `/tmp/toolchain/bin`. It does **not** add
  `$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin`; add that plus
  `CC_aarch64_linux_android`, `AR_aarch64_linux_android` and
  `CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER` for standalone cargo, or use `npx tauri android
  build` which handles it. JDK 25 (Temurin 25.0.5.1+2), Gradle 9.9.2 and AGP 9.5.2 work.
- Rust: `~/.cargo/bin` (rustc/cargo 1.100.1); Android targets `aarch64-linux-android`,
  `armv7-linux-androideabi`, `i686-linux-android`, `x86_64-linux-android` installed. Host
  toolchain helpers: `CC=/tmp/toolchain/cc RUSTFLAGS="-C linker=/tmp/toolchain/cc"` for
  `acornd-core` tests; `/tmp/toolchain/bin/cc` is on PATH for Android host build scripts.
- Go 1.27.5 at `~/.local/go/bin`; Bun 1.5.0 at `~/.bun/bin`; Node v26.15.1/npm 11.21.3 via
  nvm at `~/.nvm/versions/node/v26.15.1/bin`; Python 3.13.5. `make` and `/usr/bin/time` are not
  installed.
- Playwright needs `FONTCONFIG_FILE=/tmp/fonts/fonts.conf` and
  `LD_LIBRARY_PATH=/tmp/xlibs/root/usr/lib/x86_64-linux-gnu` (for bundled fonts/headless
  Chromium on this host); `acornd-core` cargo tests need the toolchain wrapper above.
- The Linux desktop crate cannot compile here (no GTK/WebKit dev libs); desktop/iOS compile and
  smoke happen on a Mac. The Android debug APK build and Android-target cargo check work here.

