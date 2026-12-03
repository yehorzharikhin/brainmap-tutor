import { describe, expect, it } from 'vitest';
import { stepCount } from '../src/visuals/steps';
import { describeRanking, rankVisuals, useValue, visualGuidance, type VisualUse } from '../src/visuals/preferences';
import {
  VISUAL_KINDS,
  VISUAL_PROMPT,
  accessSpan,
  compileExpression,
  compileFormula,
  flowColumns,
  paramEnv,
  parseVisual,
  placeLayout,
  resolveScene,
  simulateAccesses,
  solveFlow,
  stepperAt,
  type MemoryLayoutVisual,
  type Scene3dVisual,
  type StepperVisual,
  type SystemFlowVisual,
  type VisualSpec,
} from '../src/visuals';

const ok = (spec: unknown): VisualSpec => {
  const r = parseVisual(JSON.stringify(spec));
  if (!r.ok) throw new Error(r.error);
  return r.spec;
};
const fails = (spec: unknown, words: string) => {
  const r = parseVisual(typeof spec === 'string' ? spec : JSON.stringify(spec));
  expect(r).toMatchObject({ ok: false, error: expect.stringContaining(words) });
};

describe('visual specs', () => {
  it('accepts a graph with steps and rejects edges to unknown nodes', () => {
    ok({ kind: 'graph', nodes: [{ id: 'A' }, { id: 'B' }], edges: [{ from: 'A', to: 'B' }], steps: [{ active: ['B'], visited: ['A'] }] });
    fails({ kind: 'graph', nodes: [{ id: 'A' }], edges: [{ from: 'A', to: 'Z' }] }, 'unknown node');
  });

  it('rejects unknown kinds, bad JSON and plots without data', () => {
    expect(parseVisual('{"kind":"pie"}').ok).toBe(false);
    fails('{nope', 'not valid JSON');
    fails({ kind: 'plot', x: { min: 0, max: 1 }, series: [{ label: 'empty' }] }, 'needs fn');
    fails({ kind: 'plot', x: { min: 0, max: 1 }, series: [{ fn: 'window.alert(1)' }] }, 'unexpected character');
  });

  it('reads the 4B plot and near-miss kind names as the current kinds', () => {
    expect(ok({ kind: 'plot', x: { min: 0, max: 1 }, series: [{ fn: 'x' }] }).kind).toBe('plot-lab');
    expect(ok({ type: 'system_flow', nodes: [{ id: 'a' }, { id: 'b' }], links: [{ from: 'a', to: 'b' }], flows: [{ path: ['a', 'b'], rate: 1 }] }).kind).toBe('system-flow');
    expect(ok({ kind: 'Scene 3D', objects: [{ type: 'point', at: [0, 0, 0] }] }).kind).toBe('scene-3d');
  });

  it('teaches every kind in the prompt', () => {
    for (const k of VISUAL_KINDS) expect(VISUAL_PROMPT).toContain(`"kind":"${k}"`);
  });
});

describe('formulas', () => {
  it('evaluates plot expressions safely', () => {
    expect(compileExpression('x^2 - 1')(3)).toBe(8);
    expect(compileExpression('2x + sin(pi/2)')(1)).toBeCloseTo(3);
    expect(compileExpression('-x^2')(2)).toBe(-4);
    expect(compileExpression('exp(-x^2/2)/sqrt(2*pi)')(0)).toBeCloseTo(0.3989, 3);
    expect(() => compileExpression('constructor')).toThrow();
    expect(() => compileExpression('x;1')).toThrow();
  });

  it('reads declared names only, with piecewise helpers', () => {
    const f = compileFormula('P*(1+r/n)^(n*t)', ['P', 'r', 'n', 't']);
    expect(f({ P: 100, r: 0.1, n: 1, t: 2 })).toBeCloseTo(121);
    expect(compileFormula('if(x-1, 10, 20)', ['x'])({ x: 2 })).toBe(20 - 10);
    expect(compileFormula('clamp(x, 0, 1) + step(x)', ['x'])({ x: 5 })).toBe(2);
    expect(() => compileFormula('x*y', ['x'])).toThrow('unknown name y');
    expect(() => compileFormula('__proto__', ['x'])).toThrow();
  });
});

describe('explorable and plot-lab', () => {
  it('checks formulas against sliders, toggles and derived values in order', () => {
    ok({
      kind: 'explorable',
      params: [{ id: 'P', min: 0, max: 1000, value: 100 }, { id: 'r', min: 0, max: 0.2 }],
      toggles: [{ id: 'monthly', label: 'Monthly' }],
      derived: [{ id: 'n', expr: 'if(monthly,12,1)' }],
      readouts: [{ label: 'After 10 years', expr: 'P*(1+r/n)^(n*10)' }],
      chart: { x: { min: 0, max: 30 }, series: [{ fn: 'P*(1+r/n)^(n*x)' }], marks: [{ x: 10, y: 'P*(1+r/n)^(n*10)' }] },
    });
    fails({ kind: 'explorable', params: [{ id: 'a', min: 0, max: 1 }], readouts: [{ label: 'b', expr: 'a*k' }] }, 'unknown name k');
    fails({ kind: 'explorable', params: [{ id: 'a', min: 1, max: 0 }], readouts: [{ label: 'b', expr: 'a' }] }, 'max must be above min');
    fails({ kind: 'explorable', params: [{ id: 'a', min: 0, max: 1 }] }, 'readouts or a chart');
  });

  it('starts sliders at their value, or the middle, within range', () => {
    expect(paramEnv([{ id: 'a', min: 0, max: 10, value: 3 }, { id: 'b', min: 0, max: 4 }, { id: 'c', min: 0, max: 1, value: 9 }])).toEqual({ a: 3, b: 2, c: 1 });
  });

  it('allows fields, heat maps and parametric curves with sliders', () => {
    ok({ kind: 'plot-lab', x: { min: -2, max: 2 }, params: [{ id: 'k', min: 0, max: 2 }], field: { dx: 'y', dy: '-k*x' }, heat: { fn: 'x^2+y^2' }, series: [{ parametric: { x: 'cos(t)', y: 'sin(t)', t: [0, 6.28] } }] });
    fails({ kind: 'plot-lab', x: { min: -2, max: 2 }, field: { dx: 'y', dy: 'z' } }, 'unknown name z');
    fails({ kind: 'plot-lab', x: { min: 0, max: 1 }, params: [{ id: 'x', min: 0, max: 1 }], series: [{ fn: 'x' }] }, 'reserved');
  });
});

describe('stepper', () => {
  const spec = ok({
    kind: 'stepper',
    code: { lines: ['for i in range(3):', '  s += a[i]'] },
    vars: { s: 0 },
    items: [3, 1, 4],
    table: { cells: [[0, null]] },
    frames: [
      { line: 1, vars: { i: 0 }, highlight: [0] },
      { line: 2, vars: { s: 3 }, set: [[0, 1, 3]], mark: [[0, 1]], out: 's=3' },
      { line: 1, vars: { i: 1 }, highlight: [1] },
    ],
  }) as StepperVisual;

  it('carries variables, table writes and output forward; marks stay in their frame', () => {
    expect(stepperAt(spec, -1)).toMatchObject({ vars: { s: 0 }, out: [] });
    const two = stepperAt(spec, 1);
    expect(two).toMatchObject({ line: 2, vars: { s: 3, i: 0 }, changed: ['s'], written: [[0, 1]], mark: [[0, 1]], out: ['s=3'] });
    expect(two.cells?.[0]).toEqual([0, 3]);
    const three = stepperAt(spec, 2);
    expect(three).toMatchObject({ line: 1, vars: { s: 3, i: 1 }, changed: ['i'], mark: [], written: [], highlight: [1], out: ['s=3'] });
    expect(three.cells?.[0]).toEqual([0, 3]);
  });

  it('rejects a frame that points past the code', () => {
    fails({ kind: 'stepper', code: { lines: ['x = 1'] }, frames: [{ line: 3 }] }, 'past the code');
  });
});

describe('system-flow', () => {
  const gpu = ok({
    kind: 'system-flow',
    params: [{ id: 'bw', min: 500, max: 4000, value: 2000 }, { id: 'demand', min: 0, max: 6000, value: 3000 }],
    nodes: [{ id: 'hbm' }, { id: 'l2' }, { id: 'sm' }, { id: 'host' }],
    links: [
      { from: 'hbm', to: 'l2', capacity: 'bw', latency: 400 },
      { from: 'l2', to: 'sm', capacity: 5000, latency: 200 },
      { from: 'host', to: 'hbm', capacity: 64, latency: 1000 },
    ],
    flows: [
      { label: 'loads', path: ['hbm', 'l2', 'sm'], rate: 'demand' },
      { label: 'copy in', path: ['host', 'hbm'], rate: 100 },
    ],
  }) as SystemFlowVisual;

  it('finds who gets how much and which link is the limit', () => {
    const s = solveFlow(gpu, paramEnv(gpu.params));
    expect(s.flows[0]).toMatchObject({ demand: 3000, delivered: 2000, latency: 600, limitedBy: 0 });
    expect(s.flows[1]).toMatchObject({ demand: 100, delivered: 64, limitedBy: 2 });
    expect(s.links[0]).toMatchObject({ load: 2000, utilization: 1, bottleneck: true });
    expect(s.links[1]!.utilization).toBeCloseTo(0.4);
    expect(s.bottleneck).toBe(0);
    const fast = solveFlow(gpu, { bw: 4000, demand: 3000 });
    expect(fast.flows[0]).toMatchObject({ delivered: 3000, limitedBy: null });
    expect(fast.links[0]!.bottleneck).toBe(false);
  });

  it('shares a full link fairly between flows', () => {
    const shared = ok({ kind: 'system-flow', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], links: [{ from: 'a', to: 'b', capacity: 10 }, { from: 'c', to: 'b' }], flows: [{ path: ['a', 'b'], rate: 8 }, { path: ['c', 'b', 'a'], rate: 3 }] }) as SystemFlowVisual;
    const s = solveFlow(shared, {});
    expect(s.flows.map((f) => f.delivered)).toEqual([7, 3]);
  });

  it('places nodes in columns along the flow and rejects paths off the links', () => {
    expect(Object.fromEntries(flowColumns(gpu))).toEqual({ host: 0, hbm: 1, l2: 2, sm: 3 });
    fails({ kind: 'system-flow', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], links: [{ from: 'a', to: 'b' }], flows: [{ path: ['a', 'c'], rate: 1 }] }, 'no link a→c');
    fails({ kind: 'system-flow', nodes: [{ id: 'a' }, { id: 'b' }], links: [{ from: 'a', to: 'b', capacity: 'bw' }], flows: [{ path: ['a', 'b'], rate: 1 }] }, 'unknown name bw');
  });
});

describe('memory-layout', () => {
  const spec = ok({
    kind: 'memory-layout',
    lineBytes: 8,
    cacheLines: 4,
    layouts: [
      { name: 'declared', fields: [{ name: 'a', size: 1 }, { name: 'b', size: 4 }, { name: 'c', size: 1 }] },
      { name: 'reordered', fields: [{ name: 'b', size: 4 }, { name: 'a', size: 1 }, { name: 'c', size: 1 }] },
      { name: 'AoS', repeat: 2, fields: [{ name: 'x', size: 4 }, { name: 'y', size: 4 }] },
      { name: 'SoA', fields: [{ name: 'x', size: 4, count: 2 }, { name: 'y', size: 4, count: 2 }] },
    ],
    accesses: [{ field: 'b', by: 'core0', write: true }, { field: 'c', by: 'core1', write: true }, { field: 'b', by: 'core0' }],
  }) as MemoryLayoutVisual;

  it('pads like C and shows how reordering saves bytes', () => {
    const declared = placeLayout(spec.layouts[0]!);
    expect(declared.fields.map((f) => f.offset)).toEqual([0, 4, 8]);
    expect(declared.structSize).toBe(12);
    expect(declared.padding).toEqual([[1, 3], [9, 3]]);
    const reordered = placeLayout(spec.layouts[1]!);
    expect(reordered.structSize).toBe(8);
    expect(placeLayout({ name: 'p', packed: true, fields: [{ name: 'a', size: 1 }, { name: 'b', size: 4 }] }).structSize).toBe(5);
  });

  it('finds struct elements and array elements', () => {
    expect(accessSpan({ field: 'x', index: 1 }, placeLayout(spec.layouts[2]!))).toEqual([8, 4]);
    expect(accessSpan({ field: 'x', index: 1 }, placeLayout(spec.layouts[3]!))).toEqual([4, 4]);
    expect(accessSpan({ field: 'y', index: 0 }, placeLayout(spec.layouts[3]!))).toEqual([8, 4]);
  });

  it('shows false sharing as a lost line, and none once the fields are apart', () => {
    const shared = simulateAccesses(spec, placeLayout(spec.layouts[1]!));
    expect(shared.map((r) => r.lines)).toEqual([[0], [0], [0]]);
    expect(shared[1]!.invalidated).toEqual(['core0']);
    expect(shared[2]).toMatchObject({ hit: false, stolen: true });
    const apart = simulateAccesses(spec, placeLayout(spec.layouts[0]!));
    expect(apart.map((r) => r.lines)).toEqual([[0], [1], [0]]);
    expect(apart[2]).toMatchObject({ hit: true, stolen: false });
  });

  it('rejects accesses to fields no layout has', () => {
    fails({ kind: 'memory-layout', layouts: [{ name: 'a', fields: [{ name: 'x', size: 4 }] }], accesses: [{ field: 'z' }] }, 'unknown field z');
  });
});

describe('scene-3d', () => {
  const arm = ok({
    kind: 'scene-3d',
    params: [{ id: 'a1', min: -180, max: 180, value: 90 }, { id: 'a2', min: -180, max: 180, value: 0 }],
    objects: [
      { id: 'l1', type: 'segment', at: [0, 0, 0], to: [1, 0, 0], rotate: { axis: [0, 0, 1], angle: 'a1' } },
      { id: 'l2', type: 'segment', parent: 'l1', translate: [1, 0, 0], rotate: { axis: [0, 0, 1], angle: 'a2' }, at: [0, 0, 0], to: [1, 0, 0] },
      { type: 'box', at: [0, 0, 0], size: [2, 2, 2] },
    ],
  }) as Scene3dVisual;

  it('chains frames: a child moves with its parent', () => {
    const prims = resolveScene(arm, paramEnv(arm.params));
    const end = prims[1]!.points[1]!;
    expect(end[0]).toBeCloseTo(0);
    expect(end[1]).toBeCloseTo(2);
    const bent = resolveScene(arm, { a1: 90, a2: -90 })[1]!.points[1]!;
    expect(bent[0]).toBeCloseTo(1);
    expect(bent[1]).toBeCloseTo(1);
    expect(prims.filter((p) => p.type === 'face')).toHaveLength(6);
  });

  it('rejects unknown parents, loops and formulas over unknown names', () => {
    fails({ kind: 'scene-3d', objects: [{ type: 'point', parent: 'nope', at: [0, 0, 0] }] }, 'unknown parent');
    fails({ kind: 'scene-3d', objects: [{ id: 'a', parent: 'b', type: 'point' }, { id: 'b', parent: 'a', type: 'point' }] }, 'loop');
    fails({ kind: 'scene-3d', objects: [{ type: 'point', at: ['t', 0, 0] }] }, 'unknown name t');
    fails({ kind: 'scene-3d', objects: [{ type: 'vector', at: [0, 0, 0] }] }, 'needs "to"');
  });
});

describe('mini-lab (S-156)', () => {
  const lab = (over: object = {}) => JSON.stringify({ kind: 'mini-lab', points: [{ id: 'a', x: 1, y: 2 }, { id: 'b', x: -1, y: 0, lock: 'y', snap: 0.5 }], shapes: [{ type: 'vector', from: [0, 0], to: 'a' }, { type: 'circle', center: 'b', r: 'hypot(ax,ay)' }, { type: 'curve', fn: 'ay*x' }], readouts: [{ label: 'length', expr: 'hypot(ax,ay)' }], goal: { label: 'Make it 5 long', expr: '0.1-abs(hypot(ax,ay)-5)' }, ...over });

  it('parses, with its aliases, and reads points as ax, ay', async () => {
    const { labEnv, labStart } = await import('../src/visuals');
    const r = parseVisual(lab());
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    if (!r.ok || r.spec.kind !== 'mini-lab') throw new Error('not a lab');
    expect(labStart(r.spec)).toEqual({ ax: 1, ay: 2, bx: -1, by: 0 });
    const withDerived = parseVisual(lab({ derived: [{ id: 'len', expr: 'hypot(ax,ay)' }], readouts: [{ label: 'twice', expr: '2*len' }] }));
    if (!withDerived.ok || withDerived.spec.kind !== 'mini-lab') throw new Error('not a lab');
    expect(labEnv(withDerived.spec, labStart(withDerived.spec)).len).toBeCloseTo(Math.sqrt(5));
    expect(parseVisual(lab({ kind: 'lab' })).ok).toBe(true);
  });

  it('says what is wrong in plain words', () => {
    const bad = (over: object) => {
      const r = parseVisual(lab(over));
      return r.ok ? '' : r.error;
    };
    expect(bad({ shapes: [{ type: 'segment', from: 'a', to: 'z' }] })).toMatch(/no point z/);
    expect(bad({ readouts: [{ label: 'x', expr: 'cx+1' }] })).toMatch(/readout x/);
    expect(bad({ points: [{ id: 'a', x: 0, y: 0 }, { id: 'a', x: 1, y: 1 }] })).toMatch(/share a letter/);
    expect(bad({ params: [{ id: 'ax', min: 0, max: 1 }] })).toMatch(/reserved/);
  });

  it('a dragged point stays in view, on its lock line and its snap step', async () => {
    const { labMove } = await import('../src/visuals');
    const r = parseVisual(lab());
    if (!r.ok || r.spec.kind !== 'mini-lab') throw new Error('not a lab');
    expect(labMove(r.spec, 'a', 99, -99)).toEqual({ x: 6, y: -4 });
    // b keeps its x (lock y means it moves along y only) and snaps to halves.
    expect(labMove(r.spec, 'b', 3, 1.26)).toEqual({ x: -1, y: 1.5 });
  });
});

describe('the concept explorer (S-215)', () => {
  const stage = (title: string, panel: object) => ({ title, text: 'What to see.', panel });
  const plot = { kind: 'plot-lab', x: { min: 0, max: 4 }, series: [{ fn: 'a*x' }] };
  it('is three to seven stages of other kinds, sharing its sliders with every stage', () => {
    const spec = { kind: 'explorer', title: 'A line', params: [{ id: 'a', min: 0, max: 2, value: 1 }], stages: [stage('One', plot), stage('Two', plot), stage('Three', { kind: 'array', items: [1, 2] })] };
    const parsed = parseVisual(JSON.stringify(spec));
    expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true);
    // The slider "a" is the explorer's: a stage's formula may use it without declaring it.
    expect(parseVisual(JSON.stringify({ ...spec, params: [] })).ok).toBe(false);
    // Too few stages; a stage that repeats a shared slider; a composite as a stage.
    expect(parseVisual(JSON.stringify({ ...spec, stages: spec.stages.slice(0, 2) })).ok).toBe(false);
    const clash = parseVisual(JSON.stringify({ ...spec, stages: [stage('One', { ...plot, params: [{ id: 'a', min: 0, max: 1, value: 0 }] }), ...spec.stages.slice(1)] }));
    expect(clash.ok ? '' : clash.error).toMatch(/stage 1: slider a is already shared/);
    expect(parseVisual(JSON.stringify({ ...spec, stages: [stage('One', { kind: 'composite', panels: [plot, plot] }), ...spec.stages.slice(1)] })).ok).toBe(false);
    // "lesson" and "walkthrough" are understood as the same kind.
    expect(parseVisual(JSON.stringify({ ...spec, kind: 'walkthrough' })).ok).toBe(true);
  });
});

describe('samples', () => {
  it('every sample parses, and every kind has one', async () => {
    const { VISUAL_SAMPLES } = await import('../src/visuals');
    for (const [name, spec] of Object.entries(VISUAL_SAMPLES)) {
      const r = parseVisual(JSON.stringify(spec));
      expect(r.ok, `${name}: ${r.ok ? '' : r.error}`).toBe(true);
    }
    const kinds = new Set(Object.values(VISUAL_SAMPLES).map((s) => s.kind));
    for (const k of VISUAL_KINDS) expect(kinds.has(k)).toBe(true);
  });
});

describe('visual preferences (A3)', () => {
  it('ten ratings in one domain change its top kind; overrides win', async () => {
    const { rankVisuals, pickExploration, visualGuidance } = await import('../src/visuals');
    const before = rankVisuals([], { domainId: 'cs' });
    expect(before.kinds[0]!.kind).toBe('explorable');
    const ratings = [
      ...Array.from({ length: 6 }, () => ({ kind: 'stepper', verdict: 'helped' as const, domainId: 'cs' })),
      ...Array.from({ length: 4 }, () => ({ kind: 'explorable', verdict: 'unhelpful' as const, domainId: 'cs' })),
    ];
    const after = rankVisuals(ratings, { domainId: 'cs' });
    expect(after.kinds[0]!.kind).toBe('stepper');
    expect(after.kinds.at(-1)!.kind).toBe('explorable');
    // Another domain only borrows the overall view, shrunk.
    const math = rankVisuals(ratings, { domainId: 'math' });
    expect(math.kinds[0]!.kind).toBe('stepper');
    expect(math.kinds[0]!.score).toBeLessThan(after.kinds[0]!.score);
    const overridden = rankVisuals(ratings, { domainId: 'cs', overrides: { stepper: 'avoid', graph: 'prefer' } });
    expect(overridden.kinds[0]!.kind).toBe('graph');
    expect(overridden.kinds.at(-1)!.kind).toBe('stepper');
    const text = visualGuidance(overridden, 'Computer science');
    expect(text).toContain('Never use: stepper');
    expect(text).toContain('asked for these kinds when they fit: graph');
    expect(visualGuidance(before)).toBe('');
    // Exploration: about one roll in five, never an avoided kind.
    expect(pickExploration(overridden, 0.5)).toBeNull();
    const tried = pickExploration(overridden, 0.1);
    expect(tried).not.toBeNull();
    expect(tried).not.toBe('stepper');
  });

  it('notices visuals that are too much', async () => {
    const { rankVisuals } = await import('../src/visuals');
    const r = rankVisuals([{ kind: 'system-flow', verdict: 'complex' }, { kind: 'scene-3d', verdict: 'complex' }, { kind: 'stepper', verdict: 'helped' }]);
    expect(r.tilt).toBe('simpler');
  });
});

describe('visuals adapt without ratings (A23)', () => {
  const use = (kind: string, over: Partial<VisualUse> = {}): VisualUse => ({ kind, domainId: 'cs', interactions: 0, viewMs: 0, followup: false, nextAnswer: null, skipped: false, ...over });

  it('values one visual\'s use: worked with and answered right is high, skipped or answered wrong is low, a glance says nothing', () => {
    expect(useValue(use('stepper', { interactions: 4, viewMs: 20_000, nextAnswer: 'right' }))).toBeCloseTo(1);
    expect(useValue(use('stepper', { skipped: true }))).toBe(-0.6);
    expect(useValue(use('stepper', { nextAnswer: 'wrong' }))).toBe(-0.4);
    expect(useValue(use('stepper', { viewMs: 2000 }))).toBeNull();
  });

  it('with no ratings at all, used kinds followed by right answers rise and skipped kinds fall', () => {
    const uses = [
      ...Array.from({ length: 4 }, (_, i) => use('memory-layout', { key: `m${i}`, interactions: 3, viewMs: 15_000, nextAnswer: 'right' })),
      ...Array.from({ length: 4 }, (_, i) => use('explorable', { key: `e${i}`, skipped: true })),
    ];
    const ranking = rankVisuals([], { domainId: 'cs', uses });
    const order = ranking.kinds.map((k) => k.kind);
    expect(order[0]).toBe('memory-layout');
    expect(order.at(-1)).toBe('explorable');
    const layout = ranking.kinds.find((k) => k.kind === 'memory-layout')!;
    expect(layout).toMatchObject({ source: 'use', used: 4, inDomain: 0 });
    expect(layout.score).toBeGreaterThan(0.25);
    expect(describeRanking(ranking).best).toContain('Memory layout');
    expect(describeRanking(ranking).less).toContain('Explorable model');
    expect(visualGuidance(ranking)).toContain('how they used visuals');
  });

  it('one explicit verdict outweighs several implicit signals, and a rated visual\'s own use no longer counts', () => {
    const good = Array.from({ length: 3 }, (_, i) => use('plot-lab', { key: `p${i}`, interactions: 2, nextAnswer: 'right' }));
    const ranking = rankVisuals([{ kind: 'plot-lab', verdict: 'unhelpful', domainId: 'cs' }], { domainId: 'cs', uses: good });
    const plot = ranking.kinds.find((k) => k.kind === 'plot-lab')!;
    expect(plot.score).toBeLessThan(0);
    expect(plot.source).toBe('both');
    // Rated "helped" with a key: that visual's skip does not pull it down.
    const one = rankVisuals([{ kind: 'stepper', verdict: 'helped', domainId: 'cs', key: 's1' }], { domainId: 'cs', uses: [use('stepper', { key: 's1', skipped: true })] });
    expect(one.kinds.find((k) => k.kind === 'stepper')).toMatchObject({ used: 0, source: 'ratings' });
  });
});

describe('Visuals II (A22)', () => {
  it('a state machine runs its input, gets stuck on a missing transition, and says whether it accepts', async () => {
    const { runMachine, VISUAL_SAMPLES } = await import('../src/visuals');
    const spec = ok(VISUAL_SAMPLES['state-machine']);
    if (spec.kind !== 'state-machine') throw new Error('kind');
    // 11001 is 25, and 25 mod 3 is 1.
    expect(runMachine(spec)).toMatchObject({ states: ['r0', 'r1', 'r0', 'r0', 'r0', 'r1'], stuck: null, accepted: false });
    expect(runMachine({ ...spec, input: ['1', '1'] }).accepted).toBe(true);
    const stuck = runMachine({ ...spec, input: ['1', 'x', '0'] });
    expect(stuck).toMatchObject({ stuck: 1, accepted: false, taken: [1, null, null] });
    expect(stepCount(spec)).toBe(5);
    fails({ ...VISUAL_SAMPLES['state-machine'], start: 'q9' }, 'start state q9');
    fails({ ...VISUAL_SAMPLES['state-machine'], transitions: [{ from: 'r0', to: 'nope', on: '1' }] }, 'unknown state');
  });

  it('a timeline steps one cursor position per unit, and refuses unknown lanes and empty spans', async () => {
    const { timelineRange, VISUAL_SAMPLES } = await import('../src/visuals');
    const spec = ok(VISUAL_SAMPLES.timeline);
    if (spec.kind !== 'timeline') throw new Error('kind');
    expect(timelineRange(spec)).toEqual({ from: 0, to: 7 });
    expect(stepCount(spec)).toBe(8);
    expect(stepCount({ ...spec, cursor: false })).toBe(0);
    fails({ ...VISUAL_SAMPLES.timeline, spans: [{ lane: 'XX', start: 0, end: 1 }] }, 'unknown lane XX');
    fails({ ...VISUAL_SAMPLES.timeline, spans: [{ lane: 'IF', start: 2, end: 2 }] }, 'end must be after start');
  });

  it('a sim sandbox is deterministic, keeps bodies inside a bouncing box, and checks its formulas', async () => {
    const { simInit, simStep, paramEnv, VISUAL_SAMPLES } = await import('../src/visuals');
    const spec = ok(VISUAL_SAMPLES['sim-sandbox']);
    if (spec.kind !== 'sim-sandbox') throw new Error('kind');
    const env = paramEnv(spec.params);
    const run = () => {
      let s = simInit(spec, env);
      for (let k = 0; k < 200; k++) s = simStep(s, spec, env);
      return s;
    };
    const a = run();
    expect(a.bodies).toHaveLength(24);
    expect(run()).toEqual(a);
    expect(a.t).toBeCloseTo(8);
    for (const b of a.bodies) {
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x).toBeLessThanOrEqual(10);
    }
    // Wrapping keeps them inside too.
    let w = simInit({ ...spec, bounds: { w: 10, h: 10, edge: 'wrap' }, rules: { ax: '5' } }, env);
    for (let k = 0; k < 100; k++) w = simStep(w, { ...spec, bounds: { w: 10, h: 10, edge: 'wrap' }, rules: { ax: '5' } }, env);
    expect(w.bodies.every((b) => b.x >= 0 && b.x < 10)).toBe(true);
    fails({ ...VISUAL_SAMPLES['sim-sandbox'], rules: { ax: 'z*2' } }, 'rule ax');
    fails({ ...VISUAL_SAMPLES['sim-sandbox'], params: [{ id: 'x', min: 0, max: 1 }] }, 'reserved');
    // S-292: a count past the limit is clamped, not refused.
    const clamped = parseVisual(JSON.stringify({ ...VISUAL_SAMPLES['sim-sandbox'], count: 500 }));
    expect(clamped.ok && clamped.spec.kind === 'sim-sandbox' && clamped.spec.count).toBe(80);
  });

  it('a zoom stack steps level by level and checks its focus', async () => {
    const { VISUAL_SAMPLES } = await import('../src/visuals');
    expect(stepCount(ok(VISUAL_SAMPLES['zoom-stack']))).toBe(3);
    fails({ ...VISUAL_SAMPLES['zoom-stack'], levels: [{ label: 'A', parts: [{ label: 'x' }], focus: 3 }, { label: 'B', parts: [{ label: 'y' }] }] }, 'focuses part 3');
  });

  it('a composite steps every panel from one player and feeds shared sliders to each panel', async () => {
    const { VISUAL_SAMPLES, panelStep, panelWithShared, compositeParams } = await import('../src/visuals');
    const spec = ok(VISUAL_SAMPLES.composite);
    if (spec.kind !== 'composite') throw new Error('kind');
    expect(stepCount(spec)).toBe(4);
    expect(spec.panels.map((p) => panelStep(p, 2))).toEqual([2, 2]);
    expect(spec.panels.map((p) => panelStep(p, -1))).toEqual([-1, -1]);

    // A plot and an explorable share one slider.
    const linked = ok({
      kind: 'composite',
      params: [{ id: 'k', min: 0, max: 2, value: 1 }],
      panels: [
        { kind: 'plot-lab', x: { min: 0, max: 5 }, series: [{ fn: 'k*x' }] },
        { kind: 'explorable', params: [{ id: 'm', min: 0, max: 3, value: 1 }], readouts: [{ label: 'k times m', expr: 'k*m' }] },
      ],
    });
    if (linked.kind !== 'composite') throw new Error('kind');
    expect(compositeParams(linked).map((p) => p.id)).toEqual(['k', 'm']);
    const plot = panelWithShared(linked.panels[0]!, linked.params);
    expect('params' in plot && plot.params?.map((p) => p.id)).toEqual(['k']);
    expect(stepCount(linked)).toBe(0);
    // Panels are checked with the shared names; a clash or an unknown name is named with its panel.
    fails({ ...linked, params: [] }, 'panel 1 (plot-lab)');
    fails({ ...linked, panels: [linked.panels[0], { kind: 'explorable', params: [{ id: 'k', min: 0, max: 1 }], readouts: [{ label: 'k', expr: 'k' }] }] }, 'already shared');
    fails({ kind: 'composite', panels: [VISUAL_SAMPLES.array] }, 'panels');
    fails({ kind: 'composite', panels: [VISUAL_SAMPLES.composite, VISUAL_SAMPLES.array] }, 'panels');
  });

  it('any kind takes the sketch style; models\' other names for the new kinds are understood', async () => {
    const { VISUAL_SAMPLES, normalizeKind } = await import('../src/visuals');
    expect(ok({ ...VISUAL_SAMPLES.graph, style: 'sketch' }).style).toBe('sketch');
    expect(ok({ ...VISUAL_SAMPLES.graph, style: 'watercolour' }).style).toBeUndefined();
    expect((normalizeKind({ type: 'FSM' }) as { kind: string }).kind).toBe('state-machine');
    expect((normalizeKind({ kind: 'gantt' }) as { kind: string }).kind).toBe('timeline');
    expect((normalizeKind({ kind: 'simulation' }) as { kind: string }).kind).toBe('sim-sandbox');
    expect((normalizeKind({ kind: 'zoom_stack' }) as { kind: string }).kind).toBe('zoom-stack');
  });

  it('rnd is a fixed random number per input', () => {
    const f = compileFormula('rnd(i)', ['i']);
    expect(f({ i: 3 })).toBe(f({ i: 3 }));
    expect(f({ i: 3 })).not.toBe(f({ i: 4 }));
    expect(f({ i: 7 })).toBeGreaterThanOrEqual(0);
    expect(f({ i: 7 })).toBeLessThan(1);
  });
});
