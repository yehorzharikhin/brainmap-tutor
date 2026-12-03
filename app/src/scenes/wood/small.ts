import { LEVELS } from '../../graph/relief';
import type { Agent, SceneApi, ScenePath } from '../types';
import { clamp, rng, smooth, TAU } from './plane';

/**
 * Wood's small agents (ADR 0029: Lively only, during a visit): fireflies pulsing slowly, and a line of ants walking
 * beside a burned ring. The ants live in map units, so a zoom only rescales them; when the land under them is
 * dragged the line breaks up, and re-forms once the land has settled.
 */

const angDiff = (a: number, b: number) => {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

// ---------------------------------------------------------------- fireflies
export interface FireflyPath extends ScenePath {
  period: number;
  phase: number;
  size: number;
  /** Where it is at scene time `time` (a slow wander round its home). */
  when(time: number): { x: number; y: number };
}

export function fireflyPath(api: SceneApi, seed: number): FireflyPath {
  const rnd = rng(seed + 11), cam = api.cam, k = 1 / cam.scale;
  const home = api.toMap(cam.width * (0.08 + 0.84 * rnd()), cam.height * (0.1 + 0.8 * rnd()));
  const P = { ax: (45 + 60 * rnd()) * k, ay: (30 + 45 * rnd()) * k, w1: 0.06 + 0.05 * rnd(), w2: 0.09 + 0.05 * rnd(), p1: rnd() * TAU, p2: rnd() * TAU, p3: rnd() * TAU };
  const period = 4.5 + 3 * rnd(), phase = rnd() * TAU, size = 0.85 + 0.3 * rnd();
  const when = (time: number) => ({ x: home[0] + P.ax * Math.sin(P.w1 * time + P.p1) + 0.35 * P.ax * Math.sin(P.w2 * 1.7 * time + P.p3), y: home[1] + P.ay * Math.sin(P.w2 * time + P.p2) });
  return { length: 0, period, phase, size, when, at: () => ({ ...when(api.time), angle: 0, turn: 0 }) };
}

let glowSprite: HTMLCanvasElement | null = null;
function glow(): HTMLCanvasElement {
  if (glowSprite) return glowSprite;
  const c = document.createElement('canvas'), N = 64, g = c.getContext('2d')!;
  c.width = c.height = N;
  const grad = g.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
  grad.addColorStop(0, 'rgba(255,236,170,0.95)');
  grad.addColorStop(0.12, 'rgba(250,214,130,0.7)');
  grad.addColorStop(0.4, 'rgba(236,180,90,0.16)');
  grad.addColorStop(1, 'rgba(230,170,80,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, N, N);
  return (glowSprite = c);
}

export const DARK = '#1b0f07';
export function drawFirefly(ctx: CanvasRenderingContext2D, x: number, y: number, pulse: number, size: number, alpha: number) {
  const sp = glow(), d = 26 * size * (0.75 + 0.35 * pulse);
  ctx.globalAlpha = alpha * (0.08 + 0.92 * pulse);
  ctx.drawImage(sp, x - d / 2, y - d / 2, d, d);
  ctx.globalAlpha = alpha * 0.9;
  ctx.fillStyle = DARK;
  ctx.beginPath();
  ctx.ellipse(x, y, 1.3 * size, 0.8 * size, 0.4, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = alpha * (0.25 + 0.75 * pulse);
  ctx.fillStyle = '#ffeeb8';
  ctx.beginPath();
  ctx.arc(x + 0.5, y + 0.3, 0.9 * size, 0, TAU);
  ctx.fill();
}

// ---------------------------------------------------------------- the ant line
// Everything in map units (a zoom only rescales the drawing): each ant's place is a distance along a path along
// one burned ring (a contour step, or the coast). When the land under them moves (a drag), the line breaks up:
// each ant hurries about, steering back towards the ring's level; once the land has been still for a moment they
// find the ring again (a new path from where they are) and walk into their places.
export const ANTS = 9;

export interface Ant {
  x: number;
  y: number;
  ang: number;
  lock: number;
  vis: number;
  off: number;
  odo: number;
  ph: number;
  w: number;
}

export interface AntLine {
  level: number;
  path: ScenePath;
  speed: number;
  gap: number;
  /** The scale (CSS px per map unit) when the line was laid: sizes and speeds are this many px at that zoom. */
  scale0: number;
  want: number;
  /** The leader's distance along the path, map units. */
  lead: number;
  mode: 'line' | 'scatter' | 'reform';
  fv: number;
  changed: number;
  ants: Ant[] | null;
}

/** The search for a ring to walk, a few tries a frame (an iso path costs about a millisecond). */
export interface AntPlan {
  rnd: () => number;
  tries: number;
  width: number;
  height: number;
  scale: number;
  origin: { x: number; y: number };
  duration: number;
}

export const antPlan = (api: SceneApi, seed: number, agent: Agent): AntPlan => ({
  rnd: rng(seed + 5), tries: 0, width: api.cam.width, height: api.cam.height, scale: api.cam.scale, origin: { ...api.cam.origin }, duration: agent.duration,
});

/** One step of the search: a line, null (keep looking next frame) or false (none here). At most one iso path a call. */
export function antSearch(api: SceneApi, plan: AntPlan, field: number): AntLine | null | false {
  const { rnd, width: W, height: H, scale } = plan, F = api.field, k = 1 / scale;
  const toMap = (sx: number, sy: number): [number, number] => [plan.origin.x + sx * k, plan.origin.y + sy * k];
  const speed = 6 * k, gap = 7.5 * k;
  const want = speed * (plan.duration || 45) + gap * ANTS + 40 * k;
  while (plan.tries < 80) {
    const i = plan.tries++;
    const [x, y] = toMap(W * (0.12 + 0.76 * rnd()), H * (0.15 + 0.7 * rnd()));
    const v = F.spline(x, y)[0];
    const level = i < 50 ? LEVELS[1]! : LEVELS[0]!;
    const dir = rnd() < 0.5 ? 1 : -1;
    if (Math.abs(v - level) > level * 0.6) continue;
    const p = api.isoPath(level, x, y, { length: want, step: Math.max(2, 1.5 * k), dir });
    if (!p || (p.length < want * 0.6 && !p.closed) || p.length * scale < 120) return null;
    const q = p.at(0), sx = (q.x - plan.origin.x) * scale, sy = (q.y - plan.origin.y) * scale;
    if (sx < 40 || sy < 40 || sx > W - 40 || sy > H - 40) return null;
    return { level, path: p, speed, gap, scale0: scale, want, lead: 0, mode: 'line', fv: field, changed: 0, ants: null };
  }
  return false;
}

/** Where ant i belongs on the path now: {x, y, angle, vis} (vis 0 off the ends of an open path). */
function antTarget(L: AntLine, i: number) {
  const P = L.path, len = P.length;
  let d = L.lead - i * L.gap, vis = 1;
  if (P.closed) d = ((d % len) + len) % len;
  else {
    vis = clamp(Math.min(d, len - d) / (10 / L.scale0), 0, 1);
    d = clamp(d, 0, len);
  }
  const q = P.at(d / len);
  return { x: q.x, y: q.y, angle: q.angle, vis };
}

export function stepAnts(api: SceneApi, L: AntLine, dt: number): void {
  const F = api.field, now = api.time;
  if (!L.ants)
    L.ants = Array.from({ length: ANTS }, (_, i) => {
      const t = antTarget(L, i);
      return { x: t.x, y: t.y, ang: t.angle, lock: 1, vis: t.vis, off: 1, odo: i * 3.1, ph: Math.random() * TAU, w: 1.4 + Math.random() };
    });
  // The land changed: if it moved under the line, the line breaks up.
  if (F.version !== L.fv) {
    L.fv = F.version;
    L.changed = now;
    if (L.mode !== 'scatter' && L.ants.some((t) => t.vis > 0.05 && Math.abs(F.spline(t.x, t.y)[0] - L.level) > L.level * 0.3 + 0.02)) {
      L.mode = 'scatter';
      for (const t of L.ants) t.lock = 0;
    }
  }
  const hurry = 22 / L.scale0;
  if (L.mode === 'scatter' && now - L.changed > 0.8) {
    // Settled: a new path along the ring from where the ants are; each walks into its place.
    const vis = L.ants.filter((t) => t.vis > 0.05), c = vis.length ? vis : L.ants;
    const cx = c.reduce((s, t) => s + t.x, 0) / c.length, cy = c.reduce((s, t) => s + t.y, 0) / c.length;
    const p = api.isoPath(L.level, cx, cy, { length: L.want, step: Math.max(2, 1.5 / L.scale0) });
    if (p) {
      // The leader takes the point of the new path nearest it.
      const lead = L.ants[0]!;
      let bu = 0, bd = Infinity;
      for (let i = 0; i <= 200; i++) {
        const q = p.at(i / 200), d = Math.hypot(q.x - lead.x, q.y - lead.y);
        if (d < bd) {
          bd = d;
          bu = i / 200;
        }
      }
      L.path = p;
      L.lead = bu * p.length;
      L.mode = 'reform';
    } else L.changed = now;
  }
  if (L.mode !== 'scatter') L.lead += L.speed * dt;
  let allLocked = true;
  L.ants.forEach((t, i) => {
    if (L.mode === 'scatter') {
      // Hurrying about: a wandering heading, pulled back towards the ring's level along the slope.
      const e = 1.5 / L.scale0, l0 = F.spline(t.x, t.y)[0];
      const gx = (F.spline(t.x + e, t.y)[0] - F.spline(t.x - e, t.y)[0]) / (2 * e), gy = (F.spline(t.x, t.y + e)[0] - F.spline(t.x, t.y - e)[0]) / (2 * e);
      const err = l0 - L.level;
      const toward = Math.atan2(-Math.sign(err) * gy, -Math.sign(err) * gx), pull = clamp(Math.abs(err) / (L.level * 0.4 + 0.02), 0, 1);
      t.ang += (Math.sin(now * t.w + t.ph) * 2.6 + angDiff(toward, t.ang) * 2.2 * pull) * dt;
      t.x += Math.cos(t.ang) * hurry * dt;
      t.y += Math.sin(t.ang) * hurry * dt;
      t.odo += hurry * dt;
      t.off = Math.max(0, t.off - dt / 0.4);
      allLocked = false;
      return;
    }
    const T = antTarget(L, i);
    t.vis += clamp(T.vis - t.vis, -dt * 2, dt * 2);
    if (t.lock < 1) {
      // Walking into its place: steer at the target, quicker than the line; lock on once there.
      const dx = T.x - t.x, dy = T.y - t.y, d = Math.hypot(dx, dy);
      if (d * L.scale0 < 2.5) t.lock = Math.min(1, t.lock + dt / 0.5);
      const want = d > 1e-9 ? Math.atan2(dy, dx) : T.angle;
      t.ang += angDiff(want, t.ang) * Math.min(1, dt * 6);
      const step = Math.min(d, hurry * 1.3 * dt);
      t.x += Math.cos(t.ang) * step;
      t.y += Math.sin(t.ang) * step;
      t.odo += step;
      const k = smooth(t.lock);
      t.x += (T.x - t.x) * k;
      t.y += (T.y - t.y) * k;
      t.ang += angDiff(T.angle, t.ang) * k;
      allLocked = allLocked && t.lock >= 1;
    } else {
      t.odo += Math.hypot(T.x - t.x, T.y - t.y);
      t.x = T.x;
      t.y = T.y;
      t.ang = T.angle;
    }
    t.off = Math.min(1, t.off + dt / 0.4);
  });
  if (L.mode === 'reform' && allLocked) L.mode = 'line';
}

export function drawAnt(ctx: CanvasRenderingContext2D, x: number, y: number, ang: number, alpha: number, step: number, s: number) {
  const c = Math.cos(ang), sn = Math.sin(ang);
  const at = (u: number, v: number): [number, number] => [x + (u * c - v * sn) * s, y + (u * sn + v * c) * s];
  ctx.globalAlpha = alpha * 0.55;
  ctx.strokeStyle = DARK;
  ctx.lineWidth = 0.4 * s;
  ctx.beginPath();
  for (let i = 0; i < 3; i++)
    for (const side of [-1, 1]) {
      const sw = Math.sin(step + i * 2.1 + (side > 0 ? Math.PI : 0)) * 0.35;
      const [ax, ay] = at(-0.2 + (i - 1) * 0.55, 0), [bx, by] = at(-0.2 + (i - 1) * 0.9 + sw, side * 1.35);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
  ctx.stroke();
  ctx.globalAlpha = alpha * 0.92;
  ctx.fillStyle = DARK;
  for (const [u, rx, ry] of [[-1.5, 1.15, 0.8], [-0.1, 0.6, 0.45], [1.05, 0.55, 0.5]] as const) {
    const [px, py] = at(u, 0);
    ctx.beginPath();
    ctx.ellipse(px, py, rx * s, ry * s, ang, 0, TAU);
    ctx.fill();
  }
}
