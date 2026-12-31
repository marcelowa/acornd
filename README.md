# Acornd

Acornd is a personal assistant that runs on your own machine. You talk to a model in a web
console. The model can run commands, read and write files, and use skills. It does that inside a
sandbox, not directly on your machine.

One Go binary serves the console, starts a worker for each workspace, and keeps the workers running.
The worker is a small TypeScript process, run by bun. Each workspace has its own worker, its own
storage, and its own sandbox.

- **Local.** Keys, history, and settings stay in `~/.acornd`; accounts live in the install, and no
  cloud service is required.
- **Sandboxed.** Commands and file access run in a small virtual machine or a bubblewrap sandbox.
- **Many workspaces.** A workspace is a folder with its own agents, skills, commands, rules, and
  history.
- **People and rooms.** Invite people with one-time links, give each a personal workspace, and
  share rooms with guests.
- **Remote access.** An optional Cloudflare Tunnel carries a browser to the console; acornd is the only login.
- **Linux and macOS**, on amd64 and arm64.

## Install from a release

Releases are one binary per platform, at
[github.com/marcelowa/acornd/releases](https://github.com/marcelowa/acornd/releases). You do not
need Go, bun, or build tools.

### One line

```bash
curl -fsSL https://raw.githubusercontent.com/marcelowa/acornd/main/scripts/install.sh | sh
```

The script:

- picks the binary for this machine: linux or darwin, amd64 or arm64
- checks its checksum
- puts it in `~/.acornd/bin` and on `PATH`
- runs `acornd setup --yes`, which does the steps this machine allows without a password
- starts the console in the background and prints the claim link and grouped setup code

The printed link looks like `http://<host>:7777/setup#<code>` and the same token is printed in four
groups of four (`ABCD-EFGH-JKMN-PQRS`). Open the link, or type the code, and enter your name, email
and a password (12 to 256 characters; optionally add a passkey on HTTPS or `localhost`). The code
proves you started the machine. From then on the install is yours. Until somebody claims it, the
console refuses everything except the claim and sign-in pages. `acornd setup-code` prints the link
and code again until the install is claimed; `--rotate` replaces the code and `--disable` removes
it. Old eight-character setup codes and old `/setup?code=…` links still work.

Flags: `--dir DIR`, `--version TAG`, `--no-start`, `--no-setup`.

The script adds a link in `/usr/local/bin` or `~/.local/bin` when one is writable, and writes a
marked block in your shell's rc file either way. A shell that was already open keeps its old
`PATH`, so open a new terminal.

### If the machine is remote

If the printed address does not open from your machine, forward the port over SSH and use the
local address:

```bash
ssh -L 7777:127.0.0.1:7777 user@machine
# then open http://localhost:7777/setup#…
```

The same tunnel is the way in when the console was started with `acornd start --host 127.0.0.1`.
Use it for the first claim. After that, **Settings > Remote** carries the console through a Cloudflare
Tunnel; sign-in is always acornd's own, and without a tunnel the console listens on every interface as
before with the same login protecting it.

### By hand

```bash
mkdir -p ~/.acornd/bin && cd ~/.acornd/bin
VERSION=$(curl -fsSLI -o /dev/null -w '%{url_effective}' \
  https://github.com/marcelowa/acornd/releases/latest | sed 's#.*/tag/##')
curl -LO https://github.com/marcelowa/acornd/releases/download/$VERSION/acornd-linux-amd64
curl -LO https://github.com/marcelowa/acornd/releases/download/$VERSION/sha256sums.txt
sha256sum -c sha256sums.txt --ignore-missing   # must say OK
mv acornd-linux-amd64 acornd && chmod +x acornd
./acornd setup
./acornd start
```

Swap `linux-amd64` for `linux-arm64`, `darwin-amd64`, or `darwin-arm64`.

The release also carries `worker.tar.gz`. You do not need it by hand: the gateway downloads it on
first start.

### What the machine needs

- Linux or macOS, on amd64 or arm64.
- A provider key, or the dev provider from a source tree.

`acornd setup` prepares the sandbox engine. On Linux it installs bubblewrap and pasta when they
are missing. It requires bubblewrap 0.12.0 or newer; an older or unreadable installed version is
reported as refused with upgrade guidance, not reinstalled from the same package. On a fresh
Ubuntu 26.04 install this means setup installs the package's 0.11.1 first and then reports it
refused (see below). On macOS it checks the system hypervisor. It asks for your password only for
the steps that need root. The install script runs it for you.

`acornd doctor` reports what the engines can do here and changes nothing.

On Ubuntu 26.04 and later, the `passt` package ships an AppArmor profile that lets pasta start only a
program in `/usr/bin` or `/bin`. acornd's supervisor is in neither, so every sandbox with a network
refuses with `Failed to start command or shell: Permission denied`. `acornd setup` turns that profile
off the way Ubuntu's own `aa-disable` does — a symlink in `/etc/apparmor.d/disable/`, then
`apparmor_parser -R` — and says why when it does: it is a distribution security profile, and no
sandbox with a network can start while it is in force. Machines that ship no such profile, Ubuntu
24.04 and every other distribution, need no step.

Ubuntu 26.04 ships bubblewrap 0.11.1, which acornd refuses: 0.12.0 is the floor for the sandbox
setup symlink escape fix. Debian 13 ships 0.12.0. On Ubuntu 26.04, build bubblewrap 0.13.1 from
upstream source (the pinned tarball and SHA-256 are in ADR 0026) and put it on `PATH` before
starting acornd until Ubuntu's package catches up; `acornd setup` cannot fix that with apt. Its
output says the installed version is refused and gives this guidance.

### First run

The console shows a **Getting started** card until these steps are answered:

1. Claim the install with the `/setup#` link or code `acornd start` printed, choosing a password or
   passkey.
2. **Settings > Providers**: paste a provider key, then tick the models this install may use.
3. **Settings > General > Defaults**: choose the model a new conversation starts with.
4. Optional: **Settings > Remote** to put the console behind Cloudflare Tunnel.
5. Optional: **Settings > People** to invite others with a one-time link.

A new install allows no model until the admin ticks it. The list of allowed models binds
everyone, the admin included.

### Update

Use **Settings > Updates**, or:

```bash
acornd update           # check, show the notes, ask to install
acornd update --check   # report only
```

An update backs up the install first. The new binary stays only if `/healthz` passes for 30
seconds. On failure it restores the previous binary and names the cause on screen. With no gateway
running, it installs to disk and takes effect at the next start.

## What it can do

### Conversations

- **Streaming transcript.** Replies, tool calls, and tool output appear as they happen. Each tool
  card shows the command, its output, and how it ended.
- **Steering.** Type while a turn runs. The message queues visibly and joins the run after the
  current tool round. **Stop** ends the run.
- **Branches.** Fork a conversation before a user turn and edit the message that started the
  branch.
- **Hide and restore.** Delete hides a conversation; it does not remove it. The transcript stays and
  can come back from the rail.
- **Drafts.** A half-typed message stays in its conversation, across reloads, workspaces, and
  machines.
- **Attachments.** Send files and images with a message: 100 MB per file, 20 files and 500 MB per
  message.
- **Rich replies.** Markdown with code, tables, callouts, checklists, steps, bar charts,
  sparklines, matrices, trees, and Mermaid diagrams. A toggle shows the raw text.
- **A URL per conversation** (`/c/<workspace>/<conversation>`), so tabs, reloads, and links work.
- **Usage.** Token and cost totals per provider, model, and tool, and spend per conversation and
  per workspace.
- **The inspector.** The prompt sections and tool definitions the last request sent, estimated
  tokens per section, and what changed since the previous request.

### Workspaces

- A workspace is a folder plus its own worker, storage, and history.
- It reads `AGENTS.md`, agents, skills, commands, and guards from `.agents/` or `.acornd/`. The
  second wins when both exist. `.agents/` is the ecosystem's name, so a bundle written for another
  agent tool works here.
- Create one by name inside `~/acornd/workspaces` from the console. Point at any folder with
  `acornd workspace add <name> <folder>`.
- Forget a workspace without deleting its folder or history. `acornd workspace purge` is the only
  thing that deletes.
- Defaults chain: the conversation, then its agent definition, then the workspace, then the
  install, then a last resort. The inspector says which layer won.
- An idle worker stops after 15 minutes. A busy or watched one keeps running.

### Sandboxes

A workspace runs its tools on one engine. The engine is chosen when the workspace is created and
kept with its record. A new workspace gets the first engine this machine can run: bwrap, then
microsandbox. youki is a third engine a workspace can ask for with `--sandbox youki`; it stays out
of the default order until its tier has passed on a machine without systemd (issue #47 R12). A
machine that can run neither has no default: the console still works, every
workspace refuses its tools, and `acornd doctor` says what each engine is missing. The unisolated
`host` engine is reached only by asking for it.

| Engine | What it is | Needs |
|---|---|---|
| `microsandbox` | One microVM (a small virtual machine) per workspace. The strongest boundary. | A hypervisor: `/dev/kvm` on Linux, the system hypervisor on macOS. It fetches a 72 MB engine on first use. |
| `bwrap` | The workspace's own image in one long-lived bubblewrap sandbox, over a shared image base. Beta. | Linux, bubblewrap **0.12.0 or newer** (acornd pins and tests 0.13.1; Ubuntu 26.04 needs a newer build), a user namespace, and pasta for its network: `apt install bubblewrap passt`. No KVM. On Ubuntu 26.04 and later, pasta's AppArmor profile has to be off, which `acornd setup` does. |
| `youki` | The workspace's own image in an OCI container, over a shared image base, with a policy file, an optional cgroup budget and secrets through the gateway's proxy. Selectable per workspace; not a default yet. | Linux, a user namespace, pasta for its network, and a cgroup v2 the *gateway* runs in and that systemd delegates — a user unit or `systemd-run --user --scope`. Started from a desktop login session the sandbox still runs, but its budget cannot bind: the kernel moves a process only inside a delegated subtree, and a session scope is not one. No root needed either way. It fetches an 8.3 MB runtime on first use, and the chooser offers it before that. |

- The workspace folder is mounted read-write at its own path. The global resource folders
  (`~/.agents`, the install's agents, skills, prompts, commands) are read-only at their own paths.
  Nothing else is mounted.
- The worker stays outside the sandbox, next to the provider key.
- A workspace that names an engine this machine cannot run refuses its tools. It does not run
  them unconfined.
- Network is on by default: a workspace reaches the public internet. This machine's own networks
  (LAN, link-local, tailnet) are refused unless the workspace has a grant: `--egress private`, or
  the dialog's **private networks** toggle.
- A bwrap workspace gets a root of its own over the shared image base, so `apt install` works
  inside it and the machine's own tools are never touched. The image is unpacked once per machine;
  a workspace pays only for what it changes. A machine that cannot overlay gets a copy instead.
  A command costs about 1.1 ms. The overlay works rootless when the kernel allows user namespaces.
- A youki workspace has a policy file: capabilities, devices, rlimits and read-only/masked paths
  are stated in its OCI config, `memory`/`cpus` are an optional cgroup budget (unlimited by
  default), and a secret reaches an API through the proxy without the guest holding the value.
  Its root is an overlay over the shared image base too, mounted in a private namespace before
  the runtime creates its devices, and it works rootless when the kernel allows a user namespace.
- CPU and memory limits are off by default. Set them per workspace with `workspace add --memory 4G
  --cpus 2` or update the record with `{"memory": "4G", "cpus": 2}`; `{"memory": "", "cpus": 0}`
  restores unlimited. Youki caps its cgroup, bwrap uses a systemd user scope only when a limit is
  set, and microsandbox keeps its fixed 2 CPU / 2 GB guest size when unset. A limit applies at
  the sandbox's next start.
- A bwrap workspace can run another acornd with its own sandbox and network. It needs `/dev/kvm`
  and `/dev/net/tun` from the machine, and a workspace can withdraw those with `--no-devices`.
- A workspace can run a hypervisor inside its sandbox when the machine allows it. `--no-vm-nesting`
  turns that off.
- `host` is not in the table because it is not a sandbox, and no install has it: it runs commands
  on the machine itself with the user's own reach, and only automated tests turn it on
  (`ACORND_TEST_HOST=1`). It is not a default, not in the chooser, and not a name `workspace add`
  accepts.
- `acornd doctor` says which engines work here, why one does not, and that `host` is off.

```bash
acornd workspace add demo ~/work/demo --sandbox bwrap
acornd workspace add daemons ~/work/daemons --keep-alive   # a workspace that runs things
acornd workspace add build ~/work/build --sandbox youki --memory 4G --cpus 2
acornd workspace list                                      # the engine is a column
```

### Agents, skills, commands, guards

- **Agent definitions** are Markdown files with front matter: name, description, model, thinking
  level, allowed and denied tools, and instructions.
- **They stack in layers.** A workspace definition shadows a global one of the same name. The
  inspector's explain view shows which file won.
- **Skills** are offered by name and description only. The model loads the body when it needs it.
  An agent that names skills gets only those.
- **Slash commands** come from `commands/` or `prompts/`, in the workspace and in the global
  folders. They expand on the server, so the transcript records what the model saw. `/compact` and
  `/clear` are built in.
- **Guards** block a tool call and tell the model why. A guard can match a command pattern or a
  path outside the workspace. Guards accumulate across layers.

A global definition lives in `~/.acornd/agents/<name>.md` or `~/.agents/agents/<name>.md`. A
workspace definition lives in `<workspace>/.acornd/agents/<name>.md` or
`<workspace>/.agents/agents/<name>.md`. Ours wins when both exist. Pick the agent in the top bar.
**Reload files** in the inspector re-reads them without a restart.

```markdown
---
name: researcher
description: Reads before it writes
thinking: medium
allow-tools: read, bash, skill
deny-tools: write, edit
---
You are a researcher. Read before you answer, and name the paths you relied on.
```

### Delegation

- `delegate` hands a task to a subagent and waits for the answer.
- `subagent` starts one that keeps working while you answer, and wakes the parent when it reports.
- `peer: true` makes a normal conversation instead. It appears in your rail, records who created
  it, and outlives its creator.
- Limits are set in the agent definition: children, depth, peers, wakes, reachability. The
  inspector's Delegation card shows the policy.

### Secrets

Tool secrets are values a command needs. They stay out of the transcript and out of the model.

- Global or per workspace. A workspace secret with the same name wins.
- The model sees names, descriptions, allowed hosts, substitution locations, placeholder and format
  hint. It asks for a value through a card, and the value goes to the gateway, never the model.
- A secret chooses where substitution applies: `headers` by default, and `--query` / `--body`
  opt-in. At least one location is required. The card and Settings warn that query and body values
  can appear in upstream logs, browser history or caches.
- On a substitute engine, the sandbox variable holds the secret's placeholder: `$ACORND_<NAME>`
  by default, or a literal chosen for a form. An agent can propose another literal through a secret
  request when a form rejects it; the card shows the literal for approval. The format hint is a
  free-form suggestion only and is never enforced.
- Server checks keep placeholders safe and unique: printable ASCII without spaces, no duplicate or
  containing placeholders, and no placeholder inside any effective secret value. On the first
  gateway start after upgrading, old default placeholders move from `$MSB_<NAME>` to
  `$ACORND_<NAME>` once, including existing microsandbox sandboxes; custom literals stay as they
  are. Scripts or files that contain the literal text `$MSB_<NAME>` must be changed to
  `$ACORND_<NAME>` (or the secret given that custom placeholder). A secret whose new default would
  conflict with another keeps `$MSB_<NAME>`, and the gateway log names it. A legacy conflict is reported
  loudly and blocks delivery until it is fixed.
- The engine swaps in the real value only for the secret's allowed hosts and only over HTTPS. A
  plain HTTP request is not intercepted. On an environment engine the value is in the sandbox
  environment instead, and no substitution is claimed.
- `${NAME}` and `{{NAME}}` are not placeholders. They pass through.
- Stored 0600 in `~/.acornd/secrets.json`.

```bash
acornd secret add GITHUB_TOKEN --global --description "release token" \
  --hosts api.github.com,github.com < token.txt
acornd secret add ACCOUNT_ID --global --description "form account" \
  --hosts api.example.com --placeholder 123456789 --format "9-digit ID number" < id.txt
acornd secret list                    # includes the LOCATIONS column
acornd secret list --workspace demo
acornd secret show ACCOUNT_ID         # placeholder, format and locations, never the value
```

A card can override locations, placeholder or format on an existing secret, and a blank value keeps
the stored value. `secret request` uses the same card. The tool result says whether the running
sandbox already has it or a worker or sandbox restart is owed.

A secret added during a run is stored first. The gateway restarts the sandbox or worker when the
turn settles and continues the run itself, so you do not resend anything. Rotating a value with the
same placeholder is live on a substitute engine.

On microsandbox, a new sandbox renders a custom placeholder in `sandbox.yaml`. Changing or adding a
placeholder on an existing sandbox sets it through the pinned SDK bridge and takes effect after a
restart; the save is refused with a readable error before anything changes only when that path is
unavailable. The sandbox is never recreated for a placeholder change, and the placeholder never
falls back to the default.

The default image has no `curl`. Install one inside the sandbox, or use the project's own HTTPS
client.

### People and rooms

- The first person to claim the install is the admin. `acornd people claim you@example.com` also
  names the admin from the command line; that admin has no credential until they sign in with the
  install token (`acornd token`) as break-glass and set a password or passkey in **Settings >
  Account**.
- The admin manages people. There is no self-signup and acornd sends no mail. Adding a person, or
  pressing **Create invite link**, shows a one-time `/invite#<code>` link and four-group code once
  (valid 24 hours and stored only as a hash). Send it yourself.
- An invite sets the person's password or passkey, activates them, and creates their personal
  workspace. **Create reset link** on an active person gives a 24-hour `/reset#` link; redeeming
  it replaces their credentials, signs out every device, and starts a fresh session without
  changing email or role.
- Passwords are 12 to 256 characters; passphrases and Unicode are allowed and no symbols are
  forced. Login is email plus password or a passkey. Passkeys need HTTPS or `localhost` on a
  hostname and work only on the address where they were registered. The desktop app cannot run
  WebAuthn in its own origin, so its connect forms offer **Passkey in browser** (ADR 0045):
  sign in on the gateway's HTTPS/localhost origin in the system browser and approve the desktop
  request; password and install token login remain first-class there.
- **Create a passkey** in a browser on the gateway's HTTPS or `localhost` hostname (not an IP):
  sign in, open **Settings > Account**, type a name under **Passkeys**, press **Add passkey**,
  and complete the system prompt; confirm your password first if the session asks for it. The
  claim, invite and reset pages also offer **Add a passkey** while setting a first credential.
  Account passkey management stays browser-only; the desktop Account pane says to use this
  browser flow, while desktop sign-in uses the browser handoff.
- Every device gets its own session, lasting 180 days of inactivity and renewing while used.
  **Settings > Devices** lists devices and revokes one or signs out all; **Settings > Account**
  changes your password and manages passkeys. Reset and person removal sign out all of that
  person's devices.
- Sensitive changes (people, links, account credentials, remote apply/enable, update
  apply/restart/rollback, workspace create/update/remove) ask for your password or passkey again
  when the last confirmation was over 15 minutes ago. Normal use never prompts.
- Revoking a person clears their credentials, link and sessions; restoring returns them to invited
  so you send a fresh invite. A person with no credential is marked in **Settings > People**.
- Each person gets a personal workspace named after their address. A room has one owner and its
  guests. The owner invites, removes, and forgets. A guest may leave.
- A guest can prompt, steer, stop, and compact. A guest cannot create, fork, hide, rename, reset,
  or change the model.
- The admin sets the models each person may use and whether a member may lead a room. The same
  list is in the terminal: `acornd people`; revoking there also ends their sessions.

### Remote access

**Settings > Remote** puts the console behind a Cloudflare Tunnel. Cloudflare only carries traffic; the
login is acornd's own.

1. Paste a Cloudflare API token. The screen lists the zones the token can see. The token needs two
   permissions: `Account · Cloudflare Tunnel · Edit` and `Zone · DNS · Edit` for the zone you pick.
   It is used for the apply and never stored.
2. Pick a zone and type a hostname. A label (`console`) is completed with the zone. A full name
   outside the zone is refused.
3. **Apply** creates the tunnel, its ingress to `http://127.0.0.1:7777`, and the proxied `CNAME`
   record — nothing else. A second press creates nothing. An old install's recorded Cloudflare Access
   application, policy and group are removed when the token allows it; otherwise the apply prints one
   sentence naming the Cloudflare dashboard path for removing them by hand.
4. **Turn on** restarts the console. It listens on 127.0.0.1 only, and the tunnel carries the
   browser to acornd's own sign-in.

A public request reaches the gateway and gets the acornd login page. There is no Cloudflare Access
application, no redirect to a Cloudflare login, and no assertion header. **Check the tunnel** from
outside expects the public hostname to answer as this acornd (200, or its own 401), and reports a
redirect to Cloudflare Access as a failure. It needs no API token.

People sign in with their acornd account: email and password, or a passkey on the HTTPS hostname.
The LAN address stops answering while the tunnel is on. Without a tunnel the console still listens
as it did before, and the same acornd login protects it; an address is never proof.

Without a tunnel, listen on 127.0.0.1 only and use SSH:

```bash
acornd start --host 127.0.0.1
ssh -L 7777:127.0.0.1:7777 desktop
# then browse http://localhost:7777
```

A script can call the API with `Authorization: Bearer $(acornd token)`. A browser signs in with
email and password, a passkey on HTTPS or localhost, the setup code on a fresh install, or the
install token as break-glass, and gets a host-only `HttpOnly`, `SameSite=Lax` session cookie that
page scripts cannot read. Sessions last 180 days of inactivity, slide while used, and are stored
hashed in `sessions.json`; `Secure` is set over TLS. The token is a 0600 file in the install folder,
read per request, so a rotation takes effect at once and does not end device sessions. Old signed
cookies are refused once and require a sign-in.

### Desktop and mobile

- **Web** is served by the gateway and signs in with the session cookie (client label `web`).
- **Desktop** (Tauri) signs in from the onboarding or Gateways connect screen with an acornd
  email and password, or with an install token or setup code as break-glass (a setup code opens
  Claim), or with **Passkey in browser** (ADR 0045): it opens the gateway's real HTTPS/localhost
  origin in the system browser, the person signs in with a passkey (password also works there),
  approves the desktop app, and the app polls a verifier-bound handoff, redeems the short-lived
  one-time code once and stores the resulting device session cookie. The gateway returns the
  cookie; the app stores its value in the OS keychain under service
  `dev.acornd.console.session` with key `session:<gateway id>` and sends it as
  `Cookie: acornd_session=…`. It does not store or send the install token as the normal
  credential. Old unsigned builds stored the install token under `gateway:<id>` in
  `dev.acornd.console`; those items are never read or deleted, so after upgrading one sign-in is
  needed (this also avoids a macOS keychain password prompt).
- Desktop still cannot run WebAuthn inside its own Tauri custom-protocol origin, so Account
  passkey management and in-app passkey controls remain browser-only (Account explains where to
  add one). Password, install-token and browser-handoff passkey sign-in remain first-class; see
  `desktop/README.md` and ADR 0045.
- **Mobile** loads the gateway frontend in its WebView (client label `mobile`) and keeps the
  session cookie across close; sign-out or 401 clears only the browser session and keeps the saved
  gateways. The app keeps a list of them: tap the gateway name on Sessions, or open Settings >
  Gateways, to switch, rename, connect or forget one (ADR 0048).
- **macOS signing:** release and pull-request builds sign with a stable self-signed
  certificate when three GitHub Actions secrets exist (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY`); no Apple Developer Program account is needed. Builds are not notarized
  and Gatekeeper still warns on first open (right-click, Open). The stable identity keeps the
  keychain trusted across launches and updates; local Mac builds need the same certificate in the
  login keychain. See `docs/engineering/builds.md`.

### Models and providers

- Add a provider key in **Settings > Providers**, or from stdin:
  `echo "$OPENCODE_API_KEY" | acornd provider add opencode-go`.
- The list comes from the model library: over 40 providers, each with its own model list.
- A new install allows no model until the admin ticks it. The list of allowed models binds
  everyone, including the admin. A person's own list narrows it further.
- A conversation, its agent, its workspace, and the install can each set a default model and
  thinking level. The nearest wins. With nothing set, a preferred model runs, not the first one in
  the list. `acornd model set <provider>/<modelId>` chooses the install default.
- A thinking level the model cannot express is clamped. What was asked for is kept and reported.

### Recovery and updates

- If a worker dies, the gateway says why and restarts it after a wait that grows while it keeps
  failing. Every run resumes from its last commit, in about two seconds. The stream reconnects and
  catches up on what it missed.
- The console checks GitHub for a new release every hour, and on the Refresh button.
- An update backs up config, the state database, and the workspace list, and keeps the last three
  sets. Secrets and VM disks are not backed up.
- A running conversation blocks the update with a choice: wait for it to finish, stop the runs, or
  cancel.
- The release's migration script runs at boot. A non-zero exit stops the boot. `/healthz` must
  pass for 30 seconds, or the previous binary comes back with the cause on screen.

### Command line

Every command answers `-h`. `acornd` with no arguments lists them.

| Command | What it does |
|---|---|
| `start` | Run the gateway in the foreground. `-d` detaches, logs to `<data-dir>/acornd.log`, and returns. |
| `stop` | Stop the run recorded in this install folder. |
| `restart` | Start it again with the arguments it was started with. |
| `status` | Is it running, where, and since when. |
| `setup` | Check this machine, and make it able to run sandboxes. |
| `setup-code` | Print the claim link and grouped code, rotate, or remove the code that claims a fresh install. |
| `doctor` | Report what the sandbox engines can do here. Changes nothing. |
| `support` | Preview or collect a redacted bundle for a bug report. Local file; no upload. |
| `workspace` | List, add, forget, and purge workspaces. |
| `secret` | List, add, show, rotate, and remove secrets. |
| `provider` | List, add, and remove model provider keys. |
| `model` | List or choose the default model. |
| `people` | Who may use this install, what they may do, and end their sessions. |
| `remote` | The Cloudflare Tunnel that carries a browser to this console. |
| `token` | Print the install token for the CLI or admin break-glass login. |
| `update` | Check for a release, and install it. |
| `version` | Print the running version. |

### Support bundle

When a workspace fails and the logs do not say why, make a support bundle:

```
acornd support preview --workspace NAME
acornd support bundle  --workspace NAME --out acornd-support.tar.gz
```

The preview lists every file and redaction before anything is written. The bundle is a local
`.tar.gz`; acornd does not upload it. It contains the workspace and sandbox records, the small
sandbox files, the sandbox log, the gateway's lifecycle lines, and the process groups and cgroup files
around the sandbox.

It does not contain secret values, credentials, provider keys, conversation text, workspace
files, or environment values. Exact vault values, token-shaped strings, URL credentials, email
addresses, and the home path are replaced. Redaction is best effort: review the manifest before
sharing the file.

The console has the same action under a workspace's **Sandbox** dialog. It is shown to the
install admin and the room's owner; a guest cannot make a bundle, because it carries the
machine's logs and process groups.

### Not built yet

Memory, MCP, codemode, triggers, and versioned agent definitions. `docs/adr/` holds the designs
they will land against.

## How it works

```
browser ──HTTP+SSE──► gateway (Go) ──► control ──JSONL/stdio──► worker (bun)
                                                                  │
                                                                  ▼
                                                        sandbox (microVM or bwrap)
```

The gateway and control are packages in one Go binary. The worker is the harness: it owns one
workspace's storage and runs the agent loop.

| Layer | Does | Does not know |
|---|---|---|
| Browser console | Draws state and sends actions. | Workers, storage, providers. |
| Gateway | HTTP, server-sent events, sign-in, cookies, uploads, slow clients. | What an agent or a workspace is. |
| Control | Workspaces, models, keys, people, worker lifecycle, usage. | How the agent loop works. |
| Worker | The agent loop, tools, skills, the sandbox. | The console, the install database. |

Three rules decide the shape:

1. **One workspace = one worker = one storage.** All conversations in a workspace, including
   subagent conversations, live in one SQLite file. A worker crash affects that workspace, and
   every run resumes from its last commit.
2. **The console holds no transcript.** It draws what the worker committed. Nothing reaches the
   screen before it is stored.
3. **Stored agent configuration is names, never code.** An upgrade cannot rewrite history.

### Worker protocol

Control and worker talk JSONL over stdin and stdout, one object per line.

| Direction | Messages |
|---|---|
| control → worker | `describe`, `open`, `attach`, `detach`, `prompt`, `abort`, `usage`, `shutdown` |
| worker → control | `response`, `view`, `submission` |

A `view` is the whole committed state of one conversation, not a diff. `seq` is the resume cursor:
a client that reconnects asks for the newest view and is correct by construction. The protocol is
written once per language, in `worker/src/protocol.ts` and
`gateway/internal/protocol/protocol.go`, and documented in
[docs/adr/0002-layers-and-protocol.md](docs/adr/0002-layers-and-protocol.md).

A second harness (a different worker) only has to speak these commands. Control does not change.

### Where things live

The install folder is `~/.acornd` by default (`--data-dir`, `ACORND_DATA_DIR`). In this table,
0600 means only your user can read the file.

| Path | What |
|---|---|
| `bin/acornd` | The binary, when the install script put it there. |
| `credentials.json` | Provider keys. 0600. |
| `secrets.json` | Tool secrets. 0600. |
| `people.json` | Who may use the install, roles and states, password hashes, passkeys, and one active link hash. 0600. |
| `sessions.json` | Device sessions: token hashes, client, label, and timestamps. 0600. |
| `remote.json` | Tunnel setup and the tunnel token. 0600. Holds no Cloudflare API token or Access ids; old files are cleaned on apply. |
| `settings.json` | Install defaults and the allowed models. |
| `workspaces.json` | The workspace registry. |
| `token` | The install token for the CLI and admin break-glass login. 0600. |
| `setup-code` | The plaintext claim code, shown in four groups, until somebody claims, rotates or disables it. 0600. Old eight-character codes still work. |
| `run.json` | The recorded run: pid, arguments, address, start time. |
| `acornd.log` | Output of a detached run. |
| `tools/bun-1.5.0/` | The pinned bun. |
| `worker/` | The worker sources for this release. |
| `state/<name>/` | One workspace's SQLite storage, settings, and drafts. |
| `sandboxes/` | Engine images, workspace disks, snapshots. |

Workspace folders are in `~/acornd/workspaces` by default (`--workspaces-dir`).

The gateway serves the console on every interface, port 7777, by default (`--host`, `--port`). Without
a tunnel it listens as before and the same acornd login protects it. Once remote access is configured,
it listens on 127.0.0.1 only and the tunnel forwards to it. A flag wins over `ACORND_DATA_DIR` and
`ACORND_WORKER`.

## Development

### Requirements

- Go **1.27.5**. The patch matters: `gateway/go.mod` pins it, and CI reads the version from there.
- bun **1.5.0**. The runtime pins it in `gateway/internal/update/worker.go`.
- make and gcc.
- `unzip` for the bun installer, and `procps` for `pgrep`, which two end-to-end tests use.
- `git` with an `origin/main` ref. `make test` compares the coverage and mutation minimums
  against it, so a single-branch clone fails until `git fetch origin main`.
- A browser for the frontend journeys and visual suites (`cd frontend && npx playwright install chromium`).
- About 6 GB of disk for `make tools`. On a machine with 2 GB of RAM, use
  `GOGC=20 GOMAXPROCS=1 make tools`, or the compiler is killed partway through gosec.
- A provider key, or the dev provider.

### Setup

```bash
# Go: https://go.dev/dl, at the patch gateway/go.mod pins
curl -fsSL https://bun.sh/install | bash   # bun, into ~/.bun/bin
sudo apt install make gcc                  # Debian/Ubuntu build tools

make deps     # bun install in worker/, npm install in frontend/
make tools    # the six Go linters, compiled from source
make build    # -> ./bin/acornd
```

`make tools` installs staticcheck, golangci-lint, deadcode, gremlins, govulncheck, and gosec. If
you skip it, `make lint` prints `not installed (make tools)` and passes that part. A green gate
then proves less than it looks.

### Run

```bash
echo "$OPENCODE_API_KEY" | ./bin/acornd provider add opencode-go
ACORND_WORKER=$(pwd)/worker ./bin/acornd start   # http://<host>:7777
```

`ACORND_WORKER` is required in a source tree. Without it, the gateway looks for the worker a
release would have downloaded, and a dev build never fetches one.

`make dev` starts the same thing with a scripted provider. It answers every turn with one real
`bash` call and a fixed reply, so the whole path runs offline.

### Checks

| Target | What it does |
|---|---|
| `make check` | Fast: the bundle, the compiler, and the unit tests. No processes. |
| `make lint` | gofmt, vet, tsc, oxlint, oxfmt, the architecture test, three cross-builds, golangci-lint, deadcode. |
| `make test` | The gate: lint, the coverage and mutation minimums, the unit tests, then the feature suite. |
| `make test-sandbox` | The microVM boundary: live driver, SDK, and four end-to-end tests. Needs `/dev/kvm`. |
| `make test-bwrap` | The bubblewrap engine end to end. Fetches an image, so `make test` skips it. Needs bubblewrap 0.12.0 or newer and pasta; CI builds the pinned 0.13.1 from its verified source tarball. |
| `make test-youki` | The youki engine end to end. Fetches its runtime and an image; needs user namespaces and a delegated cgroup v2 (a systemd user's slice is delegated; run it in a `systemd-run --user --scope` or a service). |
| `make modernize` | The Go idiom analyzer. A daily workflow runs it; the gate does not. |
| `make mutations` | Mutation testing for one package: `PKG=./internal/control`. |

The frontend browser checks are `cd frontend && npm run test:journeys` and
`cd frontend && npx playwright test --project=chromium`.

`make test` runs the end-to-end tests with the sandbox tier forced off, so the tools take the
refusal path. `make test-sandbox` runs them against real microVMs. The end-to-end tests need bun
and `make deps`. Without them they skip with a reason.

`docs/engineering/standards.md` is what the code is held to, rule by rule, with the check that
enforces each one. `docs/features.md` is the inventory: what the platform does, as things you can
observe, and the test that covers each.

### Layout

| Path | What |
|---|---|
| `docs/adr/` | Decisions. Start with `0001-concepts.md` and `0002-layers-and-protocol.md`. |
| `docs/features.md` | What the platform does, and the test for each. |
| `docs/engineering/standards.md` | The rules the code is held to. |
| `gateway/` | Go: HTTP server, control, worker supervision, the embedded console. |
| `gateway/web/` | The built console bundle the gateway serves. |
| `worker/` | TypeScript: the agent loop, tools, skills, credentials. |
| `frontend/` | The console: React, Vite, tokens, wide and compact shells. Built by `make ui-build` into `gateway/web/dist`. |
| `desktop/` | Tauri desktop/mobile hosts and Rust core (`core/`: gateway client, lifecycle, native traits; `src-tauri/`: commands, capabilities, Android project). |
| `scripts/install.sh` | The release installer. |
