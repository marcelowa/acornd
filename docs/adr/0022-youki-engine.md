# ADR 0022 — youki as a sandbox engine

Status: accepted, built — bwrap shipped first ([ADR 0023](0023-bwrap-engine.md),
[ADR 0024](0024-one-lifecycle.md)); youki followed in issue #47. The body below is the spike's
record; the amendment at the end says what measurement changed.
Date: 2026-10-26
Amended: 2026-11-10 — R7 is built; the "cannot nest" verdict was wrong

## Why this exists

ADR 0012 made microsandbox the engine and left the seam open; ADR 0015 filled it once with
`host`. Two requirements now push for a third engine:

1. **Cheap on resources.** A microVM per workspace costs a boot, a 2 GB cap and a hypervisor.
2. **A workspace that can run acornd.** That is the ADR 0018 problem restated: today it
   needs nested virtualization, a pinned engine that has no switch, and a 2 CPU / 2 GB guest
   inside a 2 CPU / 2 GB one.

This records a spike, not a decision. Everything below was measured on one machine
(Debian 13, kernel 7.0.14, `bwrap` 0.11 present, no passwordless root) **inside an acornd
workspace** — a microsandbox guest, whose user is itself in a user namespace
(`uid_map 0 100000 65536`). So the spike ran in the nesting scenario it was testing, one
level deeper than the product would.

## The engine as found

youki 0.7.0, static musl, **7.8 MB** as a vendored tarball from `youki-dev` (it is in no
Debian 13 package, so vendoring is the only route). It is an OCI runtime: `create`, `start`,
`exec`, `kill`, `delete`, `state`, `update`, `spec --rootless`. It has **no** images, no
layer store, no networking, and no rootfs management — those are podman's upper half, and an
engine built on youki owns all of it.

Compared with the incumbent: microsandbox installs 67 MB and needs KVM; youki is 7.8 MB and
needs user namespaces.

## Requirement 1 — a sandbox: yes

`youki spec --rootless` gives user, mount, pid, network, ipc, uts and cgroup namespaces with
a single mapping `0 ↔ 1000`. That mapping is worth naming: **a file written by root inside
lands owned by the host user outside** — ADR 0012's property, kept for free. The workspace is
one bind mount at its own path; nothing else of the host is visible.

| measured | youki | microsandbox (ADR 0012) |
|---|---|---|
| create a sandbox | **38 ms** | 259 ms boot |
| start a stopped one | **6 ms** | 192 ms |
| idle, accounted | **384 KB**, 1 pid | 2 GB is a cap, not a reservation |
| first output chunk | **+18 ms** | +31 ms (SDK) / +3037 ms (CLI) |
| two 3 s commands | 3.02 s — parallel | 3036 ms — parallel |
| exit codes | preserved | preserved |
| background process across execs | survives (dev-server pattern) | survives |

## Requirement 2 — install and run tools: yes, with a rootfs we own

Unpacking `debian:stable-slim` is 29.8 MB compressed, 82 MB on disk. Inside:

| measured | |
|---|---|
| `apt-get update` | 2 s (10.2 MB) |
| `apt-get install curl unzip` | 8.1 s total |
| bun 1.4.4 via its installer | 3.1 s |

Everything lands in that rootfs — 551 MB after the three installs — and the host never sees
it. This is the property microsandbox gave; here it is ours to maintain.

Two things the engine must bake in, both found the hard way:

- **apt needs `APT::Sandbox::User "root"`.** apt drops to `_apt` with `setgroups`, which is
  denied under a single-mapping userns; without the line `apt-get update` dies in 50 ms with
  `Method http has died unexpectedly`.
- **The image is ours.** A registry pull, an unpack, an upper layer per workspace, and a prune
  are unbuilt. `crane` or `umoci` does the unpacking; nothing in youki does.

## Requirement 3 — secrets: yes, as environment delivery

The row ADR 0021 drew for containers: `DeliveryEnvironment`. Values live in the worker, reach
the command's environment, and never enter a config file. Verified: a placeholder variable
arrives, and no host variable leaks in (the joiner clears the environment; the worker is the
only source).

Honest downgrade, already written down in ADR 0021: with egress on, a command can print the
value and send it. Rotation means a restart, which the host engine already reports as
`RestartRequired`.

## Requirement 4 — acornd inside acornd: yes, if the inner engine is chosen

| measured | result |
|---|---|
| the acornd binary inside a youki sandbox | runs |
| acornd serving in a youki sandbox (`--sandbox-engine host`) | worker ready, workspace started, **HTTP 200** |
| **youki inside youki** | **refused by the kernel** |
| microsandbox inside youki | needs a deliberate `/dev/kvm` bind |

The refusal is worth the words, because it is the one thing this engine cannot do: the inner
container dies mounting `/proc`, `VFS: Mount too revealing`. It is specific to youki as far as
this spike goes — [ADR 0023](0023-bwrap-engine.md) mounts a fresh procfs and nests a bwrap
inside a bwrap at the same depth, and `unshare -U -r -p -f -m --mount-proc` does not fail on
the bare user namespace either. So the kernel rule is about *where* the mount happens, not a
blanket ban on containers in containers, and youki's ordering is the wrong side of it.

So a youki workspace can run acornd, and the inner acornd must pick `host` or `bwrap`.
It cannot run its own youki engine inside.

## What youki does not do, and the engine would have to

1. **`exec` is broken rootless.** From a host caller: `EPERM` joining the pid namespace. From
   inside the user namespace: an internal procfs crate error. The workaround is proven and
   small — open every namespace fd **first** (entering the mount namespace hides `/proc`),
   then `setns` user → pid → mnt → net → ipc → uts, then exec — about forty lines (`join.py`
   in the spike). The worker cannot `setns`, so the joiner has to be a binary it calls; the
   gateway binary is the natural home.
2. **Budgets need setup youki does not do.** A user namespace forces youki's systemd cgroup
   manager (`builder_impl.rs`: `use_systemd || user_ns_config.is_some()`), and there is no
   systemd inside a container, so a nested create fails outright. An **absolute**
   `cgroupsPath` selects the cgroupfs v2 manager instead. Real budgets then need the unit
   cgroup empty — `systemd-run --user -p Delegate=yes -p DelegateSubgroup=init` — and the
   controllers enabled by hand, `echo "+memory +pids" > cgroup.subtree_control`, because
   systemd 257 does not do it for a `Delegate=` list. After that a child cgroup takes
   `memory.max` (100 M) and `pids.max` (256) — verified.
3. **Networking.** `network: none` is a netns and costs nothing. Egress needs `pasta` (or
   `slirp4netns`) **plus** an address and route step inside the namespace: pasta serves DHCP
   and does not configure the interface itself — podman has netavark for that.
4. **Kill.** Killing the host-side `exec` leaves the child running inside (reparented to the
   container's init) — the same `+1` leftover the microsandbox CLI gave. It needs a process
   group inside the sandbox, or a kill through the joiner.

## The three words that needed explaining

**Rootfs.** It is the file tree a sandbox sees as `/`. microsandbox builds it from the image
and boots it as a disk. youki does not build anything: `config.json` names a directory and
that directory becomes `/`. An empty one is a sandbox with no `sh` and no `apt`. In the spike
the directory was made by hand — download the `debian:stable-slim` layer (29.8 MB), `tar xzf`
it into `rootfs/` (82 MB), point `root.path` at it. Everything installed afterwards landed in
*that* directory: `curl` from apt, bun in `rootfs/root/.bun`, acornd in `rootfs/opt`. The
host was never touched. What is unbuilt is the bookkeeping around it — one shared base plus a
private writable layer per workspace, update, prune — which is what podman normally owns.

**Joiner.** A small program that puts a new process into a running sandbox's namespaces: one
`setns()` per namespace (user, pid, mount, network, ipc, uts). `youki exec` should be it, and
rootless it is not. Two rules make a hand-written one work, and both are load-bearing:

```python
fds = {t: open(f"/proc/{pid}/ns/{t}") for t in ["user","pid","mnt","net","ipc","uts"]}
# open every fd FIRST — after entering the mount namespace, /proc is the sandbox's
for t in ["user","pid","mnt","net","ipc","uts"]: setns(fds[t])   # user first, else EPERM
os.execv("/bin/sh", ["sh", "-c", 'exec "$@"', "sh", *cmd])
```

It cannot be JavaScript: the worker is bun, and bun cannot call `setns`. So it is a binary the
worker runs, and the acornd binary is its natural home — `acornd sandbox-exec --pid N --
<command>`. It also fixes kill: the joiner is inside the pid namespace and can kill the group.

**Nesting.** Inside an acornd workspace, a second acornd starts and wants a sandbox of
its own: a box in a box. Two questions hide in that, and they have different answers. Does
acornd *run* in a youki box — yes, measured: server started, worker ready, `HTTP 200`. Can
the inner acornd make a youki box — no. The outer engine decides what the inner one can be:

| outer \\ inner | microsandbox | youki | bwrap | host |
|---|---|---|---|---|
| **microsandbox** (a VM) | needs nested KVM | works | works | works |
| **youki** | needs `/dev/kvm` | **refused** | works | works |

The shape of that table is the finding: the cheap engine can live inside the expensive one,
not inside itself. A VM has its own kernel, so namespaces start clean inside it.

## The numbers, together

| | youki | microsandbox |
|---|---|---|
| install | 7.8 MB, vendored | 67 MB, fetched |
| needs | user namespaces | KVM |
| create / start | 38 ms / 6 ms | 259 ms / 192 ms |
| idle accounted memory | 384 KB | a 2 GB cap |
| first output chunk | +18 ms | +31 ms |
| image | ours to unpack (29.8 MB → 82 MB) | the engine's |
| nesting as the outer engine | acornd yes, youki no | acornd yes (needs nested KVM) |

## What building bwrap solved for youki

bwrap was built first, and it was the same problem. Everything below is now engine-neutral and
already written, tested, and in use — a youki driver uses it rather than reimplementing it.

| what the spike said youki needed | what exists now |
|---|---|
| a joiner for its broken rootless `exec` | **not needed any more.** `acornd sandbox-supervisor` (ADR 0024) runs inside the sandbox as its first process and runs commands itself: no `setns`, no fd ordering, no per-command sandbox. Its protocol is `run` / `kill` / `shutdown` over a Unix socket. |
| an image unpacked into a directory | `internal/sandbox/image.go`: registry auth by challenge, platform choice out of an index, per-layer digest verification, whiteouts, and a cached unpack. `copytree.go` gives a workspace its own copy. youki names the result in `root.path`. |
| a lifecycle with create/start/stop/remove | ADR 0024: the four verbs, `List`/`Status` from our own record, a pid and a socket, adoption after a crash, `keep_alive`, and control as the only owner of the idle rule. A youki container is an instance like any other. |
| secrets | the supervisor starts every command with exactly the environment it is sent, so secrets are the environment row ADR 0021 already has. youki's own secret surface is not needed. |
| per-workspace engine choice | `sandbox.Tier`, `Workspace.Engine`, the create form, and `workspace add --sandbox`. A third engine is a new file plus a name in `EngineNames`. |
| egress without the machine's stack | **pasta, outside the engine.** The spike had pasta attach to a namespace the engine made, which needs a joiner. Building bwrap found the simpler shape: pasta makes the namespace, configures nothing, and the engine's process runs *inside it*. A youki OCI config that omits the network namespace inherits pasta's, so it needs no network code at all. |
| a binary that runs inside a sandbox | releases build `CGO_ENABLED=0`; `make build` now does too. An image may have no libc, and the supervisor still has to run. |

## What youki still needs

Short list, because the rest is done:

1. **A `config.json` derived from the policy.** The mounts are the ones `sandboxArgv` builds for
   bwrap today — the workspace read-write at its own path, the image as `/`, uid/gid mapping
   `0 ↔ the user`, `/dev`, `/proc`, a `/tmp` tmpfs, the global resources read-only, the socket's
   folder on both sides — expressed as OCI mounts and namespaces instead of argv. Capabilities
   dropped, and **the network namespace omitted** when pasta carries egress.
2. **An absolute `cgroupsPath`, and a delegated cgroup to point it at.** This is measured in the
   spike and it is a trap: a user namespace forces youki's systemd cgroup manager
   (`builder_impl.rs`: `use_systemd || user_ns_config.is_some()`), and there is no systemd inside
   a sandbox, so a plain rootless create fails with "systemd support for managing cgroups is not
   available". An absolute path selects the cgroupfs v2 manager instead. Budgets then need the
   unit created with `Delegate=yes` and `DelegateSubgroup=init` and `+memory +pids` written to
   `cgroup.subtree_control` by us, because systemd 257 does not do it for a `Delegate=` list.
   **This is the budgets implementation**, and bwrap needs it too: neither engine has resource
   limits today.
3. **Vendoring.** youki is in no Debian release: fetch a static tarball and verify a checksum,
   which is the install pattern `internal/sandbox` already uses for the microVM engine.
4. **Our own record is the truth, not `youki list`.** Rootless youki's own `ps`, `list`, and
   `exec` were all unreliable in the spike; the config, the pid, and the socket are what control
   trusts.
5. **It still cannot nest.** *Superseded by the amendment at the end of this record:* the
   kernel refusal was youki's own `/proc` masks, not nesting itself. A youki sandbox cannot hold
   another youki sandbox without a cgroup of its own, so bwrap is still what a nested acornd
   picks — and that is the case the amendment measures.

## Amendment — 2026-11-10: the cgroup parent is chosen, not assumed

The absolute `cgroupsPath` is still what selects the cgroupfs manager, but `/acornd.slice` is
the cgroup root, and a normal user cannot write it. A rootless systemd user's process lives in a
service or a session scope under their own slice, and that slice is delegated: `acornd.slice`
belongs beside the service, not at `/`. A login session is a `session-*.scope` systemd does not
delegate either; the user manager's `app.slice` is the delegated one a session process can write.
The driver probes the candidates in order — that `app.slice` first, the sibling `acornd.slice`
under the current cgroup's parent, a child of the current cgroup, then `/acornd.slice` for a
non-systemd root that can write it — enables `+memory +cpu` in the parent and the child, and
records the chosen parent in the spec. It also
probes from `Prepare`: a direct `Create` does not go through the manager's `Usable`, and a record
written with the fallback path is a runtime that fails opening its `cpu.max` after creating the
container. Measured as `marcelo` on acornd-1 inside `systemd-run --user --scope`: the full youki
tier and the W18–W23 e2e rows pass, including the budget. The engine list offers youki
before the runtime is installed: the runtime is fetched by the first workspace, so only the
cgroup and user-namespace facts are report-only probes.

## Amendment — 2026-11-10: R7 is built

The spike's last item above is wrong, and issue #47 §2 has the measurement that replaced it. A
youki container nests when it holds `CAP_SETFCAP` (the uid map names the parent's 0), has no
`maskedPaths`/`readonlyPaths` under `/proc` (those are what made the inner procfs mount fail),
and carries an absolute `linux.cgroupsPath` (which selects the cgroupfs manager instead of
systemd). The engine was built on that correction.

R7 — a second acornd inside a youki workspace — is the row that makes the nesting claim a fact.
The inner acornd is not told it is nested: it reads its own uid map, and the engine it picks is
bwrap. A youki container holds `CAP_SETFCAP` and not `CAP_SYS_ADMIN`, so the bwrap driver asks
for a user namespace of its own instead of reusing the container's; `CAP_SETFCAP` is exactly what
writes the map. Without that, the nested bwrap dies at "Creating new namespace failed: Operation
not permitted". `TestANestedAcornRunsInYoukiAndPicksItsEngine` boots the inner gateway, asks its
console, and runs a command in the inner sandbox.

The substitution proxy from ADR 0031 is built for youki as well. The driver reports `substitute`
delivery, its record carries the proxy URL, port and trust bundle, pasta's `-T` forwards that one
port, and the OCI configuration binds the bundle over the image's roots. A value or host rotation
is a live grant swap; adding the first proxy, removing the last one, or moving the port restarts
the sandbox, because the forward is baked into its boot.

## What this does not settle

- **Whether youki is the engine.** bwrap (smaller still, no cgroups of its own, `--proc`
  problem) and podman (keeps `--image`) were not spiked, and the owner's `apt` requirement is
  what makes the rootfs work necessary at all — language toolchains alone would not have
  needed it.
- **The rootfs lifecycle.** Unpack, update, prune, and whether a workspace's layer is an
  overlay upper or a copied tree. This is the largest unbuilt cost and it is not measurable
  by a spike of the runtime.
- **Ubuntu 24.04+.** Its AppArmor policy gates unprivileged user namespaces; this host is
  Debian 13 with no gate. It would have to be detected and refused with a sentence, like
  every other missing capability.
- **macOS.** Refused by name: the engine is Linux-only, as the seam already allows.

## Amendment — 2026-11-11: the gateway's own cgroup decides whether a budget can bind

The amendment above says the parent is chosen and measured it on a gateway started inside
`systemd-run --user --scope`. A desktop install starts acornd from the login session instead,
and there the budget does not bind. The bundle from v0.34.3 says it plainly: the leaf
`…/user@1000.service/app.slice/acornd.slice/acornd-acornd-youki-e1daa66a` carries
`memory.max 2147483648` and `cpu.max 200000 100000` — the policy, written by the runtime — and
`cgroup.procs` is **empty**; the supervisor, `youki run`, `overlay-run` and pasta are all in
`/user.slice/user-1000.slice/session-c1.scope`. The move is refused:

```
sandbox youki: …: budget not applied: moving supervisor 2027954 into
/sys/fs/cgroup/…/app.slice/acornd.slice/acornd-acornd-youki-e1daa66a/cgroup.procs:
permission denied
```

`app.slice` is writable — the probe creates `acornd.slice` there and enables its controllers —
which is why the old probe called the machine usable. The kernel asks a different question.
cgroup v2's [delegation containment](https://docs.kernel.org/admin-guide/cgroup-v2.html#delegation-containment)
lets a process with a non-root euid move another only if it may write the `cgroup.procs` of
**the common ancestor of the source and the destination**. The source is a session scope
systemd does not delegate and the destination is under `user@1000.service`; their common
ancestor is `user-1000.slice`, which the system manager owns. No candidate parent fixes that,
because the refusal is about where the mover already is.

So a youki workspace on a session-started gateway runs with no budget: the sandbox is kept (a
workspace with no execution environment is the worse failure), and the reason is logged. The
capability the probe reports is therefore "a cgroup can be made here", which is not the same
as "a process can be placed here"; the refusal now carries that second fact and the rule
behind it, and the bundle records the owner and group of every cgroup file and ancestor,
which is the fact a refused move is read for.

What would make it bind, in order of cost:

1. Start acornd in a delegated cgroup — a user unit, or `systemd-run --user --scope`. Measured,
   documented above, and the only path anyone has run the budget on.
2. Start the sandbox's own process tree through the user manager (`systemd-run --user --scope
   -p MemoryMax=… -p CPUQuota=…` around the runtime start), so the placement is systemd's and
   there is no move to refuse. This needs a machine with systemd to measure; CI has none, so it
   is designed, not built.

## Amendment — 2026-12-29: the budget is written by acornd for youki 0.9.0

youki 0.9.0 builds its cgroupfs manager with the device BPF controller, and any OCI
`linux.resources` object makes the runtime load a device filter during create. In a rootless
user namespace that load fails with `bpf error: Operation not permitted` (upstream issue
[youki-dev/youki#4067](https://github.com/youki-dev/youki/issues/4067)), so a sandbox could not
boot at all. The driver therefore leaves `linux.resources` out of the generated config and
`enforceBudget` writes `memory.max`, `cpu.max` and `memory.swap.max` itself, which it already
did to place the supervisor in the cgroup. The bounds still bind and `Stop` still removes the
leaf; the OCI file no longer carries the numbers.
