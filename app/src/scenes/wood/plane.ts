import type { SceneApi, ScenePath } from '../types';

/**
 * Wood's main fly-by (ADR 0029): a small wooden jack plane making one straight, calm pass across the map. Over
 * every slab on its line it settles onto the wood and cuts (the scene stamps the fresh stripe); between slabs it
 * glides just above the bench. Drawn like the rest of the map: flat fills in the wood's browns, outlined in the
 * slabs' burned line, about 60 px long, made once per pass into a sprite (its heading never changes).
 */

export const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const smooth = (v: number) => {
  const x = clamp(v, 0, 1);
  return x * x * (3 - 2 * x);
};
export const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};

/** The pass: a straight line, `lift` 0 over every slab it crosses (1 between them), slower while it cuts. */
export interface PlanePath extends ScenePath {
  /** Every run of slab under the line, as fractions of its way. */
  runs: Array<[number, number]>;
  /** 0 on a slab, easing to 1 between slabs, at time fraction t. */
  lift(t: number): number;
  /** The fraction of its way at time fraction t. */
  way(t: number): number;
  angle: number;
}

/**
 * One straight pass through the biggest slab near the middle of the window, off screen to off screen, at heading
 * `ang` (chosen ahead, so its sprite is ready). Every run of slab under the line is found: the plane settles at
 * each bark, slows to 0.58x while it cuts, and lifts between them.
 */
export function planePath(api: SceneApi, seed: number, ang: number): PlanePath {
  const rnd = rng(seed * 7 + 1), cam = api.cam, W = cam.width, H = cam.height, F = api.field;
  let best: [number, number] | null = null, bv = 0;
  for (let i = 0; i < 50; i++) {
    const [x, y] = api.toMap(W * (0.22 + 0.56 * rnd()), H * (0.25 + 0.5 * rnd()));
    const v = F.spline(x, y)[0];
    if (v > bv) {
      bv = v;
      best = [x, y];
    }
  }
  if (!best) best = api.toMap(W / 2, H / 2);
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const [sx, sy] = api.toScreen(best[0], best[1]);
  const reach = (px: number, py: number, ux: number, uy: number) => {
    let t = Infinity;
    if (Math.abs(ux) > 1e-6) t = Math.min(t, ((ux > 0 ? W : 0) - px) / ux);
    if (Math.abs(uy) > 1e-6) t = Math.min(t, ((uy > 0 ? H : 0) - py) / uy);
    return t;
  };
  const m = 110, back = reach(sx, sy, -dx, -dy) + m, fwd = reach(sx, sy, dx, dy) + m, k = 1 / cam.scale, Lpx = back + fwd;
  const x0 = best[0] - dx * back * k, y0 = best[1] - dy * back * k, L = Lpx * k;
  // Every run of slab under the line.
  const N = 400, runs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i <= N + 1; i++) {
    const on = i <= N && F.spline(x0 + (dx * L * i) / N, y0 + (dy * L * i) / N)[0] > 0.1;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      if (((i - start) / N) * Lpx > 10) runs.push([start / N - 6 / Lpx, (i - 1) / N + 6 / Lpx]);
      start = -1;
    }
  }
  const ease = 50 / Lpx;
  const lift = (u: number) => {
    let w = 0;
    for (const [u0, u1] of runs) w = Math.max(w, Math.min(smooth((u - u0 + ease) / ease), smooth((u1 + ease - u) / ease)));
    return 1 - w;
  };
  // Slower while it cuts: a table from the fraction of its time to the fraction of its way.
  const T = [0];
  for (let i = 1; i <= N; i++) T.push(T[i - 1]! + 1 / (1 - 0.42 * (1 - lift((i - 0.5) / N))));
  const way = (t: number) => {
    const d = clamp(t, 0, 1) * T[N]!;
    let lo = 1, hi = N;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (T[mid]! < d) lo = mid + 1;
      else hi = mid;
    }
    return (lo - 1 + (d - T[lo - 1]!) / (T[lo]! - T[lo - 1]! || 1)) / N;
  };
  return {
    length: L,
    runs,
    angle: ang,
    way,
    at: (t) => {
      const u = way(t);
      return { x: x0 + dx * L * u, y: y0 + dy * L * u, angle: ang, turn: 0 };
    },
    lift: (t) => lift(way(t)),
  };
}

/** A heading for the next pass: within ~20 degrees of the horizontal, either way. */
export const planeHeading = (r = Math.random) => (r() - 0.5) * 0.7 + (r() < 0.5 ? 0 : Math.PI);

// ---------------------------------------------------------------- the plane, a small wooden model
// Flat fills in the wood's warm browns (a beech body, a darker wedge, a dull iron, a closed beech tote), each face
// one tone (top, lit side, shaded side), outlined in the slabs' burned, slightly uneven dark-brown line. Local px:
// X forward (the toe), Y to the right, Z up. The camera looks down, tilted towards the bottom of the screen, so the
// upright parts (the tote, the wedge, the iron) show their profile a little.
type V3 = [number, number, number];
type V2 = [number, number];
const PHI = 0.6;
export const SP = Math.sin(PHI);
const CP = Math.cos(PHI);
const nrm = (v: number[]): V3 => {
  const l = Math.hypot(...v);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};
const LIGHT = nrm([-0.45, -0.55, 0.72]);
export const BODY_H = 9;
/** The body's outline (top and sole): a block with its corners eased off. Also the plane's shadow. */
export const SOLE: V2[] = [[30, -5.5], [29.2, -6.6], [28, -7], [-28, -7], [-29.2, -6.6], [-30, -5.5], [-30, 5.5], [-29.2, 6.6], [-28, 7], [28, 7], [29.2, 6.6], [30, 5.5]];
// The tote: a closed handle, its profile in X-Z (outer, then the hole), 6 px thick.
const TOTE: V2[] = [[-11.5, 9], [-11.2, 13], [-11, 17], [-11.2, 21], [-12, 24.2], [-13.6, 26.2], [-16, 27], [-18.4, 26.6], [-20.2, 25], [-21.4, 22.5], [-22.6, 19], [-24.2, 15.5], [-26.2, 12], [-28.2, 9.6], [-28.6, 9]];
const HOLE: V2[] = [[-14, 10.3], [-13.8, 13.5], [-13.8, 17], [-14.2, 20.4], [-15.4, 22.6], [-17, 23.2], [-18.4, 22.2], [-19.2, 19.6], [-20.2, 16], [-21.6, 12.6], [-22.8, 10.3]];
// The iron and the wedge lean back on the bed from the throat: from B up the slope S; N their face's normal.
const IB: V3 = [-1.5, 0, BODY_H], IS = nrm([-1, 0, 1.1]), IN = nrm([1.1, 0, 1]);
const IRON: V2[] = [[0, -5], [11.4, -5], [12, -4.2], [12, 4.2], [11.4, 5], [0, 5]];
const WEDGE: V2[] = [[-2, -4.1], [6.6, -4.1], [8.2, -3.5], [9.1, -2], [9.4, 0], [9.1, 2], [8.2, 3.5], [6.6, 4.1], [-2, 4.1]];
const COL = { beech: [214, 170, 116], tote: [206, 160, 106], wedge: [146, 96, 54], iron: [118, 106, 92], throat: [72, 42, 22], grain: [176, 130, 82] } as const;
const LINE = 'rgba(43,23,11,0.92)';
const css = (c: readonly number[], k: number, a = 1) => `rgba(${Math.round(clamp(c[0]! * k, 0, 255))},${Math.round(clamp(c[1]! * k, 0, 255))},${Math.round(clamp(c[2]! * k, 0, 255))},${a})`;
// Flat tones: a face towards the light keeps its colour, one turned away is a step or two darker.
const tone = (n: V3) => {
  const l = n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2];
  return l > 0.5 ? 1 : l > 0.1 ? 0.88 : 0.76;
};

interface Face {
  pts: V3[];
  hole?: V3[];
  n: V3;
  c: readonly number[];
  cap?: boolean;
  inner?: boolean;
}

/** A prism: a 2D outline placed by `at(u, v, w)` between w0 and w1; its faces (sides first, then the caps). */
function prism(outline: V2[], at: (u: number, v: number, w: number) => V3, w0: number, w1: number, color: readonly number[], hole?: V2[]): Face[] {
  const faces: Face[] = [];
  const o = at(0, 0, 0);
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const capN = nrm(sub(at(0, 0, 1), o));
  const ring = (pts: V2[], inward: boolean) => {
    const cen = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
    for (let i = 0; i < pts.length; i++) {
      const [au, av] = pts[i]!, [bu, bv] = pts[(i + 1) % pts.length]!;
      const a0 = at(au, av, w0), b0 = at(bu, bv, w0), a1 = at(au, av, w1);
      let nn = nrm(cross(sub(b0, a0), sub(a1, a0)));
      // Outward: away from the outline's middle (a hole's walls: towards the hole's middle).
      const mid = at((au + bu) / 2 - cen[0]!, (av + bv) / 2 - cen[1]!, 0), away = sub(mid, o);
      if ((nn[0] * away[0] + nn[1] * away[1] + nn[2] * away[2] < 0) !== inward) nn = [-nn[0], -nn[1], -nn[2]];
      faces.push({ pts: [a0, b0, at(bu, bv, w1), a1], n: nn, c: color, inner: inward });
    }
  };
  ring(outline, false);
  if (hole) ring(hole, true);
  faces.push({ pts: outline.map(([u, v]) => at(u, v, w1)), hole: hole?.map(([u, v]) => at(u, v, w1)), n: capN, c: color, cap: true });
  faces.push({ pts: outline.map(([u, v]) => at(u, v, w0)), hole: hole?.map(([u, v]) => at(u, v, w0)), n: [-capN[0], -capN[1], -capN[2]], c: color, cap: true });
  return faces;
}
const onIron = (u: number, v: number, w: number): V3 => [IB[0] + IS[0] * u + IN[0] * w, v, IB[2] + IS[2] * u + IN[2] * w];
// Drawn in this order, each part's faces back to front.
const PARTS: Array<{ name: string; faces: Face[] }> = [
  { name: 'body', faces: prism(SOLE, (x, y, z) => [x, y, z], 0, BODY_H, COL.beech) },
  { name: 'iron', faces: prism(IRON, onIron, 0, 0.9, COL.iron) },
  { name: 'wedge', faces: prism(WEDGE, onIron, 0.9, 3.2, COL.wedge) },
  { name: 'tote', faces: prism(TOTE, (x, z, y) => [x, y, z], -3, 3, COL.tote, HOLE) },
];

/** A burned line along a projected outline: slightly uneven in width, as the slabs' rings are. */
function burn(ctx: CanvasRenderingContext2D, pts: number[][], closed: boolean, w: number) {
  const n = pts.length, m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const a = pts[i]!, b = pts[(i + 1) % n]!, len = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!), k = Math.max(1, Math.round(len / 2.5));
    for (let j = 0; j < k; j++) {
      const x0 = a[0]! + ((b[0]! - a[0]!) * j) / k, y0 = a[1]! + ((b[1]! - a[1]!) * j) / k, x1 = a[0]! + ((b[0]! - a[0]!) * (j + 1)) / k, y1 = a[1]! + ((b[1]! - a[1]!) * (j + 1)) / k;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      ctx.lineWidth = w * (0.82 + 0.22 * Math.sin(mx * 0.83 + my * 1.31) + 0.14 * Math.sin(mx * 2.1 - my * 1.7));
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
}

/** The convex hull of projected points (monotone chain): a convex part's silhouette. */
function hull(pts: number[][]): number[][] {
  const p = pts.map((q) => [q[0]!, q[1]!]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
  const cr = (o: number[], a: number[], b: number[]) => (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const lo: number[][] = [], up: number[][] = [];
  for (const q of p) {
    while (lo.length >= 2 && cr(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop();
    lo.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (up.length >= 2 && cr(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

type Projector = (p: V3) => V3;

/** Draws the plane at (x, y) heading `h`, scale s, opaque. Returns the projector. */
function drawPlane(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, s: number): Projector {
  const ch = Math.cos(h), sh = Math.sin(h);
  const P: Projector = ([X, Y, Z]) => {
    const xr = X * ch - Y * sh, yr = X * sh + Y * ch;
    return [x + xr * s, y + (yr * CP - Z * SP) * s, yr * SP + Z * CP];
  };
  const R = ([nx, ny, nz]: V3): V3 => [nx * ch - ny * sh, nx * sh + ny * ch, nz];
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const trace = (pp: number[][]) => pp.forEach((p, i) => (i ? ctx.lineTo(p[0]!, p[1]!) : ctx.moveTo(p[0]!, p[1]!)));
  for (const part of PARTS) {
    const list: Array<{ f: Face; pp: V3[]; hp?: V3[]; n: V3; depth: number }> = [];
    for (const f of part.faces) {
      const n = R(f.n), facing = n[1] * SP + n[2] * CP;
      if (facing <= 0.02) continue;
      const pp = f.pts.map(P);
      list.push({ f, pp, hp: f.hole?.map(P), n, depth: pp.reduce((m, p) => m + p[2], 0) / pp.length + (f.cap ? 1e3 : 0) });
    }
    // Sides back to front, the visible cap last (a convex part's cap is never hidden by its own sides).
    list.sort((a, b) => a.depth - b.depth);
    for (const e of list) {
      ctx.fillStyle = css(e.f.c, tone(e.n));
      ctx.beginPath();
      trace(e.pp);
      ctx.closePath();
      if (e.hp) {
        trace([...e.hp].reverse());
        ctx.closePath();
      }
      ctx.fill('evenodd');
      // Sides meet their neighbours without a line (the tone says it); the caps, the hole's far rim and the
      // silhouette are burned.
      ctx.strokeStyle = LINE;
      if (e.f.cap) {
        burn(ctx, e.pp, true, 0.95 * s);
        if (e.hp) burn(ctx, e.hp, true, 0.8 * s);
      } else if (e.f.inner) burn(ctx, [e.pp[0]!, e.pp[1]!], false, 0.7 * s);
    }
    ctx.strokeStyle = LINE;
    burn(ctx, hull(part.faces.flatMap((f) => f.pts.map(P))), true, 1.05 * s);
    if (part.name === 'body') {
      // The top: a little grain, and the throat (the dark mouth in front of the wedge, where the shaving comes out).
      ctx.strokeStyle = css(COL.grain, 1, 0.7);
      ctx.lineWidth = 0.55 * s;
      for (const [y0, xa, xb] of [[-3.6, -26, -4], [2.6, -24, -3], [-1.4, 10, 26], [4.4, 12, 27]] as const) {
        const a = P([xa, y0, BODY_H]), b = P([(xa + xb) / 2, y0 + 0.5, BODY_H]), c = P([xb, y0 + 0.2, BODY_H]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.quadraticCurveTo(b[0], b[1], c[0], c[1]);
        ctx.stroke();
      }
      const th = ([[0.2, -4.6], [6.8, -4.2], [7.6, 0], [6.8, 4.2], [0.2, 4.6]] as const).map(([X, Y]) => P([X, Y, BODY_H]));
      ctx.fillStyle = css(COL.throat, 1);
      ctx.beginPath();
      trace(th);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = LINE;
      burn(ctx, th, true, 0.8 * s);
    }
  }
  return P;
}

export interface PlaneSprite {
  c: HTMLCanvasElement;
  ox: number;
  oy: number;
  W: number;
  H: number;
  /** The projector at the sprite's origin (for the mouth). */
  P: Projector;
  heading: number;
  dpr: number;
}

/** The plane drawn once per pass (its heading does not change) into a sprite at the device's pixel ratio. */
export function planeSprite(heading: number, dpr: number): PlaneSprite {
  const W = 96, H = 80, ox = 48, oy = 50, c = document.createElement('canvas'), g = c.getContext('2d')!;
  c.width = Math.ceil(W * dpr);
  c.height = Math.ceil(H * dpr);
  g.scale(dpr, dpr);
  const P = drawPlane(g, ox, oy, heading, 1);
  return { c, ox, oy, W, H, P, heading, dpr };
}

/** A curl of shaving from above: a pale ribbon rolled into a loose spiral, a darker edge under it. */
export const CURL = 5.5;
const SHAVING = '#ecd3a0', SHAVING_EDGE = '#9d7646';
const CURL_N = 40, CURL_TURNS = 2.3;
export function drawCurl(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, ang: number, alpha: number) {
  if (R < 0.5 || alpha <= 0.003) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // An open spiral ribbon, wider at its loose outer end; drawn as short segments so its width can grow.
  const pts: V3[] = [];
  for (let i = 0; i <= CURL_N; i++) {
    const t = i / CURL_N, a = t * CURL_TURNS * TAU, r = R * (0.12 + 0.88 * t);
    pts.push([Math.cos(a) * r * 1.25, Math.sin(a) * r * 0.8, t]);
  }
  ctx.globalAlpha = alpha;
  for (const [col, extra] of [[SHAVING_EDGE, 0.9], [SHAVING, 0]] as const) {
    ctx.strokeStyle = col;
    for (let i = 1; i <= CURL_N; i++) {
      const [x0, y0] = pts[i - 1]!, [x1, y1, t] = pts[i]!;
      ctx.lineWidth = Math.max(0.8, R * (0.12 + 0.2 * t)) + extra;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
  ctx.restore();
}
