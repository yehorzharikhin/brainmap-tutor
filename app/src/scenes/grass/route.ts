import type { SceneApi } from '../types';

/**
 * Grass (ADR 0029): the reel mower's route, planned ahead in slices (a generator does one small piece per call, one
 * call a frame, each well under a millisecond) from what is on screen. A grid of 20 px cells marks where it must not
 * go (known land, covered ground, topic points) and how far each cell is from that; it then picks a region, a
 * stretch of that region's outside edge at a set clearance, and the cheapest ways in from one screen edge and out to
 * another through open wild grass. Those become the control points of a cubic B-spline (continuous curvature: no
 * corners), walked at constant speed by arc length. Screen units are CSS px; a plan is kept in map units, so it
 * stays on the map if the view moves.
 */

export type RouteApi = Pick<SceneApi, 'cam' | 'map' | 'field' | 'toMap' | 'toScreen'>;
type P = [number, number];

const TAU = Math.PI * 2;
/** The harness's covered-ground rule (relief.ts): ground value = covered - 1.5 x known, outlined at 0.42. */
export const GROUND_LEVEL = 0.42;
export const KNOWN_CUT = 1.5;
/** Grid cell (px), cells past each screen edge, clearance kept from what is off limits, a region's edge clearance. */
const G = 20, MARGIN_CELLS = 4, CLEAR = 27, EDGE = 34;
const D1 = G, D2 = G * Math.SQRT2;

const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};

/** Whether a map point is off limits: known land, covered ground. */
export function blockedAt(F: RouteApi['field'], x: number, y: number): boolean {
  const [l, d] = F.at(x, y);
  return l > 0.012 || d - KNOWN_CUT * l > GROUND_LEVEL * 0.88;
}

/** The planner's working state: one grid over the window and the screen past it (typed arrays, reused). */
export interface Grid {
  api: RouteApi;
  W: number;
  H: number;
  cols: number;
  rows: number;
  block: Uint8Array;
  dist: Float32Array;
  cost: Float32Array;
  prev: Int32Array;
  hc: Float32Array;
  hk: Int32Array;
}

/** A grid for the window now, its arrays taken from `pool` (made again only when the window's size changes). */
function grid(api: RouteApi, pool: Partial<Grid>): Grid {
  const W = api.cam.width, H = api.cam.height;
  const cols = Math.ceil(W / G) + 2 * MARGIN_CELLS, rows = Math.ceil(H / G) + 2 * MARGIN_CELLS, n = cols * rows;
  if (pool.block?.length !== n) Object.assign(pool, { block: new Uint8Array(n), dist: new Float32Array(n), cost: new Float32Array(n), prev: new Int32Array(n), hc: new Float32Array(n * 4), hk: new Int32Array(n * 4) });
  else pool.block.fill(0);
  return Object.assign(pool, { api, W, H, cols, rows }) as Grid;
}

function gridRows(S: Grid, j0: number, j1: number): void {
  const { api, cols } = S, F = api.field;
  for (let j = j0; j < j1; j++)
    for (let i = 0; i < cols; i++) {
      const [x, y] = api.toMap((i - MARGIN_CELLS + 0.5) * G, (j - MARGIN_CELLS + 0.5) * G);
      if (blockedAt(F, x, y)) S.block[j * cols + i] = 1;
    }
}

function markTopics(S: Grid): void {
  const { api, cols, rows, block } = S;
  for (const t of api.map.topics) {
    const [x, y] = api.toScreen(t.x, t.y), i = Math.floor(x / G) + MARGIN_CELLS, j = Math.floor(y / G) + MARGIN_CELLS;
    for (let b = j - 1; b <= j + 1; b++) for (let a = i - 1; a <= i + 1; a++) if (a >= 0 && b >= 0 && a < cols && b < rows) block[b * cols + a] = 1;
  }
}

/** The distance (px) from what is off limits: a two-pass chamfer, forward then back. */
function chamfer(S: Grid, back: boolean): void {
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

/** Clearance (px) at a screen point: bilinear over cell centres; open beyond the grid. */
function clearAt(S: Grid, x: number, y: number): number {
  const { cols, rows, dist } = S, fx = x / G + MARGIN_CELLS - 0.5, fy = y / G + MARGIN_CELLS - 0.5, i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i >= cols - 1 || j >= rows - 1) return 1e6;
  const u = fx - i, v = fy - j, k = j * cols + i;
  return (dist[k]! * (1 - u) + dist[k + 1]! * u) * (1 - v) + (dist[k + cols]! * (1 - u) + dist[k + cols + 1]! * u) * v;
}

/** Whether the straight line p-q keeps `need` px of room all along. */
function sight(S: Grid, p: P, q: P, need: number): boolean {
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.ceil(L / 10);
  for (let m = 1; m < n; m++) if (clearAt(S, p[0] + ((q[0] - p[0]) * m) / n, p[1] + ((q[1] - p[1]) * m) / n) < need) return false;
  return true;
}

/**
 * The cheapest way from a cell to the grid's border ring (off screen), through cells with room enough and preferring
 * open grass, avoiding one side if it can. Dijkstra on a binary heap in typed arrays (no garbage). The cells come
 * border first.
 */
function toBorder(S: Grid, from: number, avoidSide: number, preferSide = -1): { cells: number[]; side: number } | null {
  const { cols, rows, dist, cost, prev, hc, hk } = S;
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
  let best = -1, bestC = Infinity;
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
    if (c > cost[k]!) continue;
    const i = k % cols, j = (k - i) / cols;
    if (i === 0 || j === 0 || i === cols - 1 || j === rows - 1) {
      const side = i === 0 ? 0 : i === cols - 1 ? 1 : j === 0 ? 2 : 3, total = c + (side === avoidSide ? 1e5 : 0) + (preferSide >= 0 && side !== preferSide ? 700 : 0);
      if (total < bestC) {
        bestC = total;
        best = k;
      }
      continue;
    }
    if (c > bestC) break;
    for (let b = -1; b <= 1; b++)
      for (let a = -1; a <= 1; a++) {
        if (!a && !b) continue;
        const q = k + b * cols + a;
        if (dist[q]! < CLEAR) continue;
        const step = (a && b ? D2 : D1) * (1 + 50 / dist[q]!);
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
  const i = best % cols, j = (best - i) / cols;
  return { cells, side: i === 0 ? 0 : i === cols - 1 ? 1 : j === 0 ? 2 : 3 };
}

/**
 * A cell path (border first) pulled tight: the farthest point still in clear sight with room to spare, and so on;
 * then a point every ~70 px along it, so the spline follows the straights and rounds the corners.
 */
function pull(S: Grid, cells: number[]): P[] {
  const cols = S.cols;
  const pts = cells.map((k): P => {
    const i = k % cols;
    return [(i - MARGIN_CELLS + 0.5) * G, ((k - i) / cols - MARGIN_CELLS + 0.5) * G];
  });
  const out = [pts[0]!];
  let i = 0;
  while (i < pts.length - 1) {
    let j = i + 1;
    while (j + 1 < pts.length && sight(S, pts[i]!, pts[j + 1]!, CLEAR + 10)) j++;
    out.push(pts[j]!);
    i = j;
  }
  const dense = [out[0]!];
  for (let m = 1; m < out.length; m++) {
    const p = out[m - 1]!, q = out[m]!, n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 70));
    for (let k = 1; k <= n; k++) dense.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
  }
  return dense;
}

/** A region's outside edge at clearance EDGE: the first point out from its centre along each of n rays. */
function rays(S: Grid, c: P, n: number): Array<P | null> {
  const pts: Array<P | null> = [];
  for (let q = 0; q < n; q++) {
    const a = (q / n) * TAU, dx = Math.cos(a), dy = Math.sin(a);
    let hit: P | null = null, wasIn = false;
    for (let d = 0; d < 420; d += 4) {
      const x = c[0] + dx * d, y = c[1] + dy * d, v = clearAt(S, x, y);
      if (v < 8) wasIn = true;
      if (wasIn && v >= EDGE) {
        hit = [x, y];
        break;
      }
    }
    pts.push(hit);
  }
  return pts;
}

/** A stretch of `len` consecutive ray points, on screen, joined by open ground (every other point kept). */
function stretchOf(S: Grid, pts: Array<P | null>, len: number, off: number, dir: number): P[] | null {
  const n = pts.length, W = S.W, H = S.H;
  for (let o = 0; o < n; o++) {
    const run: P[] = [];
    for (let m = 0; m < len; m++) {
      const p = pts[(((off + o + m * dir) % n) + n) % n];
      if (!p || p[0] < 30 || p[1] < 30 || p[0] > W - 30 || p[1] > H - 30) break;
      const last = run[run.length - 1];
      if (last && (Math.hypot(p[0] - last[0], p[1] - last[1]) > 75 || !sight(S, last, p, CLEAR))) break;
      run.push(p);
    }
    if (run.length === len) return run.filter((_, k) => k % 2 === 0 || k === len - 1);
  }
  return null;
}

/** A point m px on from a, away from b, with room (for running onto and off the edge), or null. */
function lead(S: Grid, a: P, b: P): P | null {
  const dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1;
  for (const m of [70, 40]) {
    const q: P = [a[0] + (dx / l) * m, a[1] + (dy / l) * m];
    if (clearAt(S, q[0], q[1]) >= CLEAR + 6 && sight(S, a, q, CLEAR)) return q;
  }
  return null;
}

/**
 * The curve checked: room everywhere on screen and a turning circle of at least 36 px. Returns how much of it shows
 * (the part between the regions, away from the screen's edges, counted twice), or -1.
 */
function checkCurve(S: Grid, curve: Spline): number {
  let shown = 0, inner = 0, prev: P | null = null;
  for (let n = 0; n <= 400; n++) {
    const sv = curve.smax * (n / 400), p = curve.point(sv), on = p[0] > -30 && p[1] > -30 && p[0] < S.W + 30 && p[1] < S.H + 30;
    if (!on) {
      prev = null;
      continue;
    }
    const v = curve.d1(sv), w = curve.d2(sv), sp = Math.hypot(v[0], v[1]);
    if (clearAt(S, p[0], p[1]) < CLEAR - 6 || Math.abs(v[0] * w[1] - v[1] * w[0]) > (sp * sp * sp) / 36) return -1;
    if (prev) {
      const l = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      shown += l;
      if (p[0] > S.W * 0.2 && p[0] < S.W * 0.8 && p[1] > S.H * 0.2 && p[1] < S.H * 0.8) inner += l;
    }
    prev = p;
  }
  return shown + inner;
}

/** A straight run-in 80 px beyond a, away from b (so the curve starts and ends off screen). */
const ext = (a: P, b: P): P => {
  const dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1;
  return [a[0] + (dx / l) * 80, a[1] + (dy / l) * 80];
};

function controlPoints(S: Grid, into: { cells: number[] }, out: { cells: number[] }, pre: P | null, stretch: P[], post: P | null): P[] {
  const inPts = pull(S, into.cells), outPts = pull(S, out.cells).reverse();
  let ctrl: P[] = [...inPts.slice(0, -1), ...(pre ? [pre] : []), ...stretch, ...(post ? [post] : []), ...outPts.slice(1)];
  ctrl = [ext(ctrl[0]!, ctrl[1]!), ...ctrl, ext(ctrl[ctrl.length - 1]!, ctrl[ctrl.length - 2]!)];
  // One pass of smoothing widens the turns where the ways in and out meet the edge.
  for (let m = 2; m < ctrl.length - 2; m++) ctrl[m] = [(ctrl[m - 1]![0] + 2 * ctrl[m]![0] + ctrl[m + 1]![0]) / 4, (ctrl[m - 1]![1] + 2 * ctrl[m]![1] + ctrl[m + 1]![1]) / 4];
  return ctrl;
}

/** A uniform cubic B-spline through control points: position, first and second derivative at s in [0, n-3]. */
export interface Spline {
  smax: number;
  point(s: number): P;
  d1(s: number): P;
  d2(s: number): P;
}
export function bspline(P: P[]): Spline {
  const n = P.length, smax = n - 3;
  const at = (s: number, w: (t: number) => [number, number, number, number]): P => {
    const i = Math.max(0, Math.min(Math.floor(s), smax - 1)), t = s - i, a = P[i]!, b = P[i + 1]!, c = P[i + 2]!, d = P[i + 3]!, [w0, w1, w2, w3] = w(t);
    return [(w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0]) / 6, (w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]) / 6];
  };
  return {
    smax,
    point: (s) => at(s, (t) => { const u = 1 - t; return [u * u * u, 3 * t * t * t - 6 * t * t + 4, -3 * t * t * t + 3 * t * t + 3 * t + 1, t * t * t]; }),
    d1: (s) => at(s, (t) => { const u = 1 - t; return [-3 * u * u, 9 * t * t - 12 * t, -9 * t * t + 6 * t + 3, 3 * t * t]; }),
    d2: (s) => at(s, (t) => [6 * (1 - t), 18 * t - 12, -18 * t + 6, 6 * t]),
  };
}

/** A route: its control points (map units), its curve, the arc-length table, its length and map units per px when planned. */
export interface Plan {
  ctrl: P[];
  curve: Spline;
  sAt: Float64Array;
  lenAt: Float64Array;
  L: number;
  k: number;
}

/**
 * The arc-length table of a route (control points in map units): SEG samples per spline segment, so two routes that
 * share their first control points have the very same table along the part they share (a replanned route takes over
 * from the old one with no jump).
 */
const SEG = 24;
export function arcTable(ctrl: P[], k: number): Plan {
  const c = bspline(ctrl), M = c.smax * SEG, sAt = new Float64Array(M + 1), lenAt = new Float64Array(M + 1);
  let last = c.point(0), L = 0;
  for (let n = 0; n <= M; n++) {
    const sv = n / SEG, p = c.point(sv);
    L += Math.hypot(p[0] - last[0], p[1] - last[1]);
    last = p;
    sAt[n] = sv;
    lenAt[n] = L;
  }
  return { ctrl, curve: c, sAt, lenAt, L, k };
}

/** The planner: a generator that does one small piece per call (one per frame); its value at the end is the plan or null. */
export function* planRoute(api: RouteApi, seed: number, pool: Partial<Grid> = {}): Generator<void, Plan | null> {
  const cam = api.cam, W = cam.width, H = cam.height;
  const S = grid(api, pool), { cols, rows } = S;
  // 1-3. Off limits (known land, covered ground, topic points), then the distance from them.
  for (let j = 0; j < rows; j += 8) {
    gridRows(S, j, Math.min(rows, j + 8));
    yield;
  }
  markTopics(S);
  yield;
  chamfer(S, false);
  yield;
  chamfer(S, true);
  yield;
  // 4. Candidate regions on screen, in a seeded order, each tried both ways round.
  const rnd = rng(seed * 13 + 5);
  const regions = api.map.regions
    .map((r) => ({ p: api.toScreen(r.x, r.y) as P, o: rnd() }))
    .filter((c) => c.p[0] > 60 && c.p[1] > 60 && c.p[0] < W - 60 && c.p[1] < H - 60)
    .sort((a, b) => a.o - b.o)
    .slice(0, 16);
  const found: Array<{ score: number; ctrl: P[] }> = [];
  const cellOf = (p: P) => (Math.floor(p[1] / G) + MARGIN_CELLS) * cols + Math.floor(p[0] / G) + MARGIN_CELLS;
  for (const cand of regions) {
    const pts = rays(S, cand.p, 36);
    yield;
    for (const dir of rnd() < 0.5 ? [1, -1] : [-1, 1]) {
      // a. A stretch of the edge, 80-120 degrees, with a run-on before it and a run-off after it where there is room.
      const stretch = stretchOf(S, pts, 8 + Math.floor(rnd() * 5), Math.floor(rnd() * 36), dir);
      if (!stretch) continue;
      const pre = lead(S, stretch[0]!, stretch[1]!), post = lead(S, stretch[stretch.length - 1]!, stretch[stretch.length - 2]!);
      // b. The ways in and out: the cheapest through open grass, out on another side if there is one.
      const into = toBorder(S, cellOf(pre ?? stretch[0]!), -1);
      yield;
      if (!into) continue;
      const out = toBorder(S, cellOf(post ?? stretch[stretch.length - 1]!), into.side);
      yield;
      if (!out) continue;
      // c. The curve, checked.
      const ctrl = controlPoints(S, into, out, pre, stretch, post), shown = checkCurve(S, bspline(ctrl));
      yield;
      if (shown < 0) continue;
      // A good pass winds long enough, comes in and leaves on different sides, and is not too long.
      found.push({ score: Math.min(shown, 2600) - Math.max(0, shown - 3000) * 3 - (into.side === out.side ? 1500 : 0) + rnd() * 200, ctrl });
      break;
    }
    if (found.length >= 4) break;
  }
  if (!found.length) return null;
  // 5. The best one, in map units, with its arc-length table.
  const ctrl = found.sort((a, b) => b.score - a.score)[0]!.ctrl.map(([x, y]) => api.toMap(x, y));
  yield;
  return arcTable(ctrl, 1 / cam.scale);
}

/**
 * A new way on for a mower already under way, planned in slices like planRoute: it keeps the route's control points
 * up to index m (so the curve stays exactly the same up to spline parameter m - 2, where the mower still is when the
 * plan is ready) and goes on from there round whatever now blocks the old way, out to a screen side, preferring the
 * side the old way left by (so it goes round the land rather than turning back). Tries a few lead-in directions about
 * the old heading; each is checked for room and for a 32 px turning circle from where it leaves the old curve.
 */
export function* replanFrom(api: RouteApi, plan: Plan, m: number, pool: Partial<Grid> = {}): Generator<void, Plan | null> {
  const cam = api.cam, W = cam.width, H = cam.height;
  const S = grid(api, pool), { cols, rows } = S;
  for (let j = 0; j < rows; j += 8) {
    gridRows(S, j, Math.min(rows, j + 8));
    yield;
  }
  markTopics(S);
  yield;
  chamfer(S, false);
  yield;
  chamfer(S, true);
  yield;
  const kept = plan.ctrl.slice(0, m + 1), start = api.toScreen(kept[m]![0], kept[m]![1]), back = api.toScreen(kept[m - 1]![0], kept[m - 1]![1]);
  // It goes on round the land towards the side the old way left by, if it can (rather than turning back).
  const endP = plan.ctrl[plan.ctrl.length - 1]!, [ex, ey] = api.toScreen(endP[0], endP[1]);
  const exitSide = ([[-ex, 0], [ex - W, 1], [-ey, 2], [ey - H, 3]] as P[]).sort((a, b) => b[0] - a[0])[0]![1];
  if (clearAt(S, start[0], start[1]) < CLEAR - 8) return null;
  const hl = Math.hypot(start[0] - back[0], start[1] - back[1]) || 1, hx = (start[0] - back[0]) / hl, hy = (start[1] - back[1]) / hl;
  const cellOf = (p: P) => (Math.floor(p[1] / G) + MARGIN_CELLS) * cols + Math.floor(p[0] / G) + MARGIN_CELLS;
  let best: { ctrl: P[]; score: number } | null = null;
  for (const turn of [0, 0.5, -0.5, 1.0, -1.0]) {
    const c = Math.cos(turn), sn = Math.sin(turn), ahead: P = [start[0] + (hx * c - hy * sn) * 60, start[1] + (hx * sn + hy * c) * 60];
    if (clearAt(S, ahead[0], ahead[1]) < CLEAR || !sight(S, start, ahead, CLEAR - 8)) continue;
    const out = toBorder(S, cellOf(ahead), -1, exitSide);
    yield;
    if (!out) continue;
    const pts = pull(S, out.cells).reverse();
    pts[0] = ahead;
    if (pts.length > 1) pts.push(ext(pts[pts.length - 1]!, pts[pts.length - 2]!));
    else pts.push(ext(ahead, start));
    // One pass of smoothing over the new points only (the kept ones must not move).
    const tail = pts.map((p): P => [p[0], p[1]]);
    for (let q = 1; q < pts.length - 1; q++) tail[q] = [(pts[q - 1]![0] + 2 * pts[q]![0] + pts[q + 1]![0]) / 4, (pts[q - 1]![1] + 2 * pts[q]![1] + pts[q + 1]![1]) / 4];
    const ctrl = kept.concat(tail.map(([x, y]) => api.toMap(x, y)));
    // The new part of the curve, from where it leaves the old one: room on screen, no tight turn, no land.
    const cv = bspline(ctrl), F = api.field;
    let ok = true, len = 0, prev: P | null = null;
    for (let sv = m - 2; sv <= cv.smax && ok; sv += 0.04) {
      const pm = cv.point(sv), p = api.toScreen(pm[0], pm[1]);
      if (prev) len += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      prev = p;
      if (p[0] < -30 || p[1] < -30 || p[0] > W + 30 || p[1] > H + 30) continue;
      const v = cv.d1(sv), w = cv.d2(sv), sp = Math.hypot(v[0], v[1]) * cam.scale;
      if (clearAt(S, p[0], p[1]) < CLEAR - 8 || blockedAt(F, pm[0], pm[1]) || Math.abs(v[0] * w[1] - v[1] * w[0]) * cam.scale * cam.scale > (sp * sp * sp) / 32) ok = false;
    }
    yield;
    const score = len + (out.side === exitSide ? 0 : 700) + Math.abs(turn) * 120;
    if (ok && (!best || score < best.score)) best = { ctrl, score };
    if (best && turn === 0 && out.side === exitSide) break;
  }
  return best ? arcTable(best.ctrl, 1 / cam.scale) : null;
}

/** Where a mower is on its route, `d` map units along it; past the end it goes straight on (still mowing). */
export function routeAt(pl: Plan, d: number): { x: number; y: number; angle: number; turn: number; d: number; s: number; past: boolean } {
  const c = pl.curve;
  if (d > pl.L) {
    const p = c.point(c.smax), v = c.d1(c.smax), l = Math.hypot(v[0], v[1]) || 1e-9, e = d - pl.L;
    return { x: p[0] + (v[0] / l) * e, y: p[1] + (v[1] / l) * e, angle: Math.atan2(v[1], v[0]), turn: 0, d, s: c.smax, past: true };
  }
  const dd = Math.max(0, d), M = pl.lenAt.length - 1;
  let lo = 0, hi = M;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pl.lenAt[mid]! < dd) lo = mid;
    else hi = mid;
  }
  const f = (dd - pl.lenAt[lo]!) / (pl.lenAt[hi]! - pl.lenAt[lo]! || 1), sv = pl.sAt[lo]! + (pl.sAt[hi]! - pl.sAt[lo]!) * f;
  const p = c.point(sv), v = c.d1(sv), w = c.d2(sv), sp = Math.hypot(v[0], v[1]) || 1e-9;
  return { x: p[0], y: p[1], angle: Math.atan2(v[1], v[0]), turn: ((v[0] * w[1] - v[1] * w[0]) / (sp * sp * sp)) * pl.L, d, s: sv, past: false };
}
