# 0014. Six visual kinds drawn by the app, and visuals that learn what works

- Date: 2026-11-27
- Status: Accepted (extends 0012)

## Context
The tutor needs more than graphs, arrays and plots to explain things: models
with parameters, algorithms run line by line, flows with limits, bytes and
cache lines, geometry in space. These have to work with any model (0008),
look like Brain in both modes, stay safe to render, and stream into the Learn
screen without stuttering. Some kinds will help a learner more than others,
and that differs between subjects (SPEC A3).

## Decision
- Six more kinds in the same JSON-spec contract (0012): `explorable`,
  `plot-lab` (the 4B `plot`, grown; `plot` is still read as an alias),
  `stepper`, `system-flow`, `memory-layout`, `scene-3d`. Schemas, checks,
  samples and the prompt text live together in `core/src/visuals/`.
- Formulas are plain arithmetic over the names a spec declares (its sliders,
  `x`, `y`, `t`): `compileFormula` in core. No `eval`, no property access, no
  names the spec did not declare.
- The work that is maths, not drawing, is pure and tested in core: throughput by
  progressive filling and the limiting link (`solveFlow`), C struct layout and
  a per-core cache with write-invalidate (`placeLayout`, `simulateAccesses`),
  frames and parent chains in 3D (`resolveScene`), stepper state
  (`stepperAt`).
- The app draws everything in SVG with tokens, including 3D (an orbit camera,
  depth-sorted faces shaded by their angle to the light). No 3D or charting
  library: the look stays Brain's, the bundle stays small, and specs stay
  small enough for any model to write.
- A visual's block is memoised on its source, so streaming text around a
  finished visual never redraws it.
- Learning what works (A3): a four-way verdict line under every visual
  (helped, didn't help, too much, too simple), stored per visual in
  `visual_feedback` and exported with the learner's state. `rankVisuals` scores
  each kind per domain, shrinking domain evidence toward the learner's overall
  view of the kind so one rating cannot flip a ranking. The learner's own
  overrides (prefer, off) always win. The tutor reads the ranking in words in
  its context. About one turn in five, a note suggests a kind with little
  evidence, so the ranking does not freeze. A visual that fails to draw is
  reported to the model on the next turn. `rate_visual` lets the tutor record
  a verdict the learner says in words.

## Alternatives considered
- three.js or a plotting library: heavier, harder to theme, and it invites
  specs shaped by a library rather than by the concept.
- Model-written code for explorables: unsafe and inconsistent (see 0012).
- Random exploration decided by the model: models are poor at randomness; the
  server rolls instead and names the kind.

## Consequences
- A new kind is: schema, checks and a prompt line in `core/src/visuals/`, a
  sample in `samples.ts` (tested to parse), a figure registered in
  `FIGURES` (`app/src/visuals/Visual.tsx`), and its states on `/design`.
- The prompt grows with each kind (about 1.2k tokens now); it is cached.
- 3D is wireframe and flat-shaded only; molecules, lighting and large meshes
  would need a library later (`molecule-3d` is in Later).
- Preferences are per domain; a course lens (S-51) could add a finer scope.
