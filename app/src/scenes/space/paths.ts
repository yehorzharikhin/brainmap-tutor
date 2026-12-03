import type { Agent, SceneApi, ScenePath } from '../types';

/**
 * Pencil space's routes (ADR 0029), in map units, planned once when an agent starts on the view it starts in (so
 * they stay put while the map pans): the satellite's gentle arc, a shooting star's straight stroke and the far
 * rocket's slow crossing with its wide U-turn. Position, heading and turn come from each curve itself, never
 * from finite differences, so nothing steps. Pure: no DOM.
 */

/** What a route needs of the scene's api: the camera at the start, and screen to map. */
export type RouteApi = Pick<SceneApi, 'cam' | 'toMap'>;

type Pt = [number, number];

export const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const smooth = (a: number, b: number, v: number) => {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};

/** The satellite's route: a gentle arc across the view (a quadratic curve), walked at an even speed. */
export function arcPath(api: RouteApi, seed: number): ScenePath {
  const rnd = rng(seed * 7919 + 3), W = api.cam.width, H = api.cam.height;
  const ltr = rnd() < 0.5, m = 90;
  const y0 = H * (0.2 + rnd() * 0.6), y1 = H * (0.2 + rnd() * 0.6), bow = H * (0.12 + rnd() * 0.14) * (rnd() < 0.5 ? 1 : -1);
  let P: Pt[] = [[-m, y0], [W / 2, (y0 + y1) / 2 + bow * 2], [W + m, y1]];
  if (!ltr) P.reverse();
  P = P.map(([x, y]) => api.toMap(x, y));
  const B = (s: number, k: 0 | 1) => (1 - s) * (1 - s) * P[0]![k] + 2 * (1 - s) * s * P[1]![k] + s * s * P[2]![k];
  const D = (s: number, k: 0 | 1) => 2 * (1 - s) * (P[1]![k] - P[0]![k]) + 2 * s * (P[2]![k] - P[1]![k]);
  const D2 = (k: 0 | 1) => 2 * (P[2]![k] - 2 * P[1]![k] + P[0]![k]);
  const N = 200, len = [0];
  for (let i = 1; i <= N; i++) len.push(len[i - 1]! + Math.hypot(B(i / N, 0) - B((i - 1) / N, 0), B(i / N, 1) - B((i - 1) / N, 1)));
  const total = len[N]!;
  const param = (u: number) => {
    const d = clamp(u, 0, 1) * total;
    let lo = 1, hi = N;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (len[mid]! < d) lo = mid + 1;
      else hi = mid;
    }
    return (lo - 1 + (d - len[lo - 1]!) / (len[lo]! - len[lo - 1]! || 1)) / N;
  };
  return {
    length: total,
    at(u) {
      const s = param(u), dx = D(s, 0), dy = D(s, 1), sp = Math.hypot(dx, dy) || 1e-9;
      return { x: B(s, 0), y: B(s, 1), angle: Math.atan2(dy, dx), turn: ((dx * D2(1) - dy * D2(0)) / (sp * sp)) * (total / sp) };
    },
  };
}

export interface MeteorPath extends ScenePath {
  /** It crosses the whole screen (else a short stroke that fades out). */
  cross: boolean;
}

/**
 * A shooting star's straight route. Half of them cross the whole screen, from past one edge to past the other;
 * the others are a short stroke somewhere in the sky that fades out.
 */
export function meteorPath(api: RouteApi, seed: number): MeteorPath {
  const rnd = rng(seed * 104729 + 11), W = api.cam.width, H = api.cam.height;
  const cross = rnd() < 0.5, dir = rnd() < 0.5 ? 1 : -1, slope = 0.18 + rnd() * 0.32;
  let a: Pt, b: Pt;
  if (cross) {
    const y0 = H * (0.05 + rnd() * 0.5), dx = W + 240;
    a = [dir > 0 ? -120 : W + 120, y0];
    b = [a[0] + dir * dx, y0 + dx * slope];
  } else {
    const x0 = W * (0.15 + rnd() * 0.7), y0 = H * (0.1 + rnd() * 0.6), L = 260 + rnd() * 160;
    a = [x0, y0];
    b = [x0 + dir * L, y0 + L * slope];
  }
  const [ax, ay] = api.toMap(a[0], a[1]), [bx, by] = api.toMap(b[0], b[1]), angle = Math.atan2(by - ay, bx - ax);
  return { cross, length: Math.hypot(bx - ax, by - ay), at: (u) => ({ x: ax + (bx - ax) * u, y: ay + (by - ay) * u, angle, turn: 0 }) };
}

/** A uniform cubic B-spline through control points: position, first and second derivative at s in [0, n - 3]. */
export function bspline(P: Pt[]) {
  const n = P.length, smax = n - 3;
  const seg = (s: number): [number, number] => {
    const i = Math.max(0, Math.min(Math.floor(s), smax - 1));
    return [i, s - i];
  };
  const blend = (s: number, w: (t: number) => [number, number, number, number]): Pt => {
    const [i, t] = seg(s), [w0, w1, w2, w3] = w(t), a = P[i]!, b = P[i + 1]!, c = P[i + 2]!, d = P[i + 3]!;
    return [(w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0]) / 6, (w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]) / 6];
  };
  const point = (s: number) => blend(s, (t) => { const u = 1 - t; return [u * u * u, 3 * t * t * t - 6 * t * t + 4, -3 * t * t * t + 3 * t * t + 3 * t + 1, t * t * t]; });
  const d1 = (s: number) => blend(s, (t) => { const u = 1 - t; return [-3 * u * u, 9 * t * t - 12 * t, -9 * t * t + 6 * t + 3, 3 * t * t]; });
  const d2 = (s: number) => blend(s, (t) => [6 * (1 - t), 18 * t - 12, -18 * t + 6, 6 * t]);
  return { smax, point, d1, d2 };
}

/** Where the rocket's thrusters puff (map units), which way the puff drifts, and when (seconds into its walk). */
export interface Puff {
  x: number;
  y: number;
  dx: number;
  dy: number;
  time: number;
}

export interface RocketPath extends ScenePath {
  /** Its point, heading and turn, and `v`: its speed now as a share of its cruising speed (0.7 through the turn). */
  at(u: number): { x: number; y: number; angle: number; turn: number; v: number };
  /** The puff as the turn begins; null for a rocket that crosses straight. */
  puff: Puff | null;
  /** It turns right round (four in five do). */
  turns: boolean;
  /** Seconds to walk it. */
  seconds: number;
}

/** The rocket's cruising speed, CSS px a second at the view it was planned in (the satellite makes about 60). */
export const ROCKET_SPEED = 26;

/**
 * The far rocket's route: in from one side at a slow walk and usually (four times in five) a wide U-turn, about
 * 55-70 px in radius (~10 s), back the way it came, easing down to 70% of its speed into the turn and up out of
 * it. One uniform cubic B-spline through the legs and points on the turning circle: position, heading and turn all
 * come from that one curve (continuous curvature); the speed profile is integrated into a time table. It sets the
 * agent's duration from its own length (70-90 s), except on the runtime's warm-up.
 */
export function rocketPath(api: RouteApi, seed: number, agent?: Pick<Agent, 'duration'> & { warmup?: unknown }): RocketPath {
  const rnd = rng(seed * 7717 + 1), cam = api.cam, W = cam.width, H = cam.height;
  const ltr = rnd() < 0.5, turns = rnd() < 0.8, v0 = ROCKET_SPEED;
  const y0 = H * (0.2 + rnd() * 0.6), sgn = y0 < H / 2 ? 1 : -1, R = 55 + rnd() * 15, tx = W * (0.32 + rnd() * 0.2);
  const X = (x: number) => (ltr ? x : W - x);
  let pts: Pt[] = [];
  if (turns) {
    for (let x = -200; x < tx - 30; x += 90) pts.push([x, y0 + Math.sin(x * 0.004 + seed) * 6]);
    for (const deg of [-60, -30, 0, 30, 60]) {
      const ph = (deg * Math.PI) / 180;
      pts.push([tx + R * 1.08 * Math.cos(ph), y0 + sgn * R + sgn * R * 1.08 * Math.sin(ph)]);
    }
    // Back out past the edge it came in by: a B-spline ends about one point short of its last, so the leg runs on
    // to ~-290 px and the curve ends ~110 px off screen, as it began.
    for (let x = tx - 30; x > -290; x -= 90) pts.push([x, y0 + 2 * sgn * R + Math.sin(x * 0.004 + seed * 2) * 6]);
  } else {
    const y1 = H * (0.2 + rnd() * 0.6);
    // Straight across, out well past the far edge (the curve ends about one point short of the last).
    for (let x = -200; x <= W + 310; x += 110) pts.push([x, y0 + ((y1 - y0) * (x + 200)) / (W + 400)]);
  }
  pts = pts.map(([x, y]) => [X(x), y]);
  const curve = bspline(pts), M = 1200, sAt = new Float32Array(M + 1), len = new Float32Array(M + 1);
  let last = curve.point(0), L = 0, sA = -1, sB = -1;
  for (let n = 0; n <= M; n++) {
    const sv = (curve.smax * n) / M, p = curve.point(sv);
    L += Math.hypot(p[0] - last[0], p[1] - last[1]);
    last = p;
    sAt[n] = sv;
    len[n] = L;
    // The turn: where the curve is beyond tx - 20 (towards the far side).
    const far = ltr ? p[0] > tx - 20 : p[0] < W - tx + 20;
    if (turns && far) {
      if (sA < 0) sA = L;
      sB = L;
    }
  }
  // Speed by arc length: 1 on the legs, 0.7 through the turn, eased over 140 px either side.
  const speed = (d: number) => (turns ? 1 - 0.3 * smooth(sA - 140, sA, d) * (1 - smooth(sB, sB + 140, d)) : 1);
  const time = new Float32Array(M + 1);
  for (let n = 1; n <= M; n++) time[n] = time[n - 1]! + (len[n]! - len[n - 1]!) / (v0 * 0.5 * (speed(len[n]!) + speed(len[n - 1]!)));
  const T = time[M]!, k = 1 / cam.scale;
  if (agent && !agent.warmup) agent.duration = T;
  const mapCurve = bspline(pts.map(([x, y]) => api.toMap(x, y)));
  const atS = (sv: number, v: number) => {
    const p = mapCurve.point(sv), d = mapCurve.d1(sv), w = mapCurve.d2(sv), sp = Math.hypot(d[0], d[1]) || 1e-9;
    return { x: p[0], y: p[1], angle: Math.atan2(d[1], d[0]), turn: ((d[0] * w[1] - d[1] * w[0]) / (sp * sp * sp)) * L * k, v };
  };
  const path: RocketPath = {
    length: L * k,
    turns,
    seconds: T,
    at(u) {
      const tt = clamp(u, 0, 1) * T;
      let lo = 0, hi = M;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (time[m]! < tt) lo = m;
        else hi = m;
      }
      const f = clamp((tt - time[lo]!) / (time[hi]! - time[lo]! || 1), 0, 1), d = len[lo]! + (len[hi]! - len[lo]!) * f;
      return atS(sAt[lo]! + (sAt[hi]! - sAt[lo]!) * f, speed(d));
    },
    puff: null,
  };
  if (turns) {
    // The thrusters fire just as it starts to slow into the turn, on the outer side; the puff drifts out.
    const d = sA - 100;
    let n = 0;
    while (n < M && len[n]! < d) n++;
    const q = atS(sAt[n]!, 1), side = -sgn * (ltr ? 1 : -1), nx = -Math.sin(q.angle) * side, ny = Math.cos(q.angle) * side;
    path.puff = { x: q.x + nx * 5 * k, y: q.y + ny * 5 * k, dx: nx * 9 * k, dy: ny * 9 * k, time: time[n]! };
  }
  return path;
}
