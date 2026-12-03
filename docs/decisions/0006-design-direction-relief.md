# 0006. Design direction B, "Relief"

- Date: 2026-11-26
- Status: Accepted

## Context
The first UI read as a generic dashboard. A design sprint compared three
directions as mockups on real map data: A Chart, B Relief, C Words.

## Decision
- Direction B, Relief: an atlas of what you know; the unknown stays dark, the
  known is lit. Fine contours (variant V1), kept calm.
- Type: Hanken Grotesk with IBM Plex Mono, bundled from npm.
- Two palettes, Chart (default) and Graphite, each in light and dark.
- Mastery is shown with light, not hue; domains are told apart by place and name.
- Control language: one filled, pressable button per screen; every other action
  is a word. Chrome such as the Key stays folded until asked.
- `docs/DESIGN.md` is the source of truth; new UI uses only the tokens in
  `app/src/styles/tokens.css` and the components on the `/design` page.

## Alternatives considered
- A, Chart: clear but cold. C, Words: calm but loses the map.
- Variants V2 (light only) and V3 (cut layers) were rejected.

## Consequences
- New components are added to `/design` first.
- A final design pass before release refines, not replaces, this direction.
