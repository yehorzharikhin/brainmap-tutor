import { LEVELS } from '../../graph/relief';
import type { Agent, AgentView, BackdropView, PointInfo, Scene, SceneApi, ScenePath } from '../types';

/**
 * Dark mirrors (ADR 0029), the animated twin of Black: polish is mastery. Unknown ground is a sheet of black glass
 * in large facets, each tilted a little, at rest, with its own fixed sheen under a soft room light fixed to the
 * viewer. Weak ground (covered, not known) is frosted glass: a definite matte sheet clearly lighter than the black
 * glass, densest inward, thinning to a soft outer edge with a faint etched line, its grain finer towards the known
 * land. Known land is a slab of clear dark glass whose inside stays dark (the best contrast for points and names),
 * each contour step up (better known) a terrace of brighter, cool-blue polished glass, and whose edge carries light: a thin cold-white rim, brighter round taller land, the inner contour steps as
 * fainter lit lines, the rim's light bleeding out over the frost. A few upright mirror panes stand on the open
 * sheet, clear of the regions and the names.
 *
 * Every light that moves has a cause. The main fly-by is one ray traced on the CPU against the rims and the panes:
 * its head travels in from a screen edge, the beam stands (about 7.5 s, 4 s at Calm) while its entry angle drifts
 * by a degree or two, and fades. It is traced again every frame against the land as it is now, so a region dragged
 * into the beam deflects it at once. The ray lives in map units: a zoom or a pan never restarts it (its path, its head
and its light are the same on the map at every zoom; it is only cut where it leaves the view). Where it passes the facets glint and the frost glows; a rim it strikes lights,
 * and light runs round the rim from there; topics it touches flare softly. Lively adds slow motes of light sliding
 * along the rims; a click leaves a small four-point glint. The ray's entry (3-8 ms of tracing) is chosen ahead of
 * time, in slices, once the view has settled.
 */

const TAU = Math.PI * 2;
const SEGS = 14, STRIKES = 6, PANES = 5;
/** The cold glass tint the rims and the beam's glow take. */
const GLASS = '#9fc3d6';
/** Every point's thin dark halo, so it reads on frost, on a lit rim and on the black sheet alike. */
const HALO = '#050608';
/** The ray reflects off known land at this height (just inside the coast). */
const RIM = LEVELS[0]! * 1.08;
/** Seconds the view must stay still before the next ray's entry is planned. */
const PLAN_SETTLE = 0.25;
/** Candidate entries tried for a ray. */
const CANDIDATES = 32;

const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, v: number) => {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};

// ---------------------------------------------------------------- the ground

// The known land, as a slab of clear dark glass lit from its edge (ground() calls it near and inside the coast).
const KNOWN = `
vec3 known(vec3 below, vec2 map, vec2 css, float land, float g, float dpx, float bevelGlow, float rimLight) {
  float inS = clamp(dpx * uDpr + 0.5, 0.0, 1.0);
  // Inside: clear dark glass; near its edge the sheet shows through, dimmed, then only the dark.
  vec3 inside = uBg * 0.72 + uGlass * 0.012;
  if (dpx < 36.0) inside = mix(below * 0.32 + uGlass * 0.012, inside, smoothstep(0.0, 36.0, dpx));
  // Polish is mastery: each contour step up (better known) a clearly brighter layer of more polished glass, cool
  // blue where the frost is a matte grey, the room light catching it a little more towards its upper left, and lit
  // just inside its step. Still dark enough for the points and names.
  vec2 tr = terraces(land, g, 6.0);
  float sheen = 0.85 + 0.3 * clamp(0.5 - dot(css / max(vec2(1.0), uView), vec2(0.5)), 0.0, 1.0);
  inside += uGlass * (0.1 * tr.x * sheen + 0.09 * tr.y);
  vec3 col = mix(below, inside, inS);
  // The rim's light: brighter round taller land (a steeper coast), a thin luminous line at the coast with the light
  // caught just inside it. (Its wide bleed out over the frost is added in ground(), for every pixel.)
  float k = RIMK;
  vec3 rc = mix(uGlass, WHITE, 0.72);
  float line = isolineG(land, uLevels[0], g, 1.15);
  float inner = exp(-max(dpx, 0.0) / 2.6) * inS, outer = exp(-max(-dpx, 0.0) / 9.0) * (1.0 - inS);
  col += rc * k * (line * 0.62 + inner * 0.16);
  // The inner contour steps: fainter lit lines.
  float gp = max(g / uDpr, 1e-7);
  for (int i = 1; i < 4; i++) {
    float vis = uLevelFade[i] * smoothstep(uGap * 0.75, uGap * 1.1, uStep[i] / max(g * uDpr * uScale, 1e-7));
    if (vis <= 0.0 || land < uLevels[i] - 3.0 * g) continue;
    float di = (land - uLevels[i]) / gp;
    col += rc * vis * (clamp(1.0 - abs(di) * uDpr, 0.0, 1.0) * 0.2 + exp(-max(di, 0.0) / 2.0) * step(0.0, di) * 0.04);
  }
  // The ray: where it struck, the rim lights (and light runs along it from there); a little of its glow.
  col += rc * rimLight * (line * 1.2 + inner * 0.7 + outer * 0.3);
  return col + rc * bevelGlow * 0.02 * inS;
}`;

// Budget: field() 4 reads + noiseTex() 1; one 2x2 voronoi on the open sheet only; no noise(); the beam's segments
// and strikes only while a ray is alive (the ground does not redraw at rest).
const fragment = `
const vec3 WHITE = vec3(0.93, 0.95, 0.97);
const vec2 ROOM = vec2(-0.6, -0.8);                                 // towards the room light (upper left)
float RIMK = 1.0;                                                   // the rim's brightness here (set in ground())

// Facets: a voronoi of feature points S map units apart, searched in the 2x2 cells round p.
const float S = 520.0;
vec2 facetId; float facetEdge; vec2 facetN;
vec2 feature(vec2 o) {
  vec3 q = fract(vec3(o.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return o + 0.2 + 0.6 * fract((q.xx + q.yz) * q.zy);
}
void facets(vec2 p) {
  vec2 c = floor(p - 0.5);
  vec2 ra = feature(c) - p, rb = feature(c + vec2(1.0, 0.0)) - p, rc = feature(c + vec2(0.0, 1.0)) - p, rd = feature(c + 1.0) - p;
  vec4 d = vec4(dot(ra, ra), dot(rb, rb), dot(rc, rc), dot(rd, rd));
  bool ab = d.x < d.y, cd = d.z < d.w;
  vec2 r1 = ab ? ra : rb, r1b = ab ? rb : ra, r2 = cd ? rc : rd, r2b = cd ? rd : rc;
  float n1 = min(d.x, d.y), m1 = max(d.x, d.y), n2 = min(d.z, d.w), m2 = max(d.z, d.w);
  vec2 o1 = ab ? c : c + vec2(1.0, 0.0), o2 = cd ? c + vec2(0.0, 1.0) : c + 1.0;
  bool first = n1 < n2;
  vec2 near_ = first ? r1 : r2;
  float dn = min(n1, n2), ds = first ? min(m1, n2) : min(m2, n1);
  vec2 sec = first ? (m1 < n2 ? r1b : r2) : (m2 < n1 ? r2b : r1);
  vec2 dr = sec - near_;
  facetId = first ? o1 : o2; facetN = normalize(dr); facetEdge = (ds - dn) / (2.0 * length(dr));
}

// The raw sheet at a map point: each facet's own fixed sheen under the room light (a soft area light high above the
// upper left of the window, fixed to the viewer), its seams a ridge lit on the side facing the light. seamK fades
// the seams (under frost); beam: the ray's glow here (each facet catches it differently).
vec3 sheet(vec2 p, vec2 css, float seamK, float beam) {
  facets(p / S);
  vec3 h = fract(vec3(facetId.xyx) * vec3(0.1031, 0.1030, 0.0973) + 0.37);
  h += dot(h, h.yzx + 33.33);
  h = fract((h.xxy + h.yzz) * h.zyx);
  vec3 n = normalize(vec3((h.xy - 0.5) * 0.3, 1.0));
  vec3 l = normalize(vec3(-0.2 * uView.x - css.x, -0.45 * uView.y - css.y, 1.3 * uView.x));
  float nh = max(dot(n, normalize(l + vec3(0.0, 0.0, 1.0))), 0.0);
  vec3 col = uBg * mix(0.8, 1.6, h.z) + WHITE * (pow(nh, 30.0) * 0.035 + pow(nh, 200.0) * 0.05);
  float seam = clamp(1.1 - facetEdge * S * uScale * uDpr, 0.0, 1.0) * seamK;
  float lit = dot(-facetN, ROOM);
  col += seam * (0.016 + 0.05 * max(lit, 0.0) + beam * 0.5);
  col *= 1.0 - seam * 0.55 * max(-lit, 0.0);
  return col + mix(uGlass, WHITE, 0.45) * beam * (0.25 + 0.75 * h.y);
}

// A click: a small four-point glint that flares and fades in under a second.
vec3 glint(vec3 col, vec2 map) {
  float dt = uTime - uTap.z;
  if (dt < 0.0 || dt > 0.9) return col;
  vec2 v = (map - uTap.xy) * uFxScale;
  if (dot(v, v) > 600.0) return col;
  float env = smoothstep(0.0, 0.1, dt) * (1.0 - smoothstep(0.12, 0.9, dt));
  float L = 5.0 + 15.0 * smoothstep(0.0, 0.35, dt);
  vec2 a = abs(v);
  float arms = exp(-a.y * 1.4) * max(0.0, 1.0 - a.x / L) + exp(-a.x * 1.4) * max(0.0, 1.0 - a.y / L);
  return col + mix(uGlass, WHITE, 0.6) * (arms * 0.55 + exp(-dot(v, v) / 5.0) * 0.7) * env;
}
${KNOWN}
vec3 ground(vec2 map, vec2 css) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gc = rate(f.y);
  vec2 gm = fieldGrad(land);
  vec4 nz = noiseTex(map * uScale * uDpr);                          // fixed to the map, a device-pixel grain
  float gp = max(g / uDpr, 1e-7), dpx = (land - uLevels[0]) / gp;   // CSS px inside the coast
  // The owner's step: known land, weak ground, the background (ADR 0029).
  vec3 t = terrain(f);

  // The ray, while one is alive: its broad scatter (glow), the tight light round the beam (near), the head, and the
  // rims it strikes, each with a pulse of light running round the rim from the strike point.
  float glow = 0.0, near = 0.0, rimLight = 0.0;
  if (uSegN > 0) {
    for (int i = 0; i < ${SEGS}; i++) {
      if (i >= uSegN) break;
      vec2 a = uSeg[i].xy, ab = uSeg[i].zw - a, pa = map - a;
      float l2 = max(dot(ab, ab), 1e-6);
      // Far from the segment's line (over ~260 px) its light is below a hundredth: skip the rest.
      if (abs(pa.x * ab.y - pa.y * ab.x) * inversesqrt(l2) * uFxScale > 260.0) continue;
      float hh = clamp(dot(pa, ab) / l2, 0.0, 1.0);
      float d = length(pa - ab * hh) * uFxScale, I = mix(uSegI[i].x, uSegI[i].y, hh);
      glow += I * exp(-d / 60.0);
      if (d < 36.0) near = max(near, I * exp(-d * d / 160.0));
    }
    vec2 hd = (map - uHead.xy) * uFxScale;
    glow += uHead.z * exp(-length(hd) / 45.0) * 1.5;
    for (int i = 0; i < ${STRIKES}; i++) {
      if (uStrike[i].w <= 0.0) continue;
      vec2 d = (map - uStrike[i].xy) * uFxScale;
      float age = uTime - uStrike[i].z, run = (length(d) - 240.0 * age) / 9.0;
      rimLight += uStrike[i].w * exp(-dot(d, d) / 1500.0) * smoothstep(0.0, 0.25, age)
        + uStrike[i].w * exp(-run * run) * exp(-1.2 * max(age, 0.0)) * 1.4;
    }
  }

  // Frost: weak ground (covered, from the density of every topic, so it runs right up to the known land): a definite
  // matte sheet, clearly lighter than the black glass, densest inward and thinning over its outer ~30 map units to a
  // soft edge (fpx: CSS px inside that edge); its grain grows finer towards the known land.
  float fpx = (f.y - uGroundLevel) / max(gc, 1e-7) / uDpr;
  // (fpx is a distance only near the edge; inland the density itself says the frost is full.)
  float frost = max(smoothstep(-1.2, 2.8, fpx), t.y);
  float body = max(smoothstep(0.0, max(5.0, 30.0 * uScale), fpx), smoothstep(0.03, 0.45, f.y - uGroundLevel));
  // (Each part only where it can show: most of the window is open sheet.)
  if (dpx > -110.0) RIMK = mix(0.65, 1.15, smoothstep(0.6, 1.8, length(gm) / uSlope));
  vec3 col = vec3(0.0);                                            // deep in the known land: drawn below
  if (dpx <= 40.0) {
    col = sheet(map, css, 1.0 - frost, glow * 0.06);
    if (frost > 0.0 || fpx > -2.0) {
      float worked = smoothstep(-6.0, -2.6, log(max(land, 1e-5)));
      float grain = (nz.r - 0.5) * mix(0.042, 0.02, worked) + (nz.g - 0.5) * 0.02;
      vec3 frosted = mix(vec3(0.116, 0.122, 0.134), vec3(0.172, 0.18, 0.196), body) + grain
        + mix(uGlass, WHITE, 0.4) * (near * 0.14 + glow * 0.035);
      col = mix(col, frosted, frost * mix(0.9, 1.0, body));
      // A faint etched line along the frost's edge (catching a little light), off where the known land is near.
      col += mix(uGlass, WHITE, 0.5) * isolineG(f.y, uGroundLevel, gc, 0.6) * 0.045 * (1.0 - worked);
    }
    // The rim's light bleeds out over the frost and falls off gradually: a tight glow at the rim, then a wide one
    // that fades into the frost (so the step rim -> frost has no hard jump), weaker on bare glass.
    if (dpx < 0.5 && dpx > -110.0) {
      float outPx = max(-dpx, 0.0);
      float bleed = (exp(-outPx / 5.0) * 0.1 + exp(-outPx / 24.0) * 0.12) * (1.0 - clamp(dpx * uDpr + 0.5, 0.0, 1.0));
      col += mix(uGlass, WHITE, 0.72) * RIMK * bleed * (0.3 + 0.7 * frost);
    }
  }
  if (dpx > -30.0) col = known(col, map, css, land, g, dpx, glow, rimLight);
  return glint(col, map);
}`;

// ---------------------------------------------------------------- the ray, traced on the CPU

/** An upright mirror pane on the open sheet (map units): its middle and its two ends. */
export interface Pane {
  cx: number;
  cy: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Left out: it would touch a name, or a dragged region's ground reaches it (the ray ignores it then). */
  hidden: boolean;
  /** It touched a name on the opening view (decided once: the names come and go with the zoom, the panes do not). */
  byName?: boolean;
}

interface TracePoint {
  x: number;
  y: number;
  /** Map units along the ray. */
  s: number;
  /** Its light from here on (each reflection keeps 85%). */
  I: number;
}

interface Hit extends TracePoint {
  kind: 'pane' | 'rim';
}

/** One bounce's outgoing angle, kept to ease the next frame's. */
interface Bounce {
  kind: 'pane' | 'rim';
  x: number;
  y: number;
  a: number;
}

export interface Trace {
  pts: TracePoint[];
  hits: Hit[];
  length: number;
  /** It leaves the view (rather than ending past its last bounce). */
  exits: boolean;
  /** Map units per CSS px. */
  k: number;
  memo: Bounce[];
}

/** What tracing needs: the camera and the land exactly as the shader sees it. */
export type TraceApi = Pick<SceneApi, 'cam' | 'toMap' | 'field'>;

/** A map rectangle: x0, y0, x1, y1. */
export type Box = readonly [number, number, number, number];

/**
 * A living ray's own frame: the map units per scene px when it began (its steps, its tail and its fades are that many
 * map units at every zoom, so its path never changes with the view) and the view it began in (it is traced through
 * that view too, so zoomed in it still takes the whole way it took, and comes back into the view where it did).
 */
export interface RayFrame {
  k: number;
  box: Box;
}

/**
 * The ray from (x, y) at angle a, traced against the land as it is now (the shader's own B-spline field) and the
 * visible panes: marched in 6 px steps, each crossing found by bisection, so the bounce points move continuously
 * with the angle and the land. Each reflection keeps 85% of the light. It ends where it leaves the view, after 5
 * bounces, or 600 px after its third bounce or later (fading there).
 * frame: a living ray's own (`RayFrame`): its px are those of the zoom it began at, and it ends only where it leaves
 * both the view now and the view it began in. Unset: the view now (a candidate being planned).
 * memo / dt: the outgoing angle of each bounce last frame. Near a sharply curved rim a small slide of the bounce
 * point swings everything after it fast, so each outgoing angle eases towards the true one (at most ~3.5 degrees a
 * second): the beam always moves calmly. fast: the land is being dragged; the beam then follows within a moment (at
 * once while the clock is paused); while the clock is paused and only the view moves, each bounce holds its angle.
 */
export function trace(api: TraceApi, x: number, y: number, a: number, panes: readonly Pane[], memo?: Bounce[] | null, dt = 0, fast = false, frame?: RayFrame): Trace {
  const land = (px: number, py: number) => api.field.spline(px, py)[0];
  const kNow = 1 / api.cam.scale, k = frame?.k ?? kNow, W = api.cam.width, H = api.cam.height, B = frame?.box;
  const [vx0, vy0] = api.toMap(-40, -40), [vx1, vy1] = api.toMap(W + 40, H + 40);
  const inView = (px: number, py: number) => (px > vx0 && px < vx1 && py > vy0 && py < vy1) || (B !== undefined && px > B[0] && px < B[2] && py > B[1] && py < B[3]);
  const step = 6 * k, maxLen = 3400 * Math.max(k, kNow);
  let dx = Math.cos(a), dy = Math.sin(a), s = 0, I = 1, entered = false, after = 0, lPrev = land(x, y);
  const pts: TracePoint[] = [{ x, y, s: 0, I: 1 }], hits: Hit[] = [], out: Bounce[] = [];
  // The outgoing direction of bounce i, eased from last frame's when that bounce is still the same one. (nx, ny):
  // the mirror's normal; the eased direction must still leave on the side the true one does.
  const settle = (i: number, kind: Bounce['kind'], hx: number, hy: number, nx: number, ny: number) => {
    const want = Math.atan2(dy, dx), m = memo?.[i];
    let ang = want;
    if (m && m.kind === kind && Math.hypot(m.x - hx, m.y - hy) < 40 * k && (dt > 0 || !fast)) {
      // (A paused clock while only the view moves: the bounce holds its angle.)
      const d = Math.atan2(Math.sin(want - m.a), Math.cos(want - m.a)), lim = (fast ? 3 : 0.06) * dt;
      ang = dt > 0 ? m.a + clamp(d * Math.min(1, dt / (fast ? 0.15 : 0.6)), -lim, lim) : m.a;
      const side = dx * nx + dy * ny, eased = Math.cos(ang) * nx + Math.sin(ang) * ny;
      if (Math.sign(eased) !== Math.sign(side) || Math.abs(eased) < 0.05) ang = want;
    }
    out.push({ kind, x: hx, y: hy, a: ang });
    dx = Math.cos(ang);
    dy = Math.sin(ang);
  };
  while (s < maxLen) {
    const nx = x + dx * step, ny = y + dy * step;
    let tB = 2, pn: Pane | null = null;
    for (const p of panes) {
      if (p.hidden) continue;
      const ex = p.bx - p.ax, ey = p.by - p.ay, den = dx * step * ey - dy * step * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((p.ax - x) * ey - (p.ay - y) * ex) / den, u = ((p.ax - x) * dy * step - (p.ay - y) * dx * step) / den;
      if (t > 1e-4 && t <= 1 && u >= 0 && u <= 1 && t < tB) {
        tB = t;
        pn = p;
      }
    }
    if (pn) {
      const hx = x + dx * step * tB, hy = y + dy * step * tB, ex = pn.bx - pn.ax, ey = pn.by - pn.ay, el = Math.hypot(ex, ey);
      const mx = -ey / el, my = ex / el, d = dx * mx + dy * my;
      dx -= 2 * d * mx;
      dy -= 2 * d * my;
      s += step * tB;
      settle(hits.length, 'pane', hx, hy, mx, my);
      I *= 0.85;
      pts.push({ x: hx, y: hy, s, I });
      hits.push({ x: hx, y: hy, s, kind: 'pane', I });
      x = hx + dx * k * 0.3;
      y = hy + dy * k * 0.3;
      lPrev = land(x, y);
      if (hits.length >= 5) break;
      after = 0;
      continue;
    }
    const l = land(nx, ny);
    if (l > RIM && lPrev <= RIM) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 12; i++) {
        const m = (lo + hi) / 2;
        if (land(x + dx * step * m, y + dy * step * m) > RIM) hi = m;
        else lo = m;
      }
      const hx = x + dx * step * lo, hy = y + dy * step * lo, e = 5;
      let gx = land(hx + e, hy) - land(hx - e, hy), gy = land(hx, hy + e) - land(hx, hy - e);
      const gl = Math.hypot(gx, gy) || 1;
      gx /= gl;
      gy /= gl;
      const d = dx * gx + dy * gy;
      if (d > 0) {
        dx -= 2 * d * gx;
        dy -= 2 * d * gy;
      }
      settle(hits.length, 'rim', hx, hy, gx, gy);
      s += step * lo;
      I *= 0.85;
      pts.push({ x: hx, y: hy, s, I });
      hits.push({ x: hx, y: hy, s, kind: 'rim', I });
      x = hx;
      y = hy;
      lPrev = land(x, y);
      if (hits.length >= 5) break;
      after = 0;
      continue;
    }
    x = nx;
    y = ny;
    s += step;
    lPrev = l;
    after += step;
    if (inView(x, y)) entered = true;
    else if (entered) break;
    if (hits.length >= 3 && after > 600 * k) break;
  }
  pts.push({ x, y, s, I });
  return { pts, hits, length: s, exits: !inView(x, y), k, memo: out };
}

/** The ray's light at arc length s along segment i of a trace: dims with each bounce, fades past its last. */
function lightAt(tr: Trace, i: number, s: number): number {
  const A = tr.pts[i]!, last = tr.pts[tr.pts.length - 1]!, lastHit = tr.hits[tr.hits.length - 1];
  let I = A.I;
  if (!tr.exits && lastHit && s > lastHit.s) I *= clamp((last.s - s) / (500 * tr.k), 0, 1);
  return I;
}

/** Where a ray comes in: a point just beyond a screen edge (map units), its angle, and its length in scene px. */
interface Entry {
  x: number;
  y: number;
  a: number;
  len: number;
}

/**
 * The next ray's entry, chosen ahead of time (the prototype took 3-8 ms at the spawn): from a screen edge, the
 * candidate with 3-5 bounces that stays longest in view and keeps at least two bounces across the whole of its
 * drift. Planned in slices of a millisecond or two a frame once the view has been still for a moment, and again
 * whenever the view or the land changes; a ray due before its plan is ready waits for it, unseen, a few frames.
 */
class Planner {
  key = '';
  since = 0;
  done = false;
  sign: 1 | -1 = 1;
  best: (Entry & { score: number }) | null = null;
  private n = 0;
  private R = rng(1);
  private aims: Array<{ x: number; y: number }> | null = null;

  reset(key: string, now: number): void {
    this.key = key;
    this.since = now;
    this.done = false;
    this.best = null;
    this.n = 0;
    this.aims = null;
    this.R = rng(Math.floor(Math.random() * 1e9) + 101);
    this.sign = Math.random() < 0.5 ? 1 : -1;
  }

  /** The plan was used: the next ray gets a fresh one. */
  used(): void {
    this.key = '';
    this.done = false;
  }

  /** Tries candidates for up to `ms` milliseconds. */
  step(api: SceneApi, panes: readonly Pane[], ms: number): void {
    if (this.done) return;
    const t0 = performance.now(), R = this.R, W = api.cam.width, H = api.cam.height, k = 1 / api.cam.scale;
    const land = (x: number, y: number) => api.field.spline(x, y)[0];
    const [vx0, vy0] = api.toMap(0, 0), [vx1, vy1] = api.toMap(W, H);
    this.aims ??= api.map.topics.filter((t) => t.level > 0 && t.x > vx0 && t.x < vx1 && t.y > vy0 && t.y < vy1).map((t) => ({ x: t.x, y: t.y }));
    const aims = this.aims;
    while (this.n < CANDIDATES && !this.done) {
      this.n++;
      const e = Math.floor(R() * 4), f = 0.15 + R() * 0.7;
      const [x, y] = api.toMap(e === 0 ? -30 : e === 1 ? W + 30 : f * W, e === 2 ? -30 : e === 3 ? H + 30 : f * H);
      if (land(x, y) > RIM) continue;
      const aim = aims.length ? aims[Math.floor(R() * aims.length)]! : { x: (vx0 + vx1) / 2, y: (vy0 + vy1) / 2 };
      const a = Math.atan2(aim.y - y, aim.x - x) + (R() - 0.5) * 0.4;
      // Bounces across the drift (a billiard among curved rims is touchy: a degree can lose a bounce), so prefer an
      // entry whose bounces stay the same while it drifts.
      const tr = trace(api, x, y, a, panes);
      let lo = tr.hits.length, hi = lo;
      if (lo >= 2)
        for (const d of [0.01, 0.02, 0.03]) {
          const m = trace(api, x, y, a + d * this.sign, panes).hits.length;
          lo = Math.min(lo, m);
          hi = Math.max(hi, m);
          if (lo < 2) break;
        }
      const score = (lo >= 2 ? 100 : 0) + Math.min(lo, 5) * 10 - (hi - lo) * 8 + Math.min(tr.length / k, 2600) / 150;
      if (!this.best || score > this.best.score) this.best = { x, y, a, score, len: tr.length / k };
      if (lo >= 3 && hi === lo) this.done = true;
      if (performance.now() - t0 > ms) break;
    }
    if (this.n >= CANDIDATES) this.done = true;
    if (this.done && !this.best) {
      const [x, y] = api.toMap(-30, H * 0.4);
      this.best = { x, y, a: 0.2, score: 0, len: W };
    }
  }
}

/** A light point where the beam strikes a rim (map units), since when, how bright. */
interface Strike {
  x: number;
  y: number;
  t0: number;
  I: number;
}

/** The main fly-by's path: a ray, retraced every frame. `at` gives its head while it travels in. */
interface Beam extends ScenePath {
  beam: true;
  /** Null while its entry is still being planned (a few frames at most). */
  entry: Entry | null;
  sign: 1 | -1;
  /** Seconds of the agent's age before its entry was ready. */
  offset: number;
  travel: number;
  /** Its own frame (`RayFrame`), from when it began. */
  frame: RayFrame;
  /** Map units a second its head travels (it reaches the end of the view it began in after `travel`). */
  speed: number;
  /** Map units of the straight way in before its entry that this frame's trace starts with (zoomed out, it comes from beyond the view). */
  back: number;
  hold: number;
  cur: Trace | null;
  prev: Trace | null;
  swap: number;
  mix: number;
  strikes: Strike[];
  /** The land's version last traced against, and when it last changed (a drag: follow fast). */
  ver: number;
  verAt: number;
  at0: number;
  /** What the current trace was made for (clock, land, view). */
  memo: number[];
  env: number;
  headS: number;
  head: { x: number; y: number; angle: number; turn: number } | null;
}

const isBeam = (p: ScenePath): p is Beam => (p as Partial<Beam>).beam === true;

// ---------------------------------------------------------------- the scene's state (one map at a time)

let api: SceneApi | null = null;
let panes: Pane[] = [];
let placed = false;
let planner = new Planner();
/** The uniforms last sent: the window, and whether a ray's were. */
let sentView = '';
let rayOn = false;
/**
 * Which panes stand is part of the map, not of the view (ADR 0031): the names are looked at once, on the opening view
 * once it has been still a moment (`PANES_SETTLE`; `named`), and after that only the land counts, decided again once a
 * dragged region has been still a moment. A pan or a zoom never makes a pane come or go.
 */
let paneView = { key: '', since: 0, pending: false, decide: true, named: false };
const PANES_SETTLE = 0.35;
/** The bottom corners the map's own controls stand in (the key at the left, the zoom mark at the right), in CSS pixels. */
const CORNER_W = 180, CORNER_H = 170;
const segs = new Array<number>(SEGS * 4).fill(0), segI = new Array<number>(SEGS * 2).fill(0), strikes = new Array<number>(STRIKES * 4).fill(0);

/** Panes, placed once in open sheet between the clusters, away from topics and weak ground. */
function placePanes(api: SceneApi): Pane[] {
  const R = rng(4242), box = api.field.box(), out: Pane[] = [], topics = api.map.topics;
  for (let tries = 0; tries < 8000 && out.length < PANES; tries++) {
    const x = box.x + 200 + R() * (box.w - 400), y = box.y + 200 + R() * (box.h - 400);
    const [l, c] = api.field.at(x, y);
    if (l > 0.0005 || c > 0.06) continue;
    let nearG = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU;
      nearG = Math.max(nearG, api.field.at(x + Math.cos(a) * 280, y + Math.sin(a) * 280)[1]);
    }
    if (nearG < 0.3) continue;
    if (out.some((p) => Math.hypot(p.cx - x, p.cy - y) < 520)) continue;
    if (topics.some((t) => Math.hypot(t.x - x, t.y - y) < 170)) continue;
    const a = (R() - 0.5) * 1.3, half = 55 + R() * 20, ex = Math.cos(a) * half, ey = Math.sin(a) * half;
    if (api.field.at(x + ex, y + ey)[1] > 0.06 || api.field.at(x - ex, y - ey)[1] > 0.06) continue;
    out.push({ cx: x, cy: y, ax: x - ex, ay: y - ey, bx: x + ex, by: y + ey, hidden: false });
  }
  return out;
}

/** The land's typical slope at the coast (land per map unit), for the rim's brightness. */
function coastSlope(api: SceneApi): number {
  const box = api.field.box(), R = rng(99), sl: number[] = [];
  for (let i = 0; i < 40000 && sl.length < 300; i++) {
    const x = box.x + R() * box.w, y = box.y + R() * box.h, l = api.field.at(x, y)[0];
    if (Math.abs(l - LEVELS[0]!) > 0.01) continue;
    const e = 4, gx = api.field.at(x + e, y)[0] - api.field.at(x - e, y)[0], gy = api.field.at(x, y + e)[0] - api.field.at(x, y - e)[0];
    sl.push(Math.hypot(gx, gy) / (2 * e));
  }
  sl.sort((a, b) => a - b);
  return sl.length ? sl[sl.length >> 1]! : 0.002;
}

/** Once the land exists (the ground's first draw): the panes and the coast's slope. */
function setUp(api: SceneApi): void {
  if (placed || api.field.box().w <= 0) return;
  placed = true;
  panes = placePanes(api);
  api.set('uSlope', coastSlope(api));
}

/** What the panes' standing depends on: the view until the names were looked at once, then the land alone. */
const paneKey = (api: SceneApi) => (paneView.named ? `${api.field.version}` : viewKey(api));

/** What a plan is good for: the view and the land. */
const viewKey = (api: SceneApi) => `${api.cam.origin.x}|${api.cam.origin.y}|${api.cam.scale}|${api.cam.width}|${api.cam.height}|${api.cam.zoom ?? 1}|${api.field.version}`;

/** The entry angle now: it drifts about 1.7 degrees one way and back over ~18 s, from rest. */
const angleAt = (b: Beam, e: Entry, age: number) => e.a + 0.015 * (1 - Math.cos((age / 18) * TAU)) * b.sign;

/** Starts a planned ray: the head travels in at ~650 px a second, the beam stands 7.5 s (at both levels), then fades over 1.6 s. */
function begin(api: SceneApi, a: Agent, b: Beam, e: Entry, sign: 1 | -1): void {
  b.entry = e;
  b.sign = sign;
  b.offset = a.age;
  b.travel = clamp(e.len / 650, 2, 4.5);
  const k = 1 / api.cam.scale, [x0, y0] = api.toMap(-40, -40), [x1, y1] = api.toMap(api.cam.width + 40, api.cam.height + 40);
  b.frame = { k, box: [x0, y0, x1, y1] };
  b.speed = (e.len * k) / b.travel;
  b.hold = 7.5;
  b.ver = api.field.version;
  a.duration = b.offset + b.travel + b.hold + 1.6;
  a.linger = 0;
}

/** A new ray: its entry from the plan if it is ready for this view; otherwise it waits for the plan, unseen. */
function makeBeam(api: SceneApi, a: Agent): Beam {
  const b: Beam = {
    beam: true, length: 0, entry: null, sign: 1, offset: 0, travel: 2, frame: { k: 1, box: [0, 0, 0, 0] }, speed: 0, back: 0, hold: 4, cur: null, prev: null, swap: -10, mix: 1, strikes: [],
    ver: -1, verAt: -10, at0: 0, memo: [], env: 0, headS: 0, head: null,
    at: () => retraced(api, a, b).head ?? { x: b.entry?.x ?? -1e6, y: b.entry?.y ?? -1e6, angle: b.entry?.a ?? 0, turn: 0 },
  };
  a.linger = 0;
  if (a.warmup) {
    // The runtime's warm-up draw (nearly invisible, once): any entry will do, no planning.
    const [x, y] = api.toMap(-30, api.cam.height * 0.4);
    begin(api, a, b, { x, y, a: 0.2, len: api.cam.width }, 1);
    b.offset = 0;
    return b;
  }
  const key = viewKey(api);
  if (planner.done && planner.key === key && planner.best) {
    begin(api, a, b, planner.best, planner.sign);
    planner.used();
  } else {
    if (planner.key !== key || planner.done) planner.reset(key, api.time);
    // Long enough to wait for its plan; set properly when the plan is ready.
    a.duration = 60;
  }
  return b;
}

/**
 * Retraces the ray for this frame (once per clock tick, land and view), keeps the previous path for a short
 * cross-fade when the new one differs in its bounces (a region dragged in, a pane's end passed), and works out the
 * head, the light envelope and the strikes.
 */
function retraced(api: SceneApi, a: Agent, b: Beam): Beam {
  const e = b.entry;
  if (!e) return b;
  const now = api.time, cam = api.cam, ver = api.field.version;
  const memo = [now, ver, cam.origin.x, cam.origin.y, cam.scale, cam.width, cam.height, a.age];
  if (b.cur && memo.every((v, i) => v === b.memo[i])) return b;
  b.memo = memo;
  // While the land changes (a drag), the beam follows quickly; otherwise its bounces ease calmly.
  const fast = ver !== b.ver || now - b.verAt < 0.5;
  if (ver !== b.ver) {
    b.ver = ver;
    b.verAt = now;
  }
  const age = Math.max(0, a.age - b.offset), ang = angleAt(b, e, age);
  // Zoomed out (or panned), the entry may be on screen: the ray then starts further back along its way in, beyond the
  // view, so it still comes from off screen.
  b.back = wayIn(api, e, ang, b.frame.k);
  const sx = e.x - Math.cos(ang) * b.back, sy = e.y - Math.sin(ang) * b.back;
  const tr = trace(api, sx, sy, ang, panes, b.cur?.memo, b.cur ? now - b.at0 : 0, fast, b.frame);
  b.at0 = now;
  const k = tr.k, old = b.cur;
  if (old) {
    // A jump: the bounces change in number or kind, or one leaps (a bounce that slides with a dragged region is not
    // a jump: the beam simply follows it). Mid cross-fade, the path on show stays the old one.
    const jump = old.hits.length !== tr.hits.length || old.hits.some((h, i) => h.kind !== tr.hits[i]!.kind || Math.hypot(h.x - tr.hits[i]!.x, h.y - tr.hits[i]!.y) > 40 * k);
    if (jump) {
      if (!(b.prev && b.mix < 0.5)) b.prev = old;
      b.swap = now;
    }
  }
  b.cur = tr;
  b.mix = smooth(0, 0.3, now - b.swap);
  // The envelope: on while it travels and stands, out over the last 1.6 s; the runtime's fade too.
  b.env = a.alpha * (1 - smooth(a.duration - 1.6, a.duration, a.age));
  b.head = null;
  b.headS = Math.min(tr.length, b.back + b.speed * age);
  if (b.headS < tr.length) {
    const P = tr.pts;
    let i = 1;
    while (i < P.length - 1 && P[i]!.s < b.headS) i++;
    const A = P[i - 1]!, B = P[i]!, w = clamp((b.headS - A.s) / (B.s - A.s || 1), 0, 1);
    b.head = { x: A.x + (B.x - A.x) * w, y: A.y + (B.y - A.y) * w, angle: Math.atan2(B.y - A.y, B.x - A.x), turn: 0 };
  }
  // Strikes: rim hits behind the head. One that stays near where it was keeps its start time.
  b.strikes = tr.hits
    .filter((h) => h.kind === 'rim' && h.s <= b.headS)
    .map((h) => {
      const m = b.strikes.find((q) => Math.hypot(q.x - h.x, q.y - h.y) < 30 * k);
      return { x: h.x, y: h.y, t0: m ? m.t0 : now, I: h.I };
    });
  return b;
}

/**
 * The screen itself in map units, `pad` scene px beyond its edges. Zoomed in, the scene's window is the default view's
 * and reaches past the screen (ADR 0031); whether the entry is on screen is a question about the screen.
 */
function screenBox(api: SceneApi, pad: number): Box {
  const c = api.cam, z = c.zoom ?? 1, sw = c.screen?.width ?? c.width * z, sh = c.screen?.height ?? c.height * z;
  const cx = c.origin.x + c.width / 2 / c.scale, cy = c.origin.y + c.height / 2 / c.scale;
  const hx = (sw / 2 / z + pad) / c.scale, hy = (sh / 2 / z + pad) / c.scale;
  return [cx - hx, cy - hy, cx + hx, cy + hy];
}

/**
 * How far back from its entry a ray starts this frame (map units): 0 while the entry is off screen; otherwise straight
 * back along its way in to just beyond the view (30 px), stopping short of known land or a pane in the way.
 */
function wayIn(api: SceneApi, e: Entry, ang: number, k: number): number {
  const [x0, y0, x1, y1] = screenBox(api, 30);
  if (e.x <= x0 || e.x >= x1 || e.y <= y0 || e.y >= y1) return 0;
  const dx = -Math.cos(ang), dy = -Math.sin(ang);
  const tx = dx > 1e-9 ? (x1 - e.x) / dx : dx < -1e-9 ? (x0 - e.x) / dx : Infinity;
  const ty = dy > 1e-9 ? (y1 - e.y) / dy : dy < -1e-9 ? (y0 - e.y) / dy : Infinity;
  let max = Math.min(tx, ty);
  for (const p of panes) {
    if (p.hidden) continue;
    const ex = p.bx - p.ax, ey = p.by - p.ay, den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p.ax - e.x) * ey - (p.ay - e.y) * ex) / den, u = ((p.ax - e.x) * dy - (p.ay - e.y) * dx) / den;
    if (t > 0 && u >= 0 && u <= 1) max = Math.min(max, t - k);
  }
  const st = 6 * k;
  let back = 0;
  while (back < max) {
    const n = Math.min(max, back + st);
    if (api.field.spline(e.x + dx * n, e.y + dy * n)[0] > RIM) break;
    back = n;
  }
  return Math.max(0, back);
}

/** Walks a trace's segments up to the head: (A, end of the drawn part, its share of the segment, index). */
function eachSegment(tr: Trace, headS: number, fn: (A: TracePoint, B: TracePoint, e: number, f: number, i: number) => void): void {
  const P = tr.pts;
  for (let i = 1; i < P.length; i++) {
    const A = P[i - 1]!, B = P[i]!;
    if (A.s >= headS) break;
    const e = Math.min(B.s, headS);
    fn(A, B, e, (e - A.s) / (B.s - A.s || 1), i);
  }
}

/**
 * The shader's view of the live rays: segments (the current path, and the previous one while they cross-fade), head,
 * strikes. Returns whether a ray lives or waits for its plan.
 */
function sendRays(api: SceneApi): boolean {
  let n = 0, any = false, waiting = false, head: number[] = [0, 0, 0, 0];
  segs.fill(0);
  segI.fill(0);
  strikes.fill(0);
  for (const a of api.agents) {
    if (a.kind !== 'flyby' || !isBeam(a.path)) continue;
    const b = a.path;
    if (!b.entry) {
      // Still planning: a few frames of slices, then it starts from here.
      planner.step(api, panes, 3);
      if (planner.done && planner.best) {
        begin(api, a, b, planner.best, planner.sign);
        planner.used();
      } else {
        waiting = true;
        continue;
      }
    }
    retraced(api, a, b);
    if (!b.cur) continue;
    any = true;
    if (b.head) a.pos = { x: b.head.x, y: b.head.y };
    const add = (tr: Trace, w: number) =>
      eachSegment(tr, b.headS, (A, B, e, f, i) => {
        if (n >= SEGS) return;
        segs.splice(n * 4, 4, A.x, A.y, A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f);
        segI.splice(n * 2, 2, lightAt(tr, i - 1, A.s) * w * b.env, lightAt(tr, i - 1, e) * w * b.env);
        n++;
      });
    add(b.cur, b.mix);
    if (b.prev && b.mix < 1) add(b.prev, 1 - b.mix);
    if (b.head) head = [b.head.x, b.head.y, b.env, 0];
    b.strikes.slice(0, STRIKES).forEach((s, i) => strikes.splice(i * 4, 4, s.x, s.y, s.t0, s.I * b.env));
  }
  if (any || rayOn) {
    rayOn = any;
    api.set('uSegN', n);
    api.set('uSeg', segs);
    api.set('uSegI', segI);
    api.set('uHead', head);
    api.set('uStrike', strikes);
  }
  return any || waiting;
}

// ---------------------------------------------------------------- drawing

/** A mote's course: it slides slowly along an edge of the known land, following the field. */
function rimCourse(api: SceneApi, seed: number, L: number): ScenePath {
  const land = (x: number, y: number) => api.field.spline(x, y)[0];
  const R = rng(seed + 7), k = 1 / api.cam.scale, W = api.cam.width, H = api.cam.height;
  const seen = api.map.topics.filter((t) => {
    if (t.level <= 0) return false;
    const [sx, sy] = api.toScreen(t.x, t.y);
    return sx > 40 && sy > 40 && sx < W - 40 && sy < H - 40;
  });
  let x: number, y: number;
  if (seen.length) {
    const t = seen[Math.floor(R() * seen.length)]!;
    x = t.x;
    y = t.y;
  } else [x, y] = api.toMap(W / 2, H / 2);
  const e = 3 * k;
  const grad = (): [number, number, number] => {
    const gx = (land(x + e, y) - land(x - e, y)) / (2 * e), gy = (land(x, y + e) - land(x, y - e)) / (2 * e), gl = Math.hypot(gx, gy) || 1e-9;
    return [gx / gl, gy / gl, gl];
  };
  const a0 = R() * TAU;
  for (let i = 0; i < 400 && land(x, y) > L; i++) {
    x += Math.cos(a0) * 2 * k;
    y += Math.sin(a0) * 2 * k;
  }
  const dir = R() < 0.5 ? 1 : -1, S: Array<[number, number]> = [];
  for (let i = 0; i < 140; i++) {
    const [gx, gy] = grad();
    x += -gy * dir * 1.2 * k;
    y += gx * dir * 1.2 * k;
    const [hx, hy, hl] = grad(), c = clamp((L - land(x, y)) / hl, -2 * k, 2 * k);
    x += hx * c;
    y += hy * c;
    S.push([x, y]);
  }
  const n = S.length - 1;
  let length = 0;
  for (let i = 1; i <= n; i++) length += Math.hypot(S[i]![0] - S[i - 1]![0], S[i]![1] - S[i - 1]![1]);
  return {
    length,
    at(u) {
      const f = clamp(u, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), w = f - i, A = S[i]!, B = S[i + 1]!;
      return { x: A[0] + (B[0] - A[0]) * w, y: A[1] + (B[1] - A[1]) * w, angle: Math.atan2(B[1] - A[1], B[0] - A[0]), turn: 0 };
    },
  };
}

// Soft points of light, one sprite per size (drawn at twice the size, for sharp screens), stamped.
const sprites = new Map<number, HTMLCanvasElement>();
function lightSprite(r: number): HTMLCanvasElement {
  let c = sprites.get(r);
  if (!c) {
    const n = Math.ceil(r * 2) + 2;
    c = document.createElement('canvas');
    c.width = c.height = n * 2;
    const g = c.getContext('2d')!, gr = g.createRadialGradient(n, n, 0, n, n, r * 2);
    gr.addColorStop(0, 'rgba(236,240,244,1)');
    gr.addColorStop(0.3, 'rgba(159,195,214,0.3)');
    gr.addColorStop(1, 'rgba(159,195,214,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, n * 2, n * 2);
    sprites.set(r, c);
  }
  return c;
}
const glowAt = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number) => {
  if (a <= 0.003) return;
  const c = lightSprite(r);
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(c, x - c.width / 4, y - c.height / 4, c.width / 2, c.height / 2);
};

/** An upright mirror pane seen from above and a little from the south, with its shadow and its reflection in the sheet. */
function drawPane(ctx: CanvasRenderingContext2D, p: Pane, view: BackdropView) {
  let [ax, ay] = view.toScreen(p.ax, p.ay), [bx, by] = view.toScreen(p.bx, p.by);
  if (ax > bx) [ax, ay, bx, by] = [bx, by, ax, ay];
  const len = Math.hypot(bx - ax, by - ay), h = clamp(len * 0.55, 8, 40);
  // Its soft shadow on the sheet, away from the room light (lower right).
  const sx = h * 0.8, sy = h * 0.5, mx = (ax + bx) / 2, my = (ay + by) / 2;
  const sg = ctx.createLinearGradient(mx, my, mx + sx, my + sy);
  sg.addColorStop(0, 'rgba(0,0,0,0.6)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sg;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx + sx, by + sy);
  ctx.lineTo(ax + sx, ay + sy);
  ctx.closePath();
  ctx.fill();
  // Its reflection in the glass sheet: a faint soft fade just below its foot.
  const rg = ctx.createLinearGradient(0, my, 0, my + h * 0.5);
  rg.addColorStop(0, 'rgba(150,175,190,0.09)');
  rg.addColorStop(1, 'rgba(150,175,190,0)');
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx, by + h * 0.5);
  ctx.lineTo(ax, ay + h * 0.5);
  ctx.closePath();
  ctx.fill();
  // The face: a mirror showing the dark hall, lighter towards its top, with one soft diagonal sheen.
  const top = Math.min(ay, by) - h, fg = ctx.createLinearGradient(0, top, 0, Math.max(ay, by));
  fg.addColorStop(0, 'rgb(92,110,122)');
  fg.addColorStop(1, 'rgb(26,31,37)');
  ctx.fillStyle = fg;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx, by - h);
  ctx.lineTo(ax, ay - h);
  ctx.closePath();
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = 'rgba(214,228,238,0.22)';
  ctx.lineWidth = Math.max(1.2, len * 0.06);
  ctx.beginPath();
  ctx.moveTo(ax + (bx - ax) * 0.25, ay + (by - ay) * 0.25 + 2);
  ctx.lineTo(ax + (bx - ax) * 0.5, ay + (by - ay) * 0.5 - h - 2);
  ctx.stroke();
  ctx.restore();
  // The edges: the top bright, the sides thin and lit, the foot dark.
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(170,200,216,0.55)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ax, ay - h);
  ctx.moveTo(bx, by);
  ctx.lineTo(bx, by - h);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(240,244,248,0.95)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(ax, ay - h);
  ctx.lineTo(bx, by - h);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(6,7,9,0.95)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
}

/** The ray: a fine bright line with a little bloom under the topics and names; its head and the topics it touches flare on top. */
function drawRay(ctx: CanvasRenderingContext2D, a: Agent, b: Beam, view: AgentView) {
  if (!api || !b.entry) return;
  retraced(api, a, b);
  const cur = b.cur;
  if (!cur) return;
  const u = view.under;
  // The runtime's warm-up draw (nearly invisible, a few frames after start) takes every path a real ray takes, the
  // gradient and the glow sprites included, so the first frame of a real one builds nothing.
  const warm = Boolean(a.warmup);
  if (warm) [6, 7].forEach(lightSprite);
  // Dimmer after each bounce; the previous path fades out while the new one fades in.
  u.globalCompositeOperation = 'lighter';
  u.lineCap = 'round';
  const stroke = (tr: Trace, w: number) =>
    eachSegment(tr, b.headS, (A, B, e, f, i) => {
      const [x0, y0] = view.toScreen(A.x, A.y), [x1, y1] = view.toScreen(A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f);
      const i0 = lightAt(tr, i - 1, A.s) * w * b.env, i1 = lightAt(tr, i - 1, e) * w * b.env;
      if (i0 + i1 < 0.004 && !warm) return;
      for (const [lw, al, rgb] of [[5, 0.1, '159,195,214'], [1, 0.85, '236,242,246']] as const) {
        // A gradient only where the light changes along the segment (the fading end).
        if (Math.abs(i0 - i1) < 0.02 && !(warm && i === 1)) {
          u.strokeStyle = `rgb(${rgb})`;
          u.globalAlpha = (al * (i0 + i1)) / 2;
        } else {
          const gr = u.createLinearGradient(x0, y0, x1, y1);
          gr.addColorStop(0, `rgba(${rgb},${al * i0})`);
          gr.addColorStop(1, `rgba(${rgb},${al * i1})`);
          u.strokeStyle = gr;
          u.globalAlpha = 1;
        }
        u.lineWidth = lw;
        u.beginPath();
        u.moveTo(x0, y0);
        u.lineTo(x1, y1);
        u.stroke();
      }
    });
  stroke(cur, b.mix);
  if (b.prev && b.mix < 1) stroke(b.prev, 1 - b.mix);
  // On top: the head while it travels, and the topic points the beam touches, flaring softly while touched (the
  // beam's segments on screen once, each with a box; only topics in a box are measured).
  ctx.globalCompositeOperation = 'lighter';
  if (b.head) {
    const [x, y] = view.toScreen(b.head.x, b.head.y);
    glowAt(ctx, x, y, 7, 0.8 * b.env);
  }
  const boxes: Array<{ x0: number; y0: number; ex: number; ey: number; l2: number; I: number; bx0: number; bx1: number; by0: number; by1: number }> = [];
  eachSegment(cur, b.headS, (A, B, _e, f) => {
    const [x0, y0] = view.toScreen(A.x, A.y), [x1, y1] = view.toScreen(A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f);
    boxes.push({ x0, y0, ex: x1 - x0, ey: y1 - y0, l2: (x1 - x0) ** 2 + (y1 - y0) ** 2 || 1, I: A.I, bx0: Math.min(x0, x1) - 8, bx1: Math.max(x0, x1) + 8, by0: Math.min(y0, y1) - 8, by1: Math.max(y0, y1) + 8 });
  });
  const fade = b.env * b.mix, ox = view.origin.x, oy = view.origin.y, sc = view.scale;
  ctx.strokeStyle = 'rgb(236,240,244)';
  ctx.lineWidth = 0.8;
  for (const t of api.map.topics) {
    const tx = (t.x - ox) * sc, ty = (t.y - oy) * sc;
    let best = 8, I = 0;
    for (const g of boxes) {
      if (tx < g.bx0 || tx > g.bx1 || ty < g.by0 || ty > g.by1) continue;
      const hh = clamp(((tx - g.x0) * g.ex + (ty - g.y0) * g.ey) / g.l2, 0, 1), d = Math.hypot(g.x0 + g.ex * hh - tx, g.y0 + g.ey * hh - ty);
      if (d < best) {
        best = d;
        I = g.I;
      }
    }
    const fl = (1 - smooth(2, 8, best)) * fade * I;
    if (fl < 0.01) continue;
    glowAt(ctx, tx, ty, 6, 0.55 * fl);
    const L = 4 + 4 * fl;
    ctx.globalAlpha = 0.5 * fl;
    ctx.beginPath();
    ctx.moveTo(tx - L, ty);
    ctx.lineTo(tx + L, ty);
    ctx.moveTo(tx, ty - L);
    ctx.lineTo(tx, ty + L);
    ctx.stroke();
  }
}

/**
 * Points: the app's marks on a thin dark halo (the runtime's `pointHalo`); unknown topics stronger than the app's
 * faint specks (`pointStrength`), each speck on a dark disc of its own, so it reads on frost and glass alike.
 */
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, info: PointInfo): boolean | void {
  const disc = (r: number, color: string, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  };
  if (info.kind === 'speck') {
    // The sprite's centre is its half-width: the speck and its halo stay inside it.
    const R = Math.min(Math.max(1.2, size * 1.6), x - 1.7);
    disc(R + 1.1, HALO, 1);
    disc(R, info.color, info.alpha);
    return;
  }
  if (info.kind === 'ring') {
    ctx.globalAlpha = info.alpha;
    ctx.strokeStyle = info.color;
    ctx.lineWidth = info.lineWidth;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.stroke();
    return;
  }
  disc(size, info.color, info.alpha);
}

/** The other screens: the faintest facet seams, a tile of a periodic voronoi drawn once. */
function drawSeams(ctx: CanvasRenderingContext2D, size: number) {
  const n = 3, cell = size / n, R = rng(77), feat: Array<[number, number]> = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) feat.push([(i + 0.2 + 0.6 * R()) * cell, (j + 0.2 + 0.6 * R()) * cell]);
  const px = Math.round(size), canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d')!, img = g.createImageData(px, px);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      let d1 = Infinity, d2 = Infinity, p1: [number, number] = [0, 0], p2: [number, number] = [0, 0];
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const ii = (cx + i + n) % n, jj = (cy + j + n) % n, f = feat[jj * n + ii]!;
          const fx = f[0] + Math.floor((cx + i) / n) * size - x - 0.5, fy = f[1] + Math.floor((cy + j) / n) * size - y - 0.5, d = fx * fx + fy * fy;
          if (d < d1) {
            d2 = d1;
            p2 = p1;
            d1 = d;
            p1 = [fx, fy];
          } else if (d < d2) {
            d2 = d;
            p2 = [fx, fy];
          }
        }
      // The distance to the seam: to the bisector of the nearest two features.
      const dist = (d2 - d1) / (2 * Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1);
      const k = (y * px + x) * 4, a = clamp(1 - dist, 0, 1);
      img.data[k] = 214;
      img.data[k + 1] = 226;
      img.data[k + 2] = 236;
      img.data[k + 3] = Math.round(a * 255 * 0.035);
    }
  g.putImageData(img, 0, 0);
  ctx.drawImage(canvas, 0, 0, size, size);
}

const mirrors: Scene = {
  id: 'mirrors',
  fragment,
  colors: { glass: GLASS },
  uniforms: { uView: 'vec2', uSlope: 'float', uSegN: 'int', uSeg: `vec4[${SEGS}]`, uSegI: `vec2[${SEGS}]`, uHead: 'vec4', uStrike: `vec4[${STRIKES}]`, uTap: 'vec4' },
  decay: [1, 1],
  // The glass is at rest: the ground redraws only while a ray lives, for a click, a level change or a view change.
  stillHz: 0,
  pointHalo: () => HALO,
  // The prototype's marks: unknown topics clearly stronger than the app's faint specks, open rings a little stronger.
  pointStrength: { speck: 3, ring: 1.6 },
  // The ray (main, one at a time; it stands a while), and in Lively a few slow motes of light on the rims.
  agents: [
    { kind: 'flyby', duration: [14, 14], linger: 0, ground: true, path: (api, _seed, a) => makeBeam(api, a) },
    { kind: 'mote', high: { every: 6, max: 3 }, duration: [14, 20], path: (api, seed) => rimCourse(api, seed, LEVELS[0]! * 1.04) },
  ],

  init(a) {
    api = a;
    panes = [];
    placed = false;
    planner = new Planner();
    sentView = '';
    rayOn = false;
    paneView = { key: '', since: 0, pending: false, decide: true, named: false };
    a.set('uSlope', 0.002);
    a.set('uSegN', 0);
    a.set('uSeg', segs.fill(0));
    a.set('uSegI', segI.fill(0));
    a.set('uHead', [0, 0, 0, 0]);
    a.set('uStrike', strikes.fill(0));
    a.set('uTap', [0, 0, -100, 0]);
    hook();
  },

  frame(a) {
    setUp(a);
    // Still for a moment: the panes are decided again, for the view as it now is.
    if (paneView.pending && paneKey(a) === paneView.key && a.time - paneView.since > PANES_SETTLE) {
      paneView.pending = false;
      paneView.decide = true;
      a.redrawBack();
    } else if (!paneView.named && !paneView.pending && !paneView.decide && paneView.key && a.time - paneView.since > PANES_SETTLE) {
      // The opening view has been still a moment and its names were not looked at yet.
      paneView.decide = true;
      a.redrawBack();
    }
    const scr = a.cam.screen ?? a.cam, view = `${scr.width}|${scr.height}`;
    if (view !== sentView) {
      sentView = view;
      a.set('uView', [scr.width, scr.height]);
    }
    // The next ray's entry, ahead of time: once the view has been still a moment, and not while a ray lives.
    if (sendRays(a)) return;
    const key = viewKey(a);
    if (key !== planner.key) planner.reset(key, a.time);
    else if (!planner.done && a.time - planner.since > PLAN_SETTLE) planner.step(a, panes, 1.2);
  },

  // A click: a small four-point glint, drawn in the shader; the ground redraws every frame for a second.
  tap(a, x, y) {
    a.set('uTap', [x, y, a.time, 0]);
    a.animate(1);
  },

  drawPoint,

  // The panes stand on the sheet under the points. One that touched a name, or stood in a bottom corner under the map's
  // controls, on the opening view stays away, and one that
  // a dragged region's ground reaches steps aside (the ray ignores it then); both are decided only once things have
  // been still a moment (`paneView`), and a pan or a zoom never decides anything: the panes are part of the map.
  drawBackdrop(ctx, view) {
    if (!api) return;
    setUp(api);
    const key = paneKey(api);
    if (key !== paneView.key) {
      paneView.pending = paneView.key !== '' || paneView.pending;
      paneView.key = key;
      paneView.since = api.time;
    }
    const decide = paneView.decide && !paneView.pending && panes.length > 0;
    // The names, once: on the first still view that has any.
    const names = decide && !paneView.named && view.labels.length > 0 && api.time - paneView.since > PANES_SETTLE;
    if (decide) paneView.decide = false;
    const m = 14, f = api.field;
    for (const p of panes) {
      if (names) {
        const [ax, ay] = view.toScreen(p.ax, p.ay), [bx, by] = view.toScreen(p.bx, p.by);
        const h = clamp(Math.hypot(bx - ax, by - ay) * 0.55, 8, 40);
        const x0 = Math.min(ax, bx) - m, x1 = Math.max(ax, bx) + h + m, y0 = Math.min(ay, by) - h - m, y1 = Math.max(ay, by) + h + m;
        // The owner (S-276): never right under the map key or the zoom mark, which stand in the two bottom corners.
        const W = api.cam.width, H = api.cam.height;
        const corner = y1 > H - CORNER_H && (x0 < CORNER_W || x1 > W - CORNER_W);
        p.byName = corner || view.labels.some((l) => l.x + l.w / 2 > x0 && l.x - l.w / 2 < x1 && l.y + l.h / 2 > y0 && l.y - l.h / 2 < y1);
      }
      if (decide) {
        p.hidden =
          Boolean(p.byName) ||
          [[p.ax, p.ay], [p.cx, p.cy], [p.bx, p.by]].some(([x, y]) => {
            const [l, c] = f.at(x!, y!);
            return l > 0.001 || c > 0.12;
          });
      }
      if (!p.hidden) drawPane(ctx, p, view);
    }
    if (names) {
      paneView.named = true;
      paneView.key = paneKey(api);
    }
  },

  drawAgent(ctx, a, view) {
    if (a.kind === 'mote') {
      // A mote of light sliding along an edge, breathing slowly (about 5 s); under the topics.
      const p = a.path.at(a.t), [x, y] = view.toScreen(p.x, p.y), u = view.under;
      u.globalCompositeOperation = 'lighter';
      glowAt(u, x, y, 6, a.alpha * Math.min(1, 1.6 * Math.sin(Math.PI * a.t)) * (0.75 + 0.25 * Math.sin(view.time * 1.25 + a.seed)));
      return;
    }
    if (a.kind === 'flyby' && isBeam(a.path)) drawRay(ctx, a, a.path, view);
  },

  backdrop: { size: 480, draw: (ctx, size) => drawSeams(ctx, size) },
};

/**
 * The scene's own test hook, beside the runtime's `window.__brainScene` (only there in development and on a demo
 * server with test routes): the live ray's bounces and whether the next entry is planned.
 */
function hook(): void {
  const w = window as { __brainScene?: Record<string, unknown> };
  const s = w.__brainScene;
  if (!s || s.id !== 'mirrors') return;
  s.mirrors = () => {
    const live = api?.agents.find((a) => a.kind === 'flyby' && isBeam(a.path));
    const b = live && isBeam(live.path) ? live.path : null;
    return {
      planned: planner.done,
      panes: panes.filter((p) => !p.hidden).length,
      /** Which panes stand, in placement order ('1' standing), and whether the names were looked at yet. */
      standing: panes.map((p) => (p.hidden ? '0' : '1')).join(''),
      named: paneView.named,
      ray: b?.cur ? { standing: b.headS >= b.cur.length, hits: b.cur.hits.map((h) => ({ kind: h.kind, x: h.x, y: h.y })), pts: b.cur.pts.map((p) => ({ x: p.x, y: p.y })) } : null,
    };
  };
  s.land = (x: number, y: number) => api?.field.spline(x, y)[0] ?? 0;
}

export default mirrors;
