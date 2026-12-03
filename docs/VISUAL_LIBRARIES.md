# Visual libraries looked at for mini-labs (S-156)

The owner asked for bigger, sandbox-style visuals and for a look at existing
projects before building. This note records what was considered, what was
borrowed as an idea, and the licences. **Nothing here was added as a
dependency.** The licences are as known to the author of this note at the
time of writing, from each project's repository; re-read the licence file
before adopting any of them.

## What Brain needs
A visual in Brain is a JSON spec the tutor writes and the app checks and
draws (ADR 0012, 0014): nothing a model writes runs as code, formulas go
through Brain's own small evaluator, and every kind follows the app's tokens
and both themes. A library is only useful if it can live under that
contract.

## Looked at

| Project | What it is | Licence | Verdict |
|---|---|---|---|
| Mafs | React components for interactive maths (movable points, plots, vectors) | MIT | Closest in spirit. Idea borrowed: movable points as the one interaction, everything else derived from them. Not added: its own styling and coordinate system would sit beside Brain's, for about what 250 lines of SVG do here. |
| JSXGraph | Dynamic geometry and function plotting | LGPL-3.0 or MIT (dual) | Idea borrowed: constructions that depend on points (midpoint, projection, circle through). Too large an API to expose safely through a model-written spec. |
| p5.js | Creative coding, sketches | LGPL-2.1 | A sketch is code. Running model-written code is what Brain's contract rules out. |
| Matter.js | 2D rigid-body physics | MIT | A candidate for a later "physics lab" kind (collisions, constraints). Brain's sim-sandbox already covers particles under simple rules. |
| D3 (d3-force is already used for the map) | Data-driven documents | ISC | Used where it already is. Its scales and shapes are not needed for one SVG plane. |
| Observable Plot | Concise charts | ISC | Charts, not manipulation. Brain's plot lab covers this. |
| function-plot | Function plotter on D3 | MIT | Plot lab already does it with pan, zoom and trace. |
| Three.js | 3D rendering | MIT | A candidate if 3D scenes grow beyond the current SVG scene (orbit, depth sort). Heavy for today's needs. |
| PhET simulations | Finished science and maths simulations | GPL-3.0 for the sims; several of their libraries are MIT | Finished products, not building blocks; GPL would bind Brain. Their design lesson is kept: one idea per sim, direct manipulation, an implicit goal. |
| GeoGebra | Dynamic mathematics apps | Its own licence, free for non-commercial use | Not open for any use; could be linked to, not embedded. |
| Desmos API | Graphing calculator embed | Proprietary, needs a key | Not local-first. |
| Manim | Programmatic maths animation (video) | MIT | Renders video offline; no interaction. Stays an idea for exported explainers (S-88). |
| Excalidraw, Rough.js | Hand-drawn diagrams | MIT | Brain's sketch style already gives the hand-drawn look with one SVG filter. |

## What was built
The `mini-lab` kind (`core/src/visuals/schema.ts` `MiniLabSchema`,
`app/src/visuals/MiniLabFigure.tsx`): a plane with one to six points to
drag, shapes built on them (segment, vector, line, circle, polygon, curve,
computed point), readouts, derived values and an optional goal. Points move
by pointer or arrow keys. It is larger than the other kinds and is chosen by
the tutor when doing beats watching.

## If a library is adopted later
- MIT and ISC are compatible with Brain's MIT licence. LGPL (JSXGraph under
  its LGPL option, p5.js) is usable as an unmodified dependency but adds
  obligations; GPL (PhET sims) and non-commercial licences are not.
- It must draw from `tokens.css`, work in light and dark, respect reduced
  motion, and accept data, not code, from the tutor.
