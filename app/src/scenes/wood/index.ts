import { softShadow } from '../draw';
import type { Agent, AgentView, PointInfo, Scene, SceneApi } from '../types';
import { fragment, MAXC } from './ground';
import { BODY_H, clamp, CURL, drawCurl, planeHeading, planePath, planeSprite, smooth, SOLE, SP, TAU, type PlanePath, type PlaneSprite } from './plane';
import { antPlan, antSearch, drawAnt, drawFirefly, fireflyPath, stepAnts, type AntLine, type AntPlan, type FireflyPath } from './small';

/**
 * Wood (ADR 0029), the animated twin of Brown: a workbench of warm-brown planks, far back and faint; known land is a
 * slab cut across a trunk, drawn as end grain; weak ground a thin pale sheet of veneer with a fine burned outline
 * (`ground.ts`). Topics are cream points in a fine burned ring. The main fly-by is a small wooden hand plane making
 * one straight, calm pass: on every slab it crosses it cuts a pale fresh stripe that darkens back over ~40 s, with
 * shaving curls dropping behind it; between slabs it glides just above the bench (`plane.ts`). Lively adds fireflies
 * and a line of ants beside a burned ring (`small.ts`). A click: a small shaving curl springs up, settles and fades.
 */

const BURNED = '#2a160b';
/** The veneer's flat tone (weak ground, `ground.ts`) as a CSS colour. */
const VENEER = '#8f7352';
/** The drop's shadow (a soft lozenge under a fallen curl), local px at a curl of radius 7.5. */
const DROP: Array<[number, number]> = [[9, 0], [0, 7.5], [-9, 0], [0, -7.5]];

// ---------------------------------------------------------------- the scene's own state (one scene runs at a time)
interface Core {
  x: number;
  y: number;
  h: number;
  seed: number;
  r: number;
}
const state = {
  api: null as SceneApi | null,
  cores: [] as Core[],
  coresAt: -1,
  view: '',
  /** The next pass's heading and its sprite, made in an idle frame so a fly-by's first frame stays light. */
  next: { heading: planeHeading(), sprite: null as PlaneSprite | null },
  /** Shadow blurs still to make once (one an idle frame): the plane's at every lift, the fallen curls'. */
  shadows: [] as number[],
};

const idHash = (id: string) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
};

/**
 * The cores: every peak of known land above 0.9 (refined below the grid cell), the highest first, none within 90
 * map units of a higher one; each gets a seed from its nearest region's id, so a dragged cluster keeps its checks.
 */
function findCores(api: SceneApi): Core[] {
  const grid = api.field.grid();
  if (!grid) return [];
  const { cols, rows, land, gx, gy, cell } = grid, out: Core[] = [];
  for (let j = 1; j < rows - 1; j++)
    for (let i = 1; i < cols - 1; i++) {
      const v = land[j * cols + i]!;
      if (v < 0.9) continue;
      let peak = true;
      for (let b = -1; b <= 1 && peak; b++)
        for (let a = -1; a <= 1; a++)
          if ((a || b) && land[(j + b) * cols + i + a]! > v) {
            peak = false;
            break;
          }
      if (!peak) continue;
      const l = land[j * cols + i - 1]!, r = land[j * cols + i + 1]!, u = land[(j - 1) * cols + i]!, d = land[(j + 1) * cols + i]!;
      const ox = clamp((0.5 * (l - r)) / Math.min(-1e-6, l - 2 * v + r), -0.5, 0.5), oy = clamp((0.5 * (u - d)) / Math.min(-1e-6, u - 2 * v + d), -0.5, 0.5);
      out.push({ x: gx + (i - ox) * cell, y: gy + (j - oy) * cell, h: v, seed: 0, r: 0 });
    }
  out.sort((p, q) => q.h - p.h);
  const kept: Core[] = [], used = new Map<string, number>();
  for (const p of out) if (!kept.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 90)) kept.push(p);
  for (const c of kept) {
    let best: { id: string } | null = null, bd = Infinity;
    for (const r of api.map.regions) {
      const d = Math.hypot(r.x - c.x, r.y - c.y);
      if (d < bd) {
        bd = d;
        best = r;
      }
    }
    const k = best ? (used.get(best.id) ?? 0) : 0;
    if (best) used.set(best.id, k + 1);
    c.seed = (((best ? idHash(best.id) : 1) % 997) + k * 131) % 997;
    c.r = 38 + 26 * Math.min(3, c.h);
  }
  return kept;
}

/** The cores again when the land changes; the 12 nearest the view's middle go to the shader. */
function updateCores(api: SceneApi): void {
  const F = api.field, cam = api.cam;
  if (state.coresAt !== F.version && F.grid()) {
    state.cores = findCores(api);
    state.coresAt = F.version;
    state.view = '';
  }
  const key = `${state.coresAt}|${Math.round(cam.origin.x / 40)}|${Math.round(cam.origin.y / 40)}|${cam.scale.toFixed(2)}`;
  if (key === state.view) return;
  state.view = key;
  const cx = cam.origin.x + cam.width / 2 / cam.scale, cy = cam.origin.y + cam.height / 2 / cam.scale;
  const pick = [...state.cores].sort((p, q) => Math.hypot(p.x - cx, p.y - cy) - Math.hypot(q.x - cx, q.y - cy)).slice(0, MAXC);
  const u: number[] = [];
  pick.forEach((c) => u.push(c.x, c.y, Math.round(c.r) + c.seed / 1000, c.h));
  for (let i = pick.length; i < MAXC; i++) u.push(1e6, 1e6, 1, 0);
  api.set('uCores', u);
}

/**
 * Work for the next pass, at most one piece an idle frame (no plane alive): its sprite at a heading chosen now, and
 * each soft shadow it will need (each is blurred once on the CPU). A fly-by's first frame then only stamps.
 */
const scratch = (() => {
  let ctx: CanvasRenderingContext2D | null = null;
  return () => {
    if (!ctx) {
      const c = document.createElement('canvas');
      c.width = c.height = 4;
      ctx = c.getContext('2d')!;
    }
    return ctx;
  };
})();
function prepare(api: SceneApi): void {
  if (api.agents.some((a) => a.main && a.t < 1)) return;
  const next = state.next, dpr = api.cam.dpr;
  if (!next.sprite || next.sprite.dpr !== dpr || next.sprite.heading !== next.heading) next.sprite = planeSprite(next.heading, dpr);
  else if (state.shadows.length) {
    const blur = state.shadows.pop()!;
    if (blur > 0) softShadow(scratch(), SOLE, 0, 0, 0, 1, blur, 0.01);
    else softShadow(scratch(), DROP, 0, 0, 0, 1, dropBlur(1), 0.01);
  }
}
/** A fallen curl's shadow blur at a scale: proportional, so one blurred sprite serves every curl size. */
const dropBlur = (scale: number) => 1.4 * (7.5 / CURL) * scale;

// ---------------------------------------------------------------- agents
interface Drop {
  x: number;
  y: number;
  time: number;
  ang: number;
  R: number;
}
type Plane = Agent & { path: PlanePath; sprite?: PlaneSprite; cutFor?: number; drops?: Drop[]; cuts?: Set<number>; lastCut?: { x: number; y: number } | null };
type Ants = Agent & { line?: AntLine | null; plan?: AntPlan | null };

function stepPlane(api: SceneApi, a: Plane, dt: number): void {
  if (a.t >= 1) return;
  const k = 1 / api.cam.scale, now = api.time, P = a.path;
  const p = P.at(a.t), h = P.lift(a.t), c = Math.cos(p.angle), s = Math.sin(p.angle);
  a.drops ??= [];
  if (h < 0.35) {
    // On a slab: a fresh stripe under the iron; the curl grows in the mouth. On a slow frame the iron has moved
    // further than a stamp is wide, so the stripe is stamped along the way since the last frame (never across a
    // jump of the clock).
    const x = p.x + c * 3.5 * k, y = p.y + s * 3.5 * k, from = a.lastCut;
    const gap = from ? Math.hypot(x - from.x, y - from.y) : 0;
    const n = from && gap < 60 * k ? Math.max(1, Math.ceil(gap / (6 * k))) : 1;
    for (let i = 1; i <= n; i++) api.stamp(from && n > 1 ? from.x + ((x - from.x) * i) / n : x, from && n > 1 ? from.y + ((y - from.y) * i) / n : y, 7.5 * k, 1, 0, { edge: 0.45 });
    a.lastCut = { x, y };
    a.cutFor = (a.cutFor ?? 0) + dt;
    const u = P.way(a.t), run = P.runs.findIndex(([u0, u1]) => u >= u0 && u <= u1);
    if (run >= 0) (a.cuts ??= new Set()).add(run);
  } else a.lastCut = null;
  // The curl drops off once it is full, or as the plane lifts off the slab (at both levels: the fly-by's own marks).
  const cut = a.cutFor ?? 0;
  if (cut > 0 && ((h > 0.5 && cut > 0.3) || cut > 1.9)) {
    const side = (a.drops.length % 2 ? 1 : -1) * 10;
    a.drops.push({ x: p.x + (c * 2 - s * side) * k, y: p.y + (s * 2 + c * side) * k, time: now, ang: p.angle + 0.6 + a.drops.length, R: CURL * Math.min(1, cut / 1.4) });
    a.cutFor = 0;
  }
}

function drawPlaneAgent(ctx: CanvasRenderingContext2D, a: Plane, view: AgentView): void {
  const under = view.under, A = a.alpha, now = view.time;
  for (const d of a.drops ?? []) {
    const age = now - d.time, fall = smooth(age / 0.45), fade = A * (1 - smooth((age - 2) / 5));
    if (fade <= 0.003) continue;
    const [x, y] = view.toScreen(d.x, d.y), R = d.R * (1.15 - 0.15 * fall), sc = R / 7.5;
    softShadow(under, DROP, x + 4 - 3 * fall, y + 5 - 3.6 * fall, d.ang, sc, dropBlur(sc), 0.3 * fade);
    drawCurl(under, x, y, R, d.ang + (1 - fall) * 0.5, fade);
  }
  if (a.t >= 1) return;
  const p = a.path.at(a.t), h = a.path.lift(a.t), [x, y] = view.toScreen(p.x, p.y);
  // Raised by z0 between slabs: the sprite only moves up the screen by z0 * SP.
  const z0 = 5 * h, ang = p.angle;
  if (!a.sprite || a.sprite.dpr !== view.dpr || a.sprite.heading !== ang) a.sprite = planeSprite(ang, view.dpr);
  const S = a.sprite;
  softShadow(under, SOLE, x + 2 + 6 * h, y + 3 + 8 * h, ang, 1, 1.8 + 1.8 * h, (0.45 - 0.13 * h) * A);
  ctx.globalAlpha = A;
  ctx.drawImage(S.c, x - S.ox, y - S.oy - z0 * SP, S.W, S.H);
  // The curl streaming from the mouth while it cuts (until it drops).
  if ((a.cutFor ?? 0) > 0) {
    const m = S.P([6, 1, BODY_H + 1.2]), cut = a.cutFor!;
    drawCurl(ctx, x + m[0] - S.ox, y + m[1] - S.oy - z0 * SP, CURL * Math.min(1, cut / 1.4), ang + 0.4 + cut * 1.2, A);
  }
}

// ---------------------------------------------------------------- points
/**
 * An unknown topic (the app's faint speck): a small cream point on a burned disc a pixel wider, at full strength
 * (fogged ~0.65), so it reads on the veneer (the ring) and the bench (the point) alike. One path, filled and stroked.
 */
function drawSpeck(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, color: string, scale: number): void {
  const a = Math.min(1, Math.pow(alpha / 0.24, 0.6)), R = Math.max(1.3 / scale, r * 1.7), w = 1.05 / scale;
  ctx.beginPath();
  ctx.arc(x, y, R + w / 2, 0, TAU);
  ctx.globalAlpha = 0.92 * a;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 0.85 * a;
  ctx.strokeStyle = BURNED;
  ctx.lineWidth = w;
  ctx.stroke();
}

/**
 * Topics: cream points in a fine burned ring; a new topic is the burned ring alone (specks: `drawSpeck`). Drawn
 * into a sprite whose half-width is `x`, over the runtime's halo.
 */
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, info: PointInfo): boolean | void {
  const room = x - 0.3;
  if (info.kind === 'speck') return false;
  const R = Math.min(info.kind === 'ring' ? r : r + Math.max(1.1, r * 0.4), room - 1.3);
  ctx.strokeStyle = BURNED;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = info.kind === 'ring' ? info.alpha : 1;
  ctx.lineWidth = Math.max(0.85, r * 0.3);
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.stroke();
  if (info.kind === 'ring') return;
  ctx.globalAlpha = info.alpha;
  ctx.fillStyle = info.color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

// ---------------------------------------------------------------- the test hook
/** On a test server only (`window.__brainScene` exists): what the browser tests check of Wood's own behaviour. */
function installHook(api: SceneApi): void {
  const hook = (window as { __brainScene?: Record<string, unknown> }).__brainScene;
  if (!hook) return;
  const plane = () => api.agents.find((a) => a.main) as Plane | undefined;
  const line = () => (api.agents.find((a) => a.kind === 'ants') as Ants | undefined)?.line ?? null;
  hook.wood = {
    /** The pass: its runs of slab (fractions of its way), each run's middle on screen, and the runs it has cut. */
    plane: () => {
      const a = plane();
      if (!a) return null;
      const P = a.path, o = P.at(0);
      /** The time fraction at which it reaches the fraction u of its way. */
      const when = (u: number) => {
        let lo = 0, hi = 1;
        for (let i = 0; i < 40; i++) {
          const m = (lo + hi) / 2;
          if (P.way(m) < u) lo = m;
          else hi = m;
        }
        return lo;
      };
      const point = (u: number) => [o.x + Math.cos(P.angle) * P.length * u, o.y + Math.sin(P.angle) * P.length * u] as const;
      /** Each run's deepest point (the most known land on its line, away from the bark) with a point 12 px either side (map units), and the land there. */
      const deep = ([u0, u1]: [number, number]) => {
        let best = u0, land = -1;
        for (let i = 0; i <= 60; i++) {
          const u = u0 + ((u1 - u0) * i) / 60, v = api.field.spline(...point(u))[0];
          if (v > land) {
            land = v;
            best = u;
          }
        }
        const du = 12 / (P.length * api.cam.scale);
        return { land, at: [best - du, best, best + du].map((u) => point(u)) };
      };
      return { runs: P.runs, times: P.runs.map(([u0, u1]) => [when(u0), when(u1)]), deep: P.runs.map(deep), cuts: [...(a.cuts ?? [])], t: a.t, start: a.start, duration: a.duration };
    },
    /** The ant line: its mode, the leader's distance (map units) and each ant's place in map units. */
    ants: () => {
      const L = line();
      return L && L.ants ? { mode: L.mode, lead: L.lead, speed: L.speed, level: L.level, ants: L.ants.map((t) => ({ x: t.x, y: t.y, vis: t.vis })), screen: L.ants.map((t) => api.toScreen(t.x, t.y)) } : null;
    },
  };
}

const wood: Scene = {
  id: 'wood',
  fragment,
  colors: { heartwood: '#a8703f', sapwood: '#d9b47a' },
  uniforms: { uTap: 'vec4', uCores: `vec4[${MAXC}]` },
  // r: how freshly planed (heals in ~40 s); g unused.
  decay: [40, 2],
  // The bench, the veneer and the slabs never move by themselves: the ground redraws only for the plane's stripe
  // (while it heals), a click, a level change or a view change.
  stillHz: 0,
  halo: BURNED,
  // The thin halo under every point: the veneer's pale wood, so a new topic's burned ring stays open (veneer inside,
  // as on the sheet it sits on) and a point keeps a pale gap inside its ring on a slab.
  pointHalo: () => VENEER,
  drawSpeck,
  spriteVariants: 4,
  agents: [
    // The plane: 19-21 s across, 8 s more while the curls it dropped fade.
    { kind: 'flyby', duration: [19, 21], linger: 8, path: (api, seed, agent) => woodPlanePath(api, seed, agent) },
    { kind: 'firefly', high: { every: 4, max: 4 }, duration: [26, 38], path: (api, seed) => fireflyPath(api, seed) },
    { kind: 'ants', high: { every: 35, max: 1 }, duration: [45, 60], path: (api, seed, a) => antsPath(api, seed, a as Ants) },
  ],

  init(api) {
    state.api = api;
    state.cores = [];
    state.coresAt = -1;
    state.view = '';
    state.shadows = [0];
    for (let b = 1.75; b <= 3.5; b += 0.25) state.shadows.push(b);
    api.set('uTap', [0, 0, -100, 0]);
    updateCores(api);
    if (typeof window !== 'undefined') installHook(api);
  },

  // A click: a small shaving curl springs up there (in the ground shader), each at its own angle.
  tap(api, x, y) {
    api.set('uTap', [x, y, api.time, Math.random() * TAU]);
    api.animate(1.1);
  },

  frame(api, dt) {
    updateCores(api);
    for (const a of api.agents) {
      if (a.kind === 'flyby') stepPlane(api, a as Plane, dt);
      else if (a.kind === 'ants') {
        const ants = a as Ants;
        if (!ants.line && ants.plan) {
          const found = antSearch(api, ants.plan, api.field.version);
          if (found) ants.line = found;
          if (found !== null) ants.plan = null;
        }
        if (ants.line) stepAnts(api, ants.line, dt);
      }
    }
    prepare(api);
  },

  // Names: the dark burned halo and a light scorch wash, so they read on rings without smudging the bark.
  drawBackdrop(ctx, view) {
    state.api?.washLabels(ctx, view, '#2a180c', 0.22, { pad: 1, feather: 9 });
  },

  drawPoint,

  drawAgent(ctx, a, view) {
    const A = a.alpha, now = view.time;
    if (a.kind === 'flyby') return drawPlaneAgent(ctx, a as Plane, view);
    if (a.kind === 'firefly') {
      const P = a.path as FireflyPath, p = P.when(now), [x, y] = view.toScreen(p.x, p.y);
      const fade = A * Math.min(1, a.t * 9, (1 - a.t) * 9);
      const w = 0.5 - 0.5 * Math.cos((TAU * now) / P.period + P.phase);
      drawFirefly(view.under, x, y, Math.pow(w, 1.8), P.size, fade);
      return;
    }
    if (a.kind === 'ants') {
      const L = (a as Ants).line;
      if (!L || !L.ants) return;
      const fade = A * Math.min(1, a.t * 10, (1 - a.t) * 10), s = clamp(Math.sqrt(view.scale / L.scale0), 0.75, 1.8);
      L.ants.forEach((t) => {
        if (t.vis <= 0.01) return;
        const [x0, y0] = view.toScreen(t.x, t.y), off = 2.6 * s * t.off;
        drawAnt(view.under, x0 + Math.sin(t.ang) * off, y0 - Math.cos(t.ang) * off, t.ang, fade * t.vis, t.odo * 1.3 * L.scale0, s);
      });
    }
  },

  // The other screens: the faintest plank grain, darker than the ground (so the text's contrast only grows).
  backdrop: {
    size: 480,
    draw(ctx, size) {
      const PW = 120, rows = size / PW;
      ctx.strokeStyle = '#0d0703';
      ctx.lineCap = 'round';
      for (let j = 0; j < rows; j++) {
        const y0 = j * PW, ph = (j * 2.39) % TAU;
        // The seam between planks, and a butt joint in every other one.
        ctx.globalAlpha = 0.2;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y0 + 0.5);
        ctx.lineTo(size, y0 + 0.5);
        if (j % 2) {
          const x = ((j * 211) % size) + 0.5;
          ctx.moveTo(x, y0);
          ctx.lineTo(x, y0 + PW);
        }
        ctx.stroke();
        // A few flowing grain lines, whole periods across the tile so it repeats without a seam.
        ctx.globalAlpha = 0.17;
        ctx.lineWidth = 0.9;
        for (let g = 1; g < 7; g++) {
          const base = y0 + (g * PW) / 7;
          ctx.beginPath();
          for (let x = 0; x <= size; x += 8) {
            const y = base + Math.sin((x / size) * TAU + ph + g * 0.7) * 4 + Math.sin((x / size) * TAU * 3 + ph * 2 + g) * 1.2;
            if (x) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          }
          ctx.stroke();
        }
      }
    },
  },
};

function woodPlanePath(api: SceneApi, seed: number, agent: Agent): PlanePath {
  const a = agent as Plane;
  // A warm-up draw (the runtime's, a few frames in) leaves the prepared pass for the real one.
  if (agent.warmup) return planePath(api, seed, state.next.heading);
  const { heading, sprite } = state.next;
  state.next = { heading: planeHeading(), sprite: null };
  if (sprite && sprite.heading === heading && sprite.dpr === api.cam.dpr) a.sprite = sprite;
  return planePath(api, seed, heading);
}

/** The ants search for their ring a try or two a frame (`frame`); until then nothing is drawn. */
function antsPath(api: SceneApi, seed: number, a: Ants) {
  a.line = null;
  a.plan = antPlan(api, seed, a);
  return { length: 0, at: () => ({ x: 0, y: 0, angle: 0, turn: 0 }) };
}

export default wood;
