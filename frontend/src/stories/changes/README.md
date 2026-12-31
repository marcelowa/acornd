# Changes

Proposed mocks that have not shipped yet live in this folder under `Changes/<Area>/<State>`.
They use the real React components and screens; never add a lookalike or preview copy.

- Keep titles under `Changes/`. Follow the same naming and visible-state rules as the rest of
  the catalogue: one state per story, a prefix that groups sub-states, and a name that matches
  the visible pixels.
- No placeholder stories. If there are no proposed mocks, this folder contains only this README
  and the Changes group does not appear in the Storybook sidebar.
- When a proposed mock ships, move it into the matching folder and title:
    - component variant -> `src/stories/components/<Component>.stories.tsx` with title
      `Components/<Component>`;
    - screen state -> `src/stories/screens/<Screen>/...` with title `Screens/<Screen>` or
      `Screens/<Screen>/<Subarea>`;
    - cross-screen or standalone feature -> `src/stories/features/<Feature>/...` with title
      `Features/<Feature>`.
- Update the title and story name to the shipped folder/prefix rules, remove the old Changes
  story, and do not keep both the proposed and shipped story for the same state. Remove any
  component or helper that no longer serves another story.
