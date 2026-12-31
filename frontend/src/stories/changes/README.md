# Changes

Proposed mocks that have not shipped yet live in this folder under
`Changes/<Area>/<State>`. They use the real React components and screens; never add a
lookalike or preview copy.

Follow the naming, visible-state, product-copy and promotion rules in
[`frontend/.storybook/README.md`](../../../.storybook/README.md), including its
[Changes section](../../../.storybook/README.md#changes) and
[naming rules](../../../.storybook/README.md#naming-and-visible-state-rules).

- Keep titles under `Changes/`.
- No placeholder stories. If there are no proposed mocks, this folder contains only this README
  and the Changes group does not appear in the Storybook sidebar.
- When a proposed mock ships, follow the promotion steps in the README: move it into the matching
  `components/`, `screens/` or `features/` folder and title, update the story name to the shipped
  prefix rules, and delete the old Changes story and any helper it alone used. Never keep both the
  proposed and shipped story for the same state.
