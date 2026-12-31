# Acornd

A local agent console: a Go gateway (`gateway/`), a bun worker per workspace (`worker/`), and a
React interface (`frontend/`). The layers and the wire between them are ADR 0002.

## Before you change something

- `ARCHITECTURE.md` is the map: the layers, where state lives, and how to add a command, an
  engine or a setting.
- The rules are `docs/engineering/standards.md`. Read "Working with an agent" first: do not
  scaffold or reorganise, and make the smallest change that satisfies the rule.
- Decisions are `docs/adr/`. If a change goes against one, say so before you make it.
- The gateway's import boundary is `gateway/internal/arch`. Adding a row there is a decision, so
  say why in the row.
- Every UI change supports three independent axes: layout mode (wide/compact), input capability
  (touch, hover, pointer) and host capability. Wide does not mean mouse; compact does not mean
  phone-only. See `docs/multi-platform-plan.md` D4/D6 and rule T15 in `docs/engineering/standards.md`.

## Before you say it is done

- `make check` is the fast tier: compiler, frontend bundle, unit tests.
- `make test` is the default tier: lint, coverage and mutation floors, every suite, and the
  Storybook build. Floors only move up.
- When the work is finished, run the `deslop` prompt (`.agents/prompts/deslop.md`) on it.

## UI mocks

- New UI mocks and screen states are Storybook stories under `frontend/src/stories/`. Follow the
  `ui-storybook` skill and `frontend/.storybook/README.md` (the single detailed rule source) and
  ADR 0049: real React components and fixtures, `Changes` for unshipped mocks,
  `Components`/`Screens`/`Features` for shipped surfaces, and the toolbar axes for layout,
  input, host and theme.
- Product UI carries only words the product would show (T16). Reviewer explanation lives in
  story names, Storybook docs/README and replies. Never add HTML mocks or a separate mock server.

## Commits and words

- Commit messages follow the `conventional-commits` skill.
- Docs, comments and replies follow the `plain-words` skill.

Skills, agents and prompts live in `.agents/`. Tool-specific folders only link to them.
