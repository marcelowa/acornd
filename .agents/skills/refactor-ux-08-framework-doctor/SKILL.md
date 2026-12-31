---
name: refactor-ux-08-framework-doctor
description: Run acornd's structural health checks over the consolidated frontend/ and fix what they flag, before building the approved direction. Step 8 of the refactor-ux chain.
---

# Framework doctor

## When to use it

Right after step 07, same session, never standalone.

## The playbook

1. **This repo's health checks are its own policies, not a generic React doctor:**
   - `cd frontend && npm run typecheck` (tsc, strictest), `npm run lint` (oxlint),
     `npm run format:check`, and `npm test` (unit tests including `storybookKit` and
     `storyCatalogue` checks).
   - `cd frontend && npm run build:storybook` (or `make stories`) — every story still renders.
     Story rules are in `frontend/.storybook/README.md`; use the `ui-storybook` skill when
     fixing stories.
   - `cd frontend && npm run test:journeys` and `cd frontend && npx playwright test
     --project=chromium` when a browser is available; they need the built frontend and a
     browser. If this sandbox cannot run them, say that plainly rather than implying they passed.
   - `make lint` and `make check` at the root; `make stories` for the Storybook build.
2. **Fix what it flags now**, before step 09 builds on top. Log anything left out of scope with
   the reason.
3. **Check the two things no tool here sees, and write the result down:** every state a screen can
   be in has a Storybook story in `frontend/src/stories/` (an un-storied state is an unreviewed
   state), and the accessibility basics hold — visible focus, keyboard paths, reduced motion.
   Shipped screen states also need Playwright journeys plus dark/light snapshots (T14).

## Exit gate

- [ ] the health checks ran, with their real output
- [ ] everything flagged is fixed or logged with a reason
- [ ] the story-coverage and accessibility notes are written down

Then invoke `refactor-ux-09-build`.

## Why this matters

Building a new direction on an unhealthy tree carries the old problems into the new look, and
finds them later, under the build.
