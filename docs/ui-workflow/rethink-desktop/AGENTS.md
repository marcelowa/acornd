# Rules for the UI mocks

Written 2026-12-12, after the owner flagged explanatory copy in the settings and workspace mocks.

> New UI mocks and screen states live in `frontend/` Storybook stories (`Changes` for proposed
> mocks, `Screens` for shipped screens), following `frontend/.storybook/README.md` and ADR 0049.
> The rules below still apply to the historical mocks in this folder and to Storybook mocks.

## No explanatory text inside a mock

A mock is a picture of the product. It shows only words the product would show.

Do not write inside a window or panel:

- a description of what a section is ("who may use this install", "what a new session starts with")
- a sentence that explains how a feature works ("per person you set the role, the models they may run,
  and whether they may lead a room of their own")
- a hint that justifies a setting to a reviewer ("takes effect at the next sandbox")
- a footnote under a panel that summarises the design ("workspace secrets reach that workspace only")
- a status-bar sentence explaining behaviour ("changes save as you make them")

Do write:

- labels a control needs to be usable
- values and states: `ready`, `opening`, `failed`, `set`, `not installed`, `needs /dev/kvm`
- an error the user must see, for example `a name is required`
- one short line where a wrong click is destructive or irreversible
- empty-state text, short

If an idea needs a sentence to be understood, the design is not clear enough. Fix the design, not
the copy.

## Where explanation goes

- The gallery page (`index.html`) and the folder `README.md` are for the reviewer. Explain there.
- The reply to the owner explains there.
- A state sheet may carry a short label per panel (`A rename in place`). No sentence under it.

## Three axes for every mock and screen

Every mock and gallery entry must be clear about all three independent axes. Do not let one imply
another. The Storybook toolbar globals switch the same three axes plus light/dark; the mapping is
in `frontend/.storybook/README.md`.

1. **Layout mode** — `wide` (rail, transcript, inspector side pane) or `compact` (screen stack,
   bottom sheets, fixed composer). This is structure only.
2. **Input capability** — touch, hover, pointer precision, keyboard. A wide tablet is touch: show
   touch targets, visible actions and no hover-only controls. A compact mouse browser still works
   with a pointer. Keyboard shortcuts belong to the host capability layer, not to `wide`.
3. **Host capability** — Tauri desktop, Tauri mobile or web browser: native windows/menus/tray,
   picker/share sheet/push, multi-gateway, cookies, and the rest of the host record.

Label new mocks and gallery sections with their layout, input and host (for example
`wide · mouse/keyboard · desktop host`, `compact · touch · mobile host`). A mock for a new
combination (tablet wide + touch, web wide, phone browser compact) must show that combination,
not copy a desktop mock and call it wide.

## Also

- Show only what the gateway stores. No folder paths, no branch names, no counts that need an extra
  call, no sizes only known after the fact. If a field is not in the wire, it is not on the screen.
- Every action names the route behind it. Fork needs `at`, so fork lives on the message. Hide is a
  boolean, so the same route restores.
