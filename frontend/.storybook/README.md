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
  lookalike copy.
- **Screens** — shipped screens and their states. When a proposed mock ships, move its story here
  and remove the duplicate mock component if one exists.

One story is one state. Do not add a story per mode; switch modes with the toolbar globals.

## Toolbar axes

The decorator in `preview.tsx` maps the toolbar globals to the app's capability records and fake
bridge. The mapping lives in `src/storybook/consoleStory.ts`.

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

## Story data

The console stories render the real `App` component with `createPreviewBridge` and data from
`fixtures/wire/state.json` and `desktop/testdata/view.json`. Frame states (`empty`, `opening`,
`offline`, `hidden`) are variants of those fixtures. Do not invent counts, paths or history.

A story chooses a frame with `parameters: { consoleFrame: "empty" }` (default is `"default"`).
