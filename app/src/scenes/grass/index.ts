import { softShadow, washLabels } from '../draw';
import type { Agent, AgentView, PointInfo, Scene, SceneApi, ScenePalette, ScenePath } from '../types';
import { blockedAt, GROUND_LEVEL, KNOWN_CUT, planRoute, replanFrom, routeAt, type Grid, type Plan } from './route';
import { CH, grassTile } from './tile';

/**
 * Grass (ADR 0029), the animated twin of Lime. Grass everywhere, drawn in flat colours and hand-drawn pen tufts from
 * one tile texture (built once in a worker), all swaying together in one slow wave. Three levels read at a glance,
 * light to dark: known land is a terraced lawn, close cut, with a crisp cut edge: its first level a fresh light green,
 * each higher level (better known) a deeper, richer, denser green behind a cut step of its own; weak ground (covered, not known) is a short even cut in a tone between, with a few very short tufts,
 * edged by a fringe of wild blades leaning in over it; unknown ground is tall wild grass, where white flowers bloom
 * in slow drifting patches. Every topic is a dark ink dot on a thin light halo, on any ground.
 * The main fly-by: a hand-pushed reel mower comes in from beyond a screen edge already mowing, winds through the wild
 * grass between the regions, edges one region for a stretch and leaves beyond another edge still mowing, never over
 * known land, weak ground or a topic; if a region is dragged into its way it steers round it on a smooth curve.
 * Behind it the wild grass is cut to pale stubble that grows back tuft by tuft in about 40 s. Lively adds a pair of
 * butterflies now and then, a ladybird on a lawn's edge and dandelion seeds, rare visitors under the points. A click
 * makes the tufts lean apart under a soft lighter ripple.
 */

const TAU = Math.PI * 2;
const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const WIND = [0.9285, 0.3714] as const;

// ---------------------------------------------------------------- the grass tile
/** The tile's resolution: twice as fine on a 2x screen, so the pen stays sharp. */
const R = typeof window !== 'undefined' && (window.devicePixelRatio || 1) >= 1.5 ? 2 : 1;
const N = 1024 * R;
let tile: ImageData | null = null;
let building: Promise<void> | null = null;
const toImage = (data: Uint8ClampedArray<ArrayBuffer>) => new ImageData(data, N, N);

/**
 * The tile is rasterised in a worker (about half a second of work at 2x), so the map never waits on it: the scene is
 * handed to the map once it is there. Without workers it is made on the spot.
 */
function ready(): Promise<void> {
  return (building ??= new Promise<void>((done) => {
    const here = () => {
      tile ??= toImage(grassTile(R));
      done();
    };
    if (typeof Worker === 'undefined') return here();
    try {
      const worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<Uint8ClampedArray<ArrayBuffer>>) => {
        worker.terminate();
        tile = toImage(e.data);
        done();
      };
      worker.onerror = () => {
        worker.terminate();
        here();
      };
      worker.postMessage({ R });
    } catch {
      here();
    }
  }));
}

// ---------------------------------------------------------------- the ground
// Budget: field() 4 reads + disturb() 1 + the grass tile once (twice in the top 30% of a zoom octave, where the next
// octave fades in); inside a lawn no tile read, one noiseTex() for its grain. noise() twice, only on a flower's own pixels.
/** The tile's scale (map units per base texel): at the fit view its texels are ~1 CSS px and no octave is fading. */
const T = 0.3637;
/** The three levels' colours, light to dark: the lawn (known land), the short cut (weak ground), the wild grass. */
const COL = {
  lawn: [0.722, 0.878, 0.431], lawnHi: [0.773, 0.906, 0.502], cut: [0.588, 0.765, 0.333], cutPen: [0.322, 0.471, 0.137],
  wild: [0.525, 0.659, 0.306], stubble: [0.733, 0.808, 0.533],
};
/**
 * The lawn's higher terraces (known land past contour steps 1-4, better and better known): each a visibly deeper,
 * richer green, greener and more saturated than the wild grass's olive so it never reads as it.
 */
export const TERRACES = [
  [0.49, 0.77, 0.27],
  [0.36, 0.67, 0.21],
  [0.27, 0.58, 0.17],
  [0.2, 0.5, 0.14],
];
const v3 = (c: number[]) => `vec3(${c.map((x) => x.toFixed(3)).join(', ')})`;
/** Route points kept for the mower's track past the disturbance texture's box. */
const TRACK_N = 32;

const fragment = `
const vec2 WIND = vec2(${WIND[0]}, ${WIND[1]});
const float NT = ${N}.0, RS = ${R}.0, CHT = ${(CH * R).toFixed(5)};
const vec3 LAWN = ${v3(COL.lawn)}, LAWN_HI = ${v3(COL.lawnHi)}, CUT = ${v3(COL.cut)}, CUT_PEN = ${v3(COL.cutPen)};
const vec3 WILD = ${v3(COL.wild)}, STUBBLE = ${v3(COL.stubble)};
const vec3 TERRACE[4] = vec3[4](${TERRACES.map(v3).join(', ')});

// The grass at one octave: q in tile texels. Each tuft leans by 'lean' (texels at its top; its root stays). Wild
// ground shows the tufts whole. On weak ground (the short cut) the same tile is taken squeezed, so its tufts are very
// short, and only one in six is kept; within ~7 px of the cut's edge the wild tufts reach in, each as far as its own
// number says, leaning in over it. Returns (dark pen, light strokes, flower).
vec3 grassAt(vec2 q, vec2 lean, float k, float cut, float weak, float dIn) {
  bool rough = weak > 0.5 && dIn > 6.0;
  vec2 sq = rough ? vec2(1.0, 2.7) : vec2(1.0);
  q *= sq;
  float up = 1.0 - fract(q.y / CHT);
  q -= lean * up * up * (rough ? 0.3 : 1.0);
  vec4 t = textureGrad(uTile, q / NT, vec2(k * sq.x, 0.0) / NT, vec2(0.0, k * sq.y) / NT);
  // The mower's track grows back tuft by tuft: each tuft when the healing passes its own number.
  float grow = smoothstep(t.b * 0.85, t.b * 0.85 + 0.1, 1.0 - cut);
  float h = mix(0.26, 1.0, grow);
  float keep = rough ? smoothstep(0.17, 0.15, t.b) : 1.0 - weak * smoothstep(-1.0, 1.0, dIn - 7.0 * (0.45 + 0.55 * fract(t.b * 7.31)));
  float pen = t.r * keep * (1.0 - smoothstep(h - 0.12, h, up));
  float light = t.g * mix(1.0, 0.4, max(weak, 1.0 - grow));
  return vec3(pen, light, (1.0 - t.a) * 2.0 * grow * (1.0 - weak));
}
vec3 grass(vec2 map, vec2 lean, float cut, float weak, float dIn) {
  float lod = log2(1.5 / (${T} * uScale)), S = exp2(floor(lod)), fr = smoothstep(0.7, 1.0, fract(lod));
  vec2 p = map / ${T} * RS;
  float k = RS / (S * ${T} * uScale * uDpr);
  vec3 a = grassAt(p / S, lean * RS, k, cut, weak, dIn);
  if (fr > 0.0) a = mix(a, grassAt(p / (2.0 * S), lean * RS, k * 0.5, cut, weak, dIn), fr);
  return a;
}

// The white flowers bloom in patches that drift and change very slowly: two layers of smooth noise moving apart,
// against a threshold that rises and falls over a cycle of about three minutes. At its height about a third of the
// meadow is in flower, in drifting patches; then they thin out, and for about a third of the cycle (~55 s) there are
// none at all (the threshold above any value the noise takes). Each flower fades in and out over ten to twenty seconds.
float bloom(vec2 map) {
  float season = 0.5 + 0.5 * sin(uTime * 0.037 + 0.6);
  float thr = mix(1.1, 0.57, smoothstep(0.25, 1.0, season));
  if (thr > 1.0) return 0.0;
  float n = 0.62 * noise(map / 820.0 + vec2(0.0021, -0.0012) * uTime) + 0.38 * noise(map / 390.0 + vec2(-0.0016, 0.0027) * uTime + 5.3);
  return smoothstep(thr, thr + 0.12, n);
}

// The mower's track where the disturbance texture does not reach (past the field's box, near the screen's edges):
// the route's stretches out there, as capsules with the time the mower passed (x, y, time, radius; radius < 0 starts
// a new run), healing exactly as the texture does (to 5% in 40 s).
float trackCut(vec2 map) {
  float best = 0.0;
  for (int i = 1; i < ${TRACK_N}; i++) {
    if (i >= uTrackN) break;
    vec4 b = uTrack[i];
    if (b.w <= 0.0) continue;
    vec4 a = uTrack[i - 1];
    vec2 ab = b.xy - a.xy, am = map - a.xy;
    float h = clamp(dot(am, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    float d = length(am - ab * h) / b.w;
    if (d >= 1.0) continue;
    float age = max(0.0, uTime - mix(a.z, b.z, h));
    best = max(best, exp(-3.0 * age / 40.0) * (1.0 - smoothstep(0.75, 1.0, d)));
  }
  return best;
}

vec3 ground(vec2 map, vec2 css) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gv = groundValue(f), gg = rate(gv);
  vec2 ngv = fieldGrad(gv);
  vec2 dist = disturb(map);
  // Inside the disturbance texture's box the track comes from it; past the box (where it would only smear its edge
  // outwards) from the route's stretches out there.
  vec2 db = (map - uDisturbBox.xy) / uDisturbBox.zw;
  bool inBox = min(db.x, db.y) >= 0.0 && max(db.x, db.y) <= 1.0;
  float cut = clamp((inBox ? dist.r : (uTrackN > 1 ? trackCut(map) : 0.0)) * 1.15, 0.0, 1.0);

  // Where we are: in CSS px inside the lawn's cut edge (inL) and inside the weak ground's edge (dIn). The owner's
  // three steps (known, weak, background; the same lines terrain() uses) are three flat levels with crisp cut
  // edges, as approved in the design: the lawn inside the coast, the short cut inside the covered ground's outline
  // (and on the land's rise below the coast), the wild grass outside both.
  float inL = (land - uLevels[0]) / max(g, 1e-7) / uDpr;
  float lawn = clamp(inL * uDpr + 0.5, 0.0, 1.0);
  float dIn = (gv - uGroundLevel) / max(gg, 1e-7) / uDpr;
  float weak = max(clamp(dIn * uDpr + 0.5, 0.0, 1.0), smoothstep(0.0, uLevels[0], land));

  // A tap: the grass within ~55 px leans clearly apart and settles (out in 0.15 s, back by 0.9 s), and a lighter ring
  // with a faint shade just inside it runs out once to ~55 px and is gone in under a second (on a lawn, where no
  // blades stand, the ring alone).
  float tdt = uTime - uTap.z, ripple = 0.0;
  vec2 tapLean = vec2(0.0);
  if (tdt >= 0.0 && tdt < 1.0) {
    vec2 tv = (map - uTap.xy) * uFxScale;
    float tr = length(tv);
    float tap = smoothstep(0.0, 0.15, tdt) * (1.0 - smoothstep(0.25, 0.9, tdt)) * (1.0 - smoothstep(20.0, 56.0, tr)) * smoothstep(0.0, 5.0, tr);
    tapLean = tv / max(tr, 1e-3) * tap * 7.5;
    float u = tdt / 0.95, rr = 6.0 + 50.0 * (1.0 - (1.0 - u) * (1.0 - u)), x = (tr - rr) / 6.5;
    ripple = (exp(-x * x) - 0.35 * exp(-(x + 1.6) * (x + 1.6))) * pow(max(0.0, 1.0 - u), 1.2) * smoothstep(0.0, 0.08, tdt);
  }

  vec3 col = WILD;
  if (lawn < 1.0) {
    // Every tuft leans in one slow travelling wave; a fringe tuft also leans in over the short cut.
    float amp = 0.33 + 0.67 * uMotion, live = min(uTime, 1.0);
    vec2 lean = vec2(1.1 * sin(uTime * 0.55 - dot(map, WIND) / 190.0) * amp * live, 0.0);
    vec2 nIn = ngv / max(length(ngv), 1e-6);
    lean += nIn * 2.2 * (1.0 - smoothstep(3.0, 8.0, abs(dIn))) + tapLean;
    vec3 gr = grass(map, lean, cut, weak, dIn);
    // Flat colours: the wild grass, the short cut (weak ground) and fresh stubble.
    vec3 base = mix(WILD, CUT, weak);
    // Under the fringe the short cut is in a little shade.
    base *= 1.0 - 0.12 * weak * (1.0 - smoothstep(1.0, 8.0, dIn));
    base = mix(base, STUBBLE, cut * (1.0 - weak) * 0.85);
    vec3 lightPen = mix(base, mix(uGrass, uBg, 0.35), 0.75);
    vec3 darkPen = mix(uDeep, uContour, 0.55);
    float inCut = weak * smoothstep(5.0, 7.0, dIn);
    col = mix(base, mix(lightPen, LAWN, inCut * 0.5), gr.y * mix(0.55, 0.4, inCut));
    col = mix(col, mix(darkPen, CUT_PEN, inCut), gr.x * mix(0.85, 0.75, inCut));
    if (gr.z > 0.004) col = mix(col, mix(uSurface, uGrass, 0.08), gr.z * 0.95 * bloom(map));
  }
  if (lawn > 0.0) {
    // A terraced lawn, close cut: its first level fresh light green; past each contour step (better known) a deeper,
    // richer green, cut shorter and tighter (a fine grain, denser on each terrace), behind a crisp cut step: a fine
    // dark line with a thin shadow just inside it, as the lawn's own edge but lighter. The terraces keep their colour
    // at every zoom; their lines give way closer in as the contours do.
    vec3 lc = LAWN;
    float shade = 0.0, step_ = 0.0, tier = 0.0;
    for (int i = 1; i < 5; i++) {
      if (land < uLevels[i] - 3.0 * g) break;
      float inI = (land - uLevels[i]) / max(g, 1e-7) / uDpr;
      float on = clamp(inI * uDpr + 0.5, 0.0, 1.0);
      lc = mix(lc, TERRACE[i - 1], on);
      tier += on;
      float line = contourLine(i, land, g, 0.75), vis = line > 0.0 ? 1.0 : uLevelFade[i];
      step_ = max(step_, line);
      shade = max(shade, on * (1.0 - smoothstep(0.0, 2.6, inI)) * vis);
    }
    lc = mix(lc, LAWN_HI, cut * 0.3);
    lc *= 1.0 + (noiseTex(map * uScale * uDpr).r - 0.5) * (0.03 + 0.018 * tier);
    lc *= 1.0 - 0.1 * shade;
    lc = mix(lc, uContour, step_ * 0.6);
    // The taller grass around casts a soft shadow just inside the edge: the lawn lies lower.
    lc *= 1.0 - 0.13 * (1.0 - smoothstep(0.0, 3.2, inL));
    col = mix(col, lc, lawn);
  }
  // The crisp cut edge.
  col = mix(col, uContour, contourLine(0, land, g, 0.9) * 0.85);
  col = ripple > 0.0 ? mix(col, vec3(0.97, 1.0, 0.88), ripple * 0.5) : col * (1.0 + ripple * 0.4);
  return col;
}`;

// ---------------------------------------------------------------- the mower's route and walk
interface Route {
  plan: Plan;
  /** Map units a second. */
  speed: number;
  d0: number;
  t0: number;
  /** The view and land the way ahead was last checked against. */
  cleanKey: string;
  /** The view it set out in (map units, 90 px wider each side): past its end it leaves only once off this and the view now. */
  box: [number, number, number, number];
}
interface Bit {
  x: number;
  y: number;
  dx: number;
  dy: number;
  hop: number;
  time: number;
  rot: number;
}
interface Mower extends Agent {
  route?: Route;
  bits?: Bit[];
  done?: boolean;
  gone?: number;
  mine?: number;
  replan?: { gen: Generator<void, Plan | null>; m: number; plan: Plan; cam: string } | null;
  replanAt?: number;
  lastTrack?: TrackPoint;
  lastOut?: number;
  lastBit?: number;
  warmup?: boolean;
}
interface TrackPoint {
  x: number;
  y: number;
  t: number;
  R: number;
  start: boolean;
}

/** The next mower's route, planned ahead one slice a frame whenever the view or the land changes. */
let planner: { gen: Generator<void, Plan | null> | null; key: string; plan: Plan | null } = { gen: null, key: '', plan: null };
/** The planners' grids (one for the next route, one for a mower's new way on), reused. */
let pools: { next: Partial<Grid>; replan: Partial<Grid> } = { next: {}, replan: {} };
let API: SceneApi | null = null;

const viewKey = (api: SceneApi) => {
  const c = api.cam;
  return `${c.origin.x.toFixed(1)}|${c.origin.y.toFixed(1)}|${c.scale.toFixed(5)}|${c.width}|${c.height}|${api.field.version}`;
};
const camKey = (key: string) => key.split('|').slice(0, 5).join('|');

/** The mower's distance along its route now: it walks at one even speed from the moment it set out. */
const mowerD = (a: Mower) => a.route!.d0 + (a.age - a.route!.t0) * a.route!.speed;
/** Sets a mower out on a planned route: a calm walk, 55 to 110 px a second, that takes about 19 s. */
function adopt(a: Mower, plan: Plan, key: string, api: SceneApi): void {
  const px = plan.L / plan.k, speedPx = clamp(px / 19, 55, 110);
  const [x0, y0] = api.toMap(-90, -90), [x1, y1] = api.toMap(api.cam.width + 90, api.cam.height + 90);
  a.route = { plan, speed: speedPx * plan.k, d0: 0, t0: a.age, cleanKey: key, box: [x0, y0, x1, y1] };
  a.duration = a.age + px / speedPx + 1;
  planner.plan = null;
  planner.key = '';
}
/** The main fly-by's path: the mower's own route state lives on the agent; this only answers at(). */
function mowerPath(api: SceneApi, agent: Mower): ScenePath {
  if (!agent.warmup && planner.plan) adopt(agent, planner.plan, viewKey(api), api);
  return {
    length: 1,
    at: () => (agent.route ? routeAt(agent.route.plan, mowerD(agent)) : { x: -1e5, y: -1e5, angle: 0, turn: 0 }),
  };
}

// ---------------------------------------------------------------- small agents' paths
/** A butterfly's wander: the runtime's S-curve with a slow sideways weave; heading from the curve itself. */
function wanderPath(api: SceneApi, seed: number): ScenePath {
  const base = api.path(seed), rnd = rng(seed + 9), A = (28 + rnd() * 20) / api.cam.scale, w = 5 + rnd() * 4, ph = rnd() * TAU;
  return {
    length: base.length,
    at(u) {
      const p = base.at(u), off = A * Math.sin(w * u * TAU + ph), slope = (A * w * TAU * Math.cos(w * u * TAU + ph)) / base.length;
      const nx = -Math.sin(p.angle), ny = Math.cos(p.angle);
      return { x: p.x + nx * off, y: p.y + ny * off, angle: p.angle + Math.atan(slope), turn: p.turn };
    },
  };
}
/** Dandelion seeds ride the wind: a straight line across the view along it, bobbing a little. */
function windPath(api: SceneApi, seed: number): ScenePath {
  const rnd = rng(seed + 3), cam = api.cam, W = cam.width, H = cam.height, k = 1 / cam.scale;
  const start = [-60, H * (0.1 + 0.6 * rnd())] as const, end = [W + 60, start[1] + (W + 120) * (WIND[1] / WIND[0])] as const;
  const [x0, y0] = api.toMap(start[0], start[1]), [x1, y1] = api.toMap(end[0], end[1]);
  const L = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0), bob = 14 * k, ph = rnd() * TAU;
  return {
    length: L,
    at: (u) => {
      const off = bob * Math.sin(u * TAU * 2.2 + ph);
      return { x: x0 + (x1 - x0) * u - Math.sin(ang) * off, y: y0 + (y1 - y0) * u + Math.cos(ang) * off, angle: ang, turn: 0 };
    },
  };
}
/** The ladybird walks a lawn's cut edge (just inside it); stop and go. */
function edgePath(api: SceneApi, seed: number, agent: Agent): ScenePath {
  const rnd = rng(seed + 5), cam = api.cam, W = cam.width, H = cam.height, F = api.field;
  const want = (5 * (agent.duration || 30)) / cam.scale;
  for (let i = 0; i < 60; i++) {
    const [x, y] = api.toMap(W * (0.12 + 0.76 * rnd()), H * (0.15 + 0.7 * rnd()));
    const v = F.spline(x, y)[0];
    if (v < 0.04 || v > 0.6) continue;
    const p = api.isoPath(0.13, x, y, { length: want, step: 2, dir: rnd() < 0.5 ? 1 : -1 });
    if (!p || p.length < want * 0.5) continue;
    const [sx, sy] = api.toScreen(p.at(0).x, p.at(0).y);
    if (sx < 40 || sy < 40 || sx > W - 40 || sy > H - 40) continue;
    return p;
  }
  const [x, y] = api.toMap(W * 0.5, H * 0.8);
  return { length: 0, at: () => ({ x, y, angle: 0, turn: 0 }) };
}

// ---------------------------------------------------------------- drawing the agents
/** The handle's grip and the hubs: a worn red. */
const RED = '#b4503a';
// The reel mower from above, pushed along +u: the reel housing across the path with its two wheels, the reel's
// helix turning inside, the back roller, and the handle running back to a T-grip.
const MS = 1.4;
const MOWER_SHADOW: Array<[number, number]> = [[5, -17], [5, 17], [-9, 17], [-31, 8], [-31, -8], [-9, -17]];
function drawMower(ctx: CanvasRenderingContext2D, under: CanvasRenderingContext2D, x: number, y: number, ang: number, alpha: number, pal: ScenePalette, rolled: number): void {
  softShadow(under, MOWER_SHADOW, x + 3.5, y + 5, ang, MS, 3, 0.26 * alpha);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.scale(MS, MS);
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = pal.ink;
  const rr = (x0: number, y0: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x0, y0, w, h, r);
  };
  // The handle: two bars from the housing's ends back to the grip (first, under the housing).
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.moveTo(-3, -10);
  ctx.lineTo(-29, -4.5);
  ctx.moveTo(-3, 10);
  ctx.lineTo(-29, 4.5);
  ctx.stroke();
  ctx.lineWidth = 0.95;
  ctx.fillStyle = RED;
  rr(-32.5, -8.5, 4.5, 17, 2.2);
  ctx.fill();
  ctx.stroke();
  // The back roller.
  ctx.fillStyle = pal.pencil;
  rr(-9.5, -12, 3, 24, 1.5);
  ctx.fill();
  ctx.stroke();
  // The wheels, with a tread that turns as it rolls.
  ctx.fillStyle = pal.ink;
  rr(-7, -18, 14, 4.6, 2.2);
  ctx.fill();
  rr(-7, 13.4, 14, 4.6, 2.2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 0.6;
  const tr = (rolled * 0.9) % 3;
  ctx.beginPath();
  for (const sy of [-15.7, 15.7])
    for (let u = -6 + tr; u < 6.5; u += 3) {
      ctx.moveTo(u, sy - 1.6);
      ctx.lineTo(u, sy + 1.6);
    }
  ctx.stroke();
  // The housing, opaque, and the reel's blades inside it: slanted lines sliding sideways as it rolls.
  ctx.strokeStyle = pal.ink;
  ctx.lineWidth = 0.95;
  ctx.fillStyle = pal.surface;
  rr(-4.5, -13.5, 9.5, 27, 3);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  rr(-4.5, -13.5, 9.5, 27, 3);
  ctx.clip();
  ctx.strokeStyle = pal.contour;
  ctx.lineWidth = 1;
  const off = (rolled * 0.9) % 5;
  ctx.beginPath();
  for (let v = -18 + off; v < 16; v += 5) {
    ctx.moveTo(-3.5, v);
    ctx.lineTo(4, v + 3.5);
  }
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = RED;
  for (const sv of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(0, sv * 15.7, 1.3, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// A white butterfly from above: four rounded wings opening and closing slowly, a thin body, dark wing tips.
const BFLY_SHADOW: Array<[number, number]> = [[3, -5], [-3, -4], [-3, 4], [3, 5]];
function drawButterfly(c: CanvasRenderingContext2D, x: number, y: number, ang: number, open: number, h: number, alpha: number, pal: ScenePalette): void {
  const w = 0.3 + 0.7 * open;
  c.save();
  c.translate(x + h * 0.55, y + h * 0.8);
  c.rotate(ang);
  c.scale(1, w);
  softShadow(c, BFLY_SHADOW, 0, 0, 0, 1, 1.6, 0.16 * alpha);
  c.restore();
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  c.globalAlpha = alpha;
  c.lineJoin = 'round';
  c.fillStyle = pal.surface;
  c.strokeStyle = pal.contour;
  c.lineWidth = 0.7;
  for (const s of [-1, 1]) {
    c.beginPath();
    c.ellipse(1.2, s * 3.1 * w, 2.9, 3.4 * w, s * 0.35, 0, TAU);
    c.fill();
    c.stroke();
    c.beginPath();
    c.ellipse(-1.7, s * 2.4 * w, 2.0, 2.5 * w, -s * 0.4, 0, TAU);
    c.fill();
    c.stroke();
  }
  c.fillStyle = pal.ink;
  c.globalAlpha = alpha * 0.7;
  for (const s of [-1, 1]) {
    c.beginPath();
    c.arc(2.6, s * 5.6 * w, 0.75, 0, TAU);
    c.fill();
  }
  c.globalAlpha = alpha;
  c.beginPath();
  c.ellipse(0, 0, 3.3, 0.7, 0, 0, TAU);
  c.fill();
  c.restore();
}
// The ladybird: a red shell with an ink outline, a centre line, spots, a black head; ~7 px.
const BUG_SHADOW: Array<[number, number]> = [[3.6, 0], [1.5, -2.8], [-3.2, -2.6], [-3.2, 2.6], [1.5, 2.8]];
function drawLadybird(c: CanvasRenderingContext2D, x: number, y: number, ang: number, alpha: number, pal: ScenePalette, step: number): void {
  softShadow(c, BUG_SHADOW, x + 0.8, y + 1.1, ang, 1, 0.8, 0.22 * alpha);
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  c.globalAlpha = alpha;
  c.strokeStyle = pal.ink;
  c.lineWidth = 0.5;
  c.beginPath();
  for (const s of [-1, 1])
    for (let i = 0; i < 3; i++) {
      const u = -1.4 + i * 1.5, sw = Math.sin(step + i * 2.1 + (s > 0 ? Math.PI : 0)) * 0.5;
      c.moveTo(u, s * 1.8);
      c.lineTo(u + sw, s * 3.4);
    }
  c.stroke();
  c.fillStyle = pal.ink;
  c.beginPath();
  c.ellipse(2.9, 0, 1.3, 1.6, 0, 0, TAU);
  c.fill();
  c.fillStyle = '#c0462f';
  c.lineWidth = 0.7;
  c.beginPath();
  c.ellipse(-0.4, 0, 3.1, 2.6, 0, 0, TAU);
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(2.5, 0);
  c.lineTo(-3.4, 0);
  c.stroke();
  c.fillStyle = pal.ink;
  for (const [u, v] of [[0.8, 1.3], [0.8, -1.3], [-1.6, 1.4], [-1.6, -1.4]] as const) {
    c.beginPath();
    c.arc(u, v, 0.55, 0, TAU);
    c.fill();
  }
  c.restore();
}
// A dandelion seed: fine rays around a small seed, turning slowly.
const SEED_SHADOW: Array<[number, number]> = [[4, 0], [0, 4], [-4, 0], [0, -4]];
function drawSeed(c: CanvasRenderingContext2D, x: number, y: number, spin: number, alpha: number, pal: ScenePalette, s: number): void {
  softShadow(c, SEED_SHADOW, x + 12 * s, y + 16 * s, 0, s, 1.8, 0.08 * alpha);
  c.save();
  c.translate(x, y);
  c.rotate(spin);
  c.scale(s, s);
  c.globalAlpha = alpha;
  c.lineCap = 'round';
  c.strokeStyle = pal.surface;
  c.lineWidth = 1.4;
  c.beginPath();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU;
    c.moveTo(Math.cos(a), Math.sin(a));
    c.lineTo(Math.cos(a) * 4.4, Math.sin(a) * 4.4);
  }
  c.stroke();
  c.strokeStyle = pal.contour;
  c.lineWidth = 0.5;
  c.globalAlpha = alpha * 0.8;
  c.stroke();
  c.globalAlpha = alpha;
  c.fillStyle = pal.contour;
  c.beginPath();
  c.arc(0, 0, 1.1, 0, TAU);
  c.fill();
  c.restore();
}

const CLIPPING = '#4b6b25';
/** The mower, its clippings (short pen ticks that hop out sideways and lie a moment) and its shadow. */
function drawFlyby(ctx: CanvasRenderingContext2D, a: Mower, view: AgentView): void {
  const pal = view.palette, under = view.under, now = view.time;
  // The runtime's warm-up (nearly invisible, a few frames after start): the mower drawn once, so its shapes and shadow are made before the first one.
  // The clippings' pen ticks too.
  if (a.warmup) {
    drawMower(ctx, under, 60, 60, 0, a.alpha, pal, 0);
    // (Its shadow at a strength the shadow helper does not skip, so the blurred sprite is made now.)
    softShadow(under, MOWER_SHADOW, 60, 60, 0, MS, 3, 0.003);
    const tick = new Path2D();
    tick.moveTo(58, 60);
    tick.lineTo(62, 61);
    under.lineCap = 'round';
    under.lineWidth = 1.25;
    under.strokeStyle = CLIPPING;
    under.globalAlpha = a.alpha;
    under.stroke(tick);
    return;
  }
  const A = a.alpha * (a.mine ?? 1);
  if (a.bits?.length) {
    // Batched by strength (steps of 0.04 do not show).
    const batch = new Map<number, Path2D>();
    for (const b of a.bits) {
      const age = now - b.time, f = Math.min(1, age / 0.5), e = 1 - (1 - f) * (1 - f);
      const al = a.alpha * Math.min(1, age * 10) * (1 - Math.max(0, (age - 1.4) / 1));
      if (al < 0.02) continue;
      const [x0, y0] = view.toScreen(b.x + b.dx * e, b.y + b.dy * e), y = y0 - Math.sin(f * Math.PI) * b.hop, rot = b.rot + e * 3;
      const key = Math.round(al * 25);
      let path = batch.get(key);
      if (!path) batch.set(key, (path = new Path2D()));
      path.moveTo(x0 - Math.cos(rot) * 2, y - Math.sin(rot) * 2);
      path.lineTo(x0 + Math.cos(rot) * 2, y + Math.sin(rot) * 2);
    }
    under.lineCap = 'round';
    under.lineWidth = 1.25;
    under.strokeStyle = CLIPPING;
    for (const [key, path] of batch) {
      under.globalAlpha = key / 25;
      under.stroke(path);
    }
  }
  if (!a.route || a.done || A <= 0.002) return;
  const d = mowerD(a), p = routeAt(a.route.plan, d), [x, y] = view.toScreen(p.x, p.y);
  drawMower(ctx, under, x, y, p.angle, A, pal, d * view.scale);
}

// ---------------------------------------------------------------- each frame: plan, walk, cut
/** The mower's track past the disturbance texture's box: route points (map units) with the time the mower passed. */
let track: TrackPoint[] = [];
let hadTrack = false;
const trackBuf = new Float32Array(TRACK_N * 4);
function uploadTrack(api: SceneApi, live: TrackPoint[]): void {
  const now = api.time;
  while (track.length && now - track[0]!.t > 45) track.shift();
  const pts = track.concat(live);
  const from = Math.max(0, pts.length - TRACK_N);
  let n = 0;
  for (let i = from; i < pts.length; i++, n++) {
    const p = pts[i]!, start = p.start || i === from;
    trackBuf.set([p.x, p.y, p.t, start ? -p.R : p.R], n * 4);
  }
  api.set('uTrack', trackBuf as unknown as number[]);
  api.set('uTrackN', n);
}

/**
 * A planner's slices for this frame: as many as fit in about a millisecond (at least one), so a plan is ready within
 * a few frames on a fast machine and still never costs a frame on a slow one.
 */
const SLICE_MS = 1;
function slices(gen: Generator<void, Plan | null>): IteratorResult<void, Plan | null> {
  const t0 = performance.now();
  for (;;) {
    const r = gen.next();
    if (r.done || performance.now() - t0 > SLICE_MS) return r;
  }
}

function frame(api: SceneApi): void {
  const now = api.time, k = 1 / api.cam.scale, F = api.field, W = api.cam.width, H = api.cam.height;
  const mowers = api.agents.filter((a) => a.kind === 'flyby') as Mower[];
  // The next route is planned ahead, one slice a frame, whenever the view or the land has changed (not while a mower
  // under way plans its own new way on).
  const key = viewKey(api);
  if (planner.key !== key) {
    planner.key = key;
    planner.plan = null;
    planner.gen = planRoute(api, Math.floor(Math.random() * 1e5), pools.next);
  }
  if (planner.gen && !mowers.some((a) => a.replan)) {
    const r = slices(planner.gen);
    // No route this time: try again with another draw of regions.
    if (r.done) {
      planner.plan = r.value;
      planner.gen = null;
      if (!r.value) planner.key = '';
    }
  }

  const box = F.box(), tex = box.w / 512, live: TrackPoint[] = [];
  for (const a of mowers) {
    a.bits ??= [];
    while (a.bits.length && now - a.bits[0]!.time > 2.4) a.bits.shift();
    if (a.done) continue;
    if (!a.route) {
      // Waiting off screen for its route (never drawn meanwhile); it sets out as soon as one is ready.
      if (planner.plan) adopt(a, planner.plan, key, api);
      else {
        if (a.age > 15) {
          a.done = true;
          a.duration = a.age;
        }
        continue;
      }
    }
    const Rt = a.route!, d = mowerD(a), p = routeAt(Rt.plan, d);
    a.pos = p;
    const [sx, sy] = api.toScreen(p.x, p.y);
    a.mine = a.gone !== undefined ? Math.max(0, 1 - (now - a.gone)) : 1;
    // Past its route's end it walks straight on, still mowing, until it is well off screen (and off the view it set
    // out in: zoomed in, it is still on its way when the view comes back out); only then does the runtime let it go
    // (its duration is held open till then). Distances along its way are map units of the zoom it set out at.
    const kr = Rt.plan.k, B = Rt.box;
    const off = (sx < -90 || sy < -90 || sx > W + 90 || sy > H + 90) && (p.x < B[0] || p.y < B[1] || p.x > B[2] || p.y > B[3]);
    if ((p.past && off) || a.mine <= 0) {
      a.done = true;
      a.duration = a.age;
      continue;
    }
    if (p.past && a.gone === undefined && d > Rt.plan.L + 2500 * kr) a.gone = now;
    a.duration = Math.max(a.duration, a.age + 1);

    // Whenever the land or the view has changed, look along the way ahead (~340 px). Land in the way: it plans a new
    // way on from where it is and takes it over without a hitch; only when the land is too close to steer round (or
    // no way round exists) does it fade out.
    if (a.gone === undefined && !p.past && Rt.cleanKey !== key) {
      let hit = -1;
      for (let ahead = 6; ahead <= 340; ahead += 14) {
        const q = routeAt(Rt.plan, d + ahead * kr);
        if (q.past) break;
        if (blockedAt(F, q.x, q.y)) {
          hit = ahead;
          break;
        }
      }
      if (hit < 0) Rt.cleanKey = key;
      else if (hit <= 34) a.gone = now;
      else if (!a.replan && (!a.replanAt || now - a.replanAt > 0.2)) {
        // The new way leaves the old one just past where the mower will be when the plan is ready (~0.6 s).
        const sAhead = routeAt(Rt.plan, d + Rt.speed * 0.6).s, m = Math.min(Rt.plan.ctrl.length - 1, Math.ceil(sAhead + 0.1) + 2);
        if (m - 2 > p.s + 0.05 && m >= 3) a.replan = { gen: replanFrom(api, Rt.plan, m, pools.replan), m, plan: Rt.plan, cam: camKey(key) };
      }
    }
    if (a.replan) {
      const J = a.replan;
      if (J.cam !== camKey(key) || J.plan !== Rt.plan) {
        a.replan = null;
        Rt.cleanKey = '';
      } else {
        const r = slices(J.gen);
        if (r.done) {
          a.replan = null;
          a.replanAt = now;
          // (No way round yet, or the mower has gone past the point where the new way would join: it tries again
          // while the land is still far enough ahead; a moment later it fades if it is still blocked.)
          if (r.value && p.s < J.m - 2 - 0.02) {
            Rt.plan = r.value;
            a.duration = Math.max(a.duration, a.age + (r.value.L - d) / Rt.speed + 1);
          }
          Rt.cleanKey = '';
        }
      }
    }
    if (a.mine < 1) continue;
    const c = Math.cos(p.angle), s = Math.sin(p.angle), cx = p.x + c * k, cy = p.y + s * k, rad = 19 * k;
    // The reel cuts a track as wide as itself.
    api.stamp(cx, cy, rad, 1, 0, { edge: 0.25 });
    // Near or past the texture's box, the track is kept as route points for the shader as well.
    if (cx - rad < box.x + 2 * tex || cy - rad < box.y + 2 * tex || cx + rad > box.x + box.w - 2 * tex || cy + rad > box.y + box.h - 2 * tex) {
      const last = a.lastTrack, gap = !last || a.lastOut === undefined || now - a.lastOut > 0.3;
      a.lastOut = now;
      if (gap || Math.hypot(cx - last!.x, cy - last!.y) > 22 * k) track.push((a.lastTrack = { x: cx, y: cy, t: now, R: rad, start: gap }));
      else live.push({ x: cx, y: cy, t: now, R: rad, start: false });
    }
    // Now and then a clipping hops out of either end of the reel.
    if (a.lastBit === undefined || now - a.lastBit > 0.1) {
      a.lastBit = now;
      const r = Math.random, side = r() < 0.5 ? -1 : 1, dd = (8 + r() * 14) * k;
      a.bits.push({ x: p.x - s * side * 21 * k, y: p.y + c * side * 21 * k, dx: (-s * side + c * (r() - 0.6) * 0.6) * dd, dy: (c * side + s * (r() - 0.6) * 0.6) * dd, hop: 3 + r() * 4, time: now, rot: r() * TAU });
    }
  }
  if (track.length || live.length || hadTrack) {
    uploadTrack(api, live);
    hadTrack = track.length + live.length > 0;
  }
}

// ---------------------------------------------------------------- the topics
/**
 * Every topic is a dark ink dot on a thin light halo (`pointHalo`), so it reads at a glance on the lawn, the short
 * cut and the wild grass alike. Unlearned specks never under 1.45 px and nearly full ink (`pointStrength` lifts the
 * app's faint ones); learned dots keep the app's sizes, their strength between 60% and 100% ink, never faded out;
 * new topics by known land an ink ring on a light ring.
 */
const HALO = '#eef7d4';
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, info: PointInfo): boolean {
  const ink = info.palette.ink;
  ctx.fillStyle = HALO;
  if (info.kind === 'ring') {
    const lw = Math.max(0.8, info.lineWidth);
    // An open ring: the grass shows inside it.
    const hole = size - lw / 2 - 1.1;
    if (hole > 0) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x, y, hole, 0, TAU);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = HALO;
    ctx.lineWidth = lw + 2.2;
    ctx.stroke();
    ctx.globalAlpha = 0.9 * (0.6 + 0.4 * info.alpha);
    ctx.strokeStyle = ink;
    ctx.lineWidth = lw;
    ctx.stroke();
    return true;
  }
  const speck = info.kind === 'speck', r = speck ? Math.max(size * 1.06, 1.45) : size;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.arc(x, y, r + (r > 1.6 ? 1.2 : 1), 0, TAU);
  ctx.fill();
  ctx.globalAlpha = speck ? 0.88 : 0.6 + 0.4 * info.alpha;
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  return true;
}

// ---------------------------------------------------------------- the other screens
/** A few very faint pen tufts, scattered: the meadow's quiet echo behind Today and Settings. */
function drawTufts(ctx: CanvasRenderingContext2D, size: number, p: ScenePalette): void {
  // Jittered well across their cells and only some cells kept, so no row or column shows when the tile repeats.
  const rnd = rng(11), cells = 5, cell = size / cells;
  ctx.strokeStyle = p.contour;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.9;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      if (rnd() < 0.6) continue;
      const bx = (i + 0.15 + rnd() * 0.7) * cell, by = (j + 0.25 + rnd() * 0.65) * cell, L = 6 + rnd() * 4, tilt = (rnd() - 0.5) * 0.4;
      for (const s of [-1, -0.35, 0.35, 1].slice(rnd() < 0.5 ? 1 : 0)) {
        const a = s * 0.45 + tilt, len = L * (Math.abs(s) > 0.6 ? 0.72 : 1), sx = bx + s * 0.6;
        ctx.moveTo(sx, by);
        ctx.quadraticCurveTo(sx + Math.sin(a) * len * 0.3 + s * 0.8, by - Math.cos(a) * len * 0.62, sx + Math.sin(a) * len, by - Math.cos(a) * len);
      }
    }
  ctx.stroke();
}

// ---------------------------------------------------------------- the scene
const grass: Scene = {
  id: 'grass',
  ready,
  fragment,
  colors: { grass: '#9dbb5c', deep: '#6f9440' },
  // r: how freshly cut (the stubble grows back in ~40 s); g unused.
  decay: [40, 1],
  uniforms: { uTap: 'vec4', uTile: 'sampler2D', uTrack: `vec4[${TRACK_N}]`, uTrackN: 'int' },
  textures: { uTile: () => (tile ??= toImage(grassTile(R))) },
  // stillHz unset: the grass sways in one slow wave, redrawn every frame so it moves smoothly (nothing steps).
  halo: '#dce9b8',
  pointHalo: () => HALO,
  // The prototype's marks: unknown topics nearly full ink, rings and learned dots a little stronger than the app's.
  pointStrength: { speck: 2.6, ring: 1.6, dot: 1.5 },
  spriteVariants: 1,
  agents: [
    // The mower: its duration is set by its route when it sets out, and held open until it is off screen.
    { kind: 'flyby', duration: [20, 20], path: (api, _seed, a) => mowerPath(api, a as Mower) },
    // Rare visitors (Lively only, in the runtime's visits): a pair of butterflies for 30-50 s every few minutes; a
    // ladybird and dandelion seeds now and then, so nothing small is on screen all the time.
    { kind: 'butterfly', high: { every: 210, max: 1 }, duration: [30, 50], path: (api, seed) => wanderPath(api, seed) },
    { kind: 'ladybird', high: { every: 100, max: 1 }, duration: [30, 40], path: (api, seed, a) => edgePath(api, seed, a) },
    { kind: 'seeds', high: { every: 75, max: 1 }, duration: [18, 24], path: (api, seed) => windPath(api, seed) },
  ],

  init(api) {
    API = api;
    planner = { gen: null, key: '', plan: null };
    pools = { next: {}, replan: {} };
    track = [];
    hadTrack = false;
    api.set('uTap', [0, 0, -100, 0]);
    uploadTrack(api, []);
    hook();
  },

  frame,

  // A click on the grass: the tufts there lean apart under a soft lighter ripple (in the shader).
  tap(api, x, y) {
    api.set('uTap', [x, y, api.time, 0]);
    api.animate(1.1);
  },

  // Names sit in quiet clearings: a faint wash of the lawn's light green, only under names on the wild grass (on the
  // lawn and the short cut it would only make a pale cloud).
  drawBackdrop(ctx, view) {
    const F = API?.field;
    if (!F) return;
    const wild = view.labels.filter((l) => {
      const [x, y] = view.toMap(l.x, l.y), [ld, dn] = F.spline(x, y);
      return ld < 0.02 && dn - KNOWN_CUT * ld < GROUND_LEVEL * 0.9;
    });
    washLabels(ctx, { ...view, labels: wild }, '#c4df8c', 0.32, { pad: 2, feather: 12 });
  },

  drawPoint,

  // Only the mower's body is above the map; its shadow, the clippings and the small agents are under the points.
  drawAgent(ctx, a, view) {
    const pal = view.palette, under = view.under, now = view.time, A = a.alpha;
    if (a.kind === 'flyby') return drawFlyby(ctx, a as Mower, view);
    if (a.kind === 'butterfly') {
      // A pair, the second trailing the first on its own beat; slow wings.
      for (let i = 0; i < 2; i++) {
        const u = clamp(a.t - i * 0.022, 0, 1), p = a.path.at(u), [x0, y0] = view.toScreen(p.x, p.y);
        const ph = now * (1.7 + i * 0.35) + a.seed, open = 0.5 + 0.5 * Math.cos(ph) * Math.cos(ph * 0.31 + i);
        const h = 12 + 4 * Math.sin(now * 0.42 + i * 2 + a.seed);
        const x = x0 + i * 9 * Math.sin(now * 0.28 + a.seed), y = y0 - h * 0.25 + i * 7;
        drawButterfly(under, x, y, p.angle + Math.sin(now * 0.63 + i) * 0.2, open, h, A, pal);
      }
      return;
    }
    if (a.kind === 'ladybird') {
      const s = a.t + (0.75 / (TAU * 6)) * Math.sin(a.t * TAU * 6);
      const p = a.path.at(s), [x, y] = view.toScreen(p.x, p.y);
      const fade = A * Math.min(1, a.t * 12, (1 - a.t) * 12);
      drawLadybird(under, x, y, p.angle + Math.sin(now * 0.8 + a.seed) * 0.12, fade, pal, s * 260);
      return;
    }
    if (a.kind === 'seeds') {
      const rnd = rng(a.seed + 4), n = 2 + Math.floor(rnd() * 2);
      for (let i = 0; i < n; i++) {
        const lag = i * (0.03 + rnd() * 0.03), u = clamp(a.t - lag, 0, 1), p = a.path.at(u);
        const [x0, y0] = view.toScreen(p.x, p.y), side = (rnd() - 0.5) * 50;
        const x = x0 - Math.sin(p.angle) * side, y = y0 + Math.cos(p.angle) * side + Math.sin(now * 0.7 + i * 2) * 4;
        drawSeed(under, x, y, now * (0.3 + i * 0.1) + i, A, pal, 0.85 + rnd() * 0.3);
      }
    }
  },

  backdrop: { size: 460, draw: drawTufts },
};

/**
 * The scene's own test hook, beside the runtime's `window.__brainScene` (only there in development and on a demo
 * server with test routes): whether the next route is planned, and the live mower on screen (CSS px): where it is,
 * whether it is drawn, and its route sampled every ~10 px with whether each point is on known land or covered ground.
 */
function hook(): void {
  if (typeof window === 'undefined') return;
  const s = (window as { __brainScene?: Record<string, unknown> }).__brainScene;
  if (!s || s.id !== 'grass') return;
  s.grass = () => {
    const api = API;
    if (!api) return null;
    const m = api.agents.find((a) => a.kind === 'flyby') as Mower | undefined;
    let mower = null;
    if (m?.route) {
      const pl = m.route.plan, d = mowerD(m), p = routeAt(pl, d), [x, y] = api.toScreen(p.x, p.y);
      const route: Array<{ x: number; y: number; blocked: boolean }> = [];
      for (let e = 0, step = 10 / api.cam.scale; e <= pl.L; e += step) {
        const q = routeAt(pl, e), [qx, qy] = api.toScreen(q.x, q.y);
        route.push({ x: qx, y: qy, blocked: blockedAt(api.field, q.x, q.y) });
      }
      mower = { x, y, drawn: !m.done && m.alpha * (m.mine ?? 1) > 0.002, past: p.past, done: Boolean(m.done), route };
    }
    return { planned: planner.plan !== null, width: api.cam.width, height: api.cam.height, mower };
  };
}

export default grass;
