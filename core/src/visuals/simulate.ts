import { compileValue, type Env } from './formula';
import type { CompositeVisual, MiniLabVisual, Param, PanelSpec, SimSandboxVisual, StateMachineVisual, TimelineVisual } from './schema';

/**
 * The maths of the 5D kinds (A22), pure and tested: a state machine run over
 * its input, a timeline's time steps, a deterministic particle sandbox, and
 * how a composite's shared sliders reach its panels.
 */

// ---------- state machine ----------

export interface MachineRun {
  /** The state after each symbol; `states[0]` is the start. */
  states: string[];
  /** The transition taken at each step (index into `transitions`), null when none matched. */
  taken: Array<number | null>;
  /** The step at which no transition matched (the run stops there), or null. */
  stuck: number | null;
  /** After the whole input: true when it ends in an accepting state; null when no state is marked accepting. */
  accepted: boolean | null;
}

export function runMachine(spec: StateMachineVisual): MachineRun {
  const start = spec.start ?? spec.states[0]!.id;
  const states = [start];
  const taken: Array<number | null> = [];
  let stuck: number | null = null;
  let at = start;
  for (const [i, symbol] of (spec.input ?? []).entries()) {
    if (stuck !== null) {
      states.push(at);
      taken.push(null);
      continue;
    }
    const t = spec.transitions.findIndex((x) => x.from === at && x.on.split(/\s*,\s*/).includes(symbol));
    if (t < 0) {
      stuck = i;
      states.push(at);
      taken.push(null);
      continue;
    }
    at = spec.transitions[t]!.to;
    states.push(at);
    taken.push(t);
  }
  const accepting = spec.states.some((s) => s.accept);
  const accepted = !accepting ? null : stuck === null && Boolean(spec.states.find((s) => s.id === at)?.accept);
  return { states, taken, stuck, accepted };
}

// ---------- timeline ----------

/** The time range a timeline covers, rounded out to whole units. */
export function timelineRange(spec: TimelineVisual): { from: number; to: number } {
  const from = Math.floor(Math.min(...spec.spans.map((s) => s.start), ...(spec.marks ?? []).map((m) => m.at)));
  const to = Math.ceil(Math.max(...spec.spans.map((s) => s.end), ...(spec.marks ?? []).map((m) => m.at)));
  return { from, to: Math.max(to, from + 1) };
}

/** One cursor step per time unit when the timeline steps. */
export function timelineSteps(spec: TimelineVisual): number {
  if (!spec.cursor) return 0;
  const { from, to } = timelineRange(spec);
  return Math.min(80, to - from + 1);
}

// ---------- sim sandbox ----------

export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface SimState {
  t: number;
  bodies: Body[];
}

/** Names the sandbox's formulas may read. */
export const SIM_INIT_NAMES = ['i', 'n'];
export const SIM_RULE_NAMES = ['x', 'y', 'vx', 'vy', 'i', 'n', 't', 'cx', 'cy'];

const finite = (v: number) => (Number.isFinite(v) ? v : 0);

export function simInit(spec: SimSandboxVisual, env: Env): SimState {
  const ps = Object.keys(env);
  const f = {
    x: compileValue(spec.init.x, [...SIM_INIT_NAMES, ...ps]),
    y: compileValue(spec.init.y, [...SIM_INIT_NAMES, ...ps]),
    vx: compileValue(spec.init.vx ?? 0, [...SIM_INIT_NAMES, ...ps]),
    vy: compileValue(spec.init.vy ?? 0, [...SIM_INIT_NAMES, ...ps]),
  };
  const n = spec.count;
  const bodies = Array.from({ length: n }, (_, i) => {
    const e = { ...env, i, n };
    return { x: finite(f.x(e)), y: finite(f.y(e)), vx: finite(f.vx(e)), vy: finite(f.vy(e)) };
  });
  return { t: 0, bodies };
}

/**
 * One tick (semi-implicit Euler): every body's acceleration from the rules,
 * then velocity, then position, then the edges. Deterministic.
 */
export function simStep(state: SimState, spec: SimSandboxVisual, env: Env): SimState {
  const ps = Object.keys(env);
  const ax = compileValue(spec.rules.ax ?? 0, [...SIM_RULE_NAMES, ...ps]);
  const ay = compileValue(spec.rules.ay ?? 0, [...SIM_RULE_NAMES, ...ps]);
  const n = state.bodies.length;
  const cx = state.bodies.reduce((s, b) => s + b.x, 0) / n;
  const cy = state.bodies.reduce((s, b) => s + b.y, 0) / n;
  const { w, h, edge } = spec.bounds;
  const dt = spec.dt;
  const bodies = state.bodies.map((b, i) => {
    const e = { ...env, x: b.x, y: b.y, vx: b.vx, vy: b.vy, i, n, t: state.t, cx, cy };
    let vx = b.vx + finite(ax(e)) * dt;
    let vy = b.vy + finite(ay(e)) * dt;
    // Keep runaway models drawable.
    const cap = 50 * Math.max(w, h);
    vx = Math.max(-cap, Math.min(cap, vx));
    vy = Math.max(-cap, Math.min(cap, vy));
    let x = b.x + vx * dt;
    let y = b.y + vy * dt;
    if (edge === 'bounce') {
      if (x < 0 || x > w) {
        vx = -vx;
        x = Math.max(0, Math.min(w, x));
      }
      if (y < 0 || y > h) {
        vy = -vy;
        y = Math.max(0, Math.min(h, y));
      }
    } else if (edge === 'wrap') {
      x = ((x % w) + w) % w;
      y = ((y % h) + h) % h;
    }
    return { x, y, vx, vy };
  });
  return { t: state.t + dt, bodies };
}

// ---------- composite ----------

const HAS_PARAMS = new Set(['explorable', 'plot-lab', 'system-flow', 'scene-3d', 'sim-sandbox', 'mini-lab', 'matrix-view', 'phasor']);

/** A panel as it is checked and drawn: the composite's shared sliders first, then its own. */
export function panelWithShared<P extends PanelSpec>(panel: P, shared: readonly Param[] | undefined): P {
  if (!shared?.length || !HAS_PARAMS.has(panel.kind)) return panel;
  const own = ('params' in panel ? panel.params : undefined) ?? [];
  return { ...panel, params: [...shared, ...own] };
}

/** Every slider a composite shows, shared ones first, each name once. */
export function compositeParams(spec: CompositeVisual): Param[] {
  const out: Param[] = [...(spec.params ?? [])];
  const seen = new Set(out.map((p) => p.id));
  for (const panel of spec.panels) {
    for (const p of ('params' in panel ? panel.params : undefined) ?? []) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        out.push(p);
      }
    }
  }
  return out;
}


// ---------- mini-lab (S-156) ----------

/** The names a lab's formulas can read for its points: ax, ay for point a, and so on. */
export function labPointNames(spec: Pick<MiniLabVisual, 'points'>): string[] {
  return spec.points.flatMap((p) => [`${p.id}x`, `${p.id}y`]);
}

/** Where a lab's points start, as formula values. */
export function labStart(spec: Pick<MiniLabVisual, 'points'>): Env {
  return Object.fromEntries(spec.points.flatMap((p) => [[`${p.id}x`, p.x], [`${p.id}y`, p.y]]));
}

/** A dragged point, kept inside the view, on its lock line and on its snap step. */
export function labMove(spec: MiniLabVisual, id: string, x: number, y: number): { x: number; y: number } {
  const p = spec.points.find((q) => q.id === id);
  if (!p) return { x, y };
  const snap = (v: number) => (p.snap ? Math.round(v / p.snap) * p.snap : v);
  const within = (v: number, [a, b]: [number, number]) => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));
  return { x: p.lock === 'y' ? p.x : within(snap(x), spec.view.x), y: p.lock === 'x' ? p.y : within(snap(y), spec.view.y) };
}

/** Everything a lab's formulas can read: sliders, point coordinates, then derived values in order. */
export function labEnv(spec: MiniLabVisual, env: Env): Env {
  const names = [...(spec.params ?? []).map((p) => p.id), ...labPointNames(spec)];
  const out: Env = { ...env };
  for (const d of spec.derived ?? []) {
    out[d.id] = compileValue(d.expr, names)(out);
    names.push(d.id);
  }
  return out;
}
