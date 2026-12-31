# Storybook catalogue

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
  components/<Component>.stories.tsx     # Components/<Component>
  screens/<Screen>/<Subarea>.stories.tsx # Screens/<Screen> or Screens/<Screen>/<Subarea>
  features/<Feature>/<Feature>.stories.tsx # Features/<Feature>
  changes/README.md                      # Changes/<Area>/<State> when mocks are proposed
```

Shared foundation helpers stay in `frontend/src/storybook/`: `installStory.ts`, `fakeGateway.ts`,
`fixtures.ts`, `wireFixtures.ts`, `mobileFixture.ts`, `mobileHarness.tsx` and `play.ts`.
Story-local helpers and fixtures live next to the stories they serve.

### Components

- One file per real component: `components/<Component>.stories.tsx`, title
  `Components/<Component>`.
- Show meaningful variants and states in that file, for example `Primary`, `Secondary`,
  `Disabled`, or a group prefix such as `Icon: Left`.
- Do not repeat the component name in story names, and do not make stories per toolbar axis.
  Component stories test the component itself; keep toolbar axes out of them.

### Screens

- One folder per screen under `screens/<Screen>/`.
- Every state of a screen lives in its folder. Large screens split into subarea files, for
  example `Settings/Defaults.stories.tsx`, `Settings/Models.stories.tsx`,
  `Settings/People.stories.tsx`, `Console/Rail.stories.tsx` and `Console/Overlays.stories.tsx`.
- Title is `Screens/<Screen>` or `Screens/<Screen>/<Subarea>`. Onboarding steps may be split by
  step under `Onboarding/`.

### Features

- Cross-screen features and standalone feature surfaces live under `features/<Feature>/` with
  title `Features/<Feature>`.
- Current features include Composer, Transcript, Markdown, Palette, Shortcuts, ProviderLogin,
  SecretRequest and StepUp.
- A shared dialog or flow that can open from more than one screen belongs here, not copied into
  each screen folder.

### Changes

- Proposed mocks that have not shipped live under `Changes/<Area>/<State>`.
- A mock uses the real React components, not a lookalike copy. Only genuinely proposed,
  not-yet-shipped states live here; there are no placeholder stories.
- When a proposed mock ships, move its story to the matching `components/`, `screens/` or
  `features/` folder, rename its title and story name to the shipped tree/prefix rules, and
  delete the old story/component. Never keep both for the same state.
- See `src/stories/changes/README.md` for the move and cleanup rules.

## Naming and visible-state rules

- Export names are PascalCase. Story `name` is the plain visible state phrase.
- **Folder and title tree match.** Use `Components/...`, `Screens/...`, `Features/...` or
  `Changes/...` with the same segments as the folders.
- **Prefix sub-states so they group and sort together.** Put a short prefix before `:`, for
  example `Rail: Running`, `Rail: Hidden filter on`, `Rail: Closed`, `Models: Loading`,
  `Models: Error — Retry`, `Login: Outcome success`.
- **One story = one state.** A mode is a toolbar choice, not a story.
- **The name must match visible pixels.** A reviewer must see what the name says without reading
  source: state text or a control in the screen (error sentence, `Loading…`, `No sessions yet`,
  `Hidden 1`, `Restore`, `Retry`, `Restart pending`), or a clearly visible absence/change
  (`Rail: Closed — session exists, only expand control`, `Rail: Hidden session — Hidden 1, no
  hidden row`).
- **One condition per story unless the name names both.** Do not combine hidden filter and closed
  rail in one catch-all story.
- **No “Default” as the only state.** Name the base state instead.
- **Error, loading, empty, hidden and closed states name the visible cue**, for example
  `Gateway offline — No answer, Retry and Gateways…`, `Workspace opening — attaching`,
  `Sessions empty — No sessions yet`, `Rail: Hidden filter on — hidden row and Restore`.
- **No two stories with different names may look identical.** If the only difference is a mode
  combination, that is the toolbar. If two states really look the same, merge them or make the
  state visible in the UI.
- Do not add explanatory reviewer text inside product UI. The story name and docs carry the
  explanation; components keep only product words.

### Component-vs-screen rule

- A **component** story mounts the real component with its local state only, under
  `components/<Component>.stories.tsx`. It has no screen fixture and no toolbar-axis stories.
- A **screen** story mounts the real shell at a real route with the screen's fixture and owns
  every state of that route under `screens/<Screen>/`. If the real screen changes with compact,
  wide, host or input, the story may respond to toolbar globals, but the mode itself is not a
  separate story.
- A **feature** story covers a surface or flow shared across screens, or a standalone feature,
  under `features/<Feature>/`.
- If state belongs to one screen route and its fixture, keep it in that screen folder. If it is a
  cross-screen flow or reusable feature surface, put it in `features/`.

### Duplication rule

- Keep one story per state and one component story file per real component. Do not duplicate a
  story, component or screen to create a lookalike.
- Do not keep a proposed Changes story and its shipped copy at the same time; move it and remove
  the old one.
- Do not copy a fixture/helper into a folder that does not use it. Shared foundation code stays
  in `src/storybook/`; story-local data stays next to the story folder it serves.

### Hidden session example

The fixture has one conversation (id 7, “First”) with `hidden: true`.

- `Screens/Console/Rail` — `Rail: Hidden session — Hidden 1, no hidden row`: rail open, hidden
  filter off. The rail shows `Hidden 1` and no hidden row (with this single hidden fixture it
  also shows `No sessions yet`); the transcript and title still show the hidden conversation
  because it is the active conversation.
- `Screens/Console/Rail` — `Rail: Hidden filter on — hidden row and Restore`: play clicks the real
  `hidden-filter` control; the rail or compact sessions screen shows the Hidden section, the
  “First” row and `Restore`.
- `Screens/Console/Rail` — `Rail: Closed — session exists, only expand control`: a normal visible
  session with `acornd.ui.railCollapsed` set; the rail is collapsed to the expand control.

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
a compact browser can use `input: mouse` with `host: web`.

## Viewport frame

The `layout` global controls the review frame as well as the shell. `wide` stories fill the
Storybook preview like the desktop window. `compact` stories render inside a centered phone
frame with a 360 × 780 CSS px screen (Samsung Galaxy S25) and a rounded border. The frame lives
in the `preview.tsx` decorator and `.storybook/storybook.css`; it does not change the three
toolbar axes or the light/dark tokens.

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

- **Fixtures** (`src/storybook/fixtures.ts`) come from `fixtures/wire/state.json`,
  `fixtures/wire/frames.json`, `fixtures/wire/commands.json`, `desktop/testdata/view.json` and the
  existing fake gateway test defaults. `fixtureCatalog` lists the named presets. Do not invent
  paths, counts or history; create story variants as modifications of the fixture shapes.
- **One fake gateway source** (`src/storybook/fakeGateway.ts`) is shared by Storybook and
  `tests/journeys/fake-gateway.ts`. It supports per-method `overrides` (`delayMs`, `gate`, `error`,
  `empty`), scripted provider auth and secret stream events, session probe state, gateway store
  outcomes/switch/check delays, and the mobile saved-gateway/native probe fixture.
- **Route and storage harness** saves and restores the Storybook URL, seeds `acornd.ui.theme`,
  `acornd.ui.workspace`, the gateway store and any `storage` entries, and clears `acornd.*` keys
  between stories.
- **Play helpers** (`src/storybook/play.ts`): use `clickTestId`, `waitForTestId` and
  `waitForAnyTestId` to open real controls or overlays through their `data-testid`; do not add
  story-only production state hooks. Wait for the loaded base state before clicking a control that
  a workspace switch resets.
- **Mobile harness** (`src/storybook/mobileHarness.tsx`): use
  `parameters.storybook.mobile = { list, down }` plus `MobileGatewaySetupStory` or
  `MobileGatewaysStory` to mount the real native screens with a stubbed invoke/fetch fixture. This
  is a story surface, not a fourth toolbar axis.
