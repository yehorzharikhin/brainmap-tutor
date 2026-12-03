# 0029. An animated scene is a lazy module on the map's GPU path

- Date: 2026-11-29
- Status: Accepted (builds on 0025 and 0026)

## Context
ADR 0026 gave every still theme an animated twin (`data-scene`, `data-motion`,
`SCENES_READY`) but drew nothing. The six twins were designed as standalone
prototypes on a shared harness: a ground shader over the land's height field
with a disturbance texture, an under layer and a top layer of 2D canvas,
agents on a schedule, one eased motion level, a click answer. Paper is the
first; five more (Pencil space, Sea, Dark mirrors, Grass, Wood) follow, each
ported by its own agent in parallel. The owner's rules bind all of them: no
jitter or boil anywhere; main fly-bys a surprise (at Lively about once a minute,
since the owner found the first pace too empty; at Calm rare); small agents visit
rather than stay; weak ground always clearly visible with a smooth step known,
weak, background; no dot blends into the ground; the other screens adapt
quietly; 60 fps at the owner's window (1853x1081 at 2x) and at 1440x900.

## Decision
**A scene is one folder and one registry line.** `app/src/scenes/<id>/index.ts`
default-exports a `Scene` (`app/src/scenes/types.ts`); `scenes/registry.ts`
lists it as `<id>: () => import('./<id>'),`. That line makes it built:
`SCENES_READY` is the registry's keys, and `app/scenes-ready.mjs` (a Vite
plugin) writes the same list into the boot script of `index.html`; a test
checks both. The module, the runtime and the ground code load only while the
scene is active, so the first-load bundle does not grow.

**The contract follows the prototypes' `Proto.theme({...})`**, so a port is
mostly mechanical: `fragment` (GLSL defining `vec3 ground(vec2 map, vec2
css)`), `colors`, `uniforms`, `textures`, `decay`, `stillHz`,
`pointerUniform`, `agents`, `init`, `frame`, `motion`, `drawPoint`,
`spriteVariants`, `drawAgent`, `drawBackdrop`, `tap`, `halo`, plus `pointHalo`
and `backdrop` (below). What differs from the prototypes:

| Prototype | App |
|---|---|
| `Proto.theme({ id, name, palette, ... })` | `const scene: Scene = { id, ... }; export default scene;` The twin's palette is the still theme's (`THEMES`), its colours the tokens. |
| `marksHz`, `uBoil`, `info.seed` | Gone: nothing boils. |
| A kind's `low` / `high` for `flyby` | Ignored: `schedule.ts` times the main fly-by. Small kinds: `high` only, and only during a visit; `low` ignored (nothing small at Calm). |
| The main fly-by always redrew the ground | Only a kind with `ground: true` does (set it when the shader reads `uFly`/`uFlyPos` or the kind's own uniforms). Stamps, `animate`, `set` and the easing level redraw it as before. |
| `drawPoint(ctx, topic, x, y, size, info)` | `drawPoint(ctx, x, y, size, info)`, always drawn once per look into a sprite and stamped. `info.alpha` is the strength to draw at inside the sprite; return false to leave that kind to the app (do it for `speck`: a plain disc costs a fifth of a stamp). |
| `drawFlyby` (old style) | Not supported: use `agents` and `drawAgent`. |
| `Proto.softShadow`, `Proto.washLabels` | `import { softShadow, washLabels } from '../draw'` (also `api.softShadow`, `api.washLabels`). |
| `Proto.LEVELS`, `Proto.field.spline` | `import { LEVELS } from '../../graph/relief'`; `api.field.spline` / `at` / `box`. |
| `api.map` (`data.js`) | `api.map.topics` (`id x y level r fog c edge`, live) and `api.map.regions` (`id x y r domainId`); no titles, labels or saved view. |
| `api.cam.fit` | The scale that fits the whole map in the current window (40 px margins), taken at start. |
| `view.labels` in `drawBackdrop` | Same shape (`kind text x y w h`, the centre in CSS px). |
| GLSL prelude | Same uniforms and helpers (`field rate fieldGrad isoline(G) contourLine contours groundValue groundLine(G) hash noise fbm noiseTex disturb`), plus `uDim` (the map dims while a topic is in focus: the runtime mixes the ground towards `uBg`) and `terrain(f)`. `noiseTex` is the same paper noise (`lib/grain.ts`). |

**Layers on the map** (`GraphCanvas`), bottom up: the ground (`.map-relief`:
`GlRelief` hands its WebGL2 context and field texture to the scene's
`SceneGround`, `scenes/ground.ts`, which draws one opaque full-screen pass after
a tiny disturbance pass; the relief's own program returns when the scene
leaves); the backdrop layer (`drawBackdrop`, redrawn only when the view, the
land or the names change); the under layer (shadows, trails, wakes, small
agents: `view.under`); the app's own canvas (points and names; a scene may
restyle points with `drawPoint` and set the names' `halo`); the top layer (the
main fly-by's body only: `ctx` in `drawAgent`, opaque, small). The under and
top layers are hidden while no agent lives and shown, and warmed, 1.5 s before
one is due.

**The runtime** (`scenes/runtime.ts`, `SceneRuntime`) is stepped at the start
of each map frame (`GraphCanvas` `onRenderFramePre`), on that frame's camera,
before the ground is drawn: the scene clock, the eased level, the schedule,
the agents (fade 1 s in at birth, 1 s out when the level no longer allows
them), `frame`, then the two layers. `scenes/host.ts` follows `data-scene` and
`data-motion` on `<html>` and loads it. Agents' positions and angles come from
the continuous scene clock every frame (`path.at(t)`), never stepped. An agent lives in map units: a zoom or a
pan never ends, restarts or moves it (anything it measures in px, a step, a look-ahead, a tail, is px of the zoom
it began at; zoomed in, it may leave the view and is still on its way when the view comes back out). Only planning
for the next one may restart on a view change.

**Motion:** one eased level, 0 Calm to 1 Lively, smoothstep over
`LEVEL_EASE` (1 s), from the motion setting; an animated theme starts on
Lively (the default `brain.motion`). Scale amplitudes and densities by
`api.level` / `uMotion`; never branch on the target. A main fly-by's own marks
(the stamps it cuts or pushes, its trail, wake, curls, clippings, afterglow) are
part of it and show at full strength at both levels: `api.stamp` is not scaled
by the level. Calm differs only in how rarely things come and in having no
small agents.

**The schedule** (`scenes/schedule.ts`, every number in one place; scene
seconds, which run only while the scene is live):

| | first | then |
|---|---|---|
| Main fly-by, Lively | 15-30 s after the map opens | every 45-80 s, start to start (about once a minute) |
| Main fly-by, Calm | 720-1200 s | every 720-1200 s (12-20 min) |
| Small agents (Lively only) | a visit 20-45 s in | visits of 25-50 s after rests of 25-50 s (about half the time); inside a visit each kind follows its own `every` and `max` |

Each gap is drawn at random, so nothing feels mechanical, and start to start is
never less than 3-4 times the fly-by's own length (its walk and linger,
`FLYBY_SPACE`): a long one (Sea's boat, 45 s) gets a longer quiet, so the
screen is empty most of the time. Ten minutes of Lively, followed through the
test hook's clock: nine main fly-bys in Paper, Grass and Dark mirrors, one on
screen 30%, 23% and 17% of the time; small agents 49% (Grass) and 68% (Dark
mirrors: its motes outlive a visit). One main fly-by at a time. A level change
plans the next fly-by again from the last one at the new pace, never sooner
than 20 s from the change.

**When nothing runs.** Reduced motion (the system's; the app has no setting of
its own): no `data-scene`, no scene at all, the still twin. No WebGL2, a
CPU-emulated one, a lost context or a GPU draw that throws: the scene steps
aside for the map's life (`fail`), the relief falls back to the 2D tiles (ADR
0025), and the map is the still twin (`.map` paints the still twin's ground
over the page's backdrop). The clock stops while the tab is hidden, the window
has no focus or the map is off screen. A ground that does not move by itself
(`stillHz: 0`) is redrawn only when the land or the view changes, while the
level eases, an answer to a tap runs, a disturbance heals or a `ground: true`
agent lives.

**The two rules every scene keeps.** Weak ground: build the ground from
`terrain(f)` (x known land, y weak ground, z background; one smooth step) so
weak ground is clearly there between known land and the background. Dots: the
runtime puts every point on a thin halo (`pointHalo(palette)`, default `bg`)
before the scene's own mark.

**The other screens** keep the still twin's palette and get the scene's
`backdrop`: a tile drawn once (`scenes/backdrop.ts`), set as
`--scene-backdrop` on `<html>` and laid over the still twin's ground
(`styles/themes.css`). Nothing moves there. Keep it faint: text sits on it,
and the axe scans run on Paper too.

**Warm light's paper.** The still theme gets the sketchbook grain (tooth and
fibres, no squares, no motion) as `--paper-grain` (`lib/grain.ts`, loaded only
for the chart palette in light mode); its tokens do not change. Paper's ground
uses the same noise, so the two papers match.

**Performance rules** (measured with `scripts/fps-theme.mjs`): ~6 texture reads
and 3 `noise()` octaves in the ground, branch away work on open ground; no
`ctx.filter` in a frame (use `softShadow`); never fill one screen-sized
`Path2D` on a 2D canvas (Skia rasterises it on the CPU each frame): batch small
shapes in tiles or sprites; every `drawImage` costs ~3 microseconds, so stamp
only what needs a sprite; anything expensive to make is made once (textures,
sprites, path tables) and sliced over frames if it must be made late.
A screen-sized canvas is a GPU allocation: each frame it changes while the
compositor still holds its last ones, Chrome makes it a new buffer of its full
size until its pool holds as many as are in flight (three or four), 7-23 ms of
the GPU process each at 3706x2162 on Iris Xe. A Chrome trace of the first
fly-by (GPU process, `SharedImageStub::OnCreateSharedImage`) showed four to
seven of them in its first 100 ms, two layers starting at once: that was the
dropped frame at 2x (at 1x each costs a quarter, so it hid). Chrome also gives
a buffer or two back while a layer is hidden. So the runtime warms the layers:
shown, with a mark of the faintest strength, the under layer for
`WARM_FRAMES` frames and then the top (about one new buffer a frame), and a
ground that a fly-by redraws every frame (`ground: true`) is redrawn on those
frames too. It does so a few frames after start, once a resize has held for
`WARM_SETTLE` frames, and each time the layers are shown ahead of a fly-by or
a visit (`LAYERS_EARLY`, 1.5 s before), so an agent's first frames make no
buffer. Drawing on a hidden canvas warms nothing: it is never rasterised. A new
full-screen canvas gets the same treatment, or is not made.

**Test hook.** `window.__brainScene` (`fly(t)`, `warm()`, `clear()`,
`setClock(t)`, `freeze(on)`, `hold(on)` (the schedule starts no main fly-by:
for a test that needs a quiet map at Lively), `tap(x, y)`, `state()`, which
also says whether the layers are `warmed` at their size) exists only in
development and on a demo server with test routes (`/api/health` says `testing`), never
for learners. `e2e/scene.spec.ts` is the template for a scene's browser tests
(the headless browser's software WebGL is let through as a GPU).

## How to add a scene
1. `app/src/scenes/<id>/index.ts`: port the prototype file by the table above;
   `pointHalo`, `backdrop` and `terrain()` per the two rules.
2. One line in `scenes/registry.ts`.
3. `pnpm --filter @brain/app test` (the registry and boot list agree; add a
   contract test like Paper's in `app/test/scenes.test.ts`), a browser test
   (copy Paper's in `e2e/scene.spec.ts`), and
   `THEME=<id> MOTION=high|low W=1853 H=1081 DPR=2 node scripts/fps-theme.mjs`
   (and `W=1440 H=900 DPR=1`): 60 fps idle, in a fly-by, panning, zooming;
   `STARTS=6` (and `FLY=0`, the schedule's start off screen) for the worst
   frame gap in the two seconds after a fly-by or a visit starts.
4. Nothing else: the picker shows the tile, the boot script knows it, the
   other screens get the backdrop.

An asset too costly to make in a frame (Grass's tile of pen tufts, about half
a second at 2x) is made before the scene is handed over: `Scene.ready()`
returns a promise that `loadScene` awaits, so the runtime is created only once
it resolves and the still twin shows until then. Make the asset off the main
thread there (Grass rasterises its tile in a worker, `grass/tile.worker.ts`,
and keeps a synchronous fallback); a texture may be raw pixels (`ImageData`),
which also skips a canvas's premultiplied round trip.

## Alternatives considered
- A second WebGL canvas for the scene's ground: two contexts and two copies of
  the field texture; the relief's canvas already redraws only on change.
- Agents on the map's own canvas: it is redrawn every frame anyway, but a body
  must sit above the names, which are drawn last.
- Scenes in the main bundle: every learner would load six shaders and their
  art for the one theme they use.

## Consequences
- A port touches only its folder and one line; five can run in parallel.
- Paper holds 60 fps on an integrated GPU (Iris Xe, the full demo map) idle,
  in a fly-by, panning, wheel-zooming and panning in a fly-by, at Calm and
  Lively, at 1853x1081 at 2x and at 1440x900 at 1x. Its script time a frame is
  about 4-6 ms (95th percentile 7-10 ms) against Warm light's 2-3 ms (4-5 ms):
  the pencil points are stamps, not discs, and the ground redraws on every
  view change. A fly-by's first frames no longer wait for the layers' buffers
  (see the performance rules); what remains at 2x is noise of a shared GPU:
  an occasional 33 ms frame anywhere in a fly-by, as often before it starts.
- The browser tests cover the scene on the headless browser's software WebGL;
  `scripts/fps-theme.mjs` covers the real GPU.
