import { describe, expect, it } from 'vitest';
import {
  VISUAL_MORE_SAMPLES,
  VISUAL_SAMPLES,
  baseFrequency,
  compileMatrices,
  compilePhasors,
  dft,
  enoughTerms,
  fixed,
  matmul,
  matmulTerms,
  matrixResult,
  matrixStepCaption,
  normalizeKind,
  paramEnv,
  parseVisual,
  phasorAt,
  phasorResultant,
  resampleClosed,
  softmaxRows,
  stepCount,
  transpose,
  type MatrixViewVisual,
  type PhasorVisual,
  type VisualSpec,
} from '../src/visuals';

const ok = (spec: unknown): VisualSpec => {
  const r = parseVisual(JSON.stringify(spec));
  if (!r.ok) throw new Error(r.error);
  return r.spec;
};
const fails = (spec: unknown, words: string) => {
  const r = parseVisual(JSON.stringify(spec));
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain(words);
};

describe('matrix view (8C)', () => {
  it('multiplies, and steps a small product cell by cell with the sum written out', () => {
    expect(matmul([[1, 2, 3], [4, 5, 6]], [[7, 8], [9, 10], [11, 12]])).toEqual([[58, 64], [139, 154]]);
    expect(transpose([[1, 2, 3], [4, 5, 6]])).toEqual([[1, 4], [2, 5], [3, 6]]);
    expect(matmulTerms([[1, 2, 3]], [[4], [5], [6]], 0, 0, 0)).toBe('1·4 + 2·5 + 3·6 = 32');
    expect(matmulTerms([[1, -2]], [[3], [4]], 0, 0, 0)).toBe('1·3 + (−2)·4 = −5');
    const spec = ok(VISUAL_MORE_SAMPLES['matrix-view']) as MatrixViewVisual;
    expect(stepCount(spec)).toBe(4);
    expect(matrixStepCaption(spec, {}, 3)).toBe('Row 2 of A times column 2 of B: 4·8 + 5·10 + 6·12 = 154.');
    // Above sixteen cells, one step per row.
    const big = ok({ kind: 'matrix-view', matrices: [{ id: 'A', rows: Array.from({ length: 5 }, () => [1, 2]) }, { id: 'B', rows: [[1, 2, 3, 4, 5], [1, 1, 1, 1, 1]] }], op: { type: 'matmul', a: 'A', b: 'B' } });
    expect(stepCount(big)).toBe(5);
    expect(matrixStepCaption(big as MatrixViewVisual, {}, 0)).toContain('3, 4, 5, 6, 7');
  });

  it('softmax rows add up to one, and a lower temperature sharpens them', () => {
    const p = softmaxRows([[1, 2, 3], [0, 0, 0]]);
    expect(p[0]!.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(p[0]![2]).toBeCloseTo(Math.exp(3) / (Math.exp(1) + Math.exp(2) + Math.exp(3)), 12);
    expect(p[1]).toEqual([1 / 3, 1 / 3, 1 / 3]);
    // Stable for large scores.
    expect(softmaxRows([[1000, 1000]])[0]).toEqual([0.5, 0.5]);
    const spec = ok(VISUAL_SAMPLES['matrix-view']) as MatrixViewVisual;
    expect(stepCount(spec)).toBe(3);
    const at = (T: number) => {
      const env = { ...paramEnv(spec.params), T };
      return matrixResult(spec, compileMatrices(spec)(env), env)!;
    };
    const warm = at(1)[4]!;
    const cold = at(0.3)[4]!;
    expect(Math.max(...cold)).toBeGreaterThan(Math.max(...warm));
    expect(cold.indexOf(Math.max(...cold))).toBe(1);
    for (const row of at(0.3)) expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(matrixStepCaption(spec, paramEnv(spec.params), 2)).toContain('1.00');
  });

  it('cells read sliders and their own row and column; scale defaults to 1/√columns', () => {
    const spec = ok({ kind: 'matrix-view', params: [{ id: 'a', min: 0, max: 2, value: 2 }], matrices: [{ id: 'M', rows: [[0, 0, 0, 0], ['a*i+j', 1, 1, 1]] }], op: { type: 'scale', a: 'M' } }) as MatrixViewVisual;
    const values = compileMatrices(spec)({ a: 2 });
    expect(values.M![1]![0]).toBe(2);
    expect(matrixResult(spec, values, { a: 2 })![1]![0]).toBeCloseTo(1, 12);
  });

  it('refuses what cannot be drawn, in plain words', () => {
    fails({ kind: 'matrix-view', matrices: [{ id: 'A', rows: [[1, 2], [3]] }] }, 'row 2 has 1 cells');
    fails({ kind: 'matrix-view', matrices: [{ id: 'A', rows: [[1, 2]] }, { id: 'B', rows: [[1, 2]] }], op: { type: 'matmul', a: 'A', b: 'B' } }, 'columns of A must match the rows of B');
    fails({ kind: 'matrix-view', matrices: [{ id: 'A', rows: [[1, 'q']] }] }, 'unknown name q');
    fails({ kind: 'matrix-view', matrices: [{ id: 'A', rows: [[1, 2]] }], steps: [{ light: { m: 'A', cells: [[0, 5]] }, note: 'x' }] }, 'no cell [0, 5]');
    fails({ kind: 'matrix-view', matrices: [{ id: 'A', rows: [[1]] }], op: { type: 'softmax-rows', a: 'Z' } }, 'unknown matrix Z');
    expect(normalizeKind({ kind: 'attention' })).toMatchObject({ kind: 'matrix-view' });
  });

  it('formats with fixed digits and a real minus sign', () => {
    expect(fixed(-1.5, 2)).toBe('−1.50');
    expect(fixed(-0.001, 2)).toBe('0.00');
    expect(fixed(3, 0)).toBe('3');
  });
});

describe('phasor (8C)', () => {
  it('the Fourier series of a circle is one arm of frequency 1', () => {
    const circle = Array.from({ length: 40 }, (_, k) => [2 + 3 * Math.cos((2 * Math.PI * k) / 40), -1 + 3 * Math.sin((2 * Math.PI * k) / 40)] as [number, number]);
    const { center, terms } = dft(circle);
    expect(center[0]).toBeCloseTo(2, 2);
    expect(center[1]).toBeCloseTo(-1, 2);
    expect(terms[0]!.freq).toBe(1);
    expect(terms[0]!.amp).toBeCloseTo(3, 1);
    expect(terms[1]!.amp).toBeLessThan(0.05);
  });

  it('a drawing is resampled evenly and traced back by its series', () => {
    const square: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const z = resampleClosed(square, 8);
    expect(z).toHaveLength(8);
    expect(z[1]).toEqual([0.5, 0]);
    const star = VISUAL_MORE_SAMPLES.phasor.points as unknown as [number, number][];
    const { center, terms } = dft(star);
    // All 127 arms give the drawing back at the samples.
    const back = resampleClosed(star);
    back.forEach((p, k) => {
      const [x, y] = phasorAt(terms, k / back.length, center);
      expect(Math.hypot(x - p[0], y - p[1])).toBeLessThan(1e-9);
    });
    const n = enoughTerms(star);
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(48);
  });

  it('a series sums its terms: the square wave approaches ±1', () => {
    const spec = ok(VISUAL_SAMPLES.phasor) as PhasorVisual;
    const arms = compilePhasors(spec);
    expect(arms({ N: 3 }).map((p) => p.freq)).toEqual([1, 3, 5]);
    const many = arms({ N: 12 });
    expect(many).toHaveLength(12);
    expect(phasorAt(many, 0.25)[1]).toBeCloseTo(1, 1);
    expect(phasorAt(many, 0.75)[1]).toBeCloseTo(-1, 1);
    expect(baseFrequency(many)).toBe(1);
    // At most 40 terms, whatever the slider says.
    expect(compilePhasors({ ...spec, series: { ...spec.series!, k: { from: 1, to: 500, step: 1 } } })({})).toHaveLength(40);
  });

  it('phasors of one frequency add up to one arm', () => {
    const spec = ok({ kind: 'phasor', phasors: [{ freq: 1, amp: 1, phase: 0 }, { freq: 1, amp: 1, phase: 90 }] }) as PhasorVisual;
    const sum = phasorResultant(compilePhasors(spec)({}))!;
    expect(sum.amp).toBeCloseTo(Math.SQRT2, 12);
    expect((sum.phase * 180) / Math.PI).toBeCloseTo(45, 12);
    // A negative amplitude is the arm turned half a turn.
    const flipped = compilePhasors(ok({ kind: 'phasor', phasors: [{ freq: 1, amp: -2, phase: 0 }] }) as PhasorVisual)({})[0]!;
    expect(flipped.amp).toBe(2);
    expect(flipped.phase).toBeCloseTo(Math.PI, 12);
  });

  it('takes exactly one source and checks every formula', () => {
    fails({ kind: 'phasor' }, 'exactly one');
    fails({ kind: 'phasor', phasors: [{ freq: 1, amp: 1 }], points: [[0, 0], [1, 0], [0, 1]] }, 'exactly one');
    fails({ kind: 'phasor', series: { k: { from: 1, to: 5 }, amp: '1/j', freq: 'k' } }, 'unknown name j');
    fails({ kind: 'phasor', phasors: [{ freq: 1, amp: 1 }], target: 'sin(x)' }, 'target');
    fails({ kind: 'phasor', params: [{ id: 't', min: 0, max: 1 }], phasors: [{ freq: 1, amp: 1 }] }, 'reserved');
    expect(normalizeKind({ kind: 'fourier' })).toMatchObject({ kind: 'phasor' });
  });
});
