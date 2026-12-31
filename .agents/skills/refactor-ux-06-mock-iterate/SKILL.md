---
name: refactor-ux-06-mock-iterate
description: Turn the journeys and palette into Storybook mocks under Changes/ and iterate with the user until the direction is explicitly approved. A gate. Step 6 of the refactor-ux chain.
---

# Mock the journeys, then iterate

## When to use it

Right after step 05, same session, never standalone.

## The playbook

1. **Mocks are Storybook stories in `frontend/src/stories/`.** Follow the `ui-storybook` skill and
   the single detailed rule source, `frontend/.storybook/README.md`, plus ADR 0049 and standards
   T14–T16. Proposed unshipped mocks go under `Changes/<Area>/<State>` in
   `frontend/src/stories/changes/` with a `Changes/...` title. Use the real React components and
   screens; never add a lookalike copy or an HTML mock.
2. **Use the shared story foundation.** Fixtures, the fake gateway and the install decorator live
   in `frontend/src/storybook/` (`fakeGateway.ts`, `fixtures.ts`, `installStory.ts`). The toolbar
   axes are `layout` (wide/compact), `input` (mouse/touch/hybrid), `host` (desktop/mobile/web)
   and `theme` (dark/light); the axes are independent and a mode is a toolbar choice, not a
   separate story. Do not invent paths, counts or history; extend fixture shapes.
3. **Mock the key steps of each journey from step 03**, in the palette from step 05, in light and
   dark, with real content: a long tool-heavy turn, a rail of dozens, a live run, a phone width.
   One generic hero screen proves nothing. Keep one state per story, one condition per story
   unless the name names both, and a name that matches the visible pixels.
4. **Keep product UI to product words.** Product UI carries only labels, values, states, errors,
   one short destructive line and short empty-state copy (T16). Reviewer explanation lives in the
   story name, Storybook docs/README and replies, never inside the mock.
5. **Stay honest to what step 09 can build.** Tokens, layout primitives, and data the gateway
   really produces. A mock that needs invented state sets up a mismatch later.
6. **Iterate round by round.** Show, take specific reactions, revise. Several fast rounds beat one
   slow one. Preview with `cd frontend && npm run storybook`; keep
   `cd frontend && npm run build:storybook` passing too.
7. **Stop only on explicit approval of the direction**, never because changes ran out.
8. **Log each round to `docs/ui-workflow/refactor-ux/06-mocks.md`** — what was shown, what
   changed, what the user said.

## Exit gate

- [ ] proposed mocks exist under `Changes/` for the key steps of the drafted journeys, light and
      dark, matching the folder/title and naming rules
- [ ] the frontend checks and `npm run build:storybook` pass
- [ ] the user has explicitly approved the mocked direction

Then invoke `refactor-ux-07-consolidate`.

## Why this matters

Mocks are the cheapest place to be wrong. With an approved mock, step 09 executes a decided
direction instead of arguing one out in code.
