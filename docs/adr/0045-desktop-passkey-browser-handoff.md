# ADR 0045 — Desktop passkey sign-in through browser handoff

Status: accepted (2026-12-24), built
Date: 2026-12-24

## Context

ADR 0044 kept passkeys to web and mobile pages over HTTPS or `localhost` and left desktop
passkey login out: the Tauri view runs on its own custom-protocol origin and the Rust gateway
client has no WebAuthn API, while the gateway derives the WebAuthn origin and RP ID from the
request's real `Origin` and `Host`. Embedding the gateway or adopting native platform passkey
APIs would need a different origin architecture or platform entitlements, and would weaken the
rule that the gateway is the only login authority.

The desktop app still needs passkey sign-in without pretending its custom origin can run
WebAuthn. The person already has a system browser on the gateway's real HTTPS or `localhost`
origin, where the passkey ceremony and the existing session cookie work unchanged.

## Decision

### 1. The browser signs in; the desktop receives a one-time code

The desktop starts a handoff with the gateway:

1. `POST /api/desktop/handoff` with `{"verifier_hash", "label"}`. The desktop generates a
   32-byte random verifier, keeps the raw verifier in memory, and sends only its base64url
   SHA-256 hash. The gateway stores a five-minute, single-use pending request and answers
   `{"request_id", "path": "/desktop/connect#<request_id>", "expires_at"}`. Nothing is saved
   and no session exists yet.
2. The desktop opens `<gateway origin>/desktop/connect#<request_id>` in the system browser
   (the URL is built from the normalized gateway address plus that fixed path; an unexpected
   path or mismatched request id is refused before opening, so there is no open redirect).
3. The gateway's own web app handles `/desktop/connect`. If nobody is signed in, the normal
   session gate signs in on that origin with a passkey when WebAuthn is available, or with a
   password or the install-token break-glass form when it is not. The page then shows the
   gateway host, the desktop label and the signed-in account, with **Approve** and **Cancel**.
4. `POST /api/desktop/handoff/info` (signed-in session) returns `{label, status, expires_at}`.
   `POST /api/desktop/handoff/decision` (signed-in session and step-up, body
   `{"request_id", "decision": "approve" | "cancel"}`) binds the request to the signed-in
   person or marks it cancelled. Step-up applies exactly as for other sensitive actions: a
   session older than fifteen minutes gets `403 step_up_required` and the shared dialog
   verifies and retries.
5. The desktop polls `POST /api/desktop/handoff/poll` with `{"request_id", "verifier"}`. The
   gateway compares the hash of the verifier in constant time. Pending answers
   `{"status":"pending"}`; a browser cancel answers `{"status":"cancelled"}`. Approval mints a
   fresh 32-byte one-time code and stores only its hash, keyed to the request and verifier
   hash; the answer is `{"status":"approved","code","expires_at"}`. Re-polling approval issues
   a fresh code and invalidates the old one, so a lost poll answer can be retried without
   storing the raw code.
6. The desktop exchanges the code once with `POST /api/desktop/handoff/redeem` body
   `{"request_id", "code", "verifier"}`. The gateway consumes the code and request atomically
   under the in-memory store lock, checks the person is still active, creates one normal
   desktop device session (`client: "desktop"`, label from the request), records login, sets
   the same `acornd_session` cookie as password login and answers the session document. A
   second redemption, wrong verifier/code, unknown request, cancel or expiry all answer the
   same `410` sentence. The desktop verifies the cookie, stores it in the fresh
   `session:<gateway id>` keychain slot, updates or adds the saved gateway and makes it active,
   exactly like the password connect path. A refusal saves nothing.

`POST /api/desktop/handoff/cancel` lets the desktop stop waiting and ask the gateway to discard
a pending request (best effort; the five-minute expiry still cleans it up).

### 2. Protocol and storage limits

The handoff is in memory only, like passkey challenges: no new file, no persisted verifier or
code. At rest in Go the store holds only the verifier hash, label, status, bound email (after
approval), created/expiry times and active code hash. The raw verifier stays in desktop memory;
the raw code exists only in the poll response and the desktop's redeem request. Requests and
codes are purged on every operation after five minutes; the request map is capped at 1024 and
evicts the oldest pending record. Request ids, verifiers, codes and labels are random 32-byte
base64url values or capped display text (label at most 200 runes, default `Desktop app`).

Routes are under `/api/desktop/handoff` and send `Cache-Control: no-store`, the baseline
`Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, same-origin CSP and no CORS.
Create/poll/cancel/redeem are public because they are the pre-session sign-in exchange; info
and decision require a signed-in session cookie (not a bearer install token). All
state-changing routes keep the Origin check. Bodies use the existing 4 KiB credential limit.
Credentials, verifiers, hashes, codes and cookies are never logged.

Rate limits reuse the existing in-memory limiter and injected clock: create 30 per 15 min per
address, poll 400 per 15 min per address (a 1.2 s poll for five minutes is 250), cancel 400,
info 60 per address, decision 60 per address and 60 per account, redeem 20 per address. Wrong
verifiers or codes count toward a per-address failure key limited at five per 15 min with the
same growing pause and `Retry-After`; a success clears it. The handoff failure bucket is separate
from password and passkey login buckets, so a bad handoff cannot lock out normal login. Browser
decision failures use the existing step-up limits on account and address.

### 3. Desktop and browser interface

The wide and compact Gateways connect forms and the onboarding connect form keep Email/password
and Install token/setup code and add **Passkey in browser**. Choosing it shows a note that the
gateway opens in the system browser and that password also works there; submitting starts the
handoff, opens the URL, shows **Waiting for approval in your browser…** with Cancel, and polls
until connected, cancelled or refused. On connection the saved gateway and store update through
the normal bridge; denial, expiry, cancellation and network errors show a local sentence and
save nothing. Desktop still reports WebAuthn unavailable for in-app account passkey management,
which stays in a browser on the gateway origin. A fresh install has no owner to sign in as, so
create refuses in setup mode and the person claims with the setup code as before.

The browser page reuses the web session gate's sign-in form. It never carries the request id in
a query string; it reads `/desktop/connect#<request_id>` from the fragment and posts it in the
body. It clears the fragment after a decision. Passkeys remain optional: a browser without
WebAuthn signs in with password and still approves.

## Alternatives rejected

- **Custom URL (`acornd://`) callback.** The code would ride an OS handoff that varies by
  platform, can be intercepted by another app claiming the scheme, and requires the browser to
  navigate away from the gateway page. Polling with a verifier gives the same one-time exchange
  without a custom scheme or inbound listener.
- **Loopback HTTP callback.** It needs the desktop to run a local server on a random port,
  browser reachability to loopback across platforms, and a callback URL allowlist. Polling keeps
  the desktop out of the browser's network path and works behind any tunnel or firewall.
- **Embedding the gateway in a webview or native platform passkeys.** These change the origin
  and session architecture or need platform entitlements/associated domains. The gateway stays
  the only login authority and WebAuthn stays on the real secure origin.
- **Returning the session cookie in the browser callback or storing the session in the browser.**
  The exchange creates its own desktop device session, separately revocable in Devices, and
  keeps the existing cookie/keychain model unchanged.

## Not in this ADR

- **Native platform passkey APIs or embedded HTTPS gateway views.** Not needed for this flow.
- **Desktop account passkey management.** Adding, renaming or removing passkeys still happens in
  a browser on the gateway's HTTPS/localhost origin.
- **Multiple simultaneous handoffs per person or cross-device browser approval.** The desktop
  opens the browser on the same machine; approval works from any signed-in browser session on
  that gateway origin but is still bound to the requesting verifier and request id.
- **Persisted handoff state across gateway restart.** In-memory five-minute requests simply
  expire on restart, as passkey challenges do.
