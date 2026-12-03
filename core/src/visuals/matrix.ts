import { compileValue, type Env, type Formula } from './formula';
import type { MatrixViewVisual, Param, PhasorVisual } from './schema';

/**
 * Visuals IV-b (8C): the maths of the matrix view and the phasor, shared by
 * the checks and the app's renderers. The model writes structure and values;
 * every derived number (a product, a softmax, a Fourier series) is computed
 * here.
 */

/** The real minus sign (U+2212). */
export const MINUS = '−';

/** A number with fixed decimals and a real minus sign; never "−0". */
export function fixed(v: number, digits: number): string {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? '?' : v > 0 ? '∞' : `${MINUS}∞`;
  const s = v.toFixed(digits);
  if (/^-0(\.0*)?$/.test(s)) return s.slice(1);
  return s.startsWith('-') ? MINUS + s.slice(1) : s;
}

const paramIds = (params: readonly Param[] | undefined) => (params ?? []).map((p) => p.id);

// ---------------------------------------------------------------- matrices

export type Matrix = number[][];
/** Names a cell formula may read besides the sliders: its 0-based row and column. */
export const MATRIX_CELL_NAMES = ['i', 'j'] as const;
/** The op's result, as hand-written steps name it. */
export const MATRIX_RESULT = 'result';
/** Above this many rows or columns a matrix is drawn as colour only. */
export const MATRIX_MAX_NUMBERS = 12;
/** A matmul steps cell by cell up to this many output cells, then row by row. */
export const MATMUL_CELL_STEPS = 16;

type MatrixSpec = MatrixViewVisual['matrices'][number];

export const matrixSize = (rows: readonly (readonly unknown[])[]) => ({ rows: rows.length, cols: rows[0]?.length ?? 0 });

/** Compiles every cell once; the result evaluates all matrices for an environment of slider values. */
export function compileMatrices(spec: Pick<MatrixViewVisual, 'matrices' | 'params'>): (env: Env) => Record<string, Matrix> {
  const names = [...paramIds(spec.params), ...MATRIX_CELL_NAMES];
  const compiled = spec.matrices.map((m) => ({ id: m.id, cells: m.rows.map((row) => row.map((v) => compileValue(v, names))) }));
  return (env) => {
    const out: Record<string, Matrix> = {};
    for (const m of compiled) out[m.id] = m.cells.map((row, i) => row.map((f, j) => f({ ...env, i, j })));
    return out;
  };
}

export function matmul(a: Matrix, b: Matrix): Matrix {
  const n = b.length;
  const p = b[0]?.length ?? 0;
  return a.map((row) => Array.from({ length: p }, (_, j) => {
    let s = 0;
    for (let k = 0; k < n; k++) s += (row[k] ?? 0) * (b[k]?.[j] ?? 0);
    return s;
  }));
}

export const transpose = (a: Matrix): Matrix => (a[0] ?? []).map((_, j) => a.map((row) => row[j]!));
export const scaleMatrix = (a: Matrix, by: number): Matrix => a.map((row) => row.map((v) => v * by));
/** e^x of each entry, as a learner would write it (no shift). */
export const expMatrix = (a: Matrix): Matrix => a.map((row) => row.map((v) => Math.exp(v)));
export const rowSums = (a: Matrix): number[] => a.map((row) => row.reduce((s, v) => s + v, 0));

/** Softmax along each row, computed stably (shifted by the row's maximum). */
export function softmaxRows(a: Matrix): Matrix {
  return a.map((row) => {
    const top = Math.max(...row);
    const e = row.map((v) => Math.exp(v - top));
    const sum = e.reduce((s, v) => s + v, 0);
    return e.map((v) => v / sum);
  });
}

/** The factor of a scale op: its `by`, else 1/√(columns of a). */
export function scaleFactor(spec: Pick<MatrixViewVisual, 'op' | 'params'>, a: Matrix, env: Env): number {
  const by = spec.op?.by;
  if (by === undefined) return 1 / Math.sqrt(Math.max(1, a[0]?.length ?? 1));
  return compileValue(by, paramIds(spec.params))(env);
}

/** The op's result, or null when there is none. */
export function matrixResult(spec: Pick<MatrixViewVisual, 'op' | 'params'>, values: Record<string, Matrix>, env: Env): Matrix | null {
  const op = spec.op;
  if (!op || op.type === 'none') return null;
  const a = values[op.a];
  if (!a) return null;
  switch (op.type) {
    case 'matmul':
      return op.b && values[op.b] ? matmul(a, values[op.b]!) : null;
    case 'softmax-rows':
      return softmaxRows(a);
    case 'transpose':
      return transpose(a);
    case 'scale':
      return scaleMatrix(a, scaleFactor(spec, a, env));
  }
}

/** The dimensions of the op's result, from the spec alone. */
export function resultSize(spec: Pick<MatrixViewVisual, 'op' | 'matrices'>): { rows: number; cols: number } | null {
  const op = spec.op;
  if (!op || op.type === 'none') return null;
  const a = spec.matrices.find((m) => m.id === op.a);
  if (!a) return null;
  const sa = matrixSize(a.rows);
  if (op.type === 'matmul') {
    const b = spec.matrices.find((m) => m.id === op.b);
    return b ? { rows: sa.rows, cols: matrixSize(b.rows).cols } : null;
  }
  return op.type === 'transpose' ? { rows: sa.cols, cols: sa.rows } : sa;
}

/** One step of a matrix view: what it lights. */
export type MatrixStep =
  | { type: 'cell'; i: number; j: number }
  | { type: 'row'; i: number }
  | { type: 'softmax'; phase: 0 | 1 | 2 }
  | { type: 'light'; m: string; rows: number[]; cols: number[]; cells: Array<[number, number]>; note?: string };

/** The steps the app writes for an op: a matmul's cells (rows when there are many), a softmax's three stages. */
function autoSteps(spec: Pick<MatrixViewVisual, 'op' | 'matrices'>): MatrixStep[] {
  const op = spec.op;
  const size = resultSize(spec);
  if (!op || !size) return [];
  if (op.type === 'matmul') {
    if (size.rows * size.cols <= MATMUL_CELL_STEPS) return Array.from({ length: size.rows * size.cols }, (_, n) => ({ type: 'cell' as const, i: Math.floor(n / size.cols), j: n % size.cols }));
    return Array.from({ length: size.rows }, (_, i) => ({ type: 'row' as const, i }));
  }
  if (op.type === 'softmax-rows') return [0, 1, 2].map((phase) => ({ type: 'softmax' as const, phase: phase as 0 | 1 | 2 }));
  return [];
}

export function matrixSteps(spec: Pick<MatrixViewVisual, 'op' | 'matrices' | 'steps'>): MatrixStep[] {
  if (spec.steps?.length) return spec.steps.map((s) => ({ type: 'light', m: s.light.m, rows: s.light.rows ?? [], cols: s.light.cols ?? [], cells: s.light.cells ?? [], note: s.note }));
  return autoSteps(spec);
}

/** Decimals to show: the spec's, else none for whole numbers and two otherwise (two for any result but a whole product). */
export function matrixDigits(spec: Pick<MatrixViewVisual, 'digits'>, values: readonly Matrix[]): number {
  if (spec.digits !== undefined) return spec.digits;
  return values.every((m) => m.every((row) => row.every((v) => Number.isInteger(v)))) ? 0 : 2;
}

/** A factor in a written-out sum: negative ones in brackets ("2·(−3)"). */
const factor = (v: number, d: number) => (v < 0 && fixed(v, d) !== fixed(0, d) ? `(${fixed(v, d)})` : fixed(v, d));

/** The sum behind one cell of a product, written out: "1·4 + 2·5 + 3·6 = 32" (long sums keep their first three and last term). */
export function matmulTerms(a: Matrix, b: Matrix, i: number, j: number, digits: number): string {
  const row = a[i] ?? [];
  const terms = row.map((v, k) => `${factor(v, digits)}·${factor(b[k]?.[j] ?? 0, digits)}`);
  const shown = terms.length > 5 ? [...terms.slice(0, 3), '…', terms.at(-1)!] : terms;
  const sum = row.reduce((s, v, k) => s + v * (b[k]?.[j] ?? 0), 0);
  return `${shown.join(' + ')} = ${fixed(sum, digits)}`;
}

/** The caption of a step, with the numbers the app computed. */
export function matrixStepCaption(spec: MatrixViewVisual, env: Env, step: number): string | undefined {
  const s = matrixSteps(spec)[step];
  if (!s) return undefined;
  if (s.type === 'light') return s.note;
  const values = compileMatrices(spec)(env);
  const op = spec.op!;
  const a = values[op.a]!;
  const name = (id: string | undefined) => (id === undefined ? '' : (spec.matrices.find((m) => m.id === id)?.label ?? id));
  const out = op.label ?? 'the result';
  if (s.type === 'cell' || s.type === 'row') {
    const b = values[op.b!]!;
    const result = matmul(a, b);
    const digits = matrixDigits(spec, [a, b, result]);
    if (s.type === 'cell') return `Row ${s.i + 1} of ${name(op.a)} times column ${s.j + 1} of ${name(op.b)}: ${matmulTerms(a, b, s.i, s.j, digits)}.`;
    return `Row ${s.i + 1} of ${name(op.a)} times each column of ${name(op.b)} gives row ${s.i + 1} of ${out}: ${result[s.i]!.map((v) => fixed(v, digits)).join(', ')}.`;
  }
  const d = Math.max(2, spec.digits ?? 2);
  const row = a[0] ?? [];
  if (s.phase === 0) return `The raw scores of ${name(op.a)}, row by row: any real numbers, and the rows do not add up to anything in particular.`;
  if (s.phase === 1) {
    const top = row.indexOf(Math.max(...row));
    return `Take e to the power of each score: all positive now, and the biggest grows the most (row 1: e^${fixed(row[top] ?? 0, d)} = ${fixed(Math.exp(row[top] ?? 0), d)}).`;
  }
  const sum = row.reduce((t, v) => t + Math.exp(v), 0);
  return `Divide each row by its sum (row 1: ${fixed(sum, d)}): every row now adds up to 1.00, a set of weights.`;
}

export function checkMatrixView(spec: MatrixViewVisual): void {
  const ps = paramIds(spec.params);
  const reserved = ps.find((p) => (MATRIX_CELL_NAMES as readonly string[]).includes(p));
  if (reserved) throw new Error(`slider id ${reserved} is reserved for the cell's row or column; pick another name`);
  const ids = new Set<string>();
  const sizes = new Map<string, { rows: number; cols: number }>();
  for (const m of spec.matrices) {
    if (ids.has(m.id)) throw new Error(`two matrices are called ${m.id}`);
    if (m.id === MATRIX_RESULT) throw new Error(`"${MATRIX_RESULT}" names the op's result; give the matrix another id`);
    ids.add(m.id);
    const size = matrixSize(m.rows);
    const ragged = m.rows.findIndex((r) => r.length !== size.cols);
    if (ragged >= 0) throw new Error(`matrix ${m.id}: row ${ragged + 1} has ${m.rows[ragged]!.length} cells, the first has ${size.cols}`);
    sizes.set(m.id, size);
    m.rows.forEach((row, i) =>
      row.forEach((v, j) => {
        if (typeof v === 'number') return;
        try {
          compileValue(v, [...ps, ...MATRIX_CELL_NAMES]);
        } catch (error) {
          throw new Error(`matrix ${m.id}, cell [${i}][${j}] "${v}": ${(error as Error).message}`);
        }
      }),
    );
  }
  const op = spec.op;
  if (op && op.type !== 'none') {
    const a = sizes.get(op.a);
    if (!a) throw new Error(`the op names an unknown matrix ${op.a}`);
    if (op.type === 'matmul') {
      if (!op.b) throw new Error('a matmul needs a second matrix, b');
      const b = sizes.get(op.b);
      if (!b) throw new Error(`the op names an unknown matrix ${op.b}`);
      if (a.cols !== b.rows) throw new Error(`${op.a} is ${a.rows}×${a.cols} and ${op.b} is ${b.rows}×${b.cols}: the columns of ${op.a} must match the rows of ${op.b}`);
    }
    if (op.by !== undefined) {
      try {
        compileValue(op.by, ps);
      } catch (error) {
        throw new Error(`op by "${op.by}": ${(error as Error).message}`);
      }
    }
  }
  const result = resultSize(spec);
  (spec.steps ?? []).forEach((s, n) => {
    const size = s.light.m === MATRIX_RESULT ? result : sizes.get(s.light.m);
    if (!size) throw new Error(`step ${n + 1} lights an unknown matrix ${s.light.m}`);
    const bad = (s.light.rows ?? []).find((r) => r >= size.rows) ?? (s.light.cols ?? []).find((c) => c >= size.cols);
    if (bad !== undefined) throw new Error(`step ${n + 1}: ${s.light.m} has no row or column ${bad}`);
    const cell = (s.light.cells ?? []).find(([r, c]) => r >= size.rows || c >= size.cols);
    if (cell) throw new Error(`step ${n + 1}: ${s.light.m} has no cell [${cell[0]}, ${cell[1]}] (it is ${size.rows}×${size.cols}, counted from 0)`);
  });
}

// ---------------------------------------------------------------- phasors

/** One rotating arm: amp·e^{i(2π·freq·t + phase)}; phase in radians. */
export interface PhasorTerm {
  freq: number;
  amp: number;
  phase: number;
  label?: string;
}

/** Points a drawing is resampled to before its Fourier series is taken. */
export const DFT_POINTS = 128;
export const PHASOR_SERIES_MAX = 40;
/** Names a series' formulas read besides the sliders. */
export const PHASOR_SERIES_NAMES = ['k'] as const;
export const PHASOR_TARGET_NAMES = ['t'] as const;

export type PhasorSource = 'phasors' | 'series' | 'points';
export const phasorSource = (spec: Pick<PhasorVisual, 'phasors' | 'series' | 'points'>): PhasorSource => (spec.points ? 'points' : spec.series ? 'series' : 'phasors');
/** The view, defaulting to a path for a drawing and a wave otherwise. */
export const phasorView = (spec: PhasorVisual) => spec.view ?? (spec.points ? 'path' : 'wave');

const DEG = Math.PI / 180;

/** A negative amplitude is the same arm turned half a turn. */
function arm(freq: number, amp: number, phase: number, label?: string): PhasorTerm {
  return amp < 0 ? { freq, amp: -amp, phase: phase + Math.PI, label } : { freq, amp, phase, label };
}

/** The k values of a series for these slider values (at most 40). */
export function seriesKs(series: NonNullable<PhasorVisual['series']>, env: Env, params: readonly string[]): number[] {
  const to = compileValue(series.k.to, params)(env);
  const ks: number[] = [];
  for (let k = series.k.from; k <= to + 1e-9 && ks.length < PHASOR_SERIES_MAX; k += series.k.step) ks.push(k);
  return ks;
}

/** Compiles a phasor spec's arms; the result gives them for an environment (a drawing's arms do not depend on it). */
export function compilePhasors(spec: PhasorVisual): (env: Env) => PhasorTerm[] {
  const ps = paramIds(spec.params);
  if (spec.points) {
    const { terms } = dft(spec.points);
    return () => terms;
  }
  if (spec.series) {
    const s = spec.series;
    const names = [...ps, ...PHASOR_SERIES_NAMES];
    const amp = compileValue(s.amp, names);
    const freq = compileValue(s.freq, names);
    const phase: Formula = s.phase === undefined ? () => 0 : compileValue(s.phase, names);
    return (env) => seriesKs(s, env, ps).map((k) => {
      const e = { ...env, k };
      return arm(freq(e), amp(e), phase(e) * DEG);
    });
  }
  const arms = (spec.phasors ?? []).map((p) => ({ freq: compileValue(p.freq, ps), amp: compileValue(p.amp, ps), phase: compileValue(p.phase, ps), label: p.label }));
  return (env) => arms.map((p) => arm(p.freq(env), p.amp(env), p.phase(env) * DEG, p.label));
}

/** The tip of the chain at time t (one turn of frequency 1 per unit of t), from `center`. */
export function phasorAt(terms: readonly PhasorTerm[], t: number, center: readonly [number, number] = [0, 0], count = terms.length): [number, number] {
  let x = center[0];
  let y = center[1];
  for (let n = 0; n < count && n < terms.length; n++) {
    const p = terms[n]!;
    const a = 2 * Math.PI * p.freq * t + p.phase;
    x += p.amp * Math.cos(a);
    y += p.amp * Math.sin(a);
  }
  return [x, y];
}

/** The lowest frequency that turns: one period of it is the window of a wave. */
export function baseFrequency(terms: readonly PhasorTerm[]): number {
  const fs = terms.map((p) => Math.abs(p.freq)).filter((f) => f > 1e-9);
  return fs.length ? Math.min(...fs) : 1;
}

/** When every arm turns at the same frequency (AC phasors), their sum is one arm: its amplitude and phase. */
export function phasorResultant(terms: readonly PhasorTerm[]): PhasorTerm | null {
  if (terms.length < 2 || terms.some((p) => Math.abs(p.freq - terms[0]!.freq) > 1e-9)) return null;
  const [x, y] = phasorAt(terms, 0);
  return { freq: terms[0]!.freq, amp: Math.hypot(x, y), phase: Math.atan2(y, x) };
}

/** A closed drawing resampled to `m` points evenly spaced along its length. */
export function resampleClosed(points: readonly (readonly [number, number])[], m = DFT_POINTS): Array<[number, number]> {
  const ring = [...points, points[0]!];
  const cum = [0];
  for (let n = 1; n < ring.length; n++) cum.push(cum[n - 1]! + Math.hypot(ring[n]![0] - ring[n - 1]![0], ring[n]![1] - ring[n - 1]![1]));
  const total = cum.at(-1)!;
  if (!(total > 0)) return Array.from({ length: m }, () => [points[0]![0], points[0]![1]]);
  const out: Array<[number, number]> = [];
  let seg = 0;
  for (let n = 0; n < m; n++) {
    const d = (n / m) * total;
    while (seg < ring.length - 2 && cum[seg + 1]! < d) seg++;
    const len = cum[seg + 1]! - cum[seg]!;
    const f = len > 0 ? (d - cum[seg]!) / len : 0;
    const a = ring[seg]!;
    const b = ring[seg + 1]!;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

/**
 * The Fourier series of a closed drawing: c_n = (1/M) Σ z_m e^{−2πinm/M} over
 * the drawing resampled by arc length, for n from −M/2 to M/2 − 1. The mean
 * (n = 0) is the centre the chain hangs from; the other arms come sorted by
 * size, largest first.
 */
export function dft(points: readonly (readonly [number, number])[], m = DFT_POINTS): { center: [number, number]; terms: PhasorTerm[] } {
  const z = resampleClosed(points, m);
  let center: [number, number] = [0, 0];
  const terms: PhasorTerm[] = [];
  for (let n = -m / 2; n < m / 2; n++) {
    let re = 0;
    let im = 0;
    for (let k = 0; k < m; k++) {
      const a = (-2 * Math.PI * n * k) / m;
      const [x, y] = z[k]!;
      re += x * Math.cos(a) - y * Math.sin(a);
      im += x * Math.sin(a) + y * Math.cos(a);
    }
    re /= m;
    im /= m;
    if (n === 0) center = [re, im];
    else terms.push({ freq: n, amp: Math.hypot(re, im), phase: Math.atan2(im, re) });
  }
  terms.sort((a, b) => b.amp - a.amp || Math.abs(a.freq) - Math.abs(b.freq));
  return { center, terms };
}

/** The fewest arms of a drawing's series that trace it within `tolerance` of its size (at least 3, at most `cap`). */
export function enoughTerms(points: readonly (readonly [number, number])[], tolerance = 0.02, cap = 48): number {
  const { center, terms } = dft(points);
  const z = resampleClosed(points);
  const xs = z.map((p) => p[0]);
  const ys = z.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
  for (let n = 3; n < Math.min(cap, terms.length); n++) {
    const worst = Math.max(...z.map((p, k) => {
      const [x, y] = phasorAt(terms, k / z.length, center, n);
      return Math.hypot(x - p[0], y - p[1]);
    }));
    if (worst <= tolerance * size) return n;
  }
  return Math.min(cap, terms.length);
}

export function checkPhasor(spec: PhasorVisual): void {
  const sources = [spec.phasors, spec.series, spec.points].filter(Boolean).length;
  if (sources !== 1) throw new Error('a phasor takes exactly one of "phasors", "series" or "points"');
  const ps = paramIds(spec.params);
  const reserved = ps.find((p) => p === 't' || p === 'k');
  if (reserved) throw new Error(`slider id ${reserved} is reserved (t is time, k the term); pick another name`);
  const check = (where: string, v: number | string | undefined, names: readonly string[]) => {
    if (v === undefined) return;
    try {
      compileValue(v, names);
    } catch (error) {
      throw new Error(`${where} "${v}": ${(error as Error).message}`);
    }
  };
  (spec.phasors ?? []).forEach((p, n) => {
    check(`phasor ${n + 1} freq`, p.freq, ps);
    check(`phasor ${n + 1} amp`, p.amp, ps);
    check(`phasor ${n + 1} phase`, p.phase, ps);
  });
  if (spec.series) {
    const names = [...ps, ...PHASOR_SERIES_NAMES];
    check('series k.to', spec.series.k.to, ps);
    check('series amp', spec.series.amp, names);
    check('series freq', spec.series.freq, names);
    check('series phase', spec.series.phase, names);
  }
  check('target', spec.target, [...ps, ...PHASOR_TARGET_NAMES]);
  if (spec.points) {
    const xs = spec.points.map((p) => p[0]);
    const ys = spec.points.map((p) => p[1]);
    if (Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys) <= 0) throw new Error('the drawing\'s points are all in one place');
  }
}
