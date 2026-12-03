# 0017. Linked panels, four more kinds, and a hand-drawn style

- Date: 2026-11-27
- Status: Accepted (extends 0012 and 0014)

## Context
One small figure at a time cannot show a connection: the code that runs and
the memory it touches, a formula and its plot. Some common subjects had no
fitting kind (protocols and parsers, pipelines and schedules, many-body
systems, systems at nested scales), and every figure looked exact even when
the point was a first rough picture (S-68, S-70; SPEC A22).

## Decision
- **Composite** is a kind whose `panels` are full specs of the other kinds
  (two or three, never nested). Its `params` are shared: they are merged into
  every panel that takes sliders, before checking and drawing, and a panel may
  not redefine one. One player steps every stepped panel; each stops at its
  own last step, so steps should mean the same thing in each panel. Panels
  stack by default; `layout: "row"` puts two small ones side by side.
- **Four kinds**, each a schema, plain-words checks, a pure solver in core and a
  figure in the app: `state-machine` (a deterministic run over an input,
  stuck when no transition matches, accepted or rejected at the end; event
  labels like "rcv SYN / send ACK"), `timeline` (lanes and spans with tones,
  marks, a cursor that steps time), `sim-sandbox` (bodies from init formulas,
  accelerations from rule formulas over x y vx vy i n t cx cy and the sliders,
  semi-implicit Euler, bounce / wrap edges; a fixed `rnd(k)` keeps it
  deterministic), `zoom-stack` (levels of parts, one part opening the next).
- **Sketch** is a `style` on any spec or panel, drawn with one seeded SVG
  displacement filter over the figure and the hand face (`--font-hand`,
  Caveat, bundled). It reuses each kind's own drawing, so every kind, and a
  composite mixing a sketched and a precise panel, gets it for free.

## Consequences
- 13 kinds; the prompt grew by about 900 tokens (cached).
- The sketch filter is applied per figure; an animated figure redraws it each
  frame (small figures; fine in tests, watch on slow machines).
- The other §9.2 kinds (concept map, trade-off matrix, cycle loop, molecule)
  stay in Later.
