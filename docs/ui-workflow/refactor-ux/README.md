# The refactor-ux chain

Twelve gated steps for a UI/UX pass on a product that already works. Adapted from the `refactor-ux`
chain published with [godharness](https://github.com/tomerwave/godharness) to this repository: the
tokens-or-nothing system (ADR-0016), Storybook as the mock and review surface in `frontend/`
(`frontend/.storybook/README.md`, ADR 0049), the three independent UI axes (T15, `docs/multi-platform-plan.md`
D4/D6), and `design.md` / `icp.md` at the repo root as the output.

The skills live in `.agents/skills/refactor-ux-01..12`, so every harness that reads that folder
(Claude Code, Codex, acornd's worker) can run them. Step 1 is the entry point; each later step
is reached by finishing the previous step's exit gate. UI story and mock work follows the
`ui-storybook` skill and `frontend/.storybook/README.md`.

| # | Step | Gate |
|---|---|---|
| 01 | Frame the session | the frame is stated back and confirmed |
| 02 | Confirm the goal | the goal matches the owner's words |
| 03 | Draft the journeys | they are sequences, and the owner reviewed them |
| 04 | Panel on the journeys | **gate** — every persona gave un-softened feedback, and the owner reacted |
| 05 | Pick the colour scheme | the palette is named, justified, and confirmed |
| 06 | Mock and iterate | **gate** — the owner approved the mocked direction |
| 07 | Consolidate | one implementation per pattern; checks green |
| 08 | Framework doctor | the health checks ran; what they flagged is fixed or logged |
| 09 | Build for real | every journey matches its mock; build and tests pass |
| 10 | Panel on the look | **gate** — every persona approves the shipped look |
| 11 | The owner's final pass | their notes are applied or declined with a reason |
| 12 | Finalize the docs | `design.md` and `icp.md` reflect what shipped |

## Running it again

Read `refactor-ux-01-frame-session` and follow the chain. Each run writes its notes to this
folder, one file per step (`01-frame.md` through `11-final-pass.md`). The gates need the owner's
reaction; the steps that need nobody are 07, 08 and 09. Say which step you are on in the run's
notes, so an interrupted session resumes where it stopped rather than starting over.

The old run records and the legacy HTML mock gallery were removed. Current UI paths are in
`frontend/`.
