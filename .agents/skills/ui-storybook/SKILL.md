---
name: ui-storybook
description: Create or change UI screens, states, or mocks as Storybook stories under frontend/src/stories. Use when adding or changing a screen state, component variant, feature story, or proposed UI mock, or when asked to mock UI. Read frontend/.storybook/README.md, follow ADR 0049 and standards T14/T15/T16, run the frontend and Storybook checks, and never create HTML mocks.
---

# Storybook UI stories

Use this skill when creating or changing a UI screen, state, component variant, feature story,
or proposed mock.

1. **Read the rule source:** `frontend/.storybook/README.md`. It defines the folder and title
   tree (`Components`, `Screens`, `Features`, `Changes`), component variants vs screen states,
   naming and visible-pixel rules, real components and fixtures, toolbar axes, product copy,
   Changes promotion, checks, and the no-HTML-mocks rule. Before writing any text into a mock,
   read its "No 'meta' text" section and run the test there: would the person need this sentence
   to decide or act, including a consequence (a restart, a deletion)? If not, it is explaining
   the design to the reader, not showing the product — cut it, do not replace it with another
   explanation.
2. **Follow the decisions:** ADR 0049, standards T14 (coverage), T15 (the three independent
   axes) and T16 (product copy), and `docs/multi-platform-plan.md` D4/D6.
3. **Work in `frontend/`:** use the real React components/screens and shared
   `frontend/src/storybook/` helpers and fixtures. Proposed unshipped mocks go under
   `Changes/<Area>/<State>`; shipped UI goes under `Components`, `Screens` or `Features`. Never
   add HTML mocks or a separate mock server.
4. **Run the checks:**
   - `cd frontend && npm run typecheck && npm run lint && npm run format:check && npm test`
   - `cd frontend && npm run build:storybook` (or `make stories`)
   - Preview with `cd frontend && npm run storybook` when useful.
   - For a shipped screen state, add or update its Playwright journey and dark/light visual
     snapshot under `frontend/tests`; component variants and feature stories are covered by
     Storybook.
5. **Promote and clean up:** when a proposed mock ships, move its story to the matching
   `components/`, `screens/` or `features/` folder, rename it by the shipped tree/prefix rules,
   and delete the old story and any unused helper. Do not keep both copies.
