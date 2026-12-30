# Storybook catalogue

Storybook is the review surface for UI mocks and screen states. It runs on Vite inside `frontend/`
as a dev dependency only; the production bundle does not import it.

```bash
cd frontend
npm run storybook        # dev server on 127.0.0.1:6006
npm run build:storybook  # static build in frontend/storybook-static/
```

## Sidebar groups

- **Changes** — proposed mocks under review. A mock uses the real React components, not a
  lookalike copy. Only genuinely proposed, not-yet-shipped states live here; remove the group
  when there are none.
- **Screens** — shipped screens and their states. When a proposed mock ships, move its story here
  and remove the old story/component. Never keep both for the same state.

One story is one state. Do not add a story per mode; switch modes with the toolbar globals.

## Naming and visible-state rules

- Title shape: `Screens/<Area>/<State>`, or `Changes/<Area>/<State>` for proposed mocks. Deeper
  groups are allowed, for example `Screens/Console/Hidden session`.
- Export names are PascalCase; `name` is the plain visible state phrase.
- **One story = one state.** A mode is a toolbar choice, not a story.
- **The name must match visible pixels.** A reviewer must see what the name says without reading
  source: state text or a control in the screen (error sentence, `Loading…`, `No sessions yet`,
  `Hidden 1`, `Restore`, `Retry`, `Restart pending`), or a clearly visible absence/change
  (`Rail closed — only expand control`, `Rail hides session — Hidden 1, no hidden row`).
- **One condition per story unless the name names both.** Do not combine hidden filter and closed
  rail in one catch-all story.
- **No “Default” as the only state.** Name the base state instead, for example
  `Session open — transcript and composer`.
- **Error, loading, empty, hidden and closed states name the visible cue**, for example
  `Gateway offline — No answer, Retry and Gateways…`, `Workspace opening — attaching`,
  `Sessions empty — No sessions yet`, `Filter on — hidden row and Restore`.
- **No two stories with different names may look identical.** If the only difference is a mode
  combination, that is the toolbar. If two states really look the same, merge them or make the
  state visible in the UI.
- Do not add explanatory reviewer text inside product UI. The story name and docs carry the
  explanation; components keep only product words.

### Hidden session example

The fixture has one conversation (id 7, “First”) with `hidden: true`.

- `Screens/Console/Hidden session / Rail hides session — Hidden 1, no hidden row` — rail open,
  hidden filter off. The rail shows `Hidden 1` and no hidden row (with this single hidden fixture
  it also shows `No sessions yet`); the transcript and title still show the hidden conversation
  because it is the active conversation.
- `Screens/Console/Hidden session / Filter on — hidden row and Restore` — play clicks the real
  `hidden-filter` control; the rail or compact sessions screen shows the Hidden section, the
  “First” row and `Restore`.
- `Screens/Console/Rail / Closed — session exists, only expand control` — a normal visible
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
