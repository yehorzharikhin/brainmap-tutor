import type { Agent, SceneApi, SceneField, ScenePath } from '../types';

/**
 * Sea's routes (ADR 0029): every boat sails a smooth curve round the islands, planned ahead from what is on screen,
 * a small slice per frame, so a boat never costs a frame when it sets out. A 20 px grid of where the islands are and
 * how far each cell is from them; the cheapest way across (open water preferred to the shallows); pulled tight,
 * smoothed into a uniform cubic B-spline (continuous curvature), checked for room and turning circles; then timed,
 * a little slower through the bends (by curvature only, never by how near a coast is). A route is kept in map units,
 * so it stays on the map while the view moves. Pure: no DOM.
 */

/** What the planner needs of the scene's api: the camera, screen to map, and the land as it is now. */
export interface PlanApi {
  cam: Pick<SceneApi['cam'], 'origin' | 'scale' | 'width' | 'height'>;
  toMap: SceneApi['toMap'];
  field: Pick<SceneField, 'at' | 'version'>;
}

type Pt = [number, number];

export const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** As the app's relief: the covered ground's outline level and how much known land cuts it (`groundValue`). */
const GROUND_LEVEL = 0.42, KNOWN_CUT = 1.5;
/** Land above this is an island (or its surf) to a boat: it never sails there. */
export const LAND = 0.004;

// G: grid cell (px); MC: margin cells past each screen edge (the routes start and end off screen); CLEAR: the least
// room (px, cell centre to the nearest island cell) a route keeps; RADIUS: its tightest turn (px).
export const G = 20, MC = 4, CLEAR = 40, RADIUS = 45;
const D1 = G, D2 = G * Math.SQRT2;

/** A uniform cubic B-spline through control points: position, first and second derivative at s in [0, smax]. */
export interface Curve {
  smax: number;
  point(s: number): Pt;
  d1(s: number): Pt;
  d2(s: number): Pt;
}

/** A planned route: the curve in map units, and its arc length and time tables (in px at the plan's zoom). */
export interface Plan {
  curve: Curve;
  sAt: Float32Array;
  len: Float32Array;
  time: Float32Array;
  /** Length, px at the plan's zoom. */
  L: number;
  /** Seconds at unit speed (px a second, through the bends a little slower). */
  T: number;
  /** Map units per px at the plan's zoom. */
  k: number;
}

interface Grid {
  api: PlanApi;
  W: number;
  H: number;
  cols: number;
  rows: number;
  block: Uint8Array;
  shoal: Uint8Array;
  dist: Float32Array;
  cost: Float32Array;
  prev: Int32Array;
  hc: Float32Array;
  hk: Int32Array;
}

function gridRows(S: Grid, j0: number, j1: number) {
  const { api, cols } = S, F = api.field;
  for (let j = j0; j < j1; j++)
    for (let i = 0; i < cols; i++) {
      const [x, y] = api.toMap((i - MC + 0.5) * G, (j - MC + 0.5) * G), [l, d] = F.at(x, y), k = j * cols + i;
      S.block[k] = l > 0.01 ? 1 : 0;
      S.shoal[k] = d - KNOWN_CUT * l > GROUND_LEVEL - 0.05 ? 1 : 0;
    }
}

/** Room from every cell to the nearest island cell (a two-pass chamfer distance). */
function chamfer(S: Grid, back: boolean) {
  const { cols, rows, dist, block } = S;
  if (!back) {
    for (let k = 0; k < dist.length; k++) dist[k] = block[k] ? 0 : 1e6;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        let v = dist[k]!;
        if (i > 0) v = Math.min(v, dist[k - 1]! + D1);
        if (j > 0) {
          v = Math.min(v, dist[k - cols]! + D1);
          if (i > 0) v = Math.min(v, dist[k - cols - 1]! + D2);
          if (i < cols - 1) v = Math.min(v, dist[k - cols + 1]! + D2);
        }
        dist[k] = v;
      }
    return;
  }
  for (let j = rows - 1; j >= 0; j--)
    for (let i = cols - 1; i >= 0; i--) {
      const k = j * cols + i;
      let v = dist[k]!;
      if (i < cols - 1) v = Math.min(v, dist[k + 1]! + D1);
      if (j < rows - 1) {
        v = Math.min(v, dist[k + cols]! + D1);
        if (i < cols - 1) v = Math.min(v, dist[k + cols + 1]! + D2);
        if (i > 0) v = Math.min(v, dist[k + cols - 1]! + D2);
      }
      dist[k] = v;
    }
}

/** Room (px) at a screen point: bilinear over cell centres; open beyond the grid. */
function clearAt(S: Grid, x: number, y: number) {
  const { cols, rows, dist } = S, fx = x / G + MC - 0.5, fy = y / G + MC - 0.5, i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i >= cols - 1 || j >= rows - 1) return 1e6;
  const u = fx - i, v = fy - j, k = j * cols + i;
  return (dist[k]! * (1 - u) + dist[k + 1]! * u) * (1 - v) + (dist[k + cols]! * (1 - u) + dist[k + cols + 1]! * u) * v;
}

function sight(S: Grid, p: Pt, q: Pt, need: number) {
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.ceil(L / 10);
  for (let m = 1; m < n; m++) if (clearAt(S, p[0] + ((q[0] - p[0]) * m) / n, p[1] + ((q[1] - p[1]) * m) / n) < need) return false;
  return true;
}

/**
 * The cheapest way from a cell on one border column to the other border column (or to `goalCell`), through cells
 * with room, preferring open water to the shallows, the middle of the screen to its edges, and an exit near
 * `goalRow`. Dijkstra on a binary heap in typed arrays, resumable: it yields every few hundred cells.
 */
function* across(S: Grid, from: number, goalCol: number, goalRow: number, goalCell = -1): Generator<void, number[] | null> {
  const { cols, rows, dist, shoal, cost, prev, hc, hk } = S;
  cost.fill(Infinity);
  prev.fill(-1);
  let hn = 0;
  const push = (k: number, c: number) => {
    let n = hn++;
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (hc[p]! <= c) break;
      hc[n] = hc[p]!;
      hk[n] = hk[p]!;
      n = p;
    }
    hc[n] = c;
    hk[n] = k;
  };
  cost[from] = 0;
  push(from, 0);
  let best = -1, bestC = Infinity, pops = 0;
  const band = Math.round((rows - 2 * MC) * 0.14), top = MC + band, bottom = rows - MC - 1 - band;
  while (hn > 0) {
    const c = hc[0]!, k = hk[0]!, lc = hc[--hn]!, lk = hk[hn]!;
    let n = 0;
    for (;;) {
      const l = 2 * n + 1;
      if (l >= hn) break;
      const m = l + 1 < hn && hc[l + 1]! < hc[l]! ? l + 1 : l;
      if (hc[m]! >= lc) break;
      hc[n] = hc[m]!;
      hk[n] = hk[m]!;
      n = m;
    }
    hc[n] = lc;
    hk[n] = lk;
    if (++pops % 500 === 0) yield;
    if (c > cost[k]!) continue;
    if (c > bestC) break;
    const i = k % cols, j = (k - i) / cols;
    if (k === goalCell || (goalCell < 0 && i === goalCol)) {
      const total = c + (goalCell < 0 ? Math.abs(j - goalRow) * G * 1.5 : 0);
      if (total < bestC) {
        bestC = total;
        best = k;
      }
      continue;
    }
    for (let b = -1; b <= 1; b++)
      for (let a = -1; a <= 1; a++) {
        if (!a && !b) continue;
        const ii = i + a, jj = j + b;
        if (ii < 0 || jj < 0 || ii >= cols || jj >= rows) continue;
        const q = k + b * cols + a;
        if (dist[q]! < CLEAR) continue;
        // Off the screen's top and bottom (and close to them) costs more, so a route stays in view.
        const edge = jj < top ? (top - jj) * 0.6 : jj > bottom ? (jj - bottom) * 0.6 : 0;
        const step = (a && b ? D2 : D1) * (1 + 50 / dist[q]! + shoal[q]! * 0.5 + edge);
        if (c + step < cost[q]! && hn < hc.length) {
          cost[q] = c + step;
          prev[q] = k;
          push(q, c + step);
        }
      }
  }
  if (best < 0) return null;
  const cells: number[] = [];
  for (let k = best; k >= 0; k = prev[k]!) cells.push(k);
  return cells.reverse();
}

/** A cell path pulled tight (the farthest point in clear sight with room to spare), then a point every ~70 px. */
function pull(S: Grid, cells: number[]): Pt[] {
  const cols = S.cols;
  const pts = cells.map((k): Pt => {
    const i = k % cols;
    return [(i - MC + 0.5) * G, ((k - i) / cols - MC + 0.5) * G];
  });
  const out: Pt[] = [pts[0]!];
  let i = 0;
  while (i < pts.length - 1) {
    let j = i + 1;
    while (j + 1 < pts.length && sight(S, pts[i]!, pts[j + 1]!, CLEAR + 8)) j++;
    out.push(pts[j]!);
    i = j;
  }
  const dense: Pt[] = [out[0]!];
  for (let m = 1; m < out.length; m++) {
    const p = out[m - 1]!, q = out[m]!, n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 70));
    for (let k = 1; k <= n; k++) dense.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
  }
  return dense;
}

export function bspline(P: Pt[]): Curve {
  const smax = P.length - 3;
  const seg = (s: number): [number, number] => {
    const i = Math.max(0, Math.min(Math.floor(s), smax - 1));
    return [i, s - i];
  };
  const mix = (s: number, weights: (t: number) => [number, number, number, number]): Pt => {
    const [i, t] = seg(s), a = P[i]!, b = P[i + 1]!, c = P[i + 2]!, d = P[i + 3]!, [w0, w1, w2, w3] = weights(t);
    return [(w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0]) / 6, (w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]) / 6];
  };
  return {
    smax,
    point: (s) => mix(s, (t) => { const u = 1 - t; return [u * u * u, 3 * t * t * t - 6 * t * t + 4, -3 * t * t * t + 3 * t * t + 3 * t + 1, t * t * t]; }),
    d1: (s) => mix(s, (t) => { const u = 1 - t; return [-3 * u * u, 9 * t * t - 12 * t, -9 * t * t + 6 * t + 3, 3 * t * t]; }),
    d2: (s) => mix(s, (t) => [6 * (1 - t), 18 * t - 12, -18 * t + 6, 6 * t]),
  };
}

function controlPoints(pts: Pt[]): Pt[] {
  const ext = (a: Pt, b: Pt): Pt => {
    const dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1;
    return [a[0] + (dx / l) * 80, a[1] + (dy / l) * 80];
  };
  let ctrl: Pt[] = [ext(pts[0]!, pts[1]!), ...pts, ext(pts[pts.length - 1]!, pts[pts.length - 2]!)];
  // Two passes of smoothing round off the corners of the pulled path (the ends stay put).
  for (let pass = 0; pass < 2; pass++) {
    const c = ctrl.map((p): Pt => [p[0], p[1]]);
    for (let m = 2; m < ctrl.length - 2; m++) c[m] = [(ctrl[m - 1]![0] + 2 * ctrl[m]![0] + ctrl[m + 1]![0]) / 4, (ctrl[m - 1]![1] + 2 * ctrl[m]![1] + ctrl[m + 1]![1]) / 4];
    ctrl = c;
  }
  return ctrl;
}

/** The curve checked on screen: room everywhere, no water too close to an island, turns no tighter than RADIUS px. */
function checkCurve(S: Grid, curve: Curve) {
  const F = S.api.field;
  for (let n = 0; n <= 500; n++) {
    const sv = curve.smax * (n / 500), p = curve.point(sv);
    if (p[0] < -60 || p[1] < -60 || p[0] > S.W + 60 || p[1] > S.H + 60) continue;
    const v = curve.d1(sv), w = curve.d2(sv), sp = Math.hypot(v[0], v[1]);
    if (clearAt(S, p[0], p[1]) < CLEAR - 10 || Math.abs(v[0] * w[1] - v[1] * w[0]) > (sp * sp * sp) / RADIUS) return false;
    const [x, y] = S.api.toMap(p[0], p[1]);
    if (F.at(x, y)[0] > 0.002) return false;
  }
  return true;
}

/**
 * Arc length and time along the curve (px at the plan's zoom): the boat eases a little into each bend and picks up
 * out of it (the speed follows the curvature, smoothed over ~50 px, so it never changes abruptly).
 */
function timing(curve: Curve) {
  const M = 900, sAt = new Float32Array(M + 1), len = new Float32Array(M + 1), kap = new Float32Array(M + 1), time = new Float32Array(M + 1);
  let last = curve.point(0), L = 0;
  for (let n = 0; n <= M; n++) {
    const sv = (curve.smax * n) / M, p = curve.point(sv), v = curve.d1(sv), w = curve.d2(sv), sp = Math.hypot(v[0], v[1]) || 1e-9;
    L += Math.hypot(p[0] - last[0], p[1] - last[1]);
    last = p;
    sAt[n] = sv;
    len[n] = L;
    kap[n] = Math.abs(v[0] * w[1] - v[1] * w[0]) / (sp * sp * sp);
  }
  // Relative speed 0.68..1 by curvature, then a moving average of the inverse speed (seconds per px), twice.
  const inv = new Float32Array(M + 1), sm = new Float32Array(M + 1);
  for (let n = 0; n <= M; n++) inv[n] = 1 / (0.68 + 0.32 * Math.exp(-kap[n]! * 55));
  const win = Math.max(2, Math.round((50 / L) * M));
  for (let pass = 0; pass < 2; pass++) {
    const src = pass ? sm.slice() : inv;
    let acc = 0, cnt = 0;
    for (let n = -win; n <= M + win; n++) {
      const add = n + win, sub = n - win - 1;
      if (add >= 0 && add <= M) { acc += src[add]!; cnt++; }
      if (sub >= 0 && sub <= M) { acc -= src[sub]!; cnt--; }
      if (n >= 0 && n <= M) sm[n] = acc / cnt;
    }
  }
  for (let n = 1; n <= M; n++) time[n] = time[n - 1]! + (len[n]! - len[n - 1]!) * 0.5 * (sm[n]! + sm[n - 1]!);
  return { sAt, len, time, L, T: time[M]! };
}

/**
 * The grid's arrays, made once per grid size and reused by every run (one runs at a time; each run writes them all
 * before reading), so planning makes no garbage for the collector to stop a frame for.
 */
let pool: Omit<Grid, 'api' | 'W' | 'H' | 'cols' | 'rows'> | null = null;
function buffers(n: number) {
  if (pool?.dist.length !== n) pool = { block: new Uint8Array(n), shoal: new Uint8Array(n), dist: new Float32Array(n), cost: new Float32Array(n), prev: new Int32Array(n), hc: new Float32Array(n * 4), hk: new Int32Array(n * 4) };
  return pool;
}

/** One planner run: a route across the view, as a generator that does one small piece per call (null: none fits). */
export function* planRoute(api: PlanApi, seed: number): Generator<void, Plan | null> {
  const cam = api.cam, W = cam.width, H = cam.height;
  const cols = Math.ceil(W / G) + 2 * MC, rows = Math.ceil(H / G) + 2 * MC, n = cols * rows;
  const S: Grid = { api, W, H, cols, rows, ...buffers(n) };
  for (let j = 0; j < rows; j += 6) {
    gridRows(S, j, Math.min(rows, j + 6));
    yield;
  }
  chamfer(S, false);
  yield;
  chamfer(S, true);
  yield;
  const rnd = rng(seed * 13 + 5);
  for (let attempt = 0; attempt < 8; attempt++) {
    // In on one side at a random height with room, out on the other near another random height.
    const ltr = rnd() < 0.5, c0 = ltr ? 0 : cols - 1, c1 = ltr ? cols - 1 : 0;
    const r0 = Math.round(MC + (0.2 + rnd() * 0.6) * (rows - 2 * MC)), r1 = Math.round(MC + (0.2 + rnd() * 0.6) * (rows - 2 * MC));
    let from = -1;
    for (let d = 0; d < rows && from < 0; d++)
      for (const r of [r0 + d, r0 - d])
        if (r >= 0 && r < rows && S.dist[r * cols + c0]! >= CLEAR) {
          from = r * cols + c0;
          break;
        }
    if (from < 0) continue;
    // Through a stretch of open water somewhere in the middle of the view, so it sails among the islands.
    const vias: number[] = [];
    for (let j = Math.round(rows * 0.28); j < rows * 0.72; j++) for (let i = Math.round(cols * 0.3); i < cols * 0.7; i++) if (S.dist[j * cols + i]! >= CLEAR + 25) vias.push(j * cols + i);
    if (!vias.length) continue;
    const via = vias[Math.floor(rnd() * vias.length)]!;
    const a1 = yield* across(S, from, -1, 0, via);
    if (!a1) continue;
    const a2 = yield* across(S, via, c1, r1);
    if (!a2) continue;
    const cells = [...a1, ...a2.slice(1)];
    if (cells.length < 4) continue;
    const ctrl = controlPoints(pull(S, cells));
    yield;
    if (!checkCurve(S, bspline(ctrl))) {
      yield;
      continue;
    }
    yield;
    const tm = timing(bspline(ctrl));
    yield;
    // In map units (so it stays on the map if the view moves); s-parameters and timing carry over.
    return { ...tm, curve: bspline(ctrl.map(([x, y]) => api.toMap(x, y))), k: 1 / cam.scale };
  }
  return null;
}

/** The view and the land the plans were made for: any change and they are planned again. */
export const viewKey = (api: PlanApi) => {
  const c = api.cam;
  return `${c.origin.x.toFixed(1)}|${c.origin.y.toFixed(1)}|${c.scale.toFixed(5)}|${c.width}|${c.height}|${api.field.version}`;
};

/** Seconds the view and the land stay as they are before routes are planned for them (not while panning). */
export const PLAN_SETTLE = 0.25;

/**
 * Plans routes ahead, one slice a frame, while fewer than two are ready; again from scratch when the view or the
 * land changes, once it has settled for a moment.
 */
export class Planner {
  key = '';
  plans: Plan[] = [];
  private gen: Generator<void, Plan | null> | null = null;
  private since = 0;

  /** One slice of work (call once a frame; `now`: seconds). */
  step(api: PlanApi, now: number, seed: () => number = () => Math.floor(Math.random() * 1e5)): void {
    const key = viewKey(api);
    if (key !== this.key) {
      this.key = key;
      this.plans = [];
      this.gen = null;
      this.since = now;
    }
    if (!this.gen && this.plans.length < 2 && now - this.since >= PLAN_SETTLE) this.gen = planRoute(api, seed());
    if (!this.gen) return;
    const r = this.gen.next();
    if (r.done) {
      if (r.value) this.plans.push(r.value);
      this.gen = null;
    }
  }

  get busy(): boolean {
    return this.gen !== null;
  }
}

export interface RoutePoint {
  x: number;
  y: number;
  angle: number;
  turn: number;
  /** Map units along the route. */
  d: number;
  /** Past its end (or no route yet). */
  done: boolean;
}

const OFF: RoutePoint = { x: -1e7, y: -1e7, angle: 0, turn: 0, d: 0, done: true };

/** A boat's path: a planned route once one is ready, run at `speed` px a second at the plan's zoom. */
export interface RoutePath extends ScenePath {
  plan: Plan | null;
  /** Its agent's age when it set out. */
  start: number;
  speed: number;
  adopt(plan: Plan, age: number): void;
  at(u: number): RoutePoint;
  /** The point `dist` map units along the route (for looking ahead). */
  atD(dist: number): RoutePoint;
}

/**
 * A boat's path: it takes a planned route when one is ready (it waits off screen until then, so setting out never
 * costs a frame) and runs it at `speed`, a little slower in the bends. Its agent's duration becomes the route's.
 * Position, heading and turn come from the curve itself.
 */
export function routePath(agent: Pick<Agent, 'duration'> & { warmup?: unknown }, speed: number, planner: { plans: Plan[] } | null): RoutePath {
  const atS = (P: RoutePath, sv: number, d: number, done: boolean): RoutePoint => {
    const c = P.plan!.curve, p = c.point(sv), v = c.d1(sv), w = c.d2(sv), sp = Math.hypot(v[0], v[1]) || 1e-9;
    return { x: p[0], y: p[1], angle: Math.atan2(v[1], v[0]), turn: ((v[0] * w[1] - v[1] * w[0]) / (sp * sp * sp)) * P.length, d, done };
  };
  const P: RoutePath = {
    length: 1,
    plan: null,
    start: 0,
    speed,
    adopt(plan, age) {
      this.plan = plan;
      this.start = age;
      this.length = plan.L * plan.k;
      agent.duration = age + plan.T / speed + 0.2;
    },
    at(u) {
      const pl = this.plan;
      if (!pl) return OFF;
      const tt = (u * agent.duration - this.start) * speed, M = pl.time.length - 1;
      if (tt >= pl.T) return this.atD(pl.L * pl.k + 1);
      let lo = 0, hi = M;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pl.time[m]! < tt) lo = m;
        else hi = m;
      }
      const f = clamp((tt - pl.time[lo]!) / (pl.time[hi]! - pl.time[lo]! || 1), 0, 1);
      return atS(this, pl.sAt[lo]! + (pl.sAt[hi]! - pl.sAt[lo]!) * f, (pl.len[lo]! + (pl.len[hi]! - pl.len[lo]!) * f) * pl.k, false);
    },
    atD(dist) {
      const pl = this.plan;
      if (!pl) return OFF;
      const d = clamp(dist / pl.k, 0, pl.L), M = pl.len.length - 1;
      let lo = 0, hi = M;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (pl.len[m]! < d) lo = m;
        else hi = m;
      }
      const f = (d - pl.len[lo]!) / (pl.len[hi]! - pl.len[lo]! || 1);
      return atS(this, pl.sAt[lo]! + (pl.sAt[hi]! - pl.sAt[lo]!) * f, d * pl.k, dist / pl.k >= pl.L);
    },
  };
  if (!agent.warmup && planner?.plans.length) P.adopt(planner.plans.shift()!, 0);
  return P;
}

/** Px ahead of the boat its look-out checks for land. */
export const AHEAD = [10, 35, 70, 110];

/**
 * The look-out: whether land lies on the route just ahead of `p` (an island dragged into its way), or under the
 * boat itself; null while the way is clear. `k`: map units per px (the boat passes its route's own, so a zoom never
 * changes what it sees).
 */
export function blocked(path: RoutePath, p: RoutePoint, k: number, F: Pick<SceneField, 'at'>): 'ahead' | 'under' | null {
  for (const ahead of AHEAD) {
    const q = path.atD(p.d + ahead * k);
    if (!q.done && F.at(q.x, q.y)[0] > LAND) return 'ahead';
  }
  return F.at(p.x, p.y)[0] > LAND ? 'under' : null;
}
