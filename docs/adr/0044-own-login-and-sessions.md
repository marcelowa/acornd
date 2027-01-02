# ADR 0044 — Own login and long-lived device sessions

Status: accepted (2026-12-24), built
Date: 2026-12-24

## Context

ADR 0032 put two proofs behind the door: the install token for the command line, and a
Cloudflare Access assertion for a browser. ADR 0033 made Cloudflare Access the remote door,
stored the Cloudflare API token so the Access group could follow `people.json`, and kept a
boot and people-write reconciler. ADR 0036 made the console reachable without a tunnel: a
claim form with an eight-character setup code, a thirty-day owner cookie signed with a key
derived from the install token, and an Access door configured from `remote.json`. It also
recorded that there was no session table, no password, no reset flow, and no mail of our own.

That left the console usable only when Cloudflare Access was in front of it, and tied
opening the console to a second identity system. A person adding somebody to the book had
to reconcile a Cloudflare group; a browser cookie could not be revoked without rotating the
install token; and a LAN or Tailscale install had no login of its own.

The owner settled the direction on 2026-12-23 (the issue plan): the hosting admin manages
people in acornd, every person signs in with an acornd credential and stays signed in per
device, claiming, inviting and resetting share one link mechanism, and Cloudflare Tunnel is
only how traffic reaches the gateway. Passkeys were a nice-to-have and could land after
passwords; desktop passkey support is not available.

## Decision

### 1. Cloudflare is exposure only; acornd is the only login

`remote apply` and the Remote screen create the tunnel, its ingress to
`http://127.0.0.1:7777`, and the proxied `CNAME` record. Nothing else is created. The token
needs only `Account · Cloudflare Tunnel · Edit` and `Zone · DNS · Edit` for the chosen zone.
Cloudflare Access applications, policies, groups, identity providers, assertion verification,
`ACORND_IDENTITY*` overrides, and the people-to-group reconciler are removed from the runtime.

The Cloudflare API token is used for an apply (and for legacy cleanup) and dropped. It is never
written to `remote.json`, returned, or logged. `remote.json` holds only the tunnel setup
(`desired`, tunnel and DNS ids) and the tunnel's own token, 0600. There is no stored-token
control and no `forget-token` route.

An old `remote.json` with Access ids, audience, team domain or a stored API token loads without
error. The next apply deletes the recorded Access application, policy and group in that order
when the apply token allows it; otherwise it prints one sentence naming the Cloudflare
dashboard path (`Zero Trust → Access → Applications` and `Access → Groups`), finishes the
tunnel apply, and rewrites the file without the old fields. There is no boot or people-write
reconciler.

`remote check` fetches the public hostname and expects this acornd: a `200` from the interface
or its own `401` from the API. A redirect to a Cloudflare Access login domain is a failure, as
is any other redirect or error. It needs no API token.

The tunnel still keeps the gateway on loopback. Without a tunnel the gateway keeps its old
listen default and the same acornd login protects it. An address is never proof.

### 2. The hosting admin manages people

The install keeps the two roles from ADR 0034: `admin` and `member`. Rooms keep `owner` and
`guest`. Personal workspaces, the admin's separation from rooms they are not in, and the
`can_create` rule do not change.

There is no self-signup and no mail sent by acornd. The admin adds a person, creates an invite
or reset link, and sends it by whatever means they already use. The login name stays the `email`
field. It is typed by the admin and is not verified by mail. There is no username field and no
Google/OIDC login.

Each active person has a password, one or more passkeys, or both. Passkey-only accounts are
allowed. The admin reset link is the recovery path for either credential. Revoking a person
clears their password hash, passkeys, open link, and every device session; restoring puts them
back to `invited`, so the admin sends a fresh invite link. Their rooms are not touched.

Existing `people.json` records without credentials load unchanged. They cannot sign in until the
admin sends a link. The admin keeps the install token as break-glass and can set a password
after signing in with it. A CLI-claimed admin (`acornd people claim you@example.com`) has no
credential until they sign in with the install token and set a password or add a passkey.

### 3. Claim, invite and reset share one link mechanism

One token shape and one redemption path serve three purposes.

- **Token.** 16 characters from Crockford base32 (`23456789ABCDEFGHJKMNPQRSTVWXYZ`), shown as
  four groups of four (`ABCD-EFGH-JKMN-PQRS`), about 80 bits. Normalization trims the ends,
  uppercases, and drops hyphens, whitespace and a leading fragment marker. Minting rejects
  biased bytes rather than taking a modulo.
- **Links.** `/setup#<token>`, `/invite#<token>`, `/reset#<token>`. The token is in the URL
  fragment, never in the query, so proxy logs and `Referer` headers do not see it. New claim
  links use `/setup#<token>`; old `/setup?code=<token>` links are still read by the page and
  posted in the body. A GET never consumes a link, so previews and scanners cannot burn it.
  The page reads the fragment in the browser and sends the token in a POST body only.
- **At rest.** The claim token stays plaintext in `setup-code`, 0600, until claimed, rotated,
  or disabled, because `acornd setup-code` reprints it. Invite and reset tokens are stored as
  hex SHA-256 of the normalized token in `people.json`; the owner sees the URL and grouped code
  once when the link is created (`{url, code, expires, people}`) and later list answers expose
  only `link: {kind, expires}`.
- **Expiry and single use.** Invite and reset links expire in 24 hours. Redemption checks the
  hash, expiry, kind and person state and writes the credential and consumed link in one book
  write under `layout.Lock`. Two concurrent redemptions have one winner. A new link for the
  same person replaces the old one; an old token fails. A revoked person's link fails.
- **What each purpose changes.** Claim creates the admin, sets the first password/passkey (or
  both), disables the setup code, and starts a session. Invite sets the invited person's
  credential, moves them to `active`, creates their personal workspace if they do not already
  own one, consumes the link, and starts a session. Reset replaces the active person's
  credentials, clears the old password and all old passkeys, revokes every session for that
  person, consumes the link, and creates one fresh session for the device that redeemed it.
  Reset never changes email or role.
- **Compatibility.** An existing eight-character `setup-code` file still matches and claims. Old
  `/setup?code=` links are still read by the page. `acornd start` and `acornd setup-code` print
  the `/setup#<token>` link and the grouped code; `--rotate` replaces it and `--disable` removes
  it. Claiming twice is refused.

The person view never carries password hashes, link hashes, raw tokens, credential ids, public
keys or sign counts. It carries `has_password`, safe passkey metadata (`id`, `name`, `created`,
`rp_id`), `link` metadata, and the role/state/model fields as before.

### 4. Passwords and login hardening

Passwords are argon2id in PHC string form:

- parameters `time = 4`, `memory = 64 MiB`, `threads = 2`, 16-byte salt, 32-byte key;
- measured about 125 ms per hash on the 8 vCPU, 16 GiB host on 2026-12-23 with Go 1.27.5,
  inside the 100–250 ms target; the comment beside the constants records the measurement;
- policy: 12 to 256 Unicode characters, no forced symbols, passphrases and Unicode allowed, a
  small bundled list of common passwords refused. Passwords are counted by runes and never
  trimmed, lowercased or normalized;
- an unreadable PHC string is refused rather than matched;
- a successful login rehashes a stored hash whose memory, time or threads are below the current
  parameters, while the argon slot is still held.

Login answers do not enumerate accounts. Unknown email, invalid email, wrong password, no
password, invited and revoked all answer the same `401` sentence with the same shape and no
cookie. An unknown, invalid or revoked account runs `identity.DummyPasswordHash`, a valid
current-parameter hash whose digest nobody knows, so the timing also follows one argon2id job.
A passkey login has one plain failure sentence as well.

At most two argon2id jobs run server-wide at once. Excess hash work answers `429` with
`Retry-After` rather than queueing behind a slow hash. Login, token login, verify, claim, link
redemption and account password bodies are capped at 4 KiB; passkey finish bodies are capped at
64 KiB. Password and credential values are never logged.

Rate limits are in memory with an injected clock, temporary, and cleared by a restart:

| limit | value | key |
|---|---|---|
| wrong password | 5 per 15 min | account |
| wrong passkey | 5 per 15 min | account |
| failed logins | 20 per 15 min | client address |
| login requests | 60 per 15 min | client address |
| wrong link or claim code | 5 per 15 min | client address |
| link or claim redemption requests | 10 per 15 min | client address |
| step-up failures | 5 per 15 min | account |

Failure limits use a growing pause: each full round of failures doubles the pause, starting at
15 minutes and capped at 24 hours. A successful login clears the account and address failure
buckets. Refusals answer `429` with `Retry-After` in whole seconds; there is no permanent lock.
Wrong passkey login stays available while the password path is paused, and the owner reset link
and passkey path remain available as recovery.

The client address is the socket address by default. IPv6 is keyed by `/64`, because a client
usually controls its whole `/64` and rotates addresses inside it. `CF-Connecting-IP` is trusted
only when the socket is loopback and `remote.json` is configured; old Access environment
variables do not turn that on. The sandbox can reach loopback and forge proxy headers, so
address limits are best effort: per-account limits and the argon2id cap are authoritative. An
address is never a proof.

### 5. Long-lived per-device sessions

`internal/layout` gains `Sessions(install)` naming `sessions.json` in the install folder.
`internal/sessions` is a new leaf that imports `internal/layout` only and owns the file: mode
0600, written with `layout.WriteFile` and changed under `layout.Lock`, cleaned of expired
records on load and on write, and surviving restarts and updates.

A session token is 32 random bytes in raw base64url (43 characters, 256 bits). Login returns the
raw token once to the device; `sessions.json` stores only its hex SHA-256 hash. A record has
`id` (random public id), `email`, `token_hash`, `client` (`web`, `desktop`, or `mobile`),
`label`, `created`, `last_seen`, `expires_at` and `verified_at`. `client` and `label` are display
metadata, never authorization; a body label wins over the `User-Agent` fallback, labels are
capped at 200 runes, and an unknown client is refused.

The cookie is named `acornd_session`; its value is the raw token. It is `HttpOnly`,
`SameSite=Lax`, `Path=/`, has no `Domain`, and gets `Secure` only when the request arrived over
TLS (`r.TLS` or `X-Forwarded-Proto: https`). `Max-Age` is 180 days, matching the session
lifetime.

Lifetime is 180 days of inactivity, sliding, with no absolute maximum. A request touches
`last_seen` and slides `expires_at` at most once per hour per session, so polling and streams do
not write the file on every frame. When the remaining lifetime is below 90 days (checked before
the touch), the response sends the same cookie token with a fresh 180-day `Max-Age`. Expired
records are refused and removed. Each user is capped at 20 sessions; a new login over the cap
drops that user's least-recently-used session and never touches another user's sessions.

Every authenticated request hashes the cookie token, looks up its session record, checks
expiry, and loads the person through `people.Admit` read-only. A revoked person or ended session
is refused on the next request, and a role change takes effect on the next request. The person's
`last_seen` time is updated at login, at redemption, and by what the person does: a request that
is not GET, HEAD or OPTIONS, proved by their session cookie, written at most once in five minutes
(issue #244; it used to change only at login or redemption). Reads never count, because an idle
tab reads on its own, and neither does the install token. Signing out ends
the current record and clears the cookie. The Devices list returns only metadata with a
`current` marker; revoking one record or "sign out all" affects only the caller's sessions. Reset
and person removal revoke all of that person's sessions.

The install token remains the CLI proof and the admin break-glass login. Token login exchanges
it for a normal device session cookie; rotating the install token does not end existing
sessions, and an explicit "sign out everyone" (or person session revoke) is the emergency
action. Before an admin exists, token login creates an admin session with no email. Old signed
cookies from ADR 0036 have no session record and are refused once; the browser lands on the
sign-in page.

### 6. Step-up for sensitive actions

A session is "verified" for 15 minutes from creation or its last step-up. Exactly at 15 minutes
is still verified; past it is stale. A sensitive route with a stale session answers `403`
JSON `{"error":"step_up_required","message":"..."}` so the interface opens the verify dialog
and retries. Normal use never prompts: opening the console, conversations, sending, streaming,
reading settings, and switching models inside the existing rules.

Sensitive actions are:

- People and link/session mutations: adding or changing people, invite/reset/revoke/restore,
  models, `can_create`, and the owner's end-person-sessions action;
- own account credential changes: password, adding/renaming/removing passkeys;
- remote apply and enable;
- update apply, restart and rollback;
- workspace create, update and remove.

`POST /api/session/verify` accepts the account password (or passkey begin/finish routes) and
updates the session's `verified_at`. Failed verification counts toward both the account
credential bucket and the 5/15 min step-up bucket. Install-token proofs are treated as
verified on every request, so scripts and break-glass do not need step-up. Passkey step-up
updates `verified_at` only: it does not slide `last_seen` or expiry and creates no new session.
Changing one's own password requires step-up and keeps other device sessions; reset and person
removal are the paths that revoke every session. The user's own Devices list, revoke-self and
sign-out-all routes do not require step-up.

### 7. Passkeys

Passkeys are a nice-to-have login and step-up factor, not a prerequisite for the release.
`github.com/go-webauthn/webauthn` v0.18.2 implements WebAuthn; tests use
`github.com/descope/virtualwebauthn` v1.0.5. `internal/identity` holds the relying-party and
credential conversion helpers. `internal/people` stores credentials and `internal/httpapi`
orchestrates ceremonies and routes.

The relying party is derived from the browser `Origin` header and the request `Host`: the origin
must be a plain `http` or `https` origin whose host equals `Host`, the scheme comes from
`Origin` (never `X-Forwarded-Proto`), and the RP ID is the lowercase hostname. Passkeys work only
on HTTPS or `http://localhost` with a hostname; plain HTTP LAN and IP literals (including
`127.0.0.1`) are refused with a sentence saying to use a password or the hostname. Behind
Cloudflare Tunnel the proxy must preserve `Host`. A passkey registered on one origin has that
RP ID stored and is filtered out on another origin.

Registration is discoverable (resident key required, no attestation preference) and requires
user presence and user verification; login is discoverable (username-less), resolves the account
by credential id and user handle (the first 32 bytes of SHA-256 of the lowercased email), and
requires an active person, matching RP ID and handle, presence and verification. The ceremony
lifetime is 5 minutes. Pending ceremonies live in memory, keyed by a random ceremony id for
login, step-up and account, or by the hash of the normalized token for claim, invite and reset.
The store uses the server's injected clock (the library's own timeout enforcement is off because
it reads `time.Now`), purges expired entries on put and take, caps at 1024 entries evicting the
oldest, and removes an entry on take even when verification fails. Claim and link registration
challenges are keyed by token hash and write nothing until finish re-checks the token and state
and verifies the attestation; no session or cookie exists before verification.

A stored passkey has `credential_id`, `public_key`, `sign_count`, `flags`, `name`, `rp_id` and
`created`. `flags` is the raw WebAuthn authenticator flags byte, so synced passkeys keep their
backup-eligible and backup-state bits. The sign counter and flags are updated after a successful
assertion; a `CloneWarning` (counter rollback) is refused and leaves the stored values alone.
A zero counter stays valid for synced passkeys. A credential id already owned by another person
is refused. The API-facing passkey id is base64url of SHA-256 of the credential id; views never
carry key material, raw credential id or sign count. Removing the last credential of a person
with no password is refused. Reset clears old passkeys. Passkey-only accounts are allowed, and
passkey login stays available while the password path is rate-limited.

The account routes list passkeys (metadata only), begin/finish adding one (excluding existing
credentials), rename one, and remove one; every mutation requires step-up. Passkey finish
bodies are capped at 64 KiB. Registration/login/step-up failures and wrong-code limits use the
same D7 buckets as passwords, with one plain failure sentence that does not enumerate accounts.

Desktop reports passkeys unavailable: the Tauri origin and the Rust HTTP path cannot complete a
WebAuthn ceremony. The Tauri bridge answers `passkeysAvailable() === false` and rejects passkey
calls with a clear sentence. The interface hides every passkey control when availability is
false. Password and install-token login remain first-class on every host.

### 8. Clients, keychain and desktop signing

The web client sends client `web`, the mobile bridge sends `mobile`, and the desktop bridge
sends `desktop`; the label is the gateway name or the device's chosen name. Web and mobile use
the gateway cookie directly. Mobile keeps its session cookie across close: Android accepts and
flushes WebView cookies on pause/stop/destroy, and sign-out or 401 clears only the browser
session while keeping the saved gateway origin. No mobile cookie is copied into Rust.

Desktop (ADR 0043 still applies: one view, Rust core, Tauri shell) receives a session cookie
from password login, install-token break-glass login, link redemption, or claim. The cookie
value is stored in the OS keychain under the fresh service `dev.acornd.console.session` (core
key `session:<gateway id>`), and every later request sends `Cookie: acornd_session=<token>`.
The desktop login helper sends `client: "desktop"` and sends no Authorization header or cookie
during login. The install token is only exchanged at login and is never stored or sent as the
normal desktop credential. The saved gateway records `credential: "cookie"`.

Old unsigned builds stored the install token under service `dev.acornd.console`, account
`gateway:<id>`. Those items are never read or deleted on launch: after code signing changed,
reading them would trigger a macOS keychain password prompt. A desktop saved credential from
before this change therefore needs one sign-in; the new `session:<id>` item lives in the fresh
service and starts empty.

macOS builds are signed with a stable self-signed code-signing certificate when its three
GitHub Actions secrets exist: `APPLE_CERTIFICATE` (base64 of the `.p12`),
`APPLE_CERTIFICATE_PASSWORD` and `APPLE_SIGNING_IDENTITY` (certificate Common Name). A stable
signing identity keeps the macOS keychain ACL trusted across launches and updates. There is no
Apple Developer Program account, so builds are not notarized and Gatekeeper still warns on the
first open; the certificate cannot be notarized. CI verifies the built `.app` with `codesign`.
Local Mac builds need the same certificate and identity in the login keychain, or macOS asks for
keychain access again. Login, sign-in, People link/session, Account and Devices commands carry
session cookie auth and preserve the `step_up_required` status and code for the shared dialog.

### 9. Security headers, body limits and boundaries

Every response carries `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and a
Content Security Policy that fits the built frontend: scripts, styles (inline styles allowed for
React style attributes), fonts and connections are same-origin; frames are refused with
`frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; images
and media allow `data:` and `blob:` where needed. No route opens CORS. Credential routes
(`/api/session*`, `/api/setup/claim*`, `/api/links/redeem*`, `/api/account/*`) send
`Cache-Control: no-store`. The existing Origin/Host check on state-changing methods stays.

The install folder and its files remain outside every sandbox mount. A workspace agent still
cannot read the token, `people.json`, `sessions.json`, link hashes, password hashes or the setup
code. One install admin and members, one room owner and its guests, personal workspace privacy,
and the admin's not-a-member rule are unchanged. An address or a forwarded header is never
proof.

### 10. Layout and import rows

- `internal/layout` gains `Sessions(install)` returning `<install>/sessions.json`.
- `internal/sessions` imports `internal/layout` only; it owns session records and token hashing.
- `internal/people` imports `internal/layout` and `internal/identity`; it owns credential fields
  (password hash, passkeys, one active link hash), atomic redemption under `layout.Lock`,
  read-only `Admit`, login date updates, revoke/restore cleanup, and safe views.
- `internal/identity` stays a leaf: install token, setup code, link token shape/hash, password
  hashing and verification, and passkey WebAuthn helpers. The Access assertion verifier and key
  fetch are deleted.
- `internal/remote` imports `layout` only: tunnel/ingress/DNS apply, legacy Access cleanup,
  check. No Access client, stored API token, or reconciler.
- `internal/httpapi` imports `control`, `remote`, `identity`, `people`, `protocol`, `sessions`,
  `support`, `update`, `vault` and orchestrates admission, login, links, People/account routes,
  step-up, rate limits, passkeys and security headers. It still does not import `sandbox`.
- `cmd/acornd` wires the session store, people book, token and setup code; starts no Access
  door, reads no `ACORND_IDENTITY*` environment and runs no reconciler; the CLI prints the
  fragment setup link and grouped code, and revoking a person from the CLI ends their sessions.
- `internal/e2e` may import `identity`, `layout`, `people` and `sessions` for the foundation
  contract test. `internal/httpapi` tests may import `layout` to write fixture files.

## What it costs

- **More install-folder state and credentials.** `people.json` now carries password hashes,
  passkeys and link hashes; `sessions.json` is new; the setup code is a longer token and the
  install token is now also a browser break-glass login. Every new secret stays 0600 in the
  install folder kept out of sandboxes.
- **No mail, no self-service recovery.** A person who forgets a password or loses a passkey
  needs the admin to create a reset link. The admin can always use the install token to get in,
  but needs a terminal or SSH to read it.
- **Long-lived sessions.** A session lives until 180 days of inactivity; there is no absolute
  maximum. Revocation is server-side on the next request and reset/removal ends all sessions,
  but a stolen raw cookie stays useful while the record exists. The 20-device cap bounds one
  user's records.
- **In-memory limits.** A restart clears rate counters and pending passkey ceremonies. That is
  accepted because an attacker cannot restart the gateway; a legitimate restart only loses
  temporary pauses and in-progress prompts.
- **Address limits are best effort.** The sandbox can reach loopback and forge
  `CF-Connecting-IP`; per-account limits and the global argon2id cap carry the security weight.
- **Legacy migration.** Old signed cookies fail once and need a sign-in. Old desktop saved
  credentials under `gateway:<id>` are never read, so they need one sign-in. Old `remote.json`
  Access resources are removed only when the apply token has Access permission; otherwise the
  admin removes the application, policy and group by hand using the printed dashboard path.
- **Self-signed macOS signing.** Gatekeeper still warns on first open and builds cannot be
  notarized; the certificate still keeps the keychain identity stable.
- **Passkeys need HTTPS or localhost and a hostname.** Plain LAN HTTP works with passwords only.
  Passkeys are unavailable in the desktop app; desktop password and install-token login remain
  first-class.
- **No encryption at rest claim.** Passwords are argon2id hashes and session/link secrets are
  hashed, but the file is readable by the host user; disk encryption and protection from the
  hosting owner are not claimed. `setup-code` and the install token remain plaintext 0600 by
  design (both are reprinted).

## Alternatives

**Keep Cloudflare Access as the door.** Rejected: it made opening the console depend on a second
identity system, stored the most powerful Cloudflare credential in the install folder, needed a
reconciler to keep a group equal to `people.json`, and gave no local login for LAN or Tailscale
installs. ADR 0033's tunnel and loopback listener remain.

**Send invite and reset links by mail, or use Google/OIDC login.** Rejected: acornd would own a
sender reputation or an external identity provider, and the owner settled no mail and no Google
login in this change. The admin already knows how to reach the people they add.

**A username field instead of the email field.** Rejected: email is the existing identity and
the administrator manages it; adding a second login name would need a migration, a uniqueness
rule, and a rename flow for no gain. The typed email is visibly unverified.

**Magic links as the only credential, with no password.** Rejected: links expire and need mail
or a manual message for every sign-in. Passwords and passkeys keep sign-in self-service after
the initial invite.

**Short sessions or a signed stateless cookie.** Rejected: a signed cookie has no server-side
record, so revocation and role changes cannot apply on the next request without rotating the
install token; short sessions would make every device on every host sign in often. A long-lived
opaque token in a server-side store gives sliding life, device listing, and instant revocation.

**A session table inside `control`.** Rejected: sessions are an edge login record, not a
workspace or worker concept. A leaf package over `layout` keeps the book, edge and engines free
to depend on it without adding a layer edge to `control`.

**One combined credential rate-limit bucket.** Rejected: pausing password attempts must not
also lock out a passkey holder or the reset path. Separate buckets per account credential path
and per step-up let one path pause while recovery stays open.

**Token in the query string.** Rejected: URLs are logged by proxies and carried in `Referer`
headers; the fragment never leaves the browser and the POST body is the only place the server
reads the token. Old query links are read only for compatibility and posted in the body.

**Auto-discovery of legacy keychain items.** Rejected: reading an old `gateway:<id>` item under
the old keychain service triggers a macOS password prompt after code signing changed. One
sign-in is cheaper than a prompt at every launch.

**Passkeys first or passkeys only.** Rejected: passkeys need HTTPS or localhost, are unavailable
in the desktop shell, and would lock out plain-LAN installs. They are an additional credential,
not a replacement for passwords.

**Keep the Cloudflare API token and reconciler.** Rejected: without an Access group there is
nothing for Cloudflare to reconcile from `people.json`; keeping a token that can rewrite DNS and
Access on the whole account would be a standing credential with no use.

## Verification

The row-by-row inventory and tests are in `docs/features.md` (P69–P88 and updated P1/P3/P4/P14/
P17/P18/P20/P21/P54, U2/U4/U5/U9). The main suites:

- Passwords and link tokens: `identity.TestPasswordHashRoundTripAndWrongPassword`,
  `TestPasswordPolicyCountsCharactersAndKeepsBytes`, `TestEveryBundledCommonPasswordIsRefused`,
  `TestVerifyPasswordRefusesMalformedHashes`,
  `TestVerifyPasswordNeedsRehashOnlyBelowCurrentParameters`,
  `TestDummyPasswordHashWastesCurrentWorkAndNeverMatches`,
  `TestNewLinkTokenIsSixteenCrockfordCharacters`, `TestLinkTokenDisplayAndNormalization`,
  `TestHashLinkTokenHashesTheNormalizedToken`,
  `TestASetupCodeIsFourGroupsOfUnambiguousCharacters`,
  `TestAnOldEightCharacterSetupCodeFileStillWorks`, `TestMatchSetupCode`,
  `TestTheSetupCodeIsNotReadableByAnyoneElse`.
- People, links and credentials: `people.TestAddInvitedStoresOnlyTheHashOfTheInviteLink`,
  `TestReplaceAndClearLink`, `TestRedeemInviteSetsCredentialActivatesAndConsumesLink`,
  `TestInviteLinkExpiresAndRevokedLinksFail`, `TestConcurrentInviteRedemptionHasOneWinner`,
  `TestRedeemResetReplacesCredentialsAndKeepsIdentity`, `TestSetPasswordAndPasskey`,
  `TestCheckPasswordRefusalsAndRehash`, `TestRevokeClearsCredentialsAndLinkAndRestoreIsInvited`,
  `TestOldPeopleFileWithoutCredentialsLoadsUnchanged`, `TestPersonViewNeverCarriesSecrets`,
  `TestCreateInviteAndResetLinksRequireTheirState`,
  `TestFindByLinkNormalizesAndRedeemLinkFindsThePerson`,
  `TestRedeemLinkReplacesAnOlderLinkAndResetsWithoutChangingRoleOrEmail`,
  `TestConcurrentRedeemLinkHasOneWinner`, `TestPasskeyFlagsStableIDAndView`,
  `TestFindPasskeyAddRejectsCrossPersonDuplicate`, `TestRecordPasskeyUseWritesCounterAndFlagsOnly`,
  `TestRenameRemoveAndLastPasskeyProtection`, `TestClaimWithCredentialIsAtomicForPasskeys`,
  `TestRedeemLinkRefusesDuplicatePasskeyAndResetClearsOld`.
- Sessions: `sessions.TestCreateStoresHashedTokenAndRecordFields`,
  `TestLookupByTokenHashAndUnknown`, `TestTwoDevicesIndependentAndListPerUser`,
  `TestLookupSlidesExpiryAndThrottlesToOnceAnHour`,
  `TestSessionExpiresAfterInactivityAndHasNoAbsoluteMaximum`,
  `TestExpiredSessionsAreCleanedOnLoadAndWrite`, `TestNeedsRenewalBelowNinetyDays`,
  `TestSetVerified`, `TestRevokeOneAndRevokeAll`,
  `TestCapTwentyPerUserDropsLeastRecentlyUsedOnly`, `TestViewHidesTokenHash`,
  `TestConcurrentCreatesStayWithinTheCap`,
  `TestLookupForRequestReportsRenewalBeforeSliding`.
- HTTP login, links, step-up, People/account and security: `httpapi.TestAFreshInstallSaysSetupAndHidesAnyOwner`,
  `TestClaimWithPasswordCreatesAdminSessionAndDisablesCode`,
  `TestOldEightCharacterSetupCodeStillClaims`, `TestPasswordLoginSetsCookieAndRecordsLastSeen`,
  `TestLastSeenMovesForWhatAPersonDoesAndNotForReads`,
  `TestUnknownEmailAndWrongPasswordAnswerTheSame`, `TestSuccessfulPasswordLoginRehashesWeakHash`,
  `TestTokenLoginCreatesAdminSessionAndRotationKeepsIt`,
  `TestInstallTokenSignsInBeforeAnAdminExists`,
  `TestSessionCookieIsSecureOnlyOverTLSAndClearedOnSignOut`,
  `TestOldSignedCookieShapeIsRefused`, `TestSessionCookieRenewsBelowNinetyDays`,
  `TestIdleSessionReturningAfterNinetyDaysRenewsCookie`,
  `TestDevicesListRevokeAndSignOutAll`, `TestRevocationAndRoleChangeApplyOnTheNextRequest`,
  `TestStepUpSensitiveRouteRefusesAfterFifteenMinutesAndVerifyUpdates`,
  `TestStepUpAppliesToTheListedSensitiveRoutesAndNotNormalOnes`,
  `TestTokenProofPassesSensitiveActionsWithoutStepUp`,
  `TestWrongPasswordLimitAndGrowingPause`, `TestLoginRequestAndAddressFailureLimits`,
  `TestSetupCodeAndRedemptionLimits`, `TestArgonConcurrencyCapReturns429`,
  `TestCredentialRoutesHaveSecurityHeadersBodyLimitAndNoStore`,
  `TestClientAddressKeysIPv6By64AndTrustsForwardedHeaderOnlyForLoopback`,
  `TestOwnerAddsPersonWithInviteLinkAndRedeemsIt`,
  `TestOwnerCreatesInviteAndResetLinksAndEndsSessions`,
  `TestResetLinkReplacesCredentialsRevokesOldSessionsAndKeepsRole`,
  `TestOwnerLinkRoutesRequireAdminAndStepUp`, `TestTheBookAnswerHidesCredentialSecrets`,
  `TestClaimAcceptsFragmentTokenAndKeepsOldCode`,
  `TestAccountPasswordRequiresRecentStepUpAndChangesOnlyThePassword`,
  `TestAccountPasswordRefusesWeakPasswordsAndBusyArgon`,
  `TestRevokingAPersonEndsTheirSessions`.
- Passkeys: `identity.TestPasskeyContextOriginRules`,
  `TestPasskeyCredentialConversionPreservesRawFlags`,
  `TestPasskeyCeremonyHelpersRoundTripWithBackupFlags`; `httpapi.TestClaimPasskeyOnlyThenPasskeyLogin`,
  `TestClaimPasskeyWithPasswordSupportsBothCredentials`,
  `TestClaimPasskeyFailuresWriteNothingAndConsumeChallenge`, `TestInvitePasskeyFinish`,
  `TestInvitePasskeyLinkReplacedOrExpiredFails`, `TestInvitePasskeyRevokedLinkFails`,
  `TestResetPasskeyClearsOldCredentialsAndSessions`,
  `TestPasskeyLoginOriginAndRPIDRefusals`,
  `TestPasskeyLoginChallengeReplayExpiryAndPresence`,
  `TestPasskeySignCountCloneWarningAndZeroCounter`,
  `TestStepUpPasskeyUpdatesVerifiedAtOnlyAndLimits`,
  `TestAccountPasskeysListAddRenameRemoveAndDuplicate`,
  `TestRemoveLastPasskeyRefusedWithoutPassword`,
  `TestWrongPasswordLimitLeavesPasskeyLoginAvailable`,
  `TestPasskeyRateLimitsBodyLimitAndNoSecretLogging`,
  `TestConcurrentPasskeyFinishHasOneWinner`, `TestPasskeyChallengeStoreExpiryAndCap`.
- Remote exposure-only: `remote.TestTheFirstApplyCreatesOnlyTheTunnelRouteAndRecord`,
  `TestASecondApplyCreatesNothing`, `TestARefusedCallNamesThePermissionItNeeded`,
  `TestTheZonesCallNamesThePermissionItNeeded`, `TestTheClientDeletesRecordedAccessResources`,
  `TestTheSetupIsAFileWithItsToken`, `TestAnOldRemoteFileWithAccessFieldsLoadsAndIsCleaned`,
  `TestAnApplyCleansTheOldAccessResources`,
  `TestCleanupRefusalKeepsTheApplyAndPrintsTheManualStep`,
  `TestAnApplyWithoutLegacyIdsMakesNoCleanupCall`, `TestThisAcorndAnsweringIsOK`,
  `TestARedirectToCloudflareAccessIsAFailure`; `httpapi.TestRemoteApplyMakesOnlyTheTunnelRouteAndRecord`,
  `TestRemoteApplyNeverStoresOrReturnsTheApiToken`,
  `TestRemoteApplyCleansOldAccessResources`,
  `TestRemoteApplyPrintsTheManualStepWhenCleanupIsRefused`,
  `TestForgettingTheTokenRouteIsGone`, `TestPeopleWritesDoNotCallCloudflare`,
  `TestTheDoorCheckNeedsNoApiToken`, `TestTheDoorCheckRefusesAnInstallWithNoTunnel`;
  `cmd/acornd.TestOldIdentityEnvironmentVariablesAreIgnored`,
  `TestTheManualCleanupSentenceIsPrintedPlainly`, `TestTheTunnelAsksTheFileNotTheEnvironment`.
- Setup commands and CLI: `cmd/acornd.TestTheSetupCodeCommandPrintsTheCodeAndFragmentLink`,
  `TestTheSetupCodeCommandRotates`, `TestTheSetupCodeCommandKeepsAnOldEightCharacterCode`,
  `TestTheSetupCodeCommandDisables`, `TestSetupLine`, `TestRevokingFromTheCommandLineEndsSessions`.
- Foundation and features: `e2e.TestFoundationSetupCodeAndPasswordShareTheInstallContract`,
  `TestFoundationPeopleLinksAndCredentialsShareTheInstallContract`,
  `TestFoundationSessionsUseTheInstallFolder`.
- Clients and UI: `desktop/core/tests/own_login.rs` (`desktop_login_helpers_send_desktop_metadata_and_capture_cookie`,
  `session_client_uses_cookie_and_exposes_step_up_code`,
  `legacy_gateway_keychain_items_are_never_read_or_deleted`,
  `shell_password_token_and_link_login_store_the_returned_cookie_in_the_new_slot`,
  `connect_stores_the_session_cookie_not_the_install_token`,
  `shell_account_device_and_people_methods_send_cookie_and_preserve_step_up_shape`,
  `shell_sign_out_all_and_revoke_other_session_keep_current_device_until_it_is_revoked`),
  `desktop/core/src/credentials.rs` (`session_secret_key_uses_the_fresh_namespace`),
  `frontend/src/tests/webSessionGate.test.tsx`, `stepUp.test.tsx`, `webauthn.test.ts`,
  `settingsPeople.test.tsx`, `settingsAccountDevices.test.tsx`, `settingsNavigation.test.tsx`,
  `bridgeWeb.test.ts`, `bridgeTauri.test.ts`, `bridgeMobile.test.ts`,
  `fakeGatewayConfig.test.ts` (`simulates stale step-up, wrong sign-in, common password refusals
  and normalized claim codes`), and the journeys `web-gateway.spec.ts` and
  `web-gateway-compact.spec.ts` (claim through `/setup#<code>` and onboarding),
  `web-bridge.spec.ts` (`web bridge signs in with a passkey through browser credential glue`,
  `mobile webview gate uses compact layout and posts the mobile client label`),
  `own-login-gates.spec.ts` (`applies the light theme choice on the sign-in gate`,
  `signs in with email and password after a wrong password refusal`,
  `signs in with the install token as the fallback`,
  `claims a fresh install from a fragment link and lands on onboarding`,
  `accepts an invite from a fragment link with a password`,
  `resets a password from a typed code and enters the app`,
  `shows a refused invite link and keeps the form`,
  `shows a refused reset link and keeps the form`, `signs in with a passkey`,
  `claims an install with a passkey only and omits the password`,
  `accepts an invite with a password and a passkey`, `resets with a passkey only`,
  `shows the session-ended state and keeps the sign-in form working`,
  `hides passkey controls when the host cannot run WebAuthn`,
  `hides the claim passkey option when WebAuthn is unavailable`,
  `hides the invite passkey option when WebAuthn is unavailable`,
  `hides the reset passkey option when WebAuthn is unavailable`,
  `wide touch gate uses touch targets with wide layout`,
  `compact pointer gate keeps compact layout without touch targets`,
  `compact mobile touch gate uses touch targets and keeps passkey entry`),
  `own-login-settings.spec.ts` (`People marks a credentialless person and shows a one-time link
  with copy buttons`, `People creates invite and reset links, ends sessions, revokes and restores`,
  `People shows the empty install state`, `People shows link and end-session refusals and keeps
  the row`, `compact People shows the credentialless marker and opens the link sheet`,
  `Account validates the password, saves a passphrase and shows the server refusal`,
  `Account lists, adds, renames and removes passkeys without key material`,
  `Account shows an empty passkey list and can add a first passkey`,
  `Account shows the passkey removal refusal and keeps the row`,
  `Account hides every passkey control when the desktop host cannot run WebAuthn`,
  `Devices lists fields and current marker and confirms signing out another device`,
  `Devices shows a revoke refusal and keeps the device row`,
  `Devices signs out the current device and returns to the sign-in gate`,
  `Devices signs out all devices after confirmation and returns to the sign-in gate`,
  `step-up intercepts a sensitive People action and retries after a wrong and right password`,
  `step-up closes on cancel and Escape without retrying the action`,
  `step-up offers passkey verification and retries the action after it succeeds`,
  `step-up intercepts a sensitive Account passkey action and retries it`),
  `own-login-axes.spec.ts` (`wide touch settings uses touch targets for People, Account and
  Devices`, `compact pointer settings keeps compact layout without touch classes`,
  `compact touch settings uses touch sizing for People, Account, Devices and step-up`,
  `wide mobile host with mouse input still renders wide settings without touch targets`),
  `slice5.spec.ts`, `slice8-settings.spec.ts`, `parity-settings2.spec.ts`, `compact.spec.ts`,
  `mobile-bootstrap.spec.ts`, and the visual specs `own-login-visual.spec.ts`
  (14 wide/compact own-login screens — sign-in gate, step-up dialog/sheet, People link, People
  empty, People credentialless, Account passkey card, Devices — each in dark and light, 28
  snapshots) and `parity2-visual.spec.ts` (refreshed compact settings-list and settings
  baselines).

## Not in this ADR

- **Mail sent by acornd.** Invite and reset links are copied and sent by the admin; acornd has
  no SMTP or sender reputation.
- **Google/OIDC or other external identity providers.** The login is acornd's own.
- **Self-signup, username changes, or email verification.** The admin manages the book and the
  email field remains a typed, unverified login name.
- **Encryption at rest, disk encryption, or protection from the hosting owner.** No claim is
  made beyond argon2id password hashes and hashed session/link secrets.
- **Per-person provider credentials, spend caps, or role changes.** ADR 0032/0034 decisions
  stand; the admin still spends one install key within the model allowlist.
- **Desktop passkey support.** The Tauri origin and Rust HTTP path cannot complete WebAuthn;
  passkeys stay web/mobile over HTTPS or localhost. ADR 0045 later adds desktop passkey sign-in
  through a short-lived browser handoff without changing this session model.
- **More than one hostname, per-person hostnames, or Cloudflare Access.** Exposure remains one
  tunnel and one hostname, with acornd as the only login.
- **A passwordless-only install or a permanent session.** Passwords remain first-class and
  sessions still expire after 180 days of inactivity; there is no absolute maximum.
