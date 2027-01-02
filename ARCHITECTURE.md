# Architecture

How the parts fit, as the code is now. The why is in the ADRs (`docs/adr/`); this file links them
and does not copy them. The rules are in `docs/engineering/standards.md`.

Three programs make one install:

```
 host (browser / Tauri) ──HTTP + SSE──► gateway (Go) ──JSONL on stdin/stdout──► worker (bun, one per workspace)
   frontend/                              gateway/                                   worker/
                                            │                                          │
                                            └── starts and supervises ──► sandbox ◄────┘ attaches with the engine's SDK
```

`desktop/` wraps the same view in Tauri: the desktop shell talks to the gateway through
`bridgeTauri` and `acornd-core`; the mobile shell loads the gateway-served frontend at the
gateway origin with the web bridge plus native Tauri commands (ADR 0043). The mobile app keeps
the list of gateways and draws it from its own bundled page (ADR 0048). Desktop logs in with a
password, link or install token and stores the returned session cookie in the OS keychain service
`dev.acornd.console.session` under `session:<gateway id>`; old unsigned-build `gateway:<id>` items in
`dev.acornd.console` are never read or deleted. Desktop sends client `desktop` and reports passkeys
unavailable. Mobile sends client `mobile` and keeps its WebView session cookie across close. Web
sends `web`. macOS builds sign with a stable self-signed certificate from three GitHub secrets and
are not notarized (Gatekeeper warning remains; see `docs/engineering/builds.md`).

ADR 0002 has the original layer table. Its HTTP table is v0; this file is current.

## The layers

| Layer | Where | Job |
|---|---|---|
| UI | `frontend/src` | Draws state, sends intents through `AppBridge`. Only bridge implementations call `fetch` or Tauri commands. |
| Edge | `gateway/internal/httpapi` | Turns HTTP into calls on `control`. Auth (session cookie or install token), step-up, links, passkeys, People/account routes, the SSE stream. Does not know what an engine is (ADR 0032, ADR 0044). |
| Domain | `gateway/internal/control` | Workspaces, conversations, defaults, secrets, the worker's life. The only package that knows both the edge's needs and the engines (G17). |
| Engines | `gateway/internal/sandbox` and `sandbox/bwrap`, `sandbox/youki`, `sandbox/microsandbox` | Make, start and stop the sandbox a worker runs in (ADR 0012). |
| Worker | `worker/src` | One harness over one storage. Runs the agent loop and its tools inside the sandbox. |
| Leaves | `identity`, `people`, `sessions`, `vault`, `remote`, `cloudflared`, `update`, `support`, `ready`, `secretsproxy`, `supervise`, `netns`, `layout`, `protocol` | Each does one thing and imports almost nothing. `identity` holds the token, setup code, password/link-token helpers and passkey WebAuthn helpers; `people` holds the book, credentials and link hashes; `sessions` holds device session records over `layout`. |

`gateway/cmd/acornd` is the one binary: flags, wiring, the command line (`start`, `setup`,
`doctor`, `workspace`, ...). It is the only place allowed to import every layer.

### Who may import whom

`gateway/internal/arch/arch.go` holds the boundary as data, and `arch_test.go` (run by `make lint`)
enforces it:

- `Allowed`: what each package's **production** files may import from this module. Every
  directory with Go files needs a row. A row entry no production file uses fails.
- `AllowedInTests`: what a package's `_test.go` files may import **on top of** its `Allowed` row. A
  test is its own entry point, so it may reach an engine that production may not.
- An entry in both fails: the test-only entry is dropped, because `Allowed` already covers it.

Adding a row or an entry is a decision. Write the reason in the row.

## State in `~/.acornd`

`internal/layout` owns the shared install-folder paths (ADR 0041), including `Sessions(install)`
for `sessions.json`; the install token and setup-code file names live beside `identity`'s code.
`layout` also owns the two tools a writer needs:

- `layout.Lock(path)`: an exclusive `flock` on `path + ".lock"`, held across one read-modify-write.
  It waits at most `layout.LockBudget` (2 s), then fails and names the file. `layout.LockShared` is
  the reader's side.
- `layout.WriteFile(path, payload)`: writes a temp file beside `path`, syncs, renames over it. A
  reader sees the old file or the new one.

| File | Holds | Written by | Under |
|---|---|---|---|
| `workspaces.json` | which workspaces exist, where | `control.Registry.Change`; the gateway and `acornd workspace` both call it | `layout.Lock` |
| `settings.json` (install, and one per workspace state folder) | default model, thinking, agent, provider models | `control.ChangeDefaults`; the console and `acornd model` | `layout.Lock` |
| `secrets.json` | the vault (ADR 0021) | `internal/vault` | `layout.Lock` / `layout.LockShared` |
| `people.json` | who may use the install, roles/states, password hashes, passkeys, and one active invite/reset link hash with expiry (ADR 0032, ADR 0044) | `internal/people` | `layout.Lock` + `layout.WriteFile` |
| `sessions.json` | device sessions: email, token hash, client, label, created, last_seen, expires_at, verified_at; 0600 (ADR 0044) | `internal/sessions` | `layout.Lock` + `layout.WriteFile` |
| `remote.json` | tunnel desired/state and the tunnel token; no Cloudflare API token or Access ids (ADR 0033, ADR 0044). Old Access fields load only so the next apply can clean them | `internal/remote` | `layout.WriteFile`, no lock |
| `token` | install token for the CLI and admin break-glass login; 0600 | `internal/identity` | atomic temp file rename |
| `setup-code` | plaintext claim code until claimed, rotated or disabled; 0600; old 8-character file accepted | `internal/identity` | atomic temp file rename |
| `update.json` | self-update settings (ADR 0019) | `internal/update` | none (`os.WriteFile`) |
| `config.json` | install-wide config, mounted read-only into every sandbox (ADR 0014) | acornd never creates it | — |
| `session.sqlite` in `layout.State` | a workspace's conversations | the worker | the worker's storage |
| `drafts.json` in `layout.State` | unsent composer text | `control` | a snapshot under `Control.mu`, then temp file and rename; one writer |
| `pending.json` in `layout.State` | secret requests waiting for a person, answered ones whose turn has not started, and how the last 200 cards ended; names and shapes, never a value; 0600. Left out of update backups and support bundles | `control` | `Control.pendingWriteMu` + `layout.WriteFile`; one writer |

`control.Registry` and `control.ChangeDefaults` are the two read-modify-write paths for
`workspaces.json` and `settings.json`. Before them, a writer saved the copy it had read and erased
a change another process made meanwhile. Do not write those two files any other way.

Lock order inside `control` (comments in `workspaces.go` and `hub.go`): the registry file's lock,
then `Workspaces.mu`, then a `Control`'s `mu`, then the update hub's `mu`. Never the reverse.
`lockorder_test.go` holds one of these edges. A `Control`'s queue has its own order: `lifecycle`,
then `pendingWriteMu`, then `pendingMu`.
Every path that starts a sandbox asks `beginStart` first, so `Close` can cancel it and wait for it
before it stops the sandbox. A new such path has to do the same.

## Who may call the console

The gate has three modes (`open`, `setup`, `door`). A fresh install with no admin is in `setup`
mode: its pages and the public sign-in, claim, link-redemption and passkey begin/finish routes
answer; every other API request gets `401 setup required` with `X-Acornd-Setup: 1`; proofs still
reach the rest. Once an admin exists every request needs a proof. The only proofs are the install
token in `Authorization: Bearer` (or the token break-glass POST body) and the `acornd_session`
device cookie. Loopback and forwarded headers are never proof. The old Access assertion door,
`ACORND_IDENTITY*` overrides and people reconciler are gone (ADR 0044).

Every session request hashes the cookie token, looks it up in `sessions.json`, checks expiry and
loads the person through `people.Admit` read-only. Revocation, reset, removal and role changes
therefore apply on the next request. The person's `last_seen` changes at login, at redemption and
on what the person does: a changing request made with their session, written at most once in five
minutes. Reads and the install token leave it alone.
Sessions slide for 180 days of inactivity, touch at most once per hour, renew the cookie's
`Max-Age` when under 90 days remain, keep at most 20 per user (dropping that user's least recently
used only), and survive restarts in `sessions.json`. Cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`,
no `Domain`, `Secure` only over TLS. Old signed cookies are refused once.

Sensitive routes sit behind a 15-minute step-up window (`sensitive` in `httpapi`): people/link/
person-session mutations, own account password/passkeys, remote apply/enable, update apply/restart/
rollback, and workspace create/update/remove. A stale session gets `403` JSON
`{"error":"step_up_required",...}`; `POST /api/session/verify` with password or passkey updates
`verified_at` on the same session. Install-token proofs count as verified; normal use never prompts.

Claim, invite and reset share one 16-character Crockford base32 token in a URL fragment
(`/setup#`, `/invite#`, `/reset#`) or typed, POSTed in the body and never consumed by GET. Claim
stays plaintext in `setup-code` until claimed; invite and reset are SHA-256 hashes with 24-hour
expiry in `people.json`; redemption writes the credential and consumes the link atomically under
`layout.Lock`. Invite activates and creates the personal workspace; reset replaces credentials,
revokes all that person's sessions and starts one fresh session without changing email or role.
People API views carry only metadata (`has_password`, safe passkey views, open link kind/expiry).
No mail and no self-signup; email is the typed, unverified login name.

Passwords are argon2id PHC strings (time 4, 64 MiB, threads 2, 16-byte salt, 32-byte key; 12–256
characters, bundled common-password refusal, no trim/normalize, dummy hash for unknown accounts,
rehash on login). At most two hashes run at once; excess gets 429. Rate limits live in memory with
an injected clock (5 wrong password/passkey per account, 20 failed logins / 60 requests / 5 wrong
codes / 10 redemptions per address, 5 step-up failures per account), with growing pauses capped at
24h and 429 `Retry-After`; IPv6 keys by /64; `CF-Connecting-IP` is trusted only for loopback when
`remote.json` is configured. Baseline headers are `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff` and a same-origin CSP with `frame-ancestors 'none'`; no CORS.
Credential bodies cap at 4 KiB, passkey finish bodies at 64 KiB. The install folder stays out of
every sandbox mount.

Passkeys use `github.com/go-webauthn/webauthn` v0.18.2 (tests virtualwebauthn v1.0.5) through
`identity` helpers and `httpapi` routes. The relying party comes from `Origin` plus `Host`; HTTPS or
`http://localhost` on a hostname only; discoverable login and step-up require UV and resident keys;
challenges live five minutes in memory with the injected clock, keyed by a random ceremony id or by
the token hash for claim/invite/reset, and are consumed once (even on failure). `people.Passkey`
stores the raw WebAuthn flags byte and sign count; a clone warning (counter rollback) is refused,
zero counters stay valid for synced passkeys, and the view id is base64url(sha256(credential id)).
The last credential cannot be removed without a password; reset clears old passkeys. Desktop
reports passkeys unavailable because the Tauri origin and Rust HTTP path cannot complete WebAuthn.

Cloudflare is exposure only: `remote` applies the tunnel, its ingress and CNAME with two scopes,
uses the API token for that call and drops it, keeps only tunnel setup and token in `remote.json`,
cleans recorded legacy Access app/policy/group on the next apply or prints one manual dashboard
step, and checks that the public URL answers as this acornd (200 or 401), not an Access 302. There
is no boot or people-write reconciler.

## The wire

| Hop | How | Where |
|---|---|---|
| UI to gateway | `fetch`; every command is a POST | `frontend/src/bridgeWeb.ts`, routes in `gateway/internal/httpapi/routes.go` |
| Gateway to UI | one SSE stream per client | `gateway/internal/httpapi/stream.go`, read by `frontend/src/bridgeWeb.ts` |
| Control to worker | JSONL, one object per line, on stdin and stdout; stderr is diagnostics | `gateway/internal/workerpool/worker.go` |
| Worker to sandbox | the engine's SDK | `SandboxEngine` in `worker/src/sandbox.ts` |

The worker's wire is written once per language: `gateway/internal/protocol/protocol.go` and
`worker/src/protocol.ts`. The UI's mirror of the HTTP shapes is `frontend/src/wire.ts`. Change both
sides in one commit (S6).

**Fixtures hold them together.** `fixtures/wire/` has `commands.json`, `frames.json` and
`state.json`. A Go test (`gateway/internal/control/wire_fixtures_test.go`) builds each from the real
structs and fails if the file differs. `UPDATE_FIXTURES=1 go test ./internal/control` rewrites
them. `worker/test/wire-fixtures.test.ts` reads the same files against its own types. A field renamed
on one side fails on the other.

**A state frame is a signal, not a transcript.** `control`'s update hub (`hub.go`, `updateHub`)
keeps, per attached client, a queue of events plus two coalescing signals: one for "state moved",
one for "this conversation's view moved". The hub caches the newest view per conversation. A slow
client wakes, reads the newest state and view, and skips what it missed. A queue would drop the
newest view, the one that says the run ended, and the client would never hear it. Storage is the
truth and a reconnect is safe (S7).

**A secret request does not hold a run open.** `control` writes it to `pending.json`, then answers
the worker `queued`, and the run ends. `State.pending` carries the queue to every client. An answer
or cancellation claims the request first, so only one counts. The answer writes the vault and records
a continuation in the same file; `control` sends it as a new prompt, after any owed restart, and
removes it once accepted. A crash between those two sends it again. A removal is answered the same
way and deletes only then. `Workspaces` also re-reads the vault for running workspaces every 5
seconds, to apply edits another process made.

## The worker

`createWorker(options, deps)` in `worker/src/worker.ts` builds everything the process holds. It
makes a `WorkerContext` and a `CommandTable`: one handler per command type, so the compiler asks
for a handler when the protocol gains a command. Handlers live in the module of their concept
(`conversations.ts`, `runs.ts`, `attachments.ts`, `commands.ts`, `auth.ts`, ...) and each exports
a function returning a `Pick<CommandTable, ...>`. A few commands answer something that is already
waiting (`auth_answer`, `secret_answer`, `sandbox_wake`, ...). They skip the queue and are listed
in `Bypassing`.

`WorkerDeps` is the process's edges: `openStorage`, `openSandbox`, `now`, `exit` and `write`.
**`deps.write` is the one way a frame leaves the process.** `worker/src/main.ts` only reads
arguments, opens real storage and a real sandbox, and wires `deps.write` to stdout. Tests pass
fakes. It reads stdin from the start, because starting can wait on a `sandbox_wake` answer; other
lines are held until the worker has started.

One module per engine implements `SandboxEngine`: `microsandbox.ts`, `bwrap.ts`, `youki.ts`,
`host.ts`. `main.ts` picks one by the `--sandbox-engine` argument control passes.

## The UI

`frontend/` is the single React/Vite view for every host. `frontend/src/bridgeContract.ts` is
the `AppBridge` contract: `bridgeWeb.ts` talks to the gateway with same-origin fetch, cookies
and SSE (browser and the Tauri mobile webview), `bridgeTauri.ts` uses Tauri invoke/events on
desktop, and `bridgePreview.ts` serves fixtures. `WebSessionGate` handles claim, email/password
and passkey sign-in, invite/reset fragments, the install-token break-glass toggle and expired
sessions; `StepUpDialog` opens on `403 step_up_required` and retries once; Settings has People
(links and end sessions), Account (password and passkeys) and Devices panes. Passkey controls hide
on hosts where WebAuthn is unavailable, including desktop.
Features read gateway state through `gatewayData.ts` and call bridges through the contract.
`routes.ts` maps route targets to URLs and native windows, `commands.ts` owns actions and
shortcut availability, and `shells/` renders the wide and compact shells over the shared
features. `make ui-build` builds `frontend/` into `gateway/web/dist`, which the gateway embeds
and serves at `/`; the same output is the Tauri bundle.

## Sandbox engines

An engine is a `sandbox.Driver` (`gateway/internal/sandbox/manager.go`). It registers itself with
`sandbox.RegisterDriver(name, factory)`, a table guarded by a lock because parallel tests register
while others look up. Each driver package exports `Register()`; `cmd/acornd/main.go` calls it
before anything can choose an engine. Nothing registers in `init` (G3). `control` names an engine
by its string and calls `sandbox.Engine(dataDir, state, name)`.

pasta, which gives a sandbox its network, is told the interface name with `-I eth0`. The constant
is `sandbox.SandboxInterface`. The sandbox's own network setup brings up `netns.Interface`. The
two are equal, and a test in the bwrap package holds them so. `sandbox` may not import `netns`,
which is why there are two.

## Tests

| Tier | Command | Runs |
|---|---|---|
| Fast | `make check` | compiler, frontend bundle, unit tests of worker, frontend and gateway. No processes. |
| Default | `make test` | `make lint` (static rules, `internal/arch`, analyzers), `make floors`, `make js-test`, then every Go suite with `-race`, feature suite included. No hypervisor. |
| Coverage | `make cover` | the same suites instrumented, merged, judged against `.coveragefloors` |

`make floors` runs `scripts/check-floors.mjs` against the base branch. The coverage and mutation
floors (`.coveragefloors`, `.mutationfloors`) only move up (S10). The script accepts three moves
that look like a fall and are not: a package split, code moved up into a shared package, and code
moved into a package that is new to the tree. Anything else that falls fails.

**Only CI runs** (`.github/workflows/`): `make test-sandbox` (microVM, needs `/dev/kvm`),
`make test-bwrap`, the frontend journeys and visual snapshots in Chromium, `make mutations`
per package, the commit-message check, and the weekly security workflow (`govulncheck`, `gosec` and
`gitleaks`, which `make security` runs in part on a machine). CI gets the default tier's Go suite and
its coverage from one pass, `make test-suite COVER=1`.

**A person runs, and no workflow does:** `make test-youki`, the youki engine end to end. Go's `-race`
needs cgo, so a machine without it cannot run the default tier's race pass.

## To add

**A worker command**

1. `gateway/internal/protocol/protocol.go` (a field on `Command` if it carries data) and
   `worker/src/protocol.ts` (a member of the `Command` union).
2. A handler in the worker module of its concept, returned in a `Pick<CommandTable, ...>` and
   spread into `table` in `worker/src/worker.ts`. If it answers something already waiting, add it
   to `Bypassing` and `bypass` instead.
3. A method on `Control` that calls `c.worker.Call` (see `Rename` in
   `gateway/internal/control/conversations.go`), a handler and a route in `gateway/internal/httpapi/`,
   a function in `frontend/src/bridgeContract.ts` and its bridge implementations.
4. The fixtures: a row in `wire_fixtures_test.go`, `UPDATE_FIXTURES=1 go test ./internal/control`,
   and a row in `commandShapes` in `worker/test/wire-fixtures.test.ts`.
5. A row in `docs/features.md`.

**A sandbox engine**

1. A package `gateway/internal/sandbox/<name>/` with a `Driver` and a `register.go` exporting
   `Register()` (copy `gateway/internal/sandbox/youki/register.go`).
2. `gateway/cmd/acornd/main.go`: call `<name>.Register()`.
3. `gateway/internal/arch/arch.go`: a row for the new package, and its import in the `cmd/acornd`
   row, each with a reason.
4. `sandbox.EngineNames` in `gateway/internal/sandbox/host.go` (and `defaultEngines` in `tier.go`
   if a machine may pick it on its own).
5. `worker/src/<name>.ts` implementing `SandboxEngine`, and a `case` in `worker/src/main.ts`.
6. Floor rows in `.coveragefloors` and `.mutationfloors`, and an end-to-end target like `make test-bwrap`, with a CI job to run it. The youki target has no CI job (see Known gaps).
7. An ADR (S4).

**An install setting**

1. A field on `Defaults` in `gateway/internal/control/models.go`, and on `ScopeDefaults` if a
   workspace may override it.
2. Read and write it only through `ChangeDefaults`. Resolution of the layers is in the same file.
3. A setter on `Workspaces` (see `SetInstallThinking`) and a route in `gateway/internal/httpapi/routes.go` with its handler
   in `gateway/internal/httpapi/defaults.go`, behind `s.admin`.
4. If the console shows it: the state shape in `control.go`, `frontend/src/wire.ts`, and the
   bridge implementation plus view state in `frontend/src/`. Re-run the state fixture.
5. A row in `docs/features.md`.

## Known gaps

What is still not as the layer table wants. Sizes measured on `main` at d8cbd14, non-test Go.

- **`control.Control` is large.** 161 methods over eleven files, and five mutexes: `mu`, `engineMu`,
  `secretMu`, `lifecycle`, `continuationMu`. The package is 7,041 lines. The secret queue has since
  replaced `continuationMu` with `pendingWriteMu` and `pendingMu`.
- **`Workspaces` mixes four jobs:** registry persistence, the engine catalog, idle eviction and
  routing. `workspaces.go` is 1,640 lines with 59 methods on `Workspaces`, three mutex fields
  and a map of per-name start mutexes.
- **`cmd/acornd` is large.** 6,135 lines; the file `gateway/cmd/acornd/main.go` is 741. Setup, doctor and the workspace
  commands live beside the wiring.
- **Engine names leak.** In `control`, `httpapi`, `support` and `cmd/acornd`, ten non-test files name an engine:
  `gateway/internal/control/control.go`, `gateway/internal/control/sandbox.go`,
  `gateway/internal/control/workspaces.go`, `gateway/internal/httpapi/workspaces.go`,
  `gateway/internal/support/support.go`, and five in `gateway/cmd/acornd` (main, doctor, setup,
  setupaccount, workspace). Ten more files sit in `gateway/internal/sandbox` itself. The worker has
  the same shape: `main.ts` switches on the engine name, and `bwrap.ts` (560 lines),
  `microsandbox.ts` (389), `host.ts` (99) and `youki.ts` (36) each hold engine code. A new engine
  touches more than its own package.
- **Two files skip `layout`'s write.** `drafts.json` and `update.json` are written by their
  owners without `layout.WriteFile`; `update.json` has no lock.
- **The youki end-to-end tier has no CI job.** `make test-youki` exists in the `Makefile`, and no
  file in `.github/workflows` runs it. A break in the youki engine's end-to-end tests can go
  unseen. `ci.yml` has jobs for `make test-sandbox` and `make test-bwrap`.
