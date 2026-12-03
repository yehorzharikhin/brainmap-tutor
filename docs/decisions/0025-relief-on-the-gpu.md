# 0025. The relief is drawn by the GPU; the 2D tiles stay as the fallback

- Date: 2026-11-29
- Status: Accepted (supersedes the drawing part of 0005)

## Context
On a double-density screen the map ran at about 34 fps once zoomed in, even
when nothing moved: stroking thousands of small contour segments every frame
was the whole cost (34 fps with them, 60 without). Zoomed out, the tiles of
0005 made the land jump: a whole-map picture stood in while zooming and after
a drag. Dense, well-known areas carried a stack of up to nine rings, and the
pencil outline of covered ground ran right beside the coastline of known
ground (S-252).

## Decision
- One `HeightField` (`app/src/graph/relief.ts`) keeps the two fields (known
  land, covered ground) on a 10-unit grid and moves only the contribution of
  topics that moved. With the GPU every move is followed every frame.
- `GlRelief` sends the fields as one small two-channel half-float texture
  (only the changed blocks after the first upload) and draws the relief in one
  full-screen shader pass on its own canvas under the map: a cubic B-spline
  through the grid (smooth at any zoom, no steps while a topic moves), the
  glow, and the lines as anti-aliased isolines of constant screen width.
  Nothing is drawn when neither the land nor the view changed.
- Five contour levels. Each line above the coastline fades out where the next
  would come closer than 7 screen pixels or 14 map units, and the upper ones
  fade out as you zoom in, so zooming never adds lines. Lines that meet do not
  add up. The pencil outline gives way where the coastline runs beside it.
- Without WebGL2, or where it is emulated on the CPU (SwiftShader, llvmpipe:
  slower than 2D there), the tiles of 0005 draw the same field with the same
  levels. A context the GPU takes back, or a GPU draw that throws, hands the
  relief to the tiles in that same frame, for as long as the map stays open.

## Alternatives considered
- Caching the zoomed-in lines in tiles: keeps the CPU tracing and the
  stand-in picture while zooming, which is what made the land jump.
- WebGL for the whole map (points, names): far more code for little gain; the
  points and names cost about 2 ms a frame.

## Consequences
- 60 fps at 2880x1800 on an integrated GPU (Iris Xe) idle, zooming and
  dragging, zoomed out and in; before, 34 fps zoomed in. `scripts/fps.mjs`
  measures it.
- Two renderers of one field; the 2D one is what headless test browsers use,
  so the browser tests cover it and `scripts/fps.mjs GPU=1` covers the GPU.
  `e2e/relief-fallback.spec.ts` turns WebGL off, and makes it fail mid-way on
  the headless browser's software GL; `__reliefStats.gpu` names the live one.
