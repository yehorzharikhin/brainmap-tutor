# 0026. A theme is a palette, a mode and an optional scene

- Date: 2026-11-29
- Status: Accepted

## Context
The owner chose a set of twelve themes: six still ones and an animated twin
for each. Four of the still ones already exist and are the owner's frozen
defaults (Phase 7): the chart palette (Warm dark, Warm light) and graphite
(Black, White), carried on `<html>` as `data-theme` (the mode) and
`data-palette`. Every stylesheet rule that differs by mode keys on
`[data-theme='light']`, the canvas reads the mode as `palette.name === 'dark'`,
and learners have `brain.theme` and `brain.palette` saved in their browsers.

## Decision
- Six still themes are three palettes, each in two modes
  (`app/src/lib/themes.ts` `THEMES`, `themeOf`, `sceneFor`):

  | Theme | palette | mode | animated twin |
  |---|---|---|---|
  | Warm light | chart | light | Paper (`paper`) |
  | Warm dark | chart | dark | Pencil space (`space`) |
  | White | graphite | light | Sea (`sea`) |
  | Black | graphite | dark | Dark mirrors (`mirrors`) |
  | Lime | earth | light | Grass (`grass`) |
  | Brown | earth | dark | Wood (`wood`) |

- The DOM keeps `data-theme` and `data-palette` as they were and gains
  `data-scene`. The sun and moon flip the mode inside the current palette.
- An animated scene is an optional layer over a still theme: `data-scene` is
  set only when the learner turned animation on (`brain.animated`) and the
  system does not ask for reduced motion; otherwise the still twin shows. The
  boot script in `index.html` applies the same rule before first paint.
- An animated theme runs Calm or Lively: `MotionLevel` `low` or `high`
  (`brain.motion`, default `high`), carried as `data-motion` whenever
  `data-scene` is set.
- Only built scenes are offered and drawn: `SCENES_READY` in
  `lib/themes.ts` (empty until the first scene ships; the boot script keeps
  the same list). Saved as animated with the scene not built, the still twin
  shows. Settings → Theme is `components/ThemePicker.tsx`: the six still
  themes, each one's twin under it once ready.
- The earth palette sets its full colour set in its own blocks of
  `tokens.css`; it inherits nothing of the orange accent.
- `app/test/tokens.test.ts` locks every colour the four defaults render
  with; changing one needs the owner's OK.

## Alternatives considered
- One `data-theme` with twelve values: every `[data-theme='light']` rule and
  the canvas's mode test would have to list the light themes, and saved
  settings would need a migration.
- Scenes as separate themes with their own tokens: twelve token sets to keep
  in step instead of six, for layers that draw over the same colours.

## Consequences
- A new palette is two token blocks and two rows in `THEMES`; nothing that
  keys on the mode changes.
- A rule that assumed the accent is orange or light-mode button text is dark
  needs an earth exception (Lime's primary button uses `--accent-ink`).
- No scene draws anything yet: `data-scene` and `data-motion` are only the
  hooks. A scene that ships adds itself to `SCENES_READY` (and the boot
  script's list); the picker then shows its tile.
