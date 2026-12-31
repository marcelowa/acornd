---
name: refactor-ux-07-consolidate
description: Consolidate duplicated components and one-off patterns in frontend/ before building the approved direction on top of them. Step 7 of the refactor-ux chain.
---

# Consolidate

## When to use it

Right after step 06, same session, never standalone.

## The playbook

1. **Inventory the near-duplicates.** `frontend/src/components/` holds the shared primitives and
   UI components (`primitives.tsx`, `components/ui/`, dialogs and buttons); feature folders such
   as `frontend/src/composer/`, `frontend/src/transcript/`, `frontend/src/settings/`,
   `frontend/src/inspector/`, `frontend/src/palette/`, `frontend/src/compact/`,
   `frontend/src/runs/` and `frontend/src/workspaces/` hold their pieces; `frontend/src/shells/`
   and `frontend/src/views/` hold the shell and screen composition. Look for the same control
   implemented twice, button or row variants that drifted, spacing and focus treatments written
   at each call site, and anything a screen does that a component should own.
2. **One implementation per pattern.** A screen carries zero classes (ADR-0016): a screen that
   needs a style it cannot compose is a missing component, not a screen problem. Keep stories
   following `frontend/.storybook/README.md` (use the `ui-storybook` skill when a story changes).
3. **Keep this pass structural.** Apply the approved direction where it is free, but do not
   relitigate step 06 here.
4. **Record every merge in `docs/ui-workflow/refactor-ux/07-consolidation.md`** — what merged,
   what stayed, and why.
5. **Verify nothing broke:** in `frontend/` run `npm run typecheck`, `npm run lint`,
   `npm run format:check`, `npm test` and `npm run build:storybook`; at the root run `make lint`
   (and `make check`).

## Exit gate

- [ ] duplicated patterns sit on one implementation each
- [ ] frontend typecheck, lint, format, tests, and the Storybook build pass; `make lint` passes

Then invoke `refactor-ux-08-framework-doctor`.

## Why this matters

A new coat on five duplicate buttons is still five buttons. Step 09 should change one place per
pattern, not five.
