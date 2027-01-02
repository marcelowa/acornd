# ADR 0021 — A vault for tool secrets, global and per workspace

Status: accepted, built — microsandbox substitution, host environment delivery, and the conversation
card; the real container driver is its own ticket. Amended 2026-12-30: substitution locations,
form placeholders and formats; 2026-12-31: a remove and one-time wire shape, with expiry and task
scope staying out (issue #155); 2026-12-31: default placeholder `$ACORND_<NAME>` and one-time
migration (issue #198); 2027-01-02: secrets need a real sandbox, and environment delivery is gone.
Date: 2026-10-25

## Context

Issue #95 is the brief, including its open questions: scope, carriers, what the agent is
told, at rest, and rotation. This ADR answers them. A password or token a command needs has
nowhere to live: a message puts it in the transcript, the model's context, and every fork; a
file in the workspace puts it where the agent and the tools can read it. Provider
credentials have a home (ADR 0003) and stay separate: they bind a model, not a command.

Two things changed the shape of the answer. The console now listens on every interface
without a token by default (ADR 0020), so the vault is reachable by whoever can reach the
console. And microsandbox will not be the only engine: the direction includes containers,
where the host-side substitution microsandbox offers does not exist. The vault must not be
built on one engine's secret surface.

## Measured: what the pinned engine gives (microsandbox 0.7.6)

The engine can keep a value on the host and put only a placeholder in the guest. Measured
on 2026-10-25:

- `msb create --secret ENV[:no-headers,query,body,passthrough=HOST]@HOST[,HOST...]` reads
  the value from the host environment at start and stores only a source reference. The
  inline `ENV=VALUE@HOST` form is refused: the value would be in the config at rest.
- The same entry in `sandbox.yaml`:

  ```yaml
  secrets:
    SPIKE_TOKEN:
      value: { $msb_env: SPIKE_TOKEN }
      allow: [api.example.com, "*.example.org"]
      substitution: { headers: true, query: false, body: false }
      require_tls_identity: true
  ```

- The guest sees `SPIKE_TOKEN=$MSB_SPIKE_TOKEN`, the default placeholder. Headers are
  substituted by default; query and body are opt-in. TLS identity is required and TLS
  interception is enabled automatically for a non-empty secret set. The default violation
  action is `block-and-log`, configurable to `block` or `block-and-terminate`.
- `msb inspect --format json` shows
  `source: {kind: env, var: SPIKE_TOKEN}`, `value: ""`, the placeholder, and the allowed
  hosts. The value is nowhere in the engine's store on disk.
- `msb modify --secret NAME@HOST` rotates live (the plan says `live`), with the value in
  the modify process's environment.
- Built and measured end to end: a live workspace sends the placeholder in an
  `Authorization` header to `httpbin.org` and receives the real value; the guest never held
  it. The test is `TestSecretsReachTheSandboxWithoutTheirValues`.

The limit is as important as the capability: this engine substitutes only into HTTPS
requests, because it intercepts TLS on port 443. A plain HTTP request is not seen at all,
and a client the proxy cannot see — `psql`, `git` over SSH, a tool that insists on reading a
file — cannot use a secret here. There is no raw-env mode to fall back to.

## Decision

**One vault, two scopes, workspace wins.** A secret is `global` (available to every
workspace) or belongs to one workspace. A workspace's effective set is every global secret
plus its own, and when both define a name the workspace's entry is the one delivered. Names
are unique within a scope, not across scopes: two workspaces may both define `DB_PASSWORD`
with different values, and a workspace `GITHUB_TOKEN` replaces the global one for that
workspace. The name is the environment variable the guest sees, so it is
`[A-Z][A-Z0-9_]*` and a small reserved list (`PATH`, `HOME`, `SHELL`, `TERM`, `USER`,
`HOSTNAME`, `PWD`, `MSB_*`, `ACORND_*`) is refused.

**Stored beside the provider credentials.** `<home>/secrets.json`, mode 0600, a JSON
object with a version and an array of entries: name, description, scope, workspace path for
a workspace secret, value, hosts, substitution locations, optional placeholder and format
hint, `allowEnv`, `rotatedAt`. The format stays version 1; old files load with the default
placeholder and no format. Atomic write; a lock file serializes read-modify-write. The file is
never mounted into a sandbox (`<home>` already is not), and self-update backups drop it the way
they drop `credentials.json`, including from old backups. Encryption at rest is a follow-up, not a
rejection: the version lets a key source wrap the values later without changing the API or
the interface. Until then, 0600 is the bar credentials already meet.

**The value is write-only.** No API response, log line, error, state file, or transcript
contains it. The interface shows the name, description, scope, hosts, substitution,
effective placeholder, format hint, `allowEnv`, and when it was rotated. The value is
entered once and never returned.

**The guest holds a placeholder, and the prompt says how to send it.** On a substitute engine
the environment variable `<NAME>` holds the secret's effective placeholder: `$MSB_<NAME>` by
default, or a literal chosen for a form. A command sends that value, for example in an
`Authorization` header. `${NAME}` and `{{NAME}}` are not placeholders and pass through
unchanged, and substitution is HTTPS only: the engine intercepts TLS on 443, so a plain HTTP
request is never substituted. A secret may also store a free-form `format` hint as a
suggestion only; it is never parsed, enforced or used to validate a value. The prompt and
the list tool name the placeholder, its locations, the format hint when present, and the
HTTPS limit, because a success that never reaches a command is the worst failure mode this
feature has.

**A no-host substitute secret is refused at the card.** On microsandbox a secret with no
allowed host has nowhere to be substituted, so the card will not store one and the settings
page marks it required. The store itself stays engine-neutral: an environment engine does not
need a host, so the vault can still hold an entry for one.

**Delivery is an engine capability, not a vault property.** The driver reports one of:

| Delivery | Engine | Guest gets | Value reaches the guest |
|---|---|---|---|
| `substitute` | microsandbox 0.7.6, bwrap, youki | effective placeholder (`$MSB_<NAME>` by default) | no; substituted for allowed hosts over HTTPS |
| `environment` | containers (future) | the real value in the environment | yes, by default; `allowEnv: false` keeps it out |

`allowEnv` defaults true: a container engine supports secrets without asking. On a
`substitute` engine it is irrelevant; on an `environment` engine, false keeps the value out
of the sandbox and the secret is simply absent there, which the state and the inspector say.
`hosts` are required for a `substitute` engine and ignored by an `environment` engine. The
wildcard form is a leading `*.`; `*` alone is refused.

On an `environment` engine the agent can read and print the value; the default accepts
that. The interface warns when a global secret will be readable in every container
workspace, and `allowEnv: false` is the opt-out. On a `substitute` engine a printed variable
is the placeholder.

**The vault is engine-neutral; only the driver knows the engine.** Control builds the
effective set and passes named grants to the sandbox policy. The microsandbox driver
renders `value: { $msb_env: ACORND_SECRET_<n> }` in `sandbox.yaml` and sets those
variables only in the `msb create` process environment. The worker never sees a value: it
attaches to the guest, where the env var holds the placeholder. A container driver will
set the variables in `docker run`/`podman run` and say `environment`; the vault, policy,
API, and interface do not change.

**Rotation is live where the engine can do it.** Updating the value with the same placeholder
is live: microsandbox `msb modify --secret NAME@HOST` (or `--secret-rm`) with the value in the
modify process environment; a proxy-backed substitute workspace swaps grants under the
running proxy. On a container environment engine it restarts the worker, which the interface
states. A rotated value never touches a sandbox's files or its transcript. Placeholder
changes follow the amendment below.

**A change that needs a start is applied after the run, and the control starts the next
turn itself.** Adding a name or changing a host stores the next-start config; the card tool
tells the agent to stop, and when the run that asked settles the control restarts the sandbox
(substitute) or the worker (environment). Once no run is active, it starts a new turn with an
automatic continuation message naming the secret. The user does not resume. This is the
missing trigger the first beta exposed: "next start" with no way to ask for one left the
secret stored but never delivered.

The restart waits for every conversation in the workspace to be idle, and a prompt admitted
while it runs waits on the same lifecycle lock. The pinned engine has no atomic quiesce, so a
run started by a delegated agent inside the check window is a small residual race; the
workspace's own turns and tools are not interrupted. Background processes the agent left
running in the sandbox end at the restart; the files and installed packages persist. A
container driver has the same trade-off, which is why this is the default rather than a
mid-turn VM restart.

Per-use audit is not in v1. The vault records when a value was rotated, and the sandbox
state lists the names it holds. Which secret a request used is only visible where the
substitution happens, and that layer is the engine's, not a portable one.

**The prompt carries names, not values.** The workspace's system prompt lists `NAME`, its
description, and its allowed hosts (or "value in the sandbox" for an environment engine),
and on a substitute engine its substitution locations, effective placeholder and format
hint. It says a placeholder is not the secret and that the placeholder is a suggestion that
can be changed through a request. An environment engine does not claim substitution or a
placeholder. On a substitute engine that is all the agent ever has; on an environment
engine the value is in the guest and the agent can read it, which `allowEnv` accepted. The
inspector has a Secrets card with the same list. The worker protocol gains one optional
`secrets` field; it carries metadata only: names, descriptions, hosts, delivery, and for a
substitute engine locations, placeholder and format. The prompt is the starting snapshot;
the `list` tool asks control for the current set, so a secret added mid-conversation shows
up without a restart.

**Management is part of the console.** Settings > Secrets manages global entries; a
workspace's settings manages its own and shows the global ones it inherits, marking the
ones its own value overrides. Add, rotate, delete, and a CLI (`acornd secret
add|show|list|rotate|remove`, value from stdin, never argv, with `--placeholder` and
`--format` on add, a compact locations column on list, and placeholder/format on show) for a
headless install. The console is open by default (ADR 0020): anyone who can reach it can add a
secret or ask the agent to use a granted one. They cannot read a value. On a container engine a global secret is readable
inside every workspace; the interface warns about that, and `allowEnv: false` opts out. The
value crosses the network when it is saved: WireGuard covers the tailnet, and an untrusted
LAN needs an SSH tunnel or an HTTPS proxy in front. A token authenticates the console; it
does not encrypt the value.

## In the conversation

Two surfaces, one rule: the value never enters a message, the composer, the model, or the
transcript.

- **Show what is available when asked.** A `secret` tool with `list` and `request`. `list`
  answers names, descriptions, scope, hosts, and how each reaches the sandbox. It never
  answers a value. The model calls it when the user asks what secrets exist; the preamble
  says the tool exists and what it does.
- **Ask the user to set one.** `request(name, description, hosts?)` holds the tool call
  while the conversation shows a secret card: the name, the description, a password field,
  and a scope choice — this workspace by default, global if the user wants it everywhere,
  with the warning that global reaches every workspace. The card posts straight to the
  gateway; control writes the vault and resolves the call with `set` or `cancelled`. An
  existing name offers to replace the value, which is a rotation. The transcript keeps the
  request and the outcome, never the value. The card says whether the running sandbox
  picked the secret up or needs a restart.
- **Set one without the agent.** The conversation menu has a Secrets entry with the same
  list and add/rotate through the same card.
- **A workspace value beats a global one.** The list and the card say when this workspace
  will use its own value instead of the global one with the same name.
- **Prompt the user, never the chat.** The preamble says: never ask for a secret as text;
  use the request tool. A value typed into the composer is a value in the transcript, and
  nothing can take it back.

The request is a gateway-owned pending call: the worker's tool blocks on it, the client
shows the card, and the gateway is the only process that writes the value. The worker never
receives it. The card posts to the same origin, and the value is not kept in the client
after the answer.

## Slices

1. Store, API, CLI, and scope resolution (global + workspace override), with descriptions,
   values write-only, and the file excluded from backups. No sandbox delivery yet, so
   nothing can use it.
2. Microsandbox delivery: policy rendering with source references, create/modify process
   environments, the settings list/add/rotate, and the preamble and inspector names. This
   is the first slice that works end to end.
3. The conversation: the `secret` tool (`list`, `request`), the card, the pending call, and
   live add/rotation. This is where the user's ask lands: ask, set, and list without a
   value ever entering the transcript.
4. The `environment` delivery contract (`allowEnv` default true) with a fake driver and the
   refusal path. The real container driver is its own ticket.
5. Substitution locations and form placeholders (issue #154): the tool request, card,
   wire types, state, CLI and Settings carry locations and optional placeholder/format;
   the proxy matches whole tokens; active placeholders survive deferred restarts; an
   unsupported microsandbox placeholder change is refused without recreating the sandbox.

## Tests

- Store: 0600, atomic rewrite, name validation, a workspace value overrides a global one,
  names may repeat across scopes but not within one, missing descriptions refused, no
  response carries a value.
- Policy: `sandbox.yaml` contains the source reference and no value; the create process
  environment carries it; the fake driver sees `substitute` or `environment`.
- Conversation: `list` answers names and descriptions and no value; `request` writes the
  chosen scope and resolves with `set`; cancel leaves the vault untouched; the transcript
  and every SSE frame contain no value; a workspace override is the delivered value.
- End to end: `bash` prints `$NAME` and the transcript holds `$MSB_NAME`, not the value;
  the API's secrets response has no value; the system prompt lists the name and placeholder.
- The card path: a request answered during a run stores the value, the tool tells the agent
  to stop, the control restarts the sandbox after the turn settles, starts the continuation
  itself, and the next command sees the placeholder. An HTTPS request to an allowed host
  carries the real value; plain HTTP does not substitute. A substitute secret with no
  allowed host is refused at the card.
- Live sandbox tier: a request with the placeholder in an allowed host's header reaches
  the host with the real value; the same placeholder to a disallowed host is blocked.
- Rotation: a live microsandbox sees the new value without a recreate; a stopped one gets
  it at the next start; the old value is absent everywhere after.
- Container fake: the default delivers the value as an environment variable; `allowEnv:
  false` leaves it absent and says so.

## Alternatives

**A workspace `.env` file.** Rejected: it is in the transcript and the model's context the
first time the agent reads it, it is copied into every fork, and every tool can read it.

**Provider credentials as the vault.** Rejected: a provider credential binds a model and
has an OAuth/refresh lifecycle; a tool secret is named by a command and has allowed hosts.
ADR 0003's store stays where it is.

**Microsandbox's secret surface only.** Rejected by the container direction: the vault
would become an engine feature and have to be rebuilt when the engine changes.

**Global secrets opt-in per workspace.** Rejected: global means every workspace. A
workspace that needs a different value overrides it with a workspace secret; a per-workspace
refusal list can be added later without changing the store.

**Encryption at rest now.** Deferred, not rejected: no key source exists yet. The versioned
file and a 0600 default let a key source wrap the values later without a schema break.

## Follow-ups

- Encryption at rest: choose the key source (OS keyring, passphrase, or a file the owner
  supplies) and wrap the `value` fields. The API and interface do not change.
- The real container driver: its own ticket. This ADR fixes only its delivery contract
  (`environment`, `allowEnv` default true); the host engine already exercises that contract
  in `TestHostEngineDeliversSecretsIntoTheWorkerEnvironment`, including the
  card-without-a-restart path.

## Amendment — 2026-12-30: locations, placeholders and formats

Issue #154 widened the secret contract. The rest of this ADR still holds; these rules replace
the fixed placeholder and the bare request shape above.

**Locations are part of the request and the secret.** Substitution is one object:
`{"headers": true, "query": false, "body": false}`. Headers are on by default. Every layer
refuses all three off: the worker tool before a card opens, the control request handler, the
HTTP API and the vault. The vault stores the locations; `SandboxSecret`, `secret_request`,
`secret_list_answer`, `secret_answer`, the worker prompt, the CLI and Settings carry them.
A query or body location shows a short warning on the card and in Settings: query and body
values can appear in upstream logs, browser history or caches. Plain HTTP substitution policy
is unchanged; ADR 0031's open question still stands.

**Placeholder and format.** A secret stores an optional literal `placeholder` and a free-form
`format` hint. An empty stored placeholder means the default `$MSB_<NAME>`, which every
metadata reader reports as the effective literal. The format hint is a suggestion only:
trimmed on save, at most 120 bytes, no NUL/CR/LF, never parsed or enforced, and never used to
validate a value or placeholder. The vault stays version 1; old files load with the default
placeholder and no hint.

The server checks placeholders on every save, rotation and resolve without printing a secret
value: 1–256 bytes of printable ASCII from the safe set `A-Z a-z 0-9 _ $ . - + @ : / =`, at
least one letter or digit, no spaces. In each affected effective secret set no two
placeholders may be equal or contain each other, and no placeholder may appear in any
effective value (its own included). A legacy file that already has a conflict, for example
`TOKEN` and `TOKEN_X` with default placeholders, resolves to `SecretsProblem` naming the
conflicting secrets and delivers nothing until the user sets a distinct placeholder. It does
not silently drop or rewrite a secret.

**Request, card and override.** The tool gains optional `substitution`, `placeholder` and
`format`. An omitted field keeps the stored value for an existing secret; a new secret
defaults to headers-only substitution, `$MSB_<NAME>` and no format hint. The request event and
prompt carry the resolved fields plus `existing`, so the card shows the editable `substitute
in` checkboxes, requires at least one, shows the destination summary, and on a substitute
engine shows the placeholder literal and format hint. The card keeps the location checkboxes on
an environment engine because the vault requires one, but hides placeholder and format and
says the value enters the sandbox environment. An existing secret allows a blank value, which
keeps the stored value. The card answer sends the final locations and pointers for
placeholder and format: omitted keeps the prompt value, empty clears to the default or no
hint. The tool result and list answer report the saved fields and the restart kind. A refused
save shows the server's sentence on the card and keeps the entered fields.

Reusing `secret request` on an existing name is the runtime override path: the agent may
propose a different literal, the card shows it for approval, and the user can edit it. No
format label is enforced, so an agent can answer a form refusal with a new literal through
the same flow. The wire keeps one shape in Go, worker and frontend, with fixtures pinning it.

**Active placeholders and restarts.** Control keeps the active placeholder per workspace
separate from the desired vault value, recorded only when a worker or sandbox actually starts.
A placeholder change on a proxy-backed substitute workspace owes a `worker` restart; the proxy
keeps serving the old active placeholder until that restart. A rotation, host change or
location change with the same placeholder is a live grant swap. A format-only change needs no
restart. A global change is applied to each workspace separately, so a running workspace keeps
its old placeholder until its own restart. `secret_answer`, the resolved event and the HTTP
answer carry `restartKind` as `worker` or `sandbox` only.

**Microsandbox placeholder changes.** New sandboxes render a custom placeholder force-quoted
in `sandbox.yaml` at create time. `msb inspect --format json` reports the placeholder, and
comparison includes it. The pinned CLI `msb modify --secret` has no placeholder option. A
placeholder change or a new custom placeholder on an existing sandbox uses a supported
engine/SDK modify path when one is available. Until one is verified, the save is refused
before anything changes with HTTP 400 and the sentence `This sandbox cannot apply the
placeholder change. Nothing was saved; the existing placeholder is unchanged.` The vault,
sandbox config, active placeholder and grants stay unchanged; `msb modify` is not called, the
default placeholder is never substituted silently, and the sandbox is never recreated or
removed for a placeholder change. A rotation that keeps a custom placeholder stays live.

## Amendment — 2026-12-31: the wire grows a remove and a one-time shape; expiry and task scope stay out

Issue #155 closes three gaps this ADR's first four slices left open: nothing could ask to take a
secret back, a request the user had not yet answered when the tool call that made it died was
simply lost, and a value an agent needed once had to be stored like any other or not asked for at
all. None of the three adds a fourth field to the stored entry. The vault stays version 1: no
`expiresAt`, no `ttl`, no sweep that removes an entry on its own, and no third scope naming a
task or a conversation — a secret is still only `global` or one workspace's, and an expiring or
task-owned secret is a later decision, not this one.

A one-time value never becomes an entry here. It is requested like any other ask, held after it
is granted only in the memory of whichever layer answers it, used at most once, and gone the
moment it is consumed, the run that asked for it ends, or the gateway restarts — never written to
`secrets.json`, never returned by `secret list` or any API response, and never counted among a
workspace's stored secrets. Its value-handling follows the same write-only rule this ADR already
states for a stored one. The card for it and the engine capability that can deliver it are the
issue's own plan, not this amendment.

**Built:** the worker protocol, control's events to the interface, and the frontend's mirror of
both (`gateway/internal/protocol/protocol.go`, `worker/src/protocol.ts`, `frontend/src/wire.ts`)
carry new optional fields for a remove action, a one-time flag, a queued flag, and the answer's
richer shape — all additive, so a message with none of them set still means exactly what it meant
before. A new control test, `TestWireFixturesNeverCarryDeferredSecretFields`, greps every wire
fixture for `expiresAt`, `ttl` and a task field, so a later change cannot reintroduce one without a
test noticing (`feat: add the secret-lifecycle wire fields for issue #155`).

A conversation that asks again for a name it
is already waiting on keeps one card.

**Built since:** the durable queue that persists a request before the tool is told to stop, and the
card's queued state. A stored-secret request now waits for a person and starts a new turn when it
is answered.

**Built after that:** the card moved from a dialog into the transcript, where the agent asked. The
worker sends the tool call's id with the request; control stores it with the pending record and,
once answered or cancelled, keeps the id, name and outcome (never the value) in the same file, the
newest 200, so the card stays one line. A dialog was the alternative: it covered the conversation
the person needed to read and blocked the message box.

**Built after that:** one-time delivery. The answer adds a single-use grant to the running proxy,
in memory only. It is tied to the run that receives the continuation and dropped unused when that
run ends, so an unused value does not stay usable by later commands. The card's record moves from
`active` to `used` or `unused`. Since 2027-01-01 the proxy runs with or without stored secrets
(ADR 0031), so a one-time value needs only a bwrap or youki workspace with its network on.

## Amendment — 2027-01-01: removal needs a person, and cleanup

**Removal.** The `secret` tool's `remove` action only queues a request. Nothing is deleted until
a person presses `Remove` on the card; `Keep`, Stop, hide, a restart or an unanswered card delete
nothing, and nothing removes a secret on its own. The request records the entry it names: the
workspace's own value, or else the global one. The answer deletes exactly that entry; if it is
already gone, nothing else is touched and the request closes as removed, so a card cannot be left
with only `Keep` to press. A global entry is the admin's to remove. The
continuation says the secret was removed, or that the global value now applies.

**Restart reporting.** `restartKind` is `worker`, `sandbox` or `worker-sandbox`, replacing the
two-value rule above. `worker-sandbox` is a proxy engine starting or stopping its listener, which
changes the sandbox's arguments; a changed name or placeholder under a running listener is
`worker`; a microsandbox name change is `sandbox`; an environment engine is `worker`. The removal
card and the workspace's secrets list say this before the delete, from a projection that changes
nothing.

**Cleanup.** Forgetting or purging a workspace deletes its own vault entries, unless another
workspace uses the same folder. Global entries stay. A running gateway compares each running
workspace's effective entries every 5 seconds and applies an edit it did not make, such as one
from `acornd secrets`.

**Without a secrets proxy** the card shows no substitution locations, so it saves `headers` only,
whatever the agent suggested.

## Amendment — 2026-12-31: the default placeholder is `$ACORND_<NAME>`

Issue #198 removes microsandbox's name from the default literal. A secret with no chosen
placeholder now shows `$ACORND_<NAME>` in the guest and in every metadata reader, on every
substitute engine. The engine's own `$MSB_` default stays only as the value microsandbox's CLI
uses internally, and is recognised when reading an old sandbox config. Custom placeholders are
unchanged. Scripts or files that contain the literal text `$MSB_<NAME>` stop being substituted:
use `$ACORND_<NAME>`, or set that secret's placeholder to the old literal.

**One-time vault migration at gateway start.** The vault stays version 1 and gains an optional
`placeholderPrefix: "ACORND"` field. On start, when the file exists without that field, every
entry with no stored placeholder is written as its explicit `$ACORND_<NAME>`; custom literals are
left alone. When the new default would make a valid set of secrets invalid (a custom literal or a
value already contains it), that secret is pinned to `$MSB_<NAME>`, the literal it had, and the
log names it. The whole file is replaced atomically under the vault lock, so a crash leaves the old
file or the new one, a second run changes nothing, and no value is logged or returned. A fresh
install has no file and writes nothing. New secrets, and cleared placeholders, store their default
explicitly too.

**Existing microsandbox sandboxes move with it.** Before the vault records the migration, each
registry workspace using microsandbox has the placeholders of the secrets its sandbox already
holds set through a small bun script (`worker/src/secret-placeholders.ts`) using the pinned Node
SDK. Because that SDK needs cgo, the gateway does not link it. The script comes from the managed
worker folder, the one `ACORND_WORKER` names, or the one under the install folder, never from the
current directory; a gateway started with `--worker` and no folder under the install needs
`ACORND_WORKER`. It receives only names and placeholder literals on stdin, never values, and
calls `modify` with `policy: "next_start"`. A running sandbox is stopped while its live config
still holds an old literal. A sandbox that fails is logged and does not stop the gateway or the
vault write: opening its workspace reconciles it with the vault again, and reports the problem
there if that fails too.

**Rollback.** No version bump is needed: an older gateway reads version 1 with the explicit
placeholders and ignores the unknown marker field. It works with sandboxes that already hold the
literals the vault names. It is not clean for a sandbox that does not: one whose update failed, or
one that has not yet received a secret added after the upgrade. The older gateway cannot change a
placeholder, so it refuses there until that sandbox is removed and created again. If an older
gateway writes the vault later it drops the marker; a later upgrade runs the idempotent migration
again. The script bridge also closes the gap where `msb modify --secret` always creates
`$MSB_<NAME>`: after the CLI adds a new secret to an existing sandbox, the bridge sets its desired
placeholder; adding or changing a placeholder without that path is still refused.

**One-time values, after review.** A grant is checked and installed in one step, so two answers
cannot take one name or placeholder. It is refused while the sandbox still owes the restart that
would let it reach the proxy. A stored secret that takes a live value's name or placeholder ends
it unused. Spent and dropped values stay in memory, only so a support bundle can redact them.

## Amendment — 2027-01-02: secrets need a real sandbox

Environment delivery is removed. This replaces every rule above about an `environment` engine,
`allowEnv`, a future container driver that puts values in the guest, and the host engine as the
test of that contract.

**Why.** The only engine that used it was `host` (ADR 0015), a test engine that isolates nothing.
There a value in the environment is a value the agent can print, and the interface had to carry a
warning, an opt-out and a second set of rules to say so. A secret that the sandbox can read is not
what this vault is for.

**Now.** An engine either substitutes (`bwrap`, `youki`, `microsandbox`) or has no secrets
(`host`). On an engine with none:

- nothing is resolved from the vault: no value, name or prompt section reaches the worker, and a
  vault edit restarts nothing;
- the agent's `secret request` (stored, one-time or removal) is refused with `secrets need a
  sandbox`, and a card left over from before can only be cancelled;
- the API refuses to store or rotate that workspace's secrets, and its secrets answer carries
  `noSecrets: true`. The field is sent only when the gateway knows the engine, so a failed lookup
  never reads as "no secrets".

**Removed.** `allowEnv` in the vault, the API and the CLI (`--no-env`, the `container env` line and
the `ENV` column); the `delivery` field in state and in the worker protocol. Stored secrets are not
deleted: an old `allowEnv` in `secrets.json` is ignored and dropped at the next write, and global
entries keep working in every sandbox workspace. A future engine that cannot substitute has no
secrets; giving it a second delivery would need a new decision.
