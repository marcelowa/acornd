# ADR 0025 — A sandbox's egress is the public internet, unless it was granted more

Status: accepted (2026-10-26)

## The problem

A workspace with its network on reaches whatever the machine that runs it can reach. That is not an
accident of one engine: `pasta`, `slirp4netns`, the microVM's user-mode network — every one of them
is a userspace NAT, which means the sandbox's packets are dialled **from the machine**, and the
machine's routing table, its resolver, and its own identity on every network it belongs to apply to
them.

Measured on a machine that is a Tailscale node, from inside a workspace that had installed nothing:

```
$ bash -c 'exec 3<>/dev/tcp/100.64.0.21/7777 && echo connected'   # a tailnet peer
connected
$ cat /etc/resolv.conf
nameserver 100.100.100.100                                         # MagicDNS
```

No credentials, no proxy, no tailnet client, nothing in the workspace's own record. Peers saw the
machine's node. A workspace could therefore reach private infrastructure — internal services,
admin interfaces, anything listening on the tailnet — that was never granted to it, and could use a
private endpoint for exfiltration where no public egress is involved.

Two reports found this independently, and were right about the effect and (in one case) wrong about
the cause: the sandbox does **not** share the machine's network namespace, it has its own
(`lo`, `eth0` at `10.0.2.15/24`); it inherits the machine's reach because the NAT dials from the
machine.

A related finding came with it, and is fixed separately (ADR 0023): `pasta`'s port forwarding
defaults to `auto`, which mirrored every service the machine listens on into the sandbox's
loopback, and its gateway translation mapped `10.0.2.2` onto the same loopback. That let a workspace
talk to the acornd that ran it. Both are off now.

## The decision

**Egress means the public internet. Private networks are a grant a workspace either has or does
not, and the default is not.**

A workspace without the grant is given routes inside its own sandbox that refuse every range that
means "inside":

```
10.0.0.0/8  100.64.0.0/10  169.254.0.0/16  172.16.0.0/12  192.168.0.0/16
fc00::/7  fe80::/10
```

A route that says `unreachable` is the whole mechanism: the packet never leaves the sandbox, so
nothing on the machine or its overlay is dialled, and nothing on the machine has to be configured,
no root is needed, and no firewall rule can drift from the workspace's own record. The connected
route to `10.0.2.0/24` is more specific than the refused `10.0.0.0/8`, which is what keeps the
sandbox's own gateway and DNS reachable.

DNS follows from the same decision. A sandbox without the grant cannot read the machine's resolver
file, because that resolver is usually itself on a private address (MagicDNS at `100.100.100.100`,
systemd-resolved at `127.0.0.53`). It reads a file naming `10.0.2.3`, which `pasta` forwards to the
machine's own resolver from the machine's side — a name resolves without a route into anything.

With the grant, nothing is refused and the machine's own resolver file is used: a workspace that was
given the machine's networks is given its resolver too.

## What it costs

- **A workspace that needs the machine's LAN must ask.** That is the point, and it is one switch
  (`--egress private`, or the dialog's *private networks* toggle) recorded on the workspace, not in an
  engine's configuration.
- **Public IPv6 egress stays.** Only private and link-local IPv6 ranges are refused.
- **ICMP still does not work through `pasta`**, grant or no grant (ADR 0023).

## What it does not solve

- **The microVM engine, corrected 2026-10-28.** The paragraph here used to say that a microVM
  workspace with its network on reaches what the machine reaches, and that the grant was the
  engine's to grow. Measured on the pinned 0.7.6, that was backwards in both directions: the engine
  **already refuses** private networks by default, and the thing that did not work was the **grant**,
  which the engine ignored — so the dialog said *private networks: allowed* while the sandbox
  disagreed, which is the same class of mistake the grant exists to prevent in the other direction.
  It also meant "public only" rested on an engine default rather than on us, and that naming
  `allow@public` alone broke name resolution, because the engine's implicit set carries a DNS
  allowance that disappears the moment any rule is written.

  The egress policy is now written into the engine's arguments for every case: default deny, public
  and DNS allowed, and the private grant as the one rule added for a workspace that has one. The
  sandbox bakes that in at creation, so a change to the grant **discards** the sandbox rather than
  starting it again — a guest keeps the network it booted with.
- **Exfiltration over public endpoints.** A workspace can still send anything it can read to any
  public address, and DNS queries still leave through the machine's resolver as the machine. This
  ADR is about which destinations are reachable, not about what may be said to them.

## Tests

- `TestBwrapRefusesPrivateNetworksWithoutAGrant` — the argv refuses the ranges and carries pasta's
  DNS.
- `TestBwrapAGrantReachesPrivateNetworks` — the grant removes both, and the argv shows it.
- `TestABwrapSandboxCannotReachPrivateNetworks` — the bwrap tier listens on the machine's own private
  address and fails if a workspace can reach it.
- `TestAPrivateNetworksGrantReachesThePolicy` — the workspace's field is the engine's policy.
- `TestTheEgressPolicyIsWrittenForEveryCase` — the microVM's argv, for egress off, on, and granted.
- `TestCreatePassesTheEgressPolicyToTheEngine` — the policy reaches `create`, which is where the
  guest's network is built.
- `TestAMicroVMSandboxCannotReachPrivateNetworks` and
  `TestAMicroVMSandboxWithTheGrantReachesPrivateNetworks` — the microVM peers of the bwrap pair:
  a listener on this machine's private address, and both answers asserted against a real engine.

## Amendment — 2027-01-01: two cloud services on public addresses

`168.63.129.16/32` (Azure's platform services) and `192.0.0.192/32` (Oracle Cloud's metadata
service) are refused with the ranges above. The secrets proxy refuses the same list (ADR 0031).
