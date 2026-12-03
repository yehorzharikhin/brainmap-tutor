import { softShadow } from '../draw';
import type { Agent, AgentView, PointInfo, Scene, SceneApi, ScenePalette, ScenePath } from '../types';
import { GROUND_LEVEL, PENCIL_KNOWN } from '../../graph/relief';
import { blocked, clamp, LAND, Planner, rng, routePath, type RoutePath } from './routes';

/**
 * Sea (ADR 0029), the animated twin of White: a lagoon chart. Islands (known land) in warm light sand with a darker
 * band of wet sand inside a crisp ink coast, the upper contours in a faint warm pencil and a surf that breathes along
 * the shore; a clear turquoise shelf of shallow water over weak ground (covered, not known), round and between the
 * islands, with a soft but definite edge where it drops off; the open sea a light blue with fine ink wavelets
 * drifting on the wind and now and then a gust band. Every topic is a dark ink dot on a thin light halo. The main
 * fly-by is a folded paper boat in ink on a planned route round the islands, with a short V wake on the water;
 * Lively adds a small far sailing boat and a buoy in open water a little off a shelf, both under the topics. A click on the water: one
 * small ring. The water moves by itself, so the ground is drawn every frame (slower and smaller at Calm).
 */

const TAU = Math.PI * 2;
const smooth = (a: number, b: number, v: number) => {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};

/** The open sea and the shallows. */
const SEA = '#c3dae8', SHALLOWS = '#a3dbd7';
/** The light halo every topic sits on. */
const HALO = '#fcf8ec';
/** The wavelets' blue ink (the shader's WAVE_INK), for the other screens' backdrop. */
const WAVE_INK = '#3e637e';
/** The wind: blowing west, a little north. */
const WIND: [number, number] = [Math.cos(Math.PI + 0.22), Math.sin(Math.PI + 0.22)];

// Budget: field() 4 reads + disturb() 1 + noiseTex() 1; noise() once on the water (the slow blots), once more for
// the gust's warp only while a gust crosses, once near a coast (the surf's broken edge).
const fragment = `
// The chart's colours: warm light sand, wet sand at the coast, the warm pencil of the upper contours; the shallows
// (uShallows) lighter still over the sand by a beach and a little deeper where the shelf drops off; the wavelets' ink.
const vec3 SAND = vec3(0.961, 0.910, 0.776), SAND_HI = vec3(0.976, 0.937, 0.827), WET = vec3(0.882, 0.808, 0.627);
const vec3 SAND_PENCIL = vec3(0.627, 0.545, 0.388), SHALLOW_LIGHT = vec3(0.784, 0.925, 0.878), DROP = vec3(0.388, 0.718, 0.729);
const vec3 WAVE_INK = vec3(0.243, 0.388, 0.494);

// The wavelets: one small tilde per cell, anchored to the drifting water. Cells are 2.4 L wide, L tall.
float waveLayer(vec2 p, float L, float dens, float life) {
  vec2 cs = vec2(2.4 * L, L);
  vec2 q = p / cs, c = floor(q), f = q - c;
  float h = hash(c + 7.0), h2 = hash(c + 19.0);
  if (h > dens) return 0.0;
  vec2 cpx = cs * uScale;
  vec2 o = vec2(0.3 + 0.4 * h2, 0.3 + 0.4 * fract(h2 * 7.13));
  vec2 d = (f - o) * cpx;
  float half_ = cpx.x * mix(0.2, 0.28, fract(h * 11.7));
  float x = d.x / half_;
  if (abs(x) > 1.0) return 0.0;
  float amp = min(cpx.y * 0.09, 2.2);
  float y = amp * sin(x * 3.14159), slope = amp * 3.14159 / half_ * cos(x * 3.14159);
  float dist = abs(d.y - y) / sqrt(1.0 + slope * slope);
  float w = 0.8 * uDpr;
  float cov = clamp(w * 0.5 + 0.5 - dist * uDpr, 0.0, 1.0) * min(w, 1.0);
  // Each wavelet comes and goes on its own slow rhythm (about 9 s), smoothly; Calm keeps a third of it.
  float cyc = 0.5 + 0.5 * sin(uTime * 0.7 + h2 * 6.2832);
  float fade = 1.0 - life * (1.0 - smoothstep(0.15, 0.7, cyc));
  return cov * smoothstep(1.0, 0.55, abs(x)) * fade * mix(0.55, 1.0, fract(h * 5.3));
}

// A click on the water: one small ring (seen a little from the side, like the boats) that spreads to ~40 px and fades
// in under a second.
float tapRing(vec2 map) {
  float dt = uTime - uTap.z;
  if (dt < 0.0 || dt > 0.95) return 0.0;
  vec2 v = (map - uTap.xy) * uFxScale;
  v.y /= 0.62;
  float u = dt / 0.95, R = 3.0 + 17.0 * (1.0 - (1.0 - u) * (1.0 - u));
  float d = abs(length(v) - R) * uDpr;
  return clamp(1.1 - d, 0.0, 1.0) * pow(1.0 - u, 1.4) * smoothstep(0.0, 0.08, dt);
}

// An island's higher ground (each contour step up, better known): dune grass, then scrub, then a deeper green
// interior, as a chart tints its land by height.
const vec3 RISE[4] = vec3[4](vec3(0.859, 0.878, 0.659), vec3(0.769, 0.835, 0.592), vec3(0.659, 0.773, 0.522), vec3(0.525, 0.690, 0.447));

// An island: warm sand, darker wet sand in a band just inside the coast; inland, terraces of greener ground behind
// each upper contour (a crisp step in a faint warm pencil, a little shade just inside it).
vec3 island(float land, float g, vec4 nz) {
  float inC = (land - uLevels[0]) / max(g, 1e-7) / uDpr;
  vec3 col = SAND;
  float shade = 0.0;
  for (int i = 1; i < 5; i++) {
    if (land < uLevels[i] - 3.0 * g) break;
    float d = (land - uLevels[i]) / max(g, 1e-7), on = clamp(d + 0.5, 0.0, 1.0);
    col = mix(col, RISE[i - 1], on);
    shade = max(shade, on * (1.0 - smoothstep(0.0, 6.0 * uDpr, d)));
  }
  col *= (1.0 - 0.06 * shade) * (1.0 + (nz.r - 0.5) * 0.025);
  col = mix(col, WET, (1.0 - smoothstep(3.5, 9.0, inC)) * 0.85);
  float up = 0.0;
  for (int i = 1; i < 5; i++) up = max(up, contourLine(i, land, g, 0.8));
  return mix(col, SAND_PENCIL, up * 0.6);
}

vec3 ground(vec2 map, vec2 css) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gv = groundValue(f), gg = rate(gv);
  vec2 dist = disturb(map);
  vec2 dg = vec2(dFdx(dist.r), -dFdy(dist.r));            // the wake's push (derivatives before any branch)
  // Paper and pigment texture, fixed to the map: r fine grain, g blotches, b fibres.
  vec4 nz = noiseTex(map * 1.4);
  float amp = mix(0.33, 1.0, uMotion);

  if (land > 0.08 + 3.0 * g) return island(land, g, nz);

  // The open sea: a light blue, with slow blots drifting through it very faintly (uBlot: their phase, eased with
  // the level in JS, so a change of level never slides them).
  float blot = noise(map / 260.0 + uBlot) - 0.5;
  float gran = ((nz.r - 0.5) * 0.55 + (nz.g - 0.5) * 0.45) * 0.4;
  vec3 col = uSea * (1.0 + blot * 0.05 + gran * 0.035);
  // The shallows: a turquoise shelf over the weak ground (terrain(f).y; its edge in CSS px, wandering a little with
  // the blots) and always a band round each island's coast (its slope on a log scale, so the band keeps its width
  // round small and large islands alike). Opaque: it reads as shallow water, not a stain.
  vec3 t = terrain(f);
  float dIn = (gv - uGroundLevel) / max(gg, 1e-7) / uDpr + blot * 12.0;
  float shelf = max(smoothstep(-5.0, 3.0, dIn), smoothstep(0.5, 1.0, t.y));
  float ll = log(max(land, 1e-5));
  float coast = smoothstep(-6.4, -2.6, ll);
  float sh = max(shelf, coast);
  col = mix(col, uShallows * (1.0 + gran * 0.03), sh);
  // Lighter over the sand by a beach; a little deeper just inside the shelf's edge, where it drops off.
  col = mix(col, SHALLOW_LIGHT, coast * coast * 0.75);
  float drop = smoothstep(-4.0, 0.0, dIn) * (1.0 - smoothstep(1.0, 9.0, dIn)) * (1.0 - coast);
  col = mix(col, DROP, drop * 0.22);

  // Open water: where the wavelets, the gust and the wake show (they thin out over the shallows).
  float open_ = 1.0 - smoothstep(0.12, 0.45, sh);
  float gust = 0.0;
  if (uGust.z > 0.0 && open_ > 0.0) {
    float along = dot(map, uWind) + (noise(map / 700.0) - 0.5) * 520.0;
    gust = uGust.z * exp(-pow((along - uGust.x) / uGust.y, 2.0)) * open_;
  }
  col *= 1.0 - gust * 0.05;
  float wet = 1.0 - smoothstep(0.004, 0.02, land);
  float wake = dist.r * wet;
  if (open_ > 0.0) {
    vec2 p = map - uDrift - uWind * gust * 5.0 / uScale - (length(dg) > 1e-6 ? normalize(dg) : vec2(0.0)) * wake * 6.0 / uScale;
    float dens = 0.5 * open_ + gust * 0.42;
    float s = log2(12.0 / uScale), L = exp2(ceil(s)), fz = 1.0 - (ceil(s) - s);
    float life = 0.7 * amp;
    float wv = fz > 0.02 ? waveLayer(p, L, dens, life) * fz : 0.0;
    if (fz < 0.98) wv += waveLayer(p, L * 0.5, dens, life) * (1.0 - fz);
    col = mix(col, WAVE_INK, wv * (0.4 + gust * 0.3));
  }
  // A little foam where the boat just passed.
  col = mix(col, uSurface, wake * 0.3);
  col = mix(col, uContour, tapRing(map) * 0.6 * (1.0 - smoothstep(0.03, 0.06, land)));

  // The surf: a white band along the coast that breathes slowly in and out (about 8 s), its edge broken.
  if (land > 0.02) {
    float breathe = 0.5 + 0.5 * sin(uTime * 6.2832 / 8.0) * amp;
    float edge = mix(0.064, 0.038, breathe) + (noise(map / 7.0) - 0.5) * 0.012;
    col = mix(col, uSurface, smoothstep(edge - 0.6 * g, edge + 0.6 * g, land) * 0.92);
    col = mix(col, island(land, g, nz), smoothstep(0.08 - 0.7 * g, 0.08 + 0.7 * g, land));
  }
  // The coast: crisp ink, the one hard line on the chart.
  col = mix(col, mix(uContour, uInk, 0.5), contourLine(0, land, g, 1.25));
  return col;
}`;

// ---------------------------------------------------------------- state

/** A wake point: where the boat was, its heading, when, and whether the water there (and each side) is open. */
interface WakePoint {
  x: number;
  y: number;
  a: number;
  time: number;
  wet: boolean;
  arm: [boolean, boolean];
}

/** A boat as the scene keeps it. */
type Boat = Agent & { trail?: WakePoint[]; gone?: number; goneBy?: 'ahead' | 'under'; goneWet?: boolean; mine?: number; warmup?: boolean };
const isRoute = (p: ScenePath): p is RoutePath => 'adopt' in p;

let api: SceneApi | null = null;
let planner = new Planner();
const water = { drift: [0, 0] as [number, number], blot: 0, gust: { at: 0, start: 0, end: 0, next: 6, speed: 0, width: 1 } };
/** The disturbance pass has run once (its first run builds its shader: done early, not at a boat's first frame). */
let stirred = false;

/** Water at a map point: off the islands and their surf. */
const onWater = (a: SceneApi, x: number, y: number) => a.field.at(x, y)[0] < 0.006;

/** The names on the map in map units (from `drawBackdrop`, as last drawn), so the buoy never sits on one. */
let names: Array<[number, number, number, number]> = [];

/** How far a map point is inside the shelf (weak ground) or an island's shallows (>= 0), or out on open water (< 0). */
const covered = (a: SceneApi, x: number, y: number) => {
  const [land, cover] = a.field.spline(x, y);
  // The shelf's edge as the shader draws it (groundValue at the outline's level) and the shallows round a coast
  // (land scaled up to the same order: none reads -0.06, like the water a fair way off a shelf).
  return Math.max(cover - PENCIL_KNOWN * land - GROUND_LEVEL, (land - 0.0015) * 40);
};

/**
 * The buoy's distance past the shelf's outer edge, CSS px: clear of the edge's soft fall-off and its wander (the
 * turquoise shows from ~5 px out, and the blots move the edge up to 6 px).
 */
const BUOY_OFF = 18;

/**
 * A fixed spot for the buoy: open water a little off a shelf's outer edge (out from a region on screen along a
 * random bearing, BUOY_OFF px past the edge), never over weak or known ground, a topic or a name; on screen. If no
 * such spot is in view, it is placed off screen (nothing shows).
 */
function buoySpot(a: SceneApi, seed: number): ScenePath {
  const R = rng(seed + 3), W = a.cam.width, H = a.cam.height, k = 1 / a.cam.scale;
  const inView = (x: number, y: number, m: number) => {
    const [sx, sy] = a.toScreen(x, y);
    return sx > m && sy > 70 + m && sx < W - m && sy < H - m;
  };
  const starts = a.map.regions.filter((r) => inView(r.x, r.y, 0));
  const clear = (x: number, y: number) => {
    if (!inView(x, y, 50)) return false;
    // Open water all round it (11 px out), so it floats clear of the shelf's edge however the blots move it.
    if (covered(a, x, y) >= 0) return false;
    for (let i = 0; i < 8; i++) if (covered(a, x + Math.cos((i * TAU) / 8) * 11 * k, y + Math.sin((i * TAU) / 8) * 11 * k) >= 0) return false;
    if (a.map.topics.some((q) => Math.hypot(q.x - x, q.y - y) < 16 * k)) return false;
    const m = 12 * k;
    return !names.some(([x0, y0, x1, y1]) => x > x0 - m && x < x1 + m && y > y0 - m && y < y1 + m);
  };
  for (let i = 0; i < 48 && starts.length; i++) {
    const r = starts[Math.floor(R() * starts.length)]!, ang = R() * TAU, dx = Math.cos(ang) * 2 * k, dy = Math.sin(ang) * 2 * k;
    const p = { x: r.x, y: r.y };
    // Out to the shelf's outer edge (the first open water on the bearing), then a little further.
    let j = 0;
    while (j++ < 600 && covered(a, p.x, p.y) >= 0) {
      p.x += dx;
      p.y += dy;
    }
    p.x += (dx * BUOY_OFF) / 2;
    p.y += (dy * BUOY_OFF) / 2;
    if (j < 600 && clear(p.x, p.y)) return { length: 0, at: () => ({ x: p.x, y: p.y, angle: 0, turn: 0 }) };
  }
  const [x, y] = a.toMap(-400, -400);
  return { length: 0, at: () => ({ x, y, angle: 0, turn: 0 }) };
}

/** Each live frame: plan routes, move the water, follow the boats (their look-out, wakes and the bow's push). */
function frame(a: SceneApi, dt: number) {
  const lv = a.level, k = 1 / a.cam.scale, now = a.time;
  planner.step(a, now);
  // An empty stamp (strength 0) a second in, so the disturbance pass runs once long before the first bow's push.
  if (!stirred && now > 1) {
    const [x, y] = a.toMap(a.cam.width / 2, a.cam.height / 2);
    a.stamp(x, y, 4 * k, 0, 0);
    stirred = true;
  }
  // The water drifts with the wind, about 3 px a second at the fit view (a third of it at Calm); the blots too.
  const v = 9 * (0.33 + 0.67 * lv);
  water.drift[0] += WIND[0] * v * dt;
  water.drift[1] += WIND[1] * v * dt;
  water.blot += 0.004 * (0.33 + 0.67 * lv) * dt;
  a.set('uDrift', water.drift);
  a.set('uBlot', water.blot);
  // A gust every 26-36 s, crossing the view slowly along the wind (about 18 s; fainter at Calm).
  const Gu = water.gust;
  let lo = Infinity, hi = -Infinity;
  for (const [sx, sy] of [[0, 0], [a.cam.width, 0], [0, a.cam.height], [a.cam.width, a.cam.height]] as const) {
    const [x, y] = a.toMap(sx, sy), along = x * WIND[0] + y * WIND[1];
    lo = Math.min(lo, along);
    hi = Math.max(hi, along);
  }
  if (now > Gu.next) {
    Gu.start = Gu.at = lo - 400 * k;
    Gu.end = hi + 400 * k;
    Gu.speed = (Gu.end - Gu.at) / 18;
    Gu.width = 210 * k;
    Gu.next = now + 26 + Math.random() * 10;
  }
  Gu.at += Gu.speed * dt;
  // Its strength eases in and out at the ends of its crossing (off screen anyway), so nothing steps.
  const f = (Gu.at - Gu.start) / Math.max(1e-6, Gu.end - Gu.start);
  const ease = f < 1 ? smooth(0, 0.08, f) * (1 - smooth(0.92, 1, f)) : 0;
  a.set('uGust', [Gu.at, Gu.width, ease * (0.4 + 0.6 * lv)]);

  for (const b of a.agents as Boat[]) {
    if ((b.kind !== 'flyby' && b.kind !== 'farboat') || !isRoute(b.path)) continue;
    // A boat still waiting for a route sets out as soon as one is ready (off screen, so nothing shows).
    if (!b.path.plan && planner.plans.length && !b.leaving) b.path.adopt(planner.plans.shift()!, b.age);
    b.trail ??= [];
    while (b.trail.length && now - b.trail[0]!.time > 4.2) b.trail.shift();
    if (!b.path.plan || b.t >= 1) continue;
    const p = b.path.at(b.t);
    if (p.done) continue;
    if (b.main) b.pos = p;
    // An island dragged into its way just ahead: it fades out (it never sails over land). It looks ahead in px of the
    // zoom its route was planned at, so a zoom never changes what it sees.
    if (b.gone === undefined) {
      const why = blocked(b.path, p, b.path.plan.k, a.field);
      if (why) {
        b.gone = why === 'ahead' ? now : now - 0.6;
        b.goneBy = why;
        b.goneWet = a.field.at(p.x, p.y)[0] <= LAND;
      }
    }
    b.mine = b.gone !== undefined ? Math.max(0, 1 - (now - b.gone) / 1.2) : 1;
    // Faded out: it ends here (its wake still fades), so the next boat need not wait for it.
    if (b.mine <= 0) {
      b.duration = Math.max(1e-3, b.age);
      continue;
    }
    const last = b.trail[b.trail.length - 1];
    if (!last || now - last.time > 0.06) {
      const o = 12 * k, nx = -Math.sin(p.angle) * o, ny = Math.cos(p.angle) * o;
      b.trail.push({ x: p.x, y: p.y, a: p.angle, time: now, wet: onWater(a, p.x, p.y), arm: [onWater(a, p.x - nx, p.y - ny), onWater(a, p.x + nx, p.y + ny)] });
    }
    // The bow pushes the wavelets aside a little (heals in ~3 s; the same at both levels).
    if (b.main && b.mine > 0.5) {
      const c = Math.cos(p.angle), s = Math.sin(p.angle);
      a.stamp(p.x - c * 10 * k, p.y - s * 10 * k, 11 * k, 0.5 * b.alpha, 0);
    }
  }
}

// ---------------------------------------------------------------- drawing, in ink

/**
 * The folded paper boat, drawn in ink: crisp lines over white paper, the shaded panels hatched like an engraving.
 * Seen from the side; yaw turns it (its width follows cos(yaw), so an end-on boat is narrow). The shading sits on
 * the side away from the light whatever way it faces, so nothing flips.
 */
const PB_SHADOW: Array<[number, number]> = [[-15, 0], [15, 0], [10, 4], [-10, 4]];
const SAIL: Array<[number, number]> = [[-8, -1], [0, -15], [8, -1]], SAIL_SHADE: Array<[number, number]> = [[0, -15], [8, -1], [0, -1]];
const HULL: Array<[number, number]> = [[-15, -2.5], [15, -2.5], [10, 4.2], [-10, 4.2]], FLAP: Array<[number, number]> = [[10.5, -2.5], [15, -2.5], [10, 4.2], [6.5, 4.2]];
const SAIL_HATCH: Array<[[number, number], [number, number]]> = [];
for (let v = -13; v <= -1.5; v += 1.6) SAIL_HATCH.push([[0, v], [9, v - 3.5]]);
const HULL_HATCH: Array<[[number, number], [number, number]]> = [];
for (let u = 5; u <= 16; u += 1.5) HULL_HATCH.push([[u, -3], [u - 3.5, 5]]);

function drawPaperBoat(ctx: CanvasRenderingContext2D, under: CanvasRenderingContext2D, x: number, y: number, yaw: number, s: number, pal: ScenePalette, alpha: number, now: number, seed: number, lv: number) {
  const w = 0.45 + 0.55 * Math.abs(Math.cos(yaw));
  const bob = Math.sin(now * 1.5 + seed) * (0.3 + 0.5 * lv), roll = Math.sin(now * 1.1 + seed * 3) * (0.02 + 0.03 * lv);
  // (One fixed shadow shape and size: a shadow sprite per width would cost a blur each time it changed.)
  softShadow(under, PB_SHADOW, x + 3 * s, y + 4 * s, 0, s * 0.8, 2.2, 0.15 * alpha);
  const cr = Math.cos(roll), sr = Math.sin(roll), Y = y + bob * s;
  const T = (u: number, v: number): [number, number] => [x + (u * w * cr - v * sr) * s, Y + (u * w * sr + v * cr) * s];
  const poly = (pts: Array<[number, number]>) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => {
      const [px, py] = T(u, v);
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    });
    ctx.closePath();
  };
  const hatch = (pts: Array<[number, number]>, lines: Array<[[number, number], [number, number]]>) => {
    ctx.save();
    poly(pts);
    ctx.clip();
    ctx.beginPath();
    for (const [[u0, v0], [u1, v1]] of lines) {
      const [a, b] = T(u0, v0), [c, d] = T(u1, v1);
      ctx.moveTo(a, b);
      ctx.lineTo(c, d);
    }
    ctx.stroke();
    ctx.restore();
  };
  const line = (u0: number, v0: number, u1: number, v1: number) => {
    const [a, b] = T(u0, v0), [c, d] = T(u1, v1);
    ctx.moveTo(a, b);
    ctx.lineTo(c, d);
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pal.surface;
  ctx.strokeStyle = pal.ink;
  // The sail first (behind the hull's front), then the hull.
  poly(SAIL);
  ctx.fill();
  ctx.lineWidth = 0.55;
  ctx.globalAlpha = alpha * 0.55;
  hatch(SAIL_SHADE, SAIL_HATCH);
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 0.95;
  poly(SAIL);
  ctx.stroke();
  poly(HULL);
  ctx.fill();
  ctx.lineWidth = 0.55;
  ctx.globalAlpha = alpha * 0.55;
  hatch(FLAP, HULL_HATCH);
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 0.95;
  poly(HULL);
  ctx.stroke();
  // The crease of the sail and the hull's fold.
  ctx.lineWidth = 0.7;
  ctx.globalAlpha = alpha * 0.75;
  ctx.beginPath();
  line(0, -15, 0, -2.5);
  line(-11.5, 1, 11.5, 1);
  line(10.5, -2.5, 6.5, 4.2);
  ctx.stroke();
  // Two strokes of water at its foot.
  ctx.lineWidth = 0.7;
  ctx.globalAlpha = alpha * 0.6;
  ctx.beginPath();
  for (const [u0, u1, v1] of [[9, 17, 4.2], [-9, -17, 4.4]] as const) {
    const [a, b] = T(u0, 5.2), [c, d] = T(u1, v1);
    ctx.moveTo(a, b);
    ctx.quadraticCurveTo((a + c) / 2, b + 0.8 * s, c, d);
  }
  ctx.stroke();
}

/**
 * The small sailing boat far off (under the topics): ink lines, a white hull and sails. `facing` runs smoothly from
 * -1 to 1 with the heading (through 0 the boat is seen end-on), so a turn never flips it.
 */
function drawFarBoat(c: CanvasRenderingContext2D, x: number, y: number, facing: number, heel: number, s: number, pal: ScenePalette, alpha: number, now: number, seed: number) {
  const rock = heel + Math.sin(now * 1.25 + seed) * 0.025;
  c.save();
  c.translate(x, y);
  c.scale(facing * s, s);
  c.rotate(rock * Math.sign(facing || 1));
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.globalAlpha = alpha;
  c.fillStyle = pal.surface;
  c.strokeStyle = pal.contour;
  c.lineWidth = 0.95 / s;
  c.beginPath();
  c.moveTo(-12, -3.2);
  c.lineTo(13.5, -4.2);
  c.quadraticCurveTo(11.5, 1.6, 5, 2.6);
  c.lineTo(-5.5, 2.8);
  c.quadraticCurveTo(-10.5, 2.2, -12, -3.2);
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(1.4, -27);
  c.lineTo(1.4, -6.2);
  c.lineTo(-10.5, -6.4);
  c.quadraticCurveTo(-5.5, -15.5, 1.4, -27);
  c.closePath();
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(2.6, -24.5);
  c.quadraticCurveTo(9.5, -13, 12.4, -4.9);
  c.quadraticCurveTo(8, -4.6, 3.6, -5.6);
  c.closePath();
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(1.4, -3.6);
  c.lineTo(1.4, -28.5);
  c.stroke();
  c.restore();
}

/**
 * The V wake: two thin arms opening behind the boat, a few boat lengths long (`reach` px), fading with distance and
 * age; only on water (a stretch over the surf or an island is left out). Six small paths, one per strength.
 */
function drawWake(ctx: CanvasRenderingContext2D, trail: WakePoint[], now: number, toScreen: (x: number, y: number) => [number, number], alpha: number, reach: number, life: number, pal: ScenePalette) {
  if (trail.length < 2 || alpha <= 0.003) return;
  const B = 6, arms: Path2D[] = [];
  for (let i = 0; i < B; i++) arms.push(new Path2D());
  for (const side of [-1, 1]) {
    let prev: [number, number] | null = null, d = 0, last: [number, number] | null = null;
    for (let i = trail.length - 1; i >= 0; i--) {
      const p = trail[i]!, age = now - p.time;
      if (age > life) break;
      const c = toScreen(p.x, p.y);
      if (last) d += Math.hypot(c[0] - last[0], c[1] - last[1]);
      last = c;
      if (d > reach) break;
      if (d < 9) {
        prev = null;
        continue;
      }
      const off = 1.5 + 0.32 * (d - 9), nx = -Math.sin(p.a) * side, ny = Math.cos(p.a) * side;
      const q: [number, number] = [c[0] + nx * off, c[1] + ny * off];
      const ok = p.wet && p.arm[side > 0 ? 1 : 0];
      const f = Math.pow(1 - d / reach, 1.2) * Math.pow(Math.max(0, 1 - age / life), 1.5), band = Math.min(B - 1, Math.floor((1 - f) * B));
      if (prev && ok) {
        arms[band]!.moveTo(prev[0], prev[1]);
        arms[band]!.lineTo(q[0], q[1]);
      }
      prev = ok ? q : null;
    }
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = pal.contour;
  ctx.lineWidth = 0.8;
  for (let i = 0; i < B; i++) {
    ctx.globalAlpha = alpha * 0.5 * (1 - (i + 0.5) / B);
    ctx.stroke(arms[i]!);
  }
}

/** A chart buoy off a shelf: a small can with a top mark, bobbing a little, under the topics. */
function drawBuoy(under: CanvasRenderingContext2D, a: Agent, view: AgentView) {
  const p = a.path.at(0), [x, y] = view.toScreen(p.x, p.y), now = view.time, pal = view.palette;
  // It fades in and out over a couple of seconds, and away if a dragged region's shelf or island covers its spot.
  const f = a.alpha * smooth(0, 2, a.duration - a.age) * (api ? 1 - smooth(-0.02, 0, covered(api, p.x, p.y)) : 1);
  if (f <= 0.003) return;
  const bob = Math.sin(now * 1.4 + a.seed), tilt = Math.sin(now * 0.9 + a.seed * 2) * 0.12;
  softShadow(under, [[-3, -3], [3, -3], [3, 3], [-3, 3]], x + 2.5, y + 3, 0, 1, 1.4, 0.15 * f);
  under.save();
  under.translate(x, y + bob * 0.6);
  under.rotate(tilt);
  under.globalAlpha = f;
  under.lineWidth = 0.9;
  under.strokeStyle = pal.ink;
  under.fillStyle = pal.surface;
  under.lineCap = 'round';
  under.beginPath();
  under.moveTo(-3.4, 2.4);
  under.lineTo(-2.4, -3);
  under.lineTo(2.4, -3);
  under.lineTo(3.4, 2.4);
  under.closePath();
  under.fill();
  under.stroke();
  under.fillStyle = pal.ink;
  under.fillRect(-2.6, -0.6, 5.2, 1.4);
  under.beginPath();
  under.moveTo(0, -3);
  under.lineTo(0, -6.2);
  under.stroke();
  under.beginPath();
  under.arc(0, -7, 1.2, 0, TAU);
  under.fill();
  under.globalAlpha = f * 0.5;
  under.lineWidth = 0.7;
  under.strokeStyle = pal.contour;
  under.beginPath();
  under.moveTo(-6.5, 3.3 - bob * 0.3);
  under.lineTo(-4, 3.1);
  under.moveTo(4, 3.1);
  under.lineTo(6.5, 3.3 - bob * 0.3);
  under.stroke();
  under.restore();
}

function drawAgent(ctx: CanvasRenderingContext2D, agent: Agent, view: AgentView) {
  const pal = view.palette, now = view.time, under = view.under, a = agent as Boat;
  if (a.kind === 'buoy') return drawBuoy(under, a, view);
  const main = a.kind === 'flyby';
  // The warm-up (a nearly invisible draw a few frames after start): the boat and its wake without a route, so their
  // shapes and the shadow sprite are built then, not at the first real boat's first frame.
  if (a.warmup) {
    const [mx, my] = view.toMap(view.width / 2, view.height / 2), k = 1 / view.scale;
    const fake = [0, 1, 2, 3, 4, 5].map((i): WakePoint => ({ x: mx - i * 8 * k, y: my, a: 0, time: now - i * 0.06, wet: true, arm: [true, true] }));
    drawWake(under, fake, now, view.toScreen, a.alpha, 95, 4, pal);
    if (main) {
      // (softShadow skips anything fainter than 0.002, so its sprite is built here at a strength that cannot show.)
      softShadow(under, PB_SHADOW, view.width / 2, view.height / 2, 0, 1.3 * 0.8, 2.2, 0.0025);
      drawPaperBoat(ctx, under, view.width / 2, view.height / 2, 0.3, 1.3, pal, a.alpha, now, 7, view.level);
    } else drawFarBoat(under, view.width / 2, view.height / 2, 0.8, 0.03, 0.55, pal, a.alpha, now, 7);
    return;
  }
  const A = a.alpha * (a.mine ?? 1);
  if (a.trail) drawWake(under, a.trail, now, view.toScreen, A * (main ? 1 : 0.45), main ? 95 : 45, main ? 4 : 3, pal);
  if (a.t >= 1 || !isRoute(a.path) || !a.path.plan || A <= 0.002) return;
  const p = a.path.at(a.t);
  if (p.done) return;
  const [x, y] = view.toScreen(p.x, p.y);
  if (main) {
    // It turns a little about its heading as it goes (a paper boat is never quite straight).
    drawPaperBoat(ctx, under, x, y, p.angle + Math.sin(a.age * 0.35 + a.seed) * 0.3, 1.3, pal, A, now, a.seed, view.level);
  } else drawFarBoat(under, x, y, clamp(Math.cos(p.angle) * 3, -1, 1), 0.03, 0.55, pal, A * 0.65, now, a.seed);
}

// ---------------------------------------------------------------- the topics

/**
 * Every topic as a dark ink dot on a thin light halo (the runtime's `pointHalo`), so it reads at a glance on the
 * sand, the shallows and the open sea alike: the small unlearned specks in ink with a floor on their size, so each
 * stays countable at the fit view; new topics beside known land an open ring on a light ring (the ground shows
 * through); learned ones a dot whose strength still shows, within a range that never fades it out.
 */
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, info: PointInfo): boolean | void {
  const ink = info.palette.ink;
  const disc = (r: number, color: string, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  };
  if (info.kind === 'speck') {
    // The sprite's centre is its half-width: the speck and its halo stay inside it.
    const R = Math.min(Math.max(1.45, size), x - 2);
    disc(R + 1, HALO, 1);
    disc(R, ink, info.alpha);
    return;
  }
  if (info.kind === 'ring') {
    // The halo as a ring only: its middle cleared, so the water or the sand shows inside.
    ctx.globalCompositeOperation = 'destination-out';
    disc(Math.max(0, size - info.lineWidth / 2 - 1.1), '#000', 1);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Math.min(1, info.alpha * 1.05);
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(0.8, info.lineWidth);
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.stroke();
    return;
  }
  disc(size, ink, Math.min(1, 0.55 + 0.45 * info.alpha));
}

/** The other screens: the faintest wavelets, a few small tildes in the chart's blue ink. */
function drawWavelets(ctx: CanvasRenderingContext2D, size: number) {
  const R = rng(41);
  ctx.strokeStyle = WAVE_INK;
  ctx.lineWidth = 0.8;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.09;
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const cx = R() * size, cy = R() * size, half = 5 + R() * 3, amp = 1.3;
    // Each tilde drawn again a tile away where it crosses the edge, so the tile repeats without a seam.
    for (const ox of [0, -size, size])
      for (const oy of [0, -size, size]) {
        const x0 = cx + ox, y0 = cy + oy;
        if (x0 + half < 0 || x0 - half > size || y0 + amp < 0 || y0 - amp > size) continue;
        ctx.moveTo(x0 - half, y0);
        for (let s = 1; s <= 8; s++) {
          const u = -1 + s / 4;
          ctx.lineTo(x0 + u * half, y0 + Math.sin(u * Math.PI) * amp);
        }
      }
  }
  ctx.stroke();
}

/** The test hook's view of the sea (a demo server with test routes only): the planner and the boats. */
function hook(): void {
  const w = window as { __brainScene?: Record<string, unknown> };
  const s = w.__brainScene;
  if (!s || s.id !== 'sea') return;
  s.sea = () => ({
    ready: planner.plans.length,
    boats: ((api?.agents ?? []) as Boat[]).flatMap((b) => {
        const P = b.path;
        if (!isRoute(P)) return [];
        const pos = P.plan && b.t < 1 ? P.at(b.t) : null;
        const route: Array<{ x: number; y: number }> = [];
        if (P.plan) for (let i = 0; i <= 200; i++) { const q = P.atD((P.length * i) / 200); route.push({ x: q.x, y: q.y }); }
        return [{ id: b.id, kind: b.kind, sailing: Boolean(P.plan), d: pos && !pos.done ? pos.d : null, length: P.length, gone: b.gone ?? null, goneBy: b.goneBy ?? null, goneWet: b.goneWet ?? null, route }];
      }),
  });
  /** Known land at a map point, exactly as the ground shader sees it. */
  s.land = (x: number, y: number) => api?.field.spline(x, y)[0] ?? 0;
  /** How far a map point is inside the shallows or an island (>= 0), or out on open water (< 0). */
  s.covered = (x: number, y: number) => (api ? covered(api, x, y) : -1);
  /** The point `d` map units along a boat's route. */
  s.along = (id: number, d: number) => {
    const b = ((api?.agents ?? []) as Boat[]).find((q) => q.id === id);
    if (!b || !isRoute(b.path) || !b.path.plan) return null;
    const q = b.path.atD(d);
    return { x: q.x, y: q.y };
  };
}

const sea: Scene = {
  id: 'sea',
  fragment,
  colors: { sea: SEA, shallows: SHALLOWS },
  uniforms: { uWind: 'vec2', uDrift: 'vec2', uBlot: 'float', uGust: 'vec3', uTap: 'vec4' },
  // r: the wake's push on the wavelets (heals in ~3 s). g unused.
  decay: [3, 1],
  // (No stillHz: the water drifts, the wavelets come and go and the surf breathes, so the ground is drawn every
  // frame, never stepped; at Calm too, slower and smaller.)
  pointHalo: () => HALO,
  // The prototype's marks, as strong as there: the unlearned specks dark ink dots (about 0.88 of ink, where the app's
  // are faint pencil), the open rings near full ink, the learned dots 0.6-1 of ink by strength; their halo with them.
  pointStrength: { speck: 2.4, ring: 2.2, dot: 1.6 },
  agents: [
    // The paper boat: one at a time at both levels; its duration is set by its route when it sets out.
    { kind: 'flyby', duration: [40, 40], linger: 4.5, path: (_api, _seed, a) => routePath(a, 58, planner) },
    // Lively only, under the topics: the far sailing boat (slow, on its own planned route) and a buoy.
    { kind: 'farboat', high: { every: 45, max: 1 }, duration: [80, 80], linger: 3.5, path: (_api, _seed, a) => routePath(a, 26, planner) },
    { kind: 'buoy', high: { every: 45, max: 1 }, duration: [32, 40], path: (a, seed) => buoySpot(a, seed) },
  ],

  init(a) {
    api = a;
    planner = new Planner();
    stirred = false;
    names = [];
    water.drift = [0, 0];
    water.blot = 0;
    water.gust = { at: 0, start: 0, end: 0, next: 6, speed: 0, width: 1 };
    a.set('uWind', WIND);
    a.set('uDrift', water.drift);
    a.set('uBlot', 0);
    a.set('uGust', [0, 1, 0]);
    a.set('uTap', [0, 0, -100, 0]);
    hook();
  },

  frame,

  // A click on the water: one small ring, drawn in the shader.
  tap(a, x, y) {
    a.set('uTap', [x, y, a.time, 0]);
    a.animate(1);
  },

  drawPoint,
  drawAgent,
  // Nothing drawn: the names' places are only noted (in map units), for the buoy.
  drawBackdrop(_ctx, view) {
    names = view.labels.map((l) => {
      const [x0, y0] = view.toMap(l.x - l.w / 2, l.y - l.h / 2), [x1, y1] = view.toMap(l.x + l.w / 2, l.y + l.h / 2);
      return [x0, y0, x1, y1];
    });
  },

  backdrop: { size: 160, draw: (ctx, size) => drawWavelets(ctx, size) },
};

export default sea;
