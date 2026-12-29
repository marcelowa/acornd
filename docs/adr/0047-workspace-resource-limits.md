# ADR 0047 — Workspace resource limits are opt-in and per workspace

Status: accepted
Date: 2026-12-29

## Context

The gateway hardcoded a default sandbox budget: two CPUs and two gigabytes of memory. Youki
enforced it as a cgroup ceiling, so every workspace on a youki machine was killed at 2 GiB even
when the machine had more room. Bubblewrap had no budget code of its own and ran uncapped;
microsandbox used the same policy numbers as the guest's fixed RAM and vCPU size. A workspace
could not ask for a different memory limit, and no workspace could ask for no limit at all.

## Decision

Resource limits are **off by default** and belong to one workspace's record:

- `memory` is a size such as `4G` or `512M`; empty means no limit.
- `cpus` is a whole number of CPUs; zero means no limit.

Both fields travel through the same routes and command as every other workspace setting:
`workspaces.json`, `POST /api/workspaces`, `POST /api/workspaces/{ws}/update`, and
`acornd workspace add --memory ... --cpus ...`. An update to an omitted field keeps the old value;
sending `memory: ""` or `cpus: 0` restores unlimited. Invalid sizes and negative CPU counts are
refused before anything is written. The console has no controls for these fields yet.

Each engine enforces the same policy in its own way:

- **youki** writes `memory.max`, `cpu.max` and `memory.swap.max` in the workspace's cgroup. No
  limit writes `max`, so the cgroup does not cap what the workspace may use. A memory limit also
  caps swap at zero, because swap lets a workspace exceed its memory budget.
- **bwrap** wraps its boot command (pasta, bubblewrap and the supervisor) in
  `systemd-run --user --scope` with `MemoryMax`, `MemorySwapMax=0` and `CPUQuota` only when a
  limit is set. The unlimited default is the same direct command as before and needs no systemd.
- **microsandbox** boots a microVM, which always needs a fixed amount of guest RAM and vCPUs.
  When a workspace sets neither, it keeps the previous 2 CPU / 2 GB guest size instead of trying
  to express "unlimited" to an engine that cannot.

Changing a limit stops the sandbox with the worker, and the next start applies the new cgroup or
scope. Existing workspace records without these fields read as unlimited; an old youki record
written under the hardcoded default is rewritten from the new policy on its next start.

## Consequences

- A new workspace on youki or bwrap has no CPU or memory cap until someone sets one.
- A workspace can have a different memory or CPU budget from its neighbours.
- Youki still needs a delegated cgroup to start, even when no limit is set.
- A bwrap workspace with a limit needs `systemd-run` and a user systemd manager; one without a
  limit does not.
- Microsandbox keeps its fixed guest size default, because a microVM cannot be uncapped in the
  same sense as a cgroup.
