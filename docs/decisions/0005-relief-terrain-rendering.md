# 0005. The map's relief is a height field drawn from cached bitmaps

- Date: 2026-11-26
- Status: Accepted; the drawing is superseded by [0025](0025-relief-on-the-gpu.md) where the GPU is available

## Context
Design direction B draws knowledge as terrain: known areas rise and are lit.
Stroking contour lines every frame gave about 15 fps, and dragging a topic must
feel live.

## Decision
- Topic positions and levels produce a height field, traced into contour lines
  (at most about nine levels).
- At map scale the lines are kept in 512 px tiles; up close (fewer than about
  18,000 cells in view) they are drawn live from the field. The glow is drawn
  directly every frame. No large bitmap is rebuilt during a drag.
- Nodes are drawn from cached sprites; only prerequisite links take part in the
  physics; cross-domain lines appear only for the topic in focus.

## Alternatives considered
- WebGL rendering: more code and a second renderer to maintain; revisit if the
  baseline (physics, labels) stops being the bottleneck.
- Pre-rendered static terrain: breaks when topics move.

## Consequences
- 60 fps at 1440x900 on the GPU; about 45 to 50 fps at 1920x1080 double
  density while dragging, where the remaining cost is physics and labels.
- Overlapping lines in dense clusters are a known issue to fix in the field,
  not by adding layers.
