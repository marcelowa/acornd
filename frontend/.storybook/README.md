# Storybook catalogue

This file is the single detailed rule source for UI mocks and screen states. Other docs and
skills link here instead of repeating the rules.

Storybook is the review surface for UI mocks and screen states. It runs on Vite inside `frontend/`
as a dev dependency only; the production bundle does not import it.

```bash
cd frontend
npm run storybook        # dev server on 127.0.0.1:6006
npm run build:storybook  # static build in frontend/storybook-static/
```

## Folder and sidebar tree

The folder tree under `frontend/src/stories/` and the Storybook title tree match:

```text
frontend/src/stories/
  components/<Component>.stories.tsx       # Components/<Component>
  screens/<Screen>/<Subarea>.stories.tsx   # Screens/<Screen> or Screens/<Screen>/<Subarea>
  features/<Feature>/<Feature>.stories.tsx # Features/<Feature>
  changes/<Area>/<State>.stories.tsx       # Changes/<Area>/<State> for unshipped proposals
  changes/README.md                        # Changes placement and promotion checklist
```

The four top-level groups are `Components`, `Screens`, `Features` and `Changes`. Components hold
component variants and states. Screens hold every state of a shipped route. Features hold
cross-screen or standalone shared surfaces and flows. Changes holds only proposed mocks that have
not shipped.

Shared foundation helpers stay in `frontend/src/storybook/`: `installStory.ts`, `fakeGateway.ts`,
`fixtures.ts`, `wireFixtures.ts`, `mobileFixture.ts`, `mobileHarness.tsx` and `play.ts`.
Story-local helpers and fixtures live next to the stories they serve.

### Components

- One file per real component: `components/<Component>.stories.tsx`, title
  `Components/<Component>`.
- Multiple variant and state stories live in that one file, for example `Primary`, `Secondary`,
  `Disabled`, or a group prefix such as `Icon: Left`. Do not create one file per variant.
- Do not repeat the component name in story names, and do not make stories per toolbar axis.
  Component stories test the component itself with local state only: no screen fixture and no
  toolbar-axis stories.

### Screens

- One folder per screen under `screens/<Screen>/`.
- Every state of a screen lives in its folder, with **one state per story**. Modes are toolbar
  choices, not separate stories. Large screens split into subarea files, for example
  `Settings/Defaults.stories.tsx`, `Settings/Models.stories.tsx`, `Settings/People.stories.tsx`,
  `Console/Rail.stories.tsx` and `Console/Overlays.stories.tsx`.
- Title is `Screens/<Screen>` or `Screens/<Screen>/<Subarea>`. Onboarding steps may be split by
  step under `Onboarding/`.
- A screen story mounts the real shell at a real route with the screen's fixture and owns every
  state of that route. If the real screen changes with compact, wide, host or input, the story
  may respond to toolbar globals, but the mode itself is not a separate story.

### Features

- Cross-screen features and standalone feature surfaces live under `features/<Feature>/` with
  title `Features/<Feature>`.
- Current features include Composer, Transcript, Markdown, Palette, Shortcuts, ProviderLogin,
  SecretRequest and StepUp.
- A shared dialog or flow that can open from more than one screen belongs here, not copied into
  each screen folder. If state belongs to one screen route and its fixture, keep it in that
  screen folder.

### Changes

- Proposed mocks that have not shipped live under `Changes/<Area>/<State>`.
- A mock uses the real React components, not a lookalike copy. Only genuinely proposed,
  not-yet-shipped states live here; there are no placeholder stories.
- When a proposed mock ships, move its story to the matching `components/`, `screens/` or
  `features/` folder, rename its title and story name to the shipped tree/prefix rules, and
  delete the old Changes story and any helper or component that no longer serves another story.
  Never keep both the proposed and shipped story for the same state.
- See `src/stories/changes/README.md` for the local placement and promotion checklist.

## Naming and visible-state rules

- Export names are PascalCase. Story `name` is the plain visible state phrase.
- **Folder and title tree match.** Use `Components/...`, `Screens/...`, `Features/...` or
  `Changes/...` with the same segments as the folders.
- **Prefix sub-states so they group and sort together.** Put a short prefix before `:`, for
  example `Rail: Running`, `Rail: Archived filter on`, `Rail: Closed`, `Models: Loading`,
  `Models: Error — Retry`, `Login: Outcome success`.
- **One story = one state.** A mode is a toolbar choice, not a story.
- **The name must match visible pixels.** A reviewer must see what the name says without reading
  source: state text or a control in the screen (error sentence, `Loading…`, `No sessions yet`,
  `Archived 1`, `Unarchive`, `Retry`, `Restart pending`), or a clearly visible absence/change
  (`Rail: Closed — session exists, only expand control`, `Rail: Archived session — Archived 1, no
  archived row`).
- **One condition per story unless the name names both.** Do not combine archived filter and closed
  rail in one catch-all story.
- **No “Default” as the only state.** Name the base state instead.
- **Error, loading, empty, archived and closed states name the visible cue**, for example
  `Gateway offline — No answer, Retry and Gateways…`, `Workspace opening — attaching`,
  `Sessions empty — No sessions yet`, `Rail: Archived filter on — archived row and Unarchive`.
- **No two stories with different names may look identical.** If the only difference is a mode
  combination, that is the toolbar. If two states really look the same, merge them or make the
  state visible in the UI.

### Product copy

- Product UI carries only words the product would show: labels, values, states, errors, one
  short destructive line, and short empty-state copy.
- Reviewer explanation lives in the story name, Storybook docs/README and replies — never inside
  product UI or a mock. Do not add captions or notes to explain the state on screen.
- This is standards rule T16. The story name must say what the state is; the pixels show only
  the product.

#### No "meta" text

"Meta" text is a sentence that narrates how the system works, or explains the design to the
person looking at the screen, instead of giving them something to decide or act on. It is the
most common way T16 slips through review: it reads like helpful, reassuring product copy, so it
survives until someone names it.

**The test:** would the person need this text to decide what to do next, or to know a
consequence of the action in front of them (a restart, a deletion, data that will or will not be
kept)? If yes, say that, as short as the rest of the screen. If the sentence only explains a
mechanism, a guarantee, or why the feature is designed this way, cut it — do not replace it with
another explanation. The state's existing labels and tags usually already say it.

- Bad: "Waiting for you to answer. The request stays queued until you do." — narrates the queue
  mechanism; a `queued` tag already says the state.
- Bad: "Not saved · one use. The agent reads it once; it is never written to the vault." —
  explains the implementation; keep the `one-time`/`single use` tags, drop the sentence.
- Bad: "The value stays on the host and is substituted only for these hosts and locations." —
  explains how delivery works; the `allowed hosts` and `substitute in` labels already say what
  the person is choosing.
- Bad: "the value is never shown again" — reassurance about privacy and storage; the person
  types the value the same way with or without it.
- Bad: "Ask for a change, or paste a path…" — coaching in a placeholder; a message box needs
  only a short label such as "Message".
- Bad: "set by its creator" — explains why controls are locked; their disabled state already
  shows it.
- Good: "Query and body values can appear in upstream logs, browser history, or caches." — a
  consequence the person needs before they pick a location for the value.
- Good: "Commands will lose access to this secret." — the consequence of the removal the person
  is about to confirm.
- Good: "worker and sandbox will restart." — a consequence of the action, stated as a fact, not
  explained.

**Text copied from shipped UI is not exempt.** A string that a mock takes from a shipped screen
or dialog must pass the same test. If it fails, leave it out of the mock.

**No automated check.** A linter cannot reliably tell a consequence ("will lose access", "will
restart") from a mechanism explanation ("is never written", "reads it once") — both are plain
sentences near the same words ("never", "only", "the agent"). A keyword or sentence-length rule
would either miss real meta text or flag good consequence copy; catching it is a review judgment
call against the test above, not a grep.

### Component-vs-screen rule

- A **component** story mounts the real component with its local state only, under
  `components/<Component>.stories.tsx`. It has no screen fixture and no toolbar-axis stories.
- A **screen** story mounts the real shell at a real route with the screen's fixture and owns
  every state of that route under `screens/<Screen>/`.
- A **feature** story covers a surface or flow shared across screens, or a standalone feature,
  under `features/<Feature>/`.

## Real components and fixtures

- Stories mount the real React components and screens. Never add a lookalike copy or a
  preview-only component.
- **Fixtures** (`src/storybook/fixtures.ts`) come from `fixtures/wire/state.json`,
  `fixtures/wire/frames.json`, `fixtures/wire/commands.json`, `desktop/testdata/view.json` and the
  existing fake gateway test defaults. `fixtureCatalog` lists the named presets. Do not invent
  paths, counts or history; create story variants as modifications of the fixture shapes.
- **One fake gateway source** (`src/storybook/fakeGateway.ts`) is shared by Storybook and
  `tests/journeys/fake-gateway.ts`. It supports per-method `overrides` (`delayMs`, `gate`, `error`,
  `empty`), scripted provider auth and secret stream events, session probe state, gateway store
  outcomes/switch/check delays, and the mobile saved-gateway/native probe fixture.
- **Route and storage harness** (`src/storybook/installStory.ts`) saves and restores the
  Storybook URL, seeds `acornd.ui.theme`, `acornd.ui.workspace`, the gateway store and any
  `storage` entries, and clears `acornd.*` keys between stories.
- **Play helpers** (`src/storybook/play.ts`): use `clickTestId`, `waitForTestId` and
  `waitForAnyTestId` to open real controls or overlays through their `data-testid`; do not add
  story-only production state hooks. Wait for the loaded base state before clicking a control that
  a workspace switch resets.
- **Mobile harness** (`src/storybook/mobileHarness.tsx`): use
  `parameters.storybook.mobile = { list, down }` plus `MobileGatewaySetupStory` or
  `MobileGatewaysStory` to mount the real native screens with a stubbed invoke/fetch fixture. This
  is a story surface, not a fourth toolbar axis.

### Duplication rule

- Keep one story per state and one component story file per real component. Do not duplicate a
  story, component or screen to create a lookalike.
- Do not keep a proposed Changes story and its shipped copy at the same time; move it and remove
  the old one.
- Do not copy a fixture/helper into a folder that does not use it. Shared foundation code stays
  in `src/storybook/`; story-local data stays next to the story folder it serves.

## Story data and the install helper

Stories declare their state under `parameters.storybook`; the decorator installs it before the
story mounts and cleans up between stories (`src/storybook/installStory.ts`):

```ts
parameters: {
	storybook: {
		fixture: "console-default",                 // catalogue name or a FakeGatewayOptions object
		route: "/settings/general?workspace=home",  // or a RouteTarget; restored on cleanup
		workspace: "home",
		storage: { "acornd.ui.railCollapsed": true },
	},
}
```

## Toolbar axes

The decorator in `preview.tsx` maps the toolbar globals to the app's capability records, fake
bridge and fixture. The mapping and installer live in `src/storybook/installStory.ts`.

| Toolbar global | Values            | Maps to                                                   |
| -------------- | ----------------- | --------------------------------------------------------- |
| `layout`       | `wide`, `compact` | `LayoutMode` passed to the fake bridge and the shell      |
| `input`        | `mouse`           | `{ touch: false, hover: true, pointer: "fine" }`          |
| `input`        | `touch`           | `{ touch: true, hover: false, pointer: "coarse" }`        |
| `input`        | `hybrid`          | `{ touch: true, hover: true, pointer: "fine" }`           |
| `host`         | `desktop`         | `defaultHostCapabilities("desktop")`, bridge kind `tauri` |
| `host`         | `mobile`          | `defaultHostCapabilities("mobile")`, bridge kind `web`    |
| `host`         | `web`             | `defaultHostCapabilities("web")`, bridge kind `web`       |
| `theme`        | `dark`, `light`   | `data-theme` on `<html>` and the stored theme choice      |

The axes are independent. A wide tablet is `layout: wide` with `input: touch` and `host: mobile`;
a compact browser can use `input: mouse` with `host: web`. Never infer one axis from another,
and never make a story per axis combination; use the toolbar.

## Viewport frame

The `layout` global controls the review frame as well as the shell. `wide` stories fill the
Storybook preview like the desktop window. `compact` stories render inside a centered phone
frame with a 360 × 780 CSS px screen (Samsung Galaxy S25) and a rounded border. The frame lives
in the `preview.tsx` decorator and `.storybook/storybook.css`; it does not change the three
toolbar axes or the light/dark tokens.

## Archived session example

The fixture has one conversation (id 7, “First”) with `hidden: true`, which the product calls
archived.

- `Screens/Console/Rail` — `Rail: Archived session — Archived 1, no archived row`: rail open,
  archived filter off. The rail shows `Archived 1` and no archived row (with this single fixture it
  also shows `No sessions yet`); the transcript and title still show the archived conversation
  because it is the active conversation.
- `Screens/Console/Rail` — `Rail: Archived filter on — archived row and Unarchive`: play clicks the
  real `hidden-filter` control; the rail or compact sessions screen shows the Archived section, the
  “First” row and `Unarchive`.
- `Screens/Console/Rail` — `Rail: Closed — session exists, only expand control`: a normal visible
  session with `acornd.ui.railCollapsed` set; the rail is collapsed to the expand control.

## Checks and preview

- Preview the catalogue with `cd frontend && npm run storybook`.
- Build the static catalogue with `cd frontend && npm run build:storybook` or `make stories`.
  `make test` runs `make stories`, and CI has a `stories` job. The production `npm run build` does
  not import Storybook.
- Story files are part of the frontend checks:
  `cd frontend && npm run typecheck && npm run lint && npm run format:check && npm test`.
- `frontend/src/tests/storyCatalogue.test.ts` checks that every story file matches the folder and
  title tree and that no title + story-name pair is duplicated. Storybook also fails the build on
  a broken story import or compile.
- Playwright journeys and dark/light visual snapshots under `frontend/tests` remain the behaviour
  proof for shipped screen states (standards T14). Component variants and feature stories are
  covered by Storybook.

## No legacy HTML mocks

There is no HTML mock surface. The old static HTML mock gallery and its server were removed; do
not add HTML mocks, static mock pages, or a separate mock server. Every new or changed UI screen,
state or proposed mock is a Storybook story under `frontend/src/stories/` following this file.
