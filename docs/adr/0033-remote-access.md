# ADR 0033 — A browser reaches the machine through a tunnel we configure

Status: accepted (2026-10-30), built; the API token was stored (amended 2026-10-31); the door comes from
`remote.json` and the environment is its override (amended by
[ADR 0036](0036-a-console-that-sets-itself-up.md) §5); exposure-only, no Cloudflare Access and no
stored API token or reconciler (amended 2026-12-23; recorded in
[ADR 0044](0044-own-login-and-sessions.md) 2026-12-24)
Date: 2026-10-30

## Context

[ADR 0032](0032-who-may-call-the-console.md) decided who may call the console and deliberately left
out how a browser reaches the machine at all. The people involved are remote, the machine sits at
home behind a NAT it does not control, and once it has people the console listens on `127.0.0.1`
and nowhere else. So something has to carry a request from a browser to a loopback port, and decide
who is allowed to make one before the request ever arrives.

The constraint that removed the cheapest options was a product one, not a security one: **a family
member installs nothing.** That rejected Tailscale, which is otherwise the best of the lot — a
WireGuard tunnel, a certificate nobody manages, and tailnet identity for free.

| option | why not |
|---|---|
| port forward + our own TLS | the home IP is public, a router rule is somebody's evening, and the identity layer is then ours to build and operate |
| Google IAP + load balancer + connector | a domain, a managed certificate, a connector, a monthly bill — for a signed JWT that is the shape 0032 already verifies |
| Tailscale Serve | every family member installs an app |
| a quick tunnel | the hostname changes on every restart, so the bookmark breaks |
| Tailscale Funnel | public, and no identity at all, which removes the thing being built |
| a self-hosted proxy (Traefik/Authelia) | we would be operating an identity provider |

**Cloudflare Tunnel + Access** is what is left, and it is a good fit rather than a compromise: a
signed assertion we verify the same way, an allowlist that can be driven entirely through an API, a
one-time-PIN identity provider that needs no account of any kind, nothing listening inbound, and a
free tier. The owner already has the domains and the account.

Three things in this repository make it cheaper than the alternatives: the `identity.Email` seam
from 0032 means the verifier is one implementation behind a table, the update tier already downloads
a third-party binary and verifies a checksum ([ADR 0019](0019-self-update.md)), and the readiness and
supervision machinery ([ADR 0024](0024-one-lifecycle.md), [ADR 0009](0009-liveness-and-recovery.md))
is what a long-lived sidecar needs.

## Decision

### 1. The tunnel is the only listener, and the gateway keeps its loopback port

`cloudflared` runs on the machine, dials out, and its remotely-managed ingress sends everything to
`http://127.0.0.1:7777`. No port is opened, no certificate is renewed by us, no address record is
ours to keep correct. The rule from 0032 §8 stands: an install with people refuses a non-loopback
`--host`, because a door on one address is not a door.

### 2. The owner pastes one token, and the console does everything else

A setup screen takes an API token and a subdomain of a zone already in the account. The token is
validated by probing each scope it must carry, and a missing one is named in a sentence rather than
surfacing later as a `403` in a log:

| scope | why |
|---|---|
| Account · Cloudflare Tunnel · Edit | create the tunnel, write its ingress |
| Zone · DNS · Edit, that zone only | the `CNAME` for the hostname |
| Account · Access: Apps and Policies · Edit | the application, its policy |
| Account · Access: Organizations, IdP, Groups · Edit | the group, and the one-time-PIN provider |

Then one `apply` creates, in order: the tunnel; its ingress configuration, naming the hostname and this console; a proxied `CNAME`
`<sub>.<zone>` → `<tunnel-id>.cfdargotunnel.com`; the one-time-PIN identity provider, if the account
has none; the Access application for that hostname; an Access group named `acornd`; and one
policy — allow, when in that group. Every id is written to `<data-dir>/remote.json`, so a second run
is a no-op and a run that died halfway resumes from the ids it already has.

### 3. Declared state, reconciled — not a wizard that ran once

`remote.json` is the intent: `{enabled, hostname, zone, tunnel, app, group, idp}`. A reconciler makes
Cloudflare match it at boot and after any change to People, and repairs drift instead of leaving it
to be discovered. **The group is derived from `people.json`** and is never edited by hand: 0032
decided the console owns the list and the door enforces it, and this is the mechanism that keeps
that true. A person added in the console is in the group; a person revoked is out of it.

What a reconcile did, and anything it could not do, is one line per step in the console and in
`acornd remote status`.

**Built.** Every start runs the same apply the command runs, before the connector dials out, with a
ninety-second budget and no way to fail a boot: an install with no door, no `remote.json`, or no API
token in its environment or stored says so once and serves anyway. The token comes from
`ACORND_CLOUDFLARE_TOKEN` when the service carries it, and otherwise from the copy the console
stored (§4); a start with neither reconciles only when somebody runs the command. The same apply runs
after a person is added, revoked or restored, so the group follows the book.

### 4. The console keeps the API token, 0600, so the door follows the book

> [!WARNING]
> The API token can rewrite DNS for the zone and every Access application on the account. It is the
> most powerful credential in the install.

It is stored after a successful apply in `<data-dir>/remote.json`, beside the tunnel's token and with
the same 0600, because the group is derived from `people.json` and reconciled at boot and after any
change to People (decision 3). Without a token the door cannot follow the book, and the person who
added somebody has to run a command to make their invitation real; that was the gap the first version
left, when the token was used and dropped.

What the supervised process holds is still the tunnel token, which can run exactly one tunnel and
nothing else. The API token never leaves the install folder, is never returned by `GET /api/remote`
(which says only whether one is stored), and is never logged; `acornd remote forget-token`, or
Forget in the console, removes it and leaves Cloudflare exactly as it is. A leaked tunnel token lets
somebody else be your origin — Access still gates what reaches them, but it is a real leak, so rotating
it is a button. A leaked API token is worse: it is the account's DNS and Access apps, so the install
folder is 0700 and the file 0600, the token is rotatable in Cloudflare, and storing it buys the door
following the book rather than a convenience.

### 5. `cloudflared` is ours: pinned, verified, supervised

Downloaded into `<data-dir>/tools/cloudflared/<version>/cloudflared` at a pinned version, verified
against a checksum the build carries — Cloudflare publishes no checksum file, so the pin is ours —
the same shape the worker tarball takes ([ADR 0019](0019-self-update.md)). Only linux/amd64 is
pinned today: a platform with no pin is refused with the sentence that says to install it and pass
`--cloudflared`, because a connector holds the tunnel's token and an unverified one is the whole door. It is restarted on
exit with backoff, and its state is reported by readiness and shown as one line: running, restarting,
or not started and why. A tunnel that dies is a visible degradation; it is not an outage nobody
notices until a family member says the page does not load.

### 6. The verifier is `access`, and it verifies

`ACORND_IDENTITY=access`, keys from `ACORND_IDENTITY_KEYS` (default the team's
`/cdn-cgi/access/certs`), `aud` equal to the Access application's tag, `iss` equal to the team domain,
and every rule in 0032 §2 — expiry, `email_verified`, leeway, cache, refetch on an unknown `kid`.
The plaintext `Cf-Access-Authenticated-User-Email` header is never read, for the same reason IAP's
plaintext header is not.

### 7. The door admits exactly the group, and there is no other mode

There is no "open" setting and no waiting room — 0032 removed `pending`, and a policy that admits
every verified email would have nothing to do with the person it admitted. Access lets in the group
and nobody else; the gateway refuses an email it does not know even if Access lets it through, so a
mistake at the edge is a refusal rather than an account.

### 8. One button that checks the door, from outside

The last step of setup fetches the public hostname and expects a `302` to the team's login domain;
the console shows the result. It is the same assertion the live test makes, so the button cannot rot
without a test failing.

**Built.** `POST /api/remote/check` asks the public hostname the way a browser with nobody signed in
would, and then fetches the keys an assertion is verified against. It talks to the hostname and the
issuer, never to the Cloudflare API, so an install whose API token was deleted can still answer it.

The verdict is the interesting part. A `302` to the login domain is a guarded door; **a `200`, or this
install's own `401`, is the finding that looks like success** — something reached the console without
the edge in front of it, which is worse than a door that does not open, and the sentence says so.
Without an issuer recorded the check can judge the redirect and not the keys, and it says which half
is missing rather than blaming the door. Proved against the live account:
`{"guarded":true,"status":302,"login":"https://acornd.cloudflareaccess.com/cdn-cgi/access/login/testing.acornd.app…"}`.

## What the family member experiences

1. Opens a link the owner sent, in any browser.
2. A Cloudflare page asks for their email address.
3. Cloudflare emails them a code; they paste it.
4. The console opens on their **Personal** workspace, with a model already chosen.

No account, no password, no app, and nothing to remember but the bookmark.

## What it costs

- **A domain, about ten dollars a year.** No monthly fee, no certificate, no load balancer.
- **Cloudflare terminates TLS, so it sees the conversation bytes in flight.** It stores nothing, and
  it is the same fact that IAP carried; it is stated rather than implied.
- **Remote access depends on a third party.** If Cloudflare is down, family cannot reach the machine.
  The owner is not affected: the local door is a file and a loopback port.
- **One more process to supervise and one more binary to trust.** Pinning plus a checksum is the
  mitigation, and it is the same mitigation that already exists.
- **One more state file, and a reconciler that has to be correct.** This is the part most likely to
  produce a confusing bug, which is why the plan for it is tested against a fake client rather than
  discovered in production.

## Alternatives

**Do it without a tunnel: forward a port and run Caddy.** Nothing monthly, but the home IP is
public, a router rule has to survive a router firmware update, and the identity layer becomes ours —
which is the whole of 0032 again, with more surface.

**IAP, as originally proposed.** Rejected on plumbing, not on principle: the assertion it hands over
is the one this ADR verifies, and everything around it (load balancer, managed certificate,
connector, bill) reaches a machine at home worse than a tunnel does.

**Tailscale, as the technical best.** Rejected on friction, recorded because it becomes the right
answer the day the people involved already have it installed.

**An OAuth app instead of a pasted token — spiked 2026-10-30, real but not first.** Cloudflare
supports third-party OAuth clients on the free plan, created in the dashboard or through
`POST /accounts/{id}/oauth_clients`; they are **private by default**, and a private client may only
be authorized by members of the same account, so none of them needs the domain-ownership check.
Scopes are API token permission names and are listed by `GET /oauth/scopes`. Only the authorization
code flow is supported — no device flow, no client credentials — with PKCE and
`token_endpoint_auth_method: none` for a client that cannot keep a secret, which is what a desktop
tool is. The grant is then revocable from the owner's own authorization list, which is a better story
than a standing API token.

It is not first for one reason: **a reconciler needs a credential that outlives an hour.** Cloudflare's
pages do not say whether an OAuth grant issues a refresh token, and a tunnel that reconciles at boot
and after every change cannot depend on a browser re-authorization. So the paste ships, the OAuth
path is a later addition behind the same client interface, and the one thing to measure before
building it is the token's lifetime and its refresh behaviour.

## Verification

**The fast tier (`make test`)** — everything that does not need Cloudflare:

- The provisioner's plan against a fake client: the exact sequence, the same sequence twice creating
  nothing, a resume after a `5xx` reusing the ids it wrote, and each scope probe's refusal sentence.
- Reconciler: a group derived from `people.json`; a person revoked is removed from it; drift is
  repaired on the next pass; a failed step is reported and the rest is not skipped silently.
- Golden fixtures — sanitized real responses — so a shape change in the API fails a test rather than
  a family member's login.
- The stored token: `remote.TestTheSetupIsAFileWithItsToken`,
  `httpapi.TestRemoteApplyKeepsTheTokenButNeverReturnsIt`, `TestForgettingTheTokenKeepsTheDoor`,
  `TestAPersonAddedInTheBookReachesTheDoor`, and `frontend/src/tests/bridgeWeb.test.ts` with
  `frontend/tests/journeys/slice8-settings.spec.ts` for the forgetting call.
- `TestTheApiTokenIsNotNeededToKeepTheTunnelUp`, `TestACloudflaredCrashIsReportedAsDegraded`,
  `TestASetupThatDiedHalfwayResumes`.

**The interface (`cd frontend && npm run test:journeys`)**: pasting a token names each missing
scope, and the setup's last
step shows the door's answer.

**The live tier (`make test-tunnel`, `ACORND_TUNNEL_TEST=1`)** — a throwaway zone and a token from
the environment; it fails rather than skips when the variable is set, the same rule
`ACORND_IMAGE_TEST` follows:

- Creates the tunnel, application, group, and an **Access service token** with a policy that admits
  it, then asserts from outside the machine:
  `TestThePublicHostnameRefusesAnUnnamedCaller` — no credential is `302` to the team domain **and the
  gateway never saw the request**; `TestAServiceTokenInTheGroupReachesTheGateway` — `200` from
  `/healthz`; `TestTheTunnelComesDownCleanly` — no orphaned application, policy, group, or DNS record.
- Runs on a schedule rather than on every change, like the engine tiers, because it needs the network
  and a real account.

## Not in this ADR

- **More than one hostname**, and per-person hostnames. One door, one hostname, until someone can say
  why two.
- **Other Access identity providers** (Google, GitHub). That is a policy change at the edge and zero
  lines of Go; the one-time PIN is chosen because it needs no account setup for anybody.
- **Email sent by acornd.** The door proves the mailbox; the invitation is a message the owner
  sends. Sending mail would mean owning a sender reputation.
- **Self-hosted tunnel servers**, and any deployment where the machine has a public address.

## Amendment (2026-11-02): one tunnel per install

**The tunnel is named for the install, not for the product.** `TunnelName` was `acornd` for every install,
so a second install in the same Cloudflare account found the first one's tunnel and adopted it. A tunnel
holds one route, so the second hostname fell through to the catch-all and answered 404 after sign-in.
The tunnel is now `acornd-<first label of the hostname>`; the state's tunnel id keeps an install on the
tunnel it made, and an existing tunnel whose route names another hostname is not adopted.

**The route is compared by hostname and service.** The ingress step read only the service, so a tunnel
pointing `http://127.0.0.1:7777` at someone else's hostname looked already right. The route is now read as
a name and a service, and both are compared before the step is allowed to be a no-op.

**A changed tunnel asks for a restart.** The running connector holds the token of the tunnel it was started
with; an apply that records a different tunnel sets `restartRequired`, so the screen asks for the restart
instead of saying the door is ready. The catch-all remains the honest answer for a name this install does
not serve — but it is no longer the answer for the name it was just asked to serve.

## Amendment (2026-12-23): Cloudflare carries traffic, acornd is the only login

Sections 2–4 and 6–8 are superseded for identity by the own-login plan's D1. Cloudflare Access is no
longer part of this install: no application, policy, group, identity provider, assertion verifier,
`ACORND_IDENTITY*` override, or stored API token.

- **Apply is tunnel-only.** It creates or updates the tunnel, writes the ingress to
  `http://127.0.0.1:7777`, and creates or points the proxied `CNAME` for the chosen zone, and nothing
  else. The token needs only `Account · Cloudflare Tunnel · Edit` and `Zone · DNS · Edit`; it is used
  for the apply and dropped, never written to `remote.json`.
- **`remote.json` holds only the tunnel setup** (`desired`, `state` ids, and the tunnel's own token).
  An old file with Access ids, audience, team domain or `api_token` loads without error; the next apply
  deletes the recorded Access application, policy and group when the token allows it, otherwise prints
  one sentence naming the Cloudflare dashboard path, and writes the file without those fields. There is
  no boot reconciler and no people-write reconciler.
- **`remote check` flipped.** It expects the public URL to answer as this acornd (200 or its own 401),
  and a redirect to a Cloudflare Access login domain is a failure. There are no issuer or key checks.
- **The tunnel still keeps the gateway on loopback.** Without a tunnel the console follows its old
  default and the same acornd login protects it; an address is never proof.

The paragraph in §1 that says an install with people refuses a non-loopback `--host` still holds for a
configured tunnel: cloudflared forwards to loopback, and an explicit non-loopback bind is refused.

## Amendment (2026-12-24): recorded in ADR 0044

[ADR 0044](0044-own-login-and-sessions.md) records the built decision behind the 2026-12-23 note.
The Access application, policy, group and identity provider (§2), the stored Cloudflare API token
and people-to-group reconciler (§3–§4), and the Access assertion and guarded-door check (§6–§8)
are gone. What stands: the tunnel is the only listener and forwards to loopback; `remote apply`
creates only the tunnel, ingress and proxied DNS record with the two scopes; the token is used for
the apply and dropped; an old `remote.json` loads and the next apply cleans recorded Access
resources or prints one manual dashboard step; and `remote check` expects this acornd's `200` or
`401`, not an Access `302`.
