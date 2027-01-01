# ADR 0031 — A proxy for bwrap secrets

Status: accepted, built — the proxy, its delivery through pasta, the sandbox's trust store, and a
live rotation; the resolver and the DNS pin are not built. Amended 2026-11-10: youki uses the
same proxy.
Date: 2026-10-29

## Context

ADR 0021 gave the vault two deliveries: `substitute` on a microVM engine, where the guest holds a
placeholder and the value never enters it, and `environment`, where the value is in the guest and
`allowEnv` is the only switch. bwrap took the second (ADR 0023), and the code says so plainly
(`Bwrap.SecretDelivery` is `DeliveryEnvironment`, `SecretEnvInWorker` is true). What that means in
practice was not written down, so it was measured:

| Claim | Where it is true |
|---|---|
| The gateway's whole environment is inside the workspace, readable at `/proc/<supervisor>/environ` — `Start` runs `exec.Command` with no `Env`, and no `--clearenv` is passed | `gateway/internal/sandbox/bwrap.go:565`, `:878` |
| A vault value is in the environment of **every** command for as long as the worker lives — `clearEnv` needs `inheritEnv: false`, which no call site passes | `worker/src/bwrap.ts:149`, `worker/src/sandbox-env.ts:111` |
| `allowEnv: false` is all-or-nothing: no "usable by a command, unreadable by the agent" | `gateway/internal/control/secrets.go` |

ADR 0023 line 191 says the sandbox starts with "`--clearenv` and then exactly the environment the
worker hands over". The code did not do the `--clearenv` half, and the supervisor it starts is the
reader of the rest. Both are fixed here, for the reason the table gives.

Four implementations of the same feature were read, and they agree on the shape: a placeholder in
the guest, the value host-side, substitution at the boundary, an allowlist by host.

| | Where the substitution lives | What was taken |
|---|---|---|
| microsandbox 0.7.6 | its own userspace netstack (`smoltcp`, `msb_krun`); `secrets/handler.rs` is 7343 lines of HTTP/1.1 + chunked + HTTP/2 HPACK | not portable; its **five gates** are the model |
| zerobox | Codex's network proxy (`rama-http`, a managed MITM CA) plus a 198-line patch, of which ~6 lines are the feature | the **CA lifecycle** and the seam |
| nono | a standalone proxy crate with a route list, phantom tokens, and a `file://` credential source | the **session token**, the injection vocabulary |
| veil / agent-vault | local proxies for one agent's environment | shape-preserving placeholders, response scrubbing |

And pasta, which the engine already requires, turns out to carry the whole transport: measured with
the driver's own flags, `-T 18443` delivers the namespace's own `127.0.0.1:18443` to a host
listener, `-U 53:5353` does the same for DNS, and with no gateway and no routes at all those two
ports are the only egress there is.

## Decision

**A proxy, per workspace, on loopback, inside the gateway.** `internal/secretsproxy` serves one
workspace's grants: a command reaches it through `HTTPS_PROXY`, presents a session token, and gets
its placeholder replaced for a host the secret names. `github.com/elazarl/goproxy` supplies the
CONNECT, the per-host certificate, and the HTTP/2 handling; the policy is ours.

**Five gates become four, now.** A placeholder becomes a value only when all of these hold:

1. **Host match** — the destination is one the grant names, exact or a leading `*.` (the vault's
   grammar; a bare `*` matches nothing here, so a mistake upstream fails closed).
2. **TLS identity** — the value is substituted only inside intercepted TLS, or on a request that
   arrived as plain HTTP to a host the grant names. There is no "opaque TLS" path that substitutes:
   a secret is never handed to a connection the proxy cannot see into.
3. **Authority alignment** — the request's `Host` is the destination the CONNECT named (`goproxy`
   sets it from the target, and the policy compares that name), so a forged `Host` header does not
   move the value to another destination.
4. **Location scope** — header, query and body are each enabled per secret; a placeholder found in a
   disabled location is a **refusal**, not a pass.

5. **DNS pin.** A granted name is resolved once, an answer inside the machine — loopback, a private
   range, link-local, a cloud metadata address — is refused with `403` before anything is sent, and
   the connection goes to the address that was checked rather than to a second lookup. The first
   sketch of this gate put a resolver in the guest (`-U 53:<port>`); building it showed the premise
   was the microVM's, not a proxy's, and slice 3 below says why.

**Refusal is block-and-log, with a name and a host.** The client gets `403` and one sentence naming
the secret and the destination; the gateway's log gets the same sentence; the value is in neither,
and a test asserts both strings.

**Interception is the exception.** A CONNECT to a host no grant names is **tunnelled**, not
intercepted: a client that pins a certificate keeps working for everything that is not a secret's
destination. The price is honest and tested: a placeholder sent to a host no secret names travels
as text — which is not a leak, because the placeholder is not the value — and the destination
rejects it. A host that does have a grant is intercepted, and there a foreign secret's placeholder
*is* refused.

**The CA is the install's, not the workspace's.** One file, `<dir>/ca-v2.pem`, mode `0600`, holding the
key and the certificate; created once, with `os.Link` so a second gateway starting at the same
moment reads the first one's file instead of replacing it. A file that is over 64 KiB, readable by
other users, or not a CA is **refused**, not regenerated: what is on disk is what the workspaces
trust, and silently replacing it would break every one of them. RSA 2048 for the CA and a leaf
signed per host, cached per proxy.

**The session token is the boundary a loopback port needs.** Every workspace gets 256 bits, minted
per proxy, accepted as `Bearer` or as the password of the proxy URL — the two forms a real client
can send — and compared in constant time. A proxy with no token is not a proxy, it is a
substitution service for anything on the machine.

**The package is a leaf.** `internal/secretsproxy` imports nothing of this project: control owns the
vault, decides which secrets a workspace has, and hands the grants in (the arch row says so). The
proxy never reads `secrets.json`, and the value it holds is one it was given.

**pasta carries it.** The sandbox's `HTTPS_PROXY` points at `127.0.0.1:<port>`, and the driver's
argv gains `-T <port>` next to the `-T none` of today. Nothing of the machine's loopback is exposed
by that: measured, `-T 18443` opens exactly one port and leaves `127.0.0.1:2222` refused. The driver
picks the port when it writes the sandbox's config, and a workspace with `network: off` gets no
proxy at all — the proxy is the host's own egress, and a workspace with no network must not have one.

**The sandbox stops inheriting acornd's environment.** `Start` gives the sandbox's own processes
three variables — a `PATH`, the workspace's private `HOME`, a locale — and the bwrap argv carries
`--clearenv` before anything sets one. The worker starts each command with the handful a shell needs
(`TERM`, `LANG`, `LC_ALL`, `TZ`), whatever the caller passes, the workspace's own home and path, and
the proxy when there is one. Measured before this: any command could read the gateway's whole
environment at `/proc/<pid>/environ`.

**The value stops being in the environment.** On a workspace with the proxy, delivery is
`substitute`: the guest's environment holds `Grant.Placeholder`, the worker never receives the
value, and `SecretEnvInWorker` becomes false for bwrap. The placeholder is a per-secret field with
`$MSB_<NAME>` as the default, so a microVM workspace and a bwrap workspace tell the agent the same
story.

## Not decided here

- **The routeless sandbox.** `-U 53:<port>` today would make proxy-only egress possible — the sandbox
  has no route and two loopback ports — which retires ADR 0025's route refusals. That is a bigger
  change than this one and gets its own ADR; this one only notes that the door is available.
- **The DNS pin for a client that does not use the proxy.** The gate covers what the proxy forwards.
  A command that ignores `HTTPS_PROXY` and dials a host directly is outside it, and outside the
  substitution too — there is no value in that request to protect.
- **Plain HTTP.** The proxy substitutes on it (a plain request is visible), but whether a workspace
  should be allowed to send a secret over `http://` at all is a policy question ADR 0021 never asked.
- **Response scrubbing, per-route rate limits, and an audit log.** All three exist in the prior art;
  none is needed for the value to stop leaking.
- **Rotation** in a running sandbox: today a change to the vault restarts the worker on an
  environment engine. With a proxy the grants live in the proxy, so a rotation is a grant swap and
  the next request sees it; that lands with the wiring.

## Slices

1. **Built.** `internal/secretsproxy`: the CA, the policy, the proxy, the token, and the tests below.
   With it, the environment: `--clearenv`, a three-variable sandbox process, and a command that
   inherits a shell's handful rather than the gateway's whole environment.
2. **Built.** Delivery: control starts one proxy per workspace before the sandbox, the policy
   carries its URL and its CA, the driver writes `-T <port>` into pasta's argv and binds a trust
   bundle over the image's roots, and bwrap reports `substitute` delivery. The worker sets
   `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` for every command.
3. **Built, differently from this ADR's first sketch.** The pin was written as a resolver the guest
   talks to (`-U 53:<port>`, `nameserver 127.0.0.1`). Building it showed the premise was the microVM's:
   a proxied client never resolves the host it asks for — it hands the name to the proxy — so the
   guest's lookups are not where a secret's address comes from. The pin lives in the proxy instead: a
   granted name is resolved once, cached for five minutes, refused if the answer is inside the
   machine, and dialled at the address that was decided on. `-U 53` stays unbuilt, and its reason is
   recorded: it would give the guest's own traffic a resolver we run, a change to every workspace's
   DNS, in exchange for a signal this design does not need.
4. **Built with slice 2**, and proved in the bwrap tier, because it was cheaper than a restart: a rotation is `SetGrants` under the
   running proxy, and bwrap's `SecretsChanged` answers "no restart". The inspector's wording is
   slice 3's.

Three things the build decided that this ADR did not:

- **The port is derived from the workspace**, not picked per start. pasta's forward is baked into
  the sandbox's argv, so a gateway that restarts has to bind the port the sandbox it adopts was
  booted with. A workspace whose derived port is taken has no proxy and says so, rather than a
  sandbox forwarding into nothing.
- **A sandbox that booted before its proxy is restarted, not merely re-configured.** Its argv has
  `-T none` and no trust bundle, so writing the next-start config leaves every command holding a
  proxy URL that nothing forwards — the measured symptom is `ECONNREFUSED` on the workspace's
  loopback. The same restart is owed when the first secret appears or the last one is removed. A
  value or host change keeps the listener and is the live grant swap; a name change does not,
  because the placeholders a command gets are part of the worker's arguments.
- **Only an engine that asks for it gets a proxy.** `Manager.SecretProxyInControl` is an optional
  capability on the driver: bwrap implements it, and a microVM engine — which substitutes on its own
  egress path — does not, so control does not open a second listener to hold a value twice.

## Tests

- `TestAPlaceholderBecomesTheValueForAnAllowedHost` — through a real MITM, the upstream sees the
  value and the workspace's proxy token is not forwarded.
- `TestASecretSentToAHostItDoesNotNameIsRefused`, `TestAPlaceholderInADisabledLocationIsRefused` —
  refusal for the wrong host, the wrong location, and the reason names the secret.
- `TestAPlaceholderOnAHostWithNoSecretTravelsAsText` — the honest limit of tunnelling, and the value
  still does not travel.
- `TestAHostWithNoGrantIsTunnelledNotIntercepted` — a client trusting only the origin's certificate
  gets through, which is what "not intercepted" means.
- `TestTheBodyIsRewrittenWithItsLength`, `TestTheQueryIsRewritten` — body and query surfaces.
- `TestTheProxyRefusesAClientWithoutItsToken` (no token, wrong token, wrong scheme, Bearer, Basic,
  on the wire), `TestAuthorisedAcceptsOnlyTheTwoFormsAClientCanSend` — the loopback boundary.
- `TestARefusalNamesTheSecretAndNeverTheValue` — the refusal and the log, both grepped for the value.
- `TestTheCAIsMadeOnceAndKept`, `TestTwoCallersStartingAtOnceGetOneCA`,
  `TestACAFileOtherUsersCanReadIsRefused`, `TestAnUnreadableCAIsRefusedRatherThanReplaced`,
  `TestACAFileTooLargeToBeOneIsRefused`, `TestACertificateThatMayNotSignIsRefused` — the trust anchor.
- `TestARequestThatIsNotAProxyRequestIsRefused`, `TestAnOversizedBodyIsRefusedForASecretHost`,
  `TestTheProxyReportsAFailureAfterItsListenerIsGone` — the edges a proxy meets.
- `TestASecretIsNotSentToAnAddressInsideTheMachine`, `TestTheConnectionGoesToTheAddressThatWasResolved`,
  `TestOneAnswerServesEveryRequestInsideTheWindow`, `TestWhatCountsAsInsideTheMachine` — the pin.
- `TestABwrapWorkspaceSubstitutesASecretAtItsProxy` — the bwrap tier: a real workspace prints the
  literal it holds and asks httpbin for the headers it received, which is the value. This is the
  test that found the gap the fast suite could not: the guest held nothing at all, because control
  had stopped putting values in the worker's environment and nothing put the placeholder in its
  place.
- `TestBwrapRestartsOnlyWhenTheProxyForwardChanges` — a sandbox booted without the forward, a
  rotation that keeps it, a moved port, and the last proxy removed.
- `TestProduceRestartsARunningSandboxWhoseBakedConfigChanged` — the lifecycle: stop and start, never
  recreate, when the running argv cannot absorb the refreshed config.
- `TestAFirstProxyAndANewNameNeedARestartButARotationDoesNot` — the first listener and a new
  placeholder name owe a restart; a value or host rotation stays live.

## Alternatives

**Fix the environment delivery instead.** Write the `--clearenv` ADR 0023 already promises and narrow
what a command inherits. Adopted, but as *half* the answer — it removes the ambient leak, and it
leaves the value readable by every command, which is the property the vault exists to remove.

**Port microsandbox's handler.** Rejected: it is a userspace netstack, and 7.3k lines of hand-written
HTTP framing that Go's `net/http` already is.

**Adopt nono as a sidecar.** The closest thing to a drop-in: a published crate, prebuilt Linux
binaries, `file://` credentials, and a rate limiter. Rejected for now, not forever: its primary mode
is a base URL the client talks to, so `curl -H "Authorization: Bearer $MSB_GITHUB"` stops working,
and it would be the second runtime in the gateway's trust boundary. If the proxy grows features that
nono already has, it is the thing to revisit.

**Fork zerobox's patched Codex proxy.** Rejected: a fork of a fork, in Rust, to add a trait and two
call sites we can have in Go for ~350 lines.

**mitmproxy or Envoy.** Rejected in the investigation: no Debian package for either here, a second
runtime, and Envoy's credential injector injects a header from SDS rather than substituting a
placeholder.

**No proxy: keep `environment` and document it.** Rejected because the doc would say "every command
can read every secret", which is the failure the vault was built to end.

## Consequences

- **The gateway has its first third-party Go dependency.** `go.mod` had none; this adds
  `github.com/elazarl/goproxy` v1.9.2, with `golang.org/x/net` and `golang.org/x/text` behind it.
  The library's defaults were checked and overridden: its transport skips TLS verification and reads
  the environment's proxy settings, and both are wrong for a secret's destination.
- **A trust anchor exists on the machine.** `<home>/proxy/ca-v2.pem` signs certificates for every
  workspace; anyone who can read it can impersonate any host to every sandbox. `0600` and a refusal
  on a wider mode are the guard.
- **One listener per workspace**, and therefore one port per workspace in pasta's argv. A workspace
  that is running with a network off has neither.
- **A pinned client is excluded from a secret's host**, by design, and gets a handshake failure there
  rather than a substitution. That is the same trade the microVM engine made.

## Amendment — 2026-11-10: youki uses the same proxy

The engine was built after the ADR, and it does not need a second one. `Youki.SecretDelivery` is
`substitute`, `SecretEnvInWorker` is false, and `SecretProxyInControl` is true, so control starts
the same workspace proxy and hands the driver its URL and CA. The record carries them in the same
keys a bwrap sandbox uses; pasta's `-T <port>` forwards the sandbox's loopback to the host
listener, and the OCI configuration binds the trust bundle over the image's roots. `SecretsChanged`
answers no restart: a value or host rotation is a grant swap under the running proxy. Adding the
first proxy, removing the last one, or moving the port does restart, because the forward is part
of the container's boot; `Youki.RestartRequired` is the check that decides it.

`TestAYoukiWorkspaceSubstitutesASecretAtItsProxy` is the live proof — a real youki workspace
holds the placeholder, the upstream sees the value, and the guest never does.

## Amendment — 2026-12-30: whole-token placeholders

Placeholders now match as whole tokens in the proxy: the byte before and after a placeholder
must be absent or outside `A-Z a-z 0-9 _`, in header values, raw query and body alike. A numeric
form placeholder such as `123456789` therefore does not match inside a longer number or
identifier. Vault validation forbids duplicate or containing placeholders, rewrite replaces all
occurrences in one pass with the longest placeholder first as a safety belt, and
`Proxy-Authorization` stays skipped. Gate 4 (a placeholder in a disabled location is refused)
and the plain HTTP policy are unchanged; the open question above still stands.

## Amendment — 2026-12-31: the default literal follows ADR 0021

The placeholder default for the proxy is `$ACORND_<NAME>`, not `$MSB_<NAME>`, so bwrap, youki and
microsandbox tell the agent the same story. Existing placeholders migrate once at gateway start
as ADR 0021's amendment describes; custom literals and the whole-token matching rule are
unchanged.

## Amendment — 2027-01-01: single-use grants

A one-time value (ADR 0021) is a grant the proxy spends once. The claim happens under the proxy's
lock, before the request is forwarded, so of two requests carrying one placeholder only one gets
the value, and an upstream that fails has still spent it. A spent or revoked grant keeps its
placeholder and hosts, without the value, so a later use is refused rather than forwarded. A
one-time value never starts a listener, but a live one keeps the listener up.

## Amendment — 2027-01-01: a listener change is reported as `worker-sandbox`

Starting the first listener or stopping the last one changes the sandbox's arguments, so the
restart owed is reported as `worker-sandbox` (ADR 0021), not `worker`. It stays so while it is
owed, even if a later change needs less.

## Amendment — 2027-01-01: every workspace with network access has the proxy (issue #211)

A one-time value needs a proxy that is already running, so a workspace with no stored secret
could not take one. The proxy now runs for every bwrap and youki workspace with its network on,
with or without secrets. This replaces "a one-time value never starts a listener" above, and the
restart owed when the first secret appears or the last one is removed: the listener stays, and
only the worker restarts for the changed names. A workspace with its network off, and the
microsandbox and environment engines, are unchanged. A sandbox booted before this is restarted
once; its disk is kept.

Running it everywhere changes what the proxy must not break:

- **Private networks.** The proxy dials from the machine, outside the sandbox's routes. It
  refuses the machine's loopback always, and the ranges ADR 0025 refuses unless the workspace
  was granted private networks. The check is on the address being connected to, and on the IPv4
  address a `64:ff9b::/96` or `2002::/16` one carries. Without the grant it also refuses the
  machine's own public IPv6 networks, as they are when the proxy starts. The proxy also
  no longer tunnels through the gateway's own `HTTPS_PROXY`.
- **The token.** It is asked for only where a secret's host is reached. A request to any other
  host is forwarded without it, because Chromium reads `HTTPS_PROXY` and drops its password.
  Anything on the machine that can reach the port can use it as a forwarder to such hosts, within
  the rules above; no value is behind that.
- **The trust bundle.** It is no longer bound over `/etc/ssl/certs/ca-certificates.crt`: that
  made `update-ca-certificates`, and so installing `ca-certificates`, fail. The certificate and a
  starting bundle are bound beside it, and the supervisor writes the system bundle as a real
  file, keeping the roots the sandbox already has. A sandbox on the machine's read-only root
  keeps the bind.
- **The CA's key.** The bundle was built from the whole of `ca.pem`, which put the private key
  inside every sandbox with a secret. Only the certificate goes in now, and the exposed CA is
  replaced without anyone asking: the CA is `ca-v2.pem`, and `ca.pem` is deleted when a proxy
  next starts. A sandbox records which certificate it booted with and is restarted for another
  one, and the supervisor removes every other `Acornd Workspace Proxy CA` from the system bundle.
  A copy the sandbox made elsewhere, such as a Java keystore, is not touched.
- **https without CONNECT.** An `https://` URL in an ordinary request was opened by the proxy and
  filled in with no token asked. It is refused: https arrives as CONNECT.
- **One list per request.** The token check and the substitution read the same grants, so a
  secret added while a request is arriving is not filled into it.
- **Plain HTTP** is forwarded with the client's own `Accept-Encoding`, and with no secrets the
  body is streamed rather than held.

A command's `NO_PROXY` covers loopback, `0.0.0.0` and the sandbox's own address. A name that only
the machine's or the sandbox's `/etc/hosts` knows can resolve differently through the proxy.
