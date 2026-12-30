# ADR 0049 — Storybook returns as the mock and review surface

Status: accepted
Date: 2026-12-30

## Context

ADR 0016 made Storybook the design surface for the React interface. When the old `ui/` tree was
retired in P8, the new `frontend/` kept Playwright journeys and visual snapshots, and standard T14
said Storybook was retired. UI mocks still lived as static HTML under
`docs/ui-workflow/rethink-desktop/`, separate from the React components the app ships. A mock could
show a state the app does not render, and a lookalike copy could drift from the real component.

The owner asked to bring mocks back to Storybook inside `frontend/` as a development tool only,
with two groups in the sidebar: `Changes` for proposed mocks and `Screens` for shipped screens.
Both use the app's real React screen components. Modes do not become separate stories; the toolbar
switches the three independent axes (layout mode, input capability, host capability) plus
light/dark. Story data must come from what the gateway really sends, not invented state.

## Decision

- **Storybook 11 runs on Vite inside `frontend/` as a dev dependency only.** `npm run storybook`
  serves the catalogue and `npm run build:storybook` builds it. The production bundle
  (`npm run build`) does not import Storybook.
- **The catalogue has two top-level groups.** `Changes` holds proposed mocks; `Screens` holds
  shipped screens. Both render the real React components, not lookalike copies. A proposed mock
  moves to `Screens` when it ships, and no duplicate mock component stays behind.
- **One story per state, not one story per mode.** Four toolbar globals choose:
  - layout mode: `wide` or `compact`;
  - input capability: `mouse`, `touch` or `hybrid`, mapped to the `InputCapabilities` record;
  - host capability: `desktop`, `mobile` or `web`, mapped to `defaultHostCapabilities(host)` and
    the matching bridge kind;
  - theme: `dark` or `light`.
  A decorator maps the globals to the capability records, the fake bridge and `data-theme`. No
  feature infers one axis from another.
- **Story data comes from the gateway's own shapes.** The console stories use `createPreviewBridge`
  with `fixtures/wire/state.json` and `desktop/testdata/view.json`; frame states (empty, opening,
  offline, hidden) are variations of those fixtures, not invented counts, paths or history.
- **Playwright journeys and dark/light visual snapshots remain the app behaviour checks.**
  Storybook is the mock/design/review surface; it does not replace the journeys and snapshots under
  `frontend/tests`.
- **The legacy HTML gallery stays historical.** `docs/ui-workflow/rethink-desktop/` is not migrated
  wholesale in this slice.

## Alternatives

- **Keep Playwright screenshots as the only surface.** They prove the shipped app behaves, but
  they are not a place to review proposed mocks, and they cannot show every combination of the
  three axes without a separate test for each.
- **Keep the static HTML gallery.** Lookalike copies drift from the React components, and they
  cannot bind to the real capability records or fake bridge.
- **Put Storybook in a separate package.** A second package means another install and another
  copy of the tokens and component paths. A dev dependency inside `frontend/` keeps tokens,
  Tailwind, components and stories together.

## Consequences

- Mocks and screens share one set of React components, tokens and data shapes. A console state can
  be reviewed in light and dark across layout, input and host axes without separate stories.
- `frontend/` gains Storybook dev dependencies and `storybook-static/` build output; the production
  bundle stays app-only.
- Story files are part of lint, format and typecheck, so drift in a story fails the same checks as
  the app.
- T14 changes: Storybook is the review surface for states and mocks; Playwright journeys and
  visual snapshots remain the behaviour checks.
