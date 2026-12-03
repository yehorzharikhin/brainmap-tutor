import { describe, expect, it } from 'vitest';
import { distModel, eigen2, det2, iconCounts, matrixAt, parseVisual, runGraph, seededRandom, tailProbability, VISUAL_SAMPLES, type ComputationGraphVisual } from '../src';

const graph = (spec: unknown) => {
  const r = parseVisual(JSON.stringify(spec));
  if (!r.ok) throw new Error(r.error);
  return r.spec as ComputationGraphVisual;
};

describe('computation graph (8C)', () => {
  it('computes the CS231n circuit forward and back', () => {
    const spec = graph({ kind: 'computation-graph', params: [{ id: 'x', min: -5, max: 5, value: -2 }, { id: 'y', min: -5, max: 5, value: 5 }, { id: 'z', min: -5, max: 5, value: -4 }], nodes: [{ id: 'x', op: 'input', param: 'x' }, { id: 'y', op: 'input', param: 'y' }, { id: 'z', op: 'input', param: 'z' }, { id: 'q', op: 'add', of: ['x', 'y'] }, { id: 'f', op: 'mul', of: ['q', 'z'] }], output: 'f' });
    const run = runGraph(spec, { x: -2, y: 5, z: -4 });
    expect(run.value.get('f')).toBe(-12);
    expect([run.grad.get('x'), run.grad.get('y'), run.grad.get('z'), run.grad.get('q')]).toEqual([-4, -4, 3, -4]);
    expect(run.ops).toEqual(['q', 'f']);
    expect(run.column.get('f')).toBe(2);
  });

  it('matches micrograd\'s neuron (tanh), and fn nodes take their own derivative', () => {
    const spec = VISUAL_SAMPLES['computation-graph'] as unknown as ComputationGraphVisual;
    const run = runGraph(graph(spec), { x1: 2, w1: -3, x2: 0, w2: 1 });
    expect(run.value.get('o')).toBeCloseTo(0.7071, 3);
    expect(run.grad.get('x1')).toBeCloseTo(-1.5, 3);
    expect(run.grad.get('w1')).toBeCloseTo(1, 3);
    expect(run.grad.get('w2')).toBe(0);
    const fn = graph({ kind: 'computation-graph', params: [{ id: 'x', min: -2, max: 2, value: 0.5 }], nodes: [{ id: 'x', op: 'input', param: 'x' }, { id: 's', op: 'fn', of: ['x'], expr: '1/(1+exp(-a))', d: ['out*(1-out)'] }], output: 's' });
    expect(runGraph(fn, { x: 0 }).grad.get('x')).toBeCloseTo(0.25, 6);
  });

  it('refuses a node with the wrong number of inputs, an unknown input, a cycle', () => {
    expect(parseVisual(JSON.stringify({ kind: 'computation-graph', nodes: [{ id: 'a', op: 'const', value: 1 }, { id: 'b', op: 'add', of: ['a'] }], output: 'b' })).ok).toBe(false);
    expect(parseVisual(JSON.stringify({ kind: 'computation-graph', nodes: [{ id: 'a', op: 'const', value: 1 }, { id: 'b', op: 'neg', of: ['zz'] }], output: 'b' })).ok).toBe(false);
    expect(parseVisual(JSON.stringify({ kind: 'computation-graph', nodes: [{ id: 'a', op: 'neg', of: ['b'] }, { id: 'b', op: 'neg', of: ['a'] }], output: 'b' })).ok).toBe(false);
  });
});

describe('transform (8C)', () => {
  it('finds eigen-directions, or the turn when there are none', () => {
    const shear = eigen2([[1, 1], [0, 1]]);
    expect(shear.real && shear.values).toEqual([1, 1]);
    expect(shear.real && shear.vectors).toEqual([[1, 0]]);
    const rotation = eigen2([[0, -1], [1, 0]]);
    expect(rotation.real).toBe(false);
    expect(!rotation.real && rotation.turn).toBeCloseTo(90, 6);
    const fib = eigen2([[1, 1], [1, 0]]);
    expect(fib.real && fib.values[0]).toBeCloseTo(1.618, 3);
    expect(det2([[2, 1], [1, 3]])).toBe(5);
  });

  it('goes from identity to the matrix; turning keeps a rotation\'s size', () => {
    expect(matrixAt([[2, 0], [0, 3]], 0)).toEqual([[1, 0], [0, 1]]);
    expect(matrixAt([[2, 0], [0, 3]], 1)).toEqual([[2, 0], [0, 3]]);
    const half = matrixAt([[0, -1], [1, 0]], 0.5, 'rotate');
    expect(Math.hypot(half[0][0], half[1][0])).toBeCloseTo(1, 6);
    expect(Math.abs(det2(half))).toBeCloseTo(1, 6);
  });

  it('a matrix and a map cannot both be given', () => {
    expect(parseVisual(JSON.stringify({ kind: 'transform', matrix: [[1, 0], [0, 1]], map: { x: 'x', y: 'y' } })).ok).toBe(false);
    expect(parseVisual(JSON.stringify(VISUAL_SAMPLES.transform)).ok).toBe(true);
  });
});

describe('distribution lab (8C)', () => {
  it('a two-sided normal tail at 1.96 is 5%; a binomial adds up to 1', () => {
    const normal = distModel({ type: 'normal', mu: 0, sigma: 1 }, {}, []);
    expect(tailProbability(normal, 'two', 1.96)).toBeCloseTo(0.05, 3);
    expect(tailProbability(normal, 'right', 0)).toBeCloseTo(0.5, 3);
    const bin = distModel({ type: 'binomial', n: 10, p: 0.3 }, {}, []);
    let s = 0;
    for (let k = 0; k <= 10; k++) s += bin.pdf(k);
    expect(s).toBeCloseTo(1, 9);
  });

  it('samples are the same for the same seed and have the right mean', () => {
    const exp = distModel({ type: 'exponential', rate: 2 }, {}, []);
    const a = seededRandom(7);
    const b = seededRandom(7);
    const xs = Array.from({ length: 4000 }, () => exp.sample(a));
    expect(exp.sample(b)).toBe(xs[0]);
    expect(xs.reduce((n, x) => n + x, 0) / xs.length).toBeCloseTo(0.5, 1);
    const custom = distModel({ type: 'custom', pdf: '2*x', support: [0, 1] }, {}, []);
    expect(custom.mean).toBeCloseTo(2 / 3, 3);
  });

  it('a test and a base rate as people: 9 of the 98 positives have it', () => {
    expect(iconCounts({ total: 1000, prior: 0.01, hit: 0.9, falseAlarm: 0.09 }, {}, [])).toEqual({ total: 1000, has: 10, truePos: 9, falsePos: 89, positives: 98 });
  });

  it('every mode needs its parts', () => {
    expect(parseVisual(JSON.stringify({ kind: 'distribution-lab', mode: 'icons' })).ok).toBe(false);
    expect(parseVisual(JSON.stringify({ kind: 'distribution-lab', mode: 'tail', dist: { type: 'normal' } })).ok).toBe(false);
    expect(parseVisual(JSON.stringify(VISUAL_SAMPLES['distribution-lab'])).ok).toBe(true);
  });
});

describe('8C: the near misses of the live check are read as meant', () => {
  it('a graph with "inputs", no output, inputs named by their slider', () => {
    const r = parseVisual(JSON.stringify({ kind: 'computation-graph', params: [{ id: 'w', min: -3, max: 5, value: 3 }, { id: 'x', min: -3, max: 5, value: 2 }], nodes: [{ id: 'w', op: 'input', expr: 'w' }, { id: 'x', op: 'input' }, { id: 'u', op: 'mul', inputs: ['w', 'x'] }, { id: 'L', op: 'square', inputs: ['u'] }] }));
    expect(r.ok).toBe(true);
    if (r.ok && r.spec.kind === 'computation-graph') expect(r.spec.output).toBe('L');
  });
  it('a graph wired by "edges", leaves with values and no op', () => {
    const r = parseVisual(JSON.stringify({ kind: 'computation-graph', nodes: [{ id: 'w', value: 3 }, { id: 'x', value: 2 }, { id: 'p', op: 'mul' }], edges: [{ from: 'w', to: 'p' }, { from: 'x', to: 'p' }] }));
    expect(r.ok).toBe(true);
    if (r.ok && r.spec.kind === 'computation-graph') expect(runGraph(r.spec, {}).value.get('p')).toBe(6);
  });
  it('a distribution with a "family" and sampling but no mode is a CLT', () => {
    const r = parseVisual(JSON.stringify({ kind: 'distribution-lab', params: [{ id: 'n', min: 1, max: 100, value: 1 }], distribution: { family: 'exponential', rate: 1 }, sampling: { statistic: 'mean', size: 'n' } }));
    expect(r.ok).toBe(true);
    if (r.ok && r.spec.kind === 'distribution-lab') expect([r.spec.mode, r.spec.n, r.spec.dist?.type]).toEqual(['clt', 'n', 'exponential']);
  });
});
