import { compileFormula, compileValue, type Env } from './formula';
import type { ComputationGraphVisual, Dist, DistributionLabVisual, TransformVisual } from './schema';

/**
 * Visuals III, second batch (8C, S-298): the maths the app does so a model
 * never has to: a computation graph's values and gradients, a transform's
 * matrix and eigen-directions, a distribution's samples, density, tails and
 * base-rate counts. Pure functions; the renderers and the checks share them.
 */

const paramNames = (params: { id: string }[] | undefined) => (params ?? []).map((p) => p.id);

// ===== Computation graph =====

type GraphNode = ComputationGraphVisual['nodes'][number];

/** How many inputs each operation takes (fn: one to three). */
const ARITY: Record<GraphNode['op'], number> = { input: 0, const: 0, add: 2, sub: 2, mul: 2, div: 2, neg: 1, pow: 2, exp: 1, ln: 1, tanh: 1, relu: 1, sigmoid: 1, max: 2, square: 1, fn: -1 };

export const OP_SYMBOL: Partial<Record<GraphNode['op'], string>> = { add: '+', sub: '−', mul: '×', div: '÷', neg: '−', pow: '^', exp: 'exp', ln: 'ln', tanh: 'tanh', relu: 'relu', sigmoid: 'σ', max: 'max', square: 'x²', fn: 'f' };

/** The local rule each operation applies to the gradient it receives (CS231n's gate behaviours). */
export const OP_RULE: Partial<Record<GraphNode['op'], string>> = {
  add: 'an add gate hands the gradient to both inputs unchanged',
  sub: 'a subtract gate hands it on, negated for the second input',
  mul: 'a multiply gate swaps its inputs: each gets the other times the gradient',
  div: 'a divide gate: 1/b to the top, −a/b² to the bottom',
  neg: 'a negation flips the sign',
  pow: 'a power gate: b·aᵇ⁻¹ to the base',
  exp: 'exp passes the gradient times its own output',
  ln: 'ln passes the gradient divided by its input',
  tanh: 'tanh passes the gradient times 1 − out²',
  relu: 'relu passes the gradient where the input was positive, nothing elsewhere',
  sigmoid: 'σ passes the gradient times σ(1 − σ)',
  max: 'max routes the whole gradient to the larger input',
  square: 'a square passes 2·x times the gradient',
  fn: 'its own derivative, times the gradient',
};

export interface GraphRun {
  /** Every node, inputs first, each after the nodes it takes. */
  order: string[];
  /** The operations in order (no inputs or constants): one forward step and one backward step each. */
  ops: string[];
  value: Map<string, number>;
  /** ∂output/∂node, after the whole backward pass. */
  grad: Map<string, number>;
  /** Each operation's local derivatives, one per input. */
  local: Map<string, number[]>;
  /** The column: the longest path from an input. */
  column: Map<string, number>;
}

export function checkComputationGraph(spec: ComputationGraphVisual): void {
  const ids = new Set<string>();
  for (const n of spec.nodes) {
    if (ids.has(n.id)) throw new Error(`two nodes are called ${n.id}`);
    ids.add(n.id);
  }
  const params = new Set(paramNames(spec.params));
  for (const n of spec.nodes) {
    const arity = ARITY[n.op];
    const of = n.of ?? [];
    if (n.op === 'input' && !(n.param && params.has(n.param)) && n.value === undefined) throw new Error(`input ${n.id} needs a "param" (a slider) or a "value"`);
    if (n.op === 'const' && n.value === undefined) throw new Error(`const ${n.id} needs a "value"`);
    if (arity >= 0 && of.length !== arity) throw new Error(`${n.op} ${n.id} takes ${arity} input${arity === 1 ? '' : 's'} in "of"`);
    if (n.op === 'fn') {
      if (!of.length || !n.expr) throw new Error(`fn ${n.id} needs "of" and "expr"`);
      if ((n.d ?? []).length !== of.length) throw new Error(`fn ${n.id} needs one derivative in "d" per input`);
    }
    for (const o of of) if (!ids.has(o)) throw new Error(`${n.id} takes ${o}, which is not a node`);
  }
  if (!ids.has(spec.output)) throw new Error(`the output ${spec.output} is not a node`);
  for (const g of spec.groups ?? []) for (const id of g.of) if (!ids.has(id)) throw new Error(`the group "${g.label}" names ${id}, which is not a node`);
  graphOrder(spec);
  runGraph(spec, {});
}

function graphOrder(spec: ComputationGraphVisual): string[] {
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const order: string[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') throw new Error(`the graph goes round in a circle at ${id}`);
    state.set(id, 'open');
    for (const o of byId.get(id)!.of ?? []) visit(o);
    state.set(id, 'done');
    order.push(id);
  };
  for (const n of spec.nodes) visit(n.id);
  return order;
}

/** Values forward, then gradients backward from the output (d output / d output = 1). */
export function runGraph(spec: ComputationGraphVisual, env: Env): GraphRun {
  const order = graphOrder(spec);
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const names = paramNames(spec.params);
  const value = new Map<string, number>();
  const local = new Map<string, number[]>();
  for (const id of order) {
    const n = byId.get(id)!;
    const ins = (n.of ?? []).map((o) => value.get(o)!);
    const [a = 0, b = 0, c = 0] = ins;
    let out: number;
    let d: number[] = [];
    switch (n.op) {
      case 'input':
        out = n.param && env[n.param] !== undefined ? env[n.param]! : compileValue(n.value ?? 0, names)(env);
        break;
      case 'const':
        out = compileValue(n.value ?? 0, names)(env);
        break;
      case 'add':
        out = a + b;
        d = [1, 1];
        break;
      case 'sub':
        out = a - b;
        d = [1, -1];
        break;
      case 'mul':
        out = a * b;
        d = [b, a];
        break;
      case 'div':
        out = a / b;
        d = [1 / b, -a / (b * b)];
        break;
      case 'neg':
        out = -a;
        d = [-1];
        break;
      case 'pow':
        out = a ** b;
        d = [b * a ** (b - 1), out * Math.log(a)];
        break;
      case 'exp':
        out = Math.exp(a);
        d = [out];
        break;
      case 'ln':
        out = Math.log(a);
        d = [1 / a];
        break;
      case 'tanh':
        out = Math.tanh(a);
        d = [1 - out * out];
        break;
      case 'relu':
        out = Math.max(0, a);
        d = [a > 0 ? 1 : 0];
        break;
      case 'sigmoid':
        out = 1 / (1 + Math.exp(-a));
        d = [out * (1 - out)];
        break;
      case 'max':
        out = Math.max(a, b);
        d = a >= b ? [1, 0] : [0, 1];
        break;
      case 'square':
        out = a * a;
        d = [2 * a];
        break;
      case 'fn': {
        const vars = { ...env, a, b, c };
        out = compileFormula(n.expr!, ['a', 'b', 'c', ...names])(vars);
        d = (n.d ?? []).map((f) => compileFormula(f, ['a', 'b', 'c', 'out', ...names])({ ...vars, out }));
        break;
      }
    }
    value.set(id, out);
    if (d.length) local.set(id, d);
  }
  const grad = new Map<string, number>(order.map((id) => [id, 0]));
  grad.set(spec.output, 1);
  for (const id of [...order].reverse()) {
    const n = byId.get(id)!;
    const g = grad.get(id)!;
    (n.of ?? []).forEach((o, i) => grad.set(o, grad.get(o)! + g * (local.get(id)?.[i] ?? 0)));
  }
  const column = new Map<string, number>();
  for (const id of order) {
    const of = byId.get(id)!.of ?? [];
    column.set(id, of.length ? 1 + Math.max(...of.map((o) => column.get(o)!)) : 0);
  }
  // An input or a constant stands just before the first gate that uses it, so its wire never crosses a node.
  for (const n of spec.nodes) {
    if (n.of?.length) continue;
    const users = spec.nodes.filter((m) => (m.of ?? []).includes(n.id)).map((m) => column.get(m.id)!);
    if (users.length) column.set(n.id, Math.max(0, Math.min(...users) - 1));
  }
  return { order, ops: order.filter((id) => !['input', 'const'].includes(byId.get(id)!.op)), value, grad, local, column };
}

/** Forward and backward: one step per operation each way. */
export const graphSteps = (spec: ComputationGraphVisual) => 2 * spec.nodes.filter((n) => n.op !== 'input' && n.op !== 'const').length;

// ===== Transform =====

export type Mat2 = [[number, number], [number, number]];

export function transformMatrix(spec: TransformVisual, env: Env): Mat2 | null {
  if (!spec.matrix) return null;
  const names = paramNames(spec.params);
  const v = (x: number | string) => compileValue(x, names)(env);
  return [
    [v(spec.matrix[0][0]), v(spec.matrix[0][1])],
    [v(spec.matrix[1][0]), v(spec.matrix[1][1])],
  ];
}

/** The map's image of a point (formulas in x, y and the sliders). */
export function transformMap(spec: TransformVisual): ((x: number, y: number, env: Env) => [number, number]) | null {
  if (!spec.map) return null;
  const names = ['x', 'y', ...paramNames(spec.params)];
  const fx = compileFormula(spec.map.x, names);
  const fy = compileFormula(spec.map.y, names);
  return (x, y, env) => {
    const e = { ...env, x, y };
    return [fx(e), fy(e)];
  };
}

/** The matrix part of the way at t: straight from identity, or turning each column by its angle and stretching it by its length. */
export function matrixAt(m: Mat2, t: number, interp: 'linear' | 'rotate' = 'linear'): Mat2 {
  if (interp === 'rotate') {
    const col = (x: number, y: number): [number, number] => [Math.hypot(x, y), Math.atan2(y, x)];
    const [r1, a1] = col(m[0][0], m[1][0]);
    const [r2, a2] = col(m[0][1], m[1][1]);
    // î starts at angle 0, ĵ at 90°: each turns the short way to where it lands.
    const turn = (from: number, to: number) => from + ((((to - from + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) * t;
    const s1 = 1 + (r1 - 1) * t;
    const s2 = 1 + (r2 - 1) * t;
    const t1 = turn(0, a1);
    const t2 = turn(Math.PI / 2, a2);
    return [
      [s1 * Math.cos(t1), s2 * Math.cos(t2)],
      [s1 * Math.sin(t1), s2 * Math.sin(t2)],
    ];
  }
  return [
    [1 + (m[0][0] - 1) * t, m[0][1] * t],
    [m[1][0] * t, 1 + (m[1][1] - 1) * t],
  ];
}

export const det2 = (m: Mat2) => m[0][0] * m[1][1] - m[0][1] * m[1][0];

export type Eigen = { real: true; values: [number, number]; vectors: [number, number][] } | { real: false; scale: number; turn: number };

/** Eigenvalues from the trace and the determinant; their directions, or the turn and stretch when there are none. */
export function eigen2(m: Mat2): Eigen {
  const tr = m[0][0] + m[1][1];
  const det = det2(m);
  const disc = tr * tr - 4 * det;
  if (disc < -1e-12) return { real: false, scale: Math.sqrt(Math.max(0, det)), turn: (Math.atan2(Math.sqrt(-disc) / 2, tr / 2) * 180) / Math.PI };
  const root = Math.sqrt(Math.max(0, disc));
  const values: [number, number] = [(tr + root) / 2, (tr - root) / 2];
  const dir = (l: number): [number, number] => {
    const [a, b] = m[0];
    const [c, d] = m[1];
    const v: [number, number] = Math.abs(b) > 1e-12 ? [b, l - a] : Math.abs(c) > 1e-12 ? [l - d, c] : Math.abs(a - l) < 1e-12 ? [1, 0] : [0, 1];
    const len = Math.hypot(v[0], v[1]) || 1;
    return [v[0] / len, v[1] / len];
  };
  // A repeated eigenvalue of a scaling: every direction; the app draws the axes.
  const vectors = Math.abs(values[0] - values[1]) < 1e-9 && Math.abs(m[0][1]) < 1e-12 && Math.abs(m[1][0]) < 1e-12 ? [[1, 0], [0, 1]] as [number, number][] : Math.abs(values[0] - values[1]) < 1e-9 ? [dir(values[0])] : [dir(values[0]), dir(values[1])];
  return { real: true, values, vectors };
}

export function checkTransform(spec: TransformVisual): void {
  const env = Object.fromEntries((spec.params ?? []).map((p) => [p.id, p.value ?? p.min]));
  if (spec.matrix) {
    const m = transformMatrix(spec, env)!;
    if (m.flat().some((x) => !Number.isFinite(x))) throw new Error('the matrix has an entry that is not a number');
  }
  if (spec.map) {
    const f = transformMap(spec)!;
    const [x, y] = f(0.5, 0.5, env);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('the map does not give a number at (0.5, 0.5)');
  }
}

// ===== Distribution lab =====

/** A seeded random source (mulberry32): the same samples every time for the same seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DistModel {
  discrete: boolean;
  /** Where its mass lies, for drawing and binning. */
  range: [number, number];
  /** Density (continuous) or probability (discrete, at whole numbers). */
  pdf: (x: number) => number;
  sample: (rng: () => number) => number;
  mean: number;
  sd: number;
}

const lnFact = (k: number) => {
  let s = 0;
  for (let i = 2; i <= k; i++) s += Math.log(i);
  return s;
};

/** Simpson's rule over [a, b] with n (even) panels. */
export function integrate(f: (x: number) => number, a: number, b: number, n = 400): number {
  if (b <= a) return 0;
  const h = (b - a) / n;
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += f(a + i * h) * (i % 2 ? 4 : 2);
  return (s * h) / 3;
}

export function distModel(dist: Dist, env: Env, params: { id: string }[] | undefined): DistModel {
  const names = paramNames(params);
  const v = (x: number | string | undefined, fallback: number) => (x === undefined ? fallback : compileValue(x, names)(env));
  const normal = (rng: () => number, mu: number, sigma: number) => mu + sigma * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  switch (dist.type) {
    case 'normal': {
      const mu = v(dist.mu, 0);
      const sigma = Math.max(1e-6, v(dist.sigma, 1));
      return { discrete: false, range: [mu - 4 * sigma, mu + 4 * sigma], pdf: (x) => Math.exp(-((x - mu) ** 2) / (2 * sigma * sigma)) / (sigma * Math.sqrt(2 * Math.PI)), sample: (r) => normal(r, mu, sigma), mean: mu, sd: sigma };
    }
    case 'uniform': {
      const a = v(dist.a, 0);
      const b = Math.max(a + 1e-6, v(dist.b, 1));
      return { discrete: false, range: [a - (b - a) * 0.1, b + (b - a) * 0.1], pdf: (x) => (x >= a && x <= b ? 1 / (b - a) : 0), sample: (r) => a + (b - a) * r(), mean: (a + b) / 2, sd: (b - a) / Math.sqrt(12) };
    }
    case 'exponential': {
      const rate = Math.max(1e-6, v(dist.rate, 1));
      return { discrete: false, range: [0, 6 / rate], pdf: (x) => (x < 0 ? 0 : rate * Math.exp(-rate * x)), sample: (r) => -Math.log(1 - r()) / rate, mean: 1 / rate, sd: 1 / rate };
    }
    case 'bernoulli': {
      const p = Math.min(1, Math.max(0, v(dist.p, 0.5)));
      return { discrete: true, range: [0, 1], pdf: (x) => (x === 1 ? p : x === 0 ? 1 - p : 0), sample: (r) => (r() < p ? 1 : 0), mean: p, sd: Math.sqrt(p * (1 - p)) };
    }
    case 'binomial': {
      const n = Math.max(1, Math.min(200, Math.round(v(dist.n, 10))));
      const p = Math.min(1, Math.max(0, v(dist.p, 0.5)));
      const pmf = (k: number) => (k < 0 || k > n || !Number.isInteger(k) ? 0 : Math.exp(lnFact(n) - lnFact(k) - lnFact(n - k) + k * Math.log(p || 1e-300) + (n - k) * Math.log(1 - p || 1e-300)));
      return { discrete: true, range: [0, n], pdf: pmf, sample: (r) => { let k = 0; for (let i = 0; i < n; i++) if (r() < p) k++; return k; }, mean: n * p, sd: Math.sqrt(n * p * (1 - p)) };
    }
    case 'poisson': {
      const lambda = Math.max(1e-6, Math.min(60, v(dist.rate, 3)));
      const pmf = (k: number) => (k < 0 || !Number.isInteger(k) ? 0 : Math.exp(k * Math.log(lambda) - lambda - lnFact(k)));
      const top = Math.ceil(lambda + 4 * Math.sqrt(lambda) + 2);
      return {
        discrete: true,
        range: [0, top],
        pdf: pmf,
        sample: (r) => {
          const limit = Math.exp(-lambda);
          let k = 0;
          let prod = r();
          while (prod > limit && k < 1000) {
            k++;
            prod *= r();
          }
          return k;
        },
        mean: lambda,
        sd: Math.sqrt(lambda),
      };
    }
    case 'custom': {
      const [lo, hi] = dist.support ?? [0, 1];
      const f = compileFormula(dist.pdf ?? '1', ['x', ...names]);
      const raw = (x: number) => (x < lo || x > hi ? 0 : Math.max(0, f({ ...env, x })));
      const area = integrate(raw, lo, hi) || 1;
      const pdf = (x: number) => raw(x) / area;
      let top = 0;
      for (let i = 0; i <= 400; i++) top = Math.max(top, pdf(lo + ((hi - lo) * i) / 400));
      const mean = integrate((x) => x * pdf(x), lo, hi);
      const sd = Math.sqrt(Math.max(0, integrate((x) => (x - mean) ** 2 * pdf(x), lo, hi)));
      return {
        discrete: false,
        range: [lo, hi],
        pdf,
        sample: (r) => {
          for (let i = 0; i < 2000; i++) {
            const x = lo + (hi - lo) * r();
            if (r() * top * 1.1 <= pdf(x)) return x;
          }
          return mean;
        },
        mean,
        sd,
      };
    }
  }
}

/** The chance beyond `at`: to the right, to the left, or both tails (symmetric about the mean). */
export function tailProbability(model: DistModel, side: 'left' | 'right' | 'two', at: number): number {
  const [lo, hi] = model.range;
  const span = hi - lo;
  if (model.discrete) {
    let p = 0;
    for (let k = Math.ceil(lo); k <= hi; k++) {
      const far = side === 'right' ? k >= at : side === 'left' ? k <= at : Math.abs(k - model.mean) >= Math.abs(at - model.mean);
      if (far) p += model.pdf(k);
    }
    return Math.min(1, p);
  }
  const a = lo - span;
  const b = hi + span;
  const right = (x: number) => integrate(model.pdf, Math.max(x, a), b, 800);
  const left = (x: number) => integrate(model.pdf, a, Math.min(x, b), 800);
  if (side === 'right') return right(at);
  if (side === 'left') return left(at);
  const d = Math.abs(at - model.mean);
  return Math.min(1, left(model.mean - d) + right(model.mean + d));
}

/** A test and a base rate as counts of people: who has it, who tests positive, and both. */
export function iconCounts(icons: NonNullable<DistributionLabVisual['icons']>, env: Env, params: { id: string }[] | undefined) {
  const names = paramNames(params);
  const v = (x: number | string) => Math.min(1, Math.max(0, compileValue(x, names)(env)));
  const total = icons.total;
  const has = Math.round(total * v(icons.prior));
  const truePos = Math.round(has * v(icons.hit));
  const falsePos = Math.round((total - has) * v(icons.falseAlarm));
  return { total, has, truePos, falsePos, positives: truePos + falsePos };
}

export function checkDistributionLab(spec: DistributionLabVisual): void {
  if (spec.mode === 'icons') {
    if (!spec.icons) throw new Error('icons mode needs "icons" (total, prior, hit, falseAlarm)');
    return;
  }
  if (!spec.dist) throw new Error(`${spec.mode} mode needs "dist"`);
  if (spec.dist.type === 'custom' && (!spec.dist.pdf || !spec.dist.support)) throw new Error('a custom distribution needs "pdf" and "support"');
  if (spec.mode === 'tail' && !spec.tail) throw new Error('tail mode needs "tail" (side and at)');
  const env = Object.fromEntries((spec.params ?? []).map((p) => [p.id, p.value ?? p.min]));
  const m = distModel(spec.dist, env, spec.params);
  if (!Number.isFinite(m.mean)) throw new Error('the distribution has no finite mean with these values');
}
