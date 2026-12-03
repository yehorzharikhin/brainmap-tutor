import { compileMatrices, expMatrix, fixed, MATRIX_MAX_NUMBERS, MATRIX_RESULT, matmulTerms, matrixDigits, matrixResult, matrixSteps, rowSums, type Env, type Matrix, type MatrixStep, type MatrixViewVisual } from '@brain/core';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { css, inkOn, mix, readColours, useThemeTick, type Rgb } from './colour';

type Scale = 'seq' | 'div' | 'none';
type Cell = [number, number];

/** One grid as drawn: its numbers, how they are coloured, and what is lit. */
interface Grid {
  key: string;
  name: string;
  values: Matrix;
  rowLabels?: string[];
  colLabels?: string[];
  scale: Scale;
  numbers: boolean;
  /** A fixed colour range (a softmax's 0 to 1), else the values' own. */
  range?: [number, number];
  /** A last column of row sums (a softmax). */
  sums?: number[];
  /** How a value is written. */
  format: (v: number) => string;
  /** Cells left blank (a product not yet stepped to). */
  blank?: (i: number, j: number) => boolean;
  /** The widest number it will ever show, in characters (a softmax keeps its width through its stages). */
  chars?: number;
}

/** What is lit in each grid; anything not lit in a grid with lights is dimmed. */
type Lights = Record<string, { rows?: number[]; cols?: number[]; cells?: Cell[]; reads?: Cell[] } | undefined>;

const TOKENS = ['surface', 'ink', 'bg', 'accent', 'mv-neg', 'mv-pos'] as const;
const MONO_CH = 7.3;
const LABEL_MAX = 8;
const short = (s: string) => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
/** An exponential in at most five characters, so the cells keep their width from step to step ("5.8k", "786", "28.0", "1.95"). */
function sig(v: number, d: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return v.toExponential(0).replace('e+', 'e');
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  if (a >= 100) return fixed(v, 0);
  if (a >= 10) return fixed(v, 1);
  return fixed(v, d);
}

function extent(values: Matrix, range?: [number, number]): [number, number] {
  if (range) return range;
  const all = values.flat().filter(Number.isFinite);
  return all.length ? [Math.min(...all), Math.max(...all)] : [0, 1];
}

/**
 * 8C: matrices as grids of numbers and colour (Jay Alammar's attention grids,
 * Falk's scheme for a product). A product sits with B above and A to the left
 * of C, so row i of A and column j of B meet at C[i][j]: pointing at a cell
 * of C (or stepping to it) lights them and dims the rest; the caption writes
 * the sum out. A softmax walks raw → exp → ÷ row sum with the row sums beside
 * it. Colours come from the theme's tokens, mixed in OKLab: paper to the
 * accent for a sequential scale, two colour-blind-safe hues either side of a
 * blank zero for a diverging one; each number takes the ink that reads on
 * its cell.
 */
export function MatrixViewFigure({ spec, step, env }: { spec: MatrixViewVisual; step: number; env: Env }) {
  const evaluate = useMemo(() => compileMatrices(spec), [spec]);
  const values = useMemo(() => evaluate(env), [evaluate, env]);
  const result = useMemo(() => matrixResult(spec, values, env), [spec, values, env]);
  const steps = useMemo(() => matrixSteps(spec), [spec]);
  const current: MatrixStep | undefined = steps[step];
  const [hover, setHover] = useState<{ grid: string; i: number; j: number } | null>(null);
  // The hint stands until the learner has pointed at a cell or stepped; the line keeps its height.
  const touched = useRef(false);
  if (hover || step >= 0) touched.current = true;
  const op = spec.op && spec.op.type !== 'none' ? spec.op : undefined;

  // Sized to the column it sits in: cells shrink to fit, numbers give way to colour when they no longer fit.
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setWidth(el.clientWidth || 640);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tick = useThemeTick();
  const [colours, setColours] = useState<Record<(typeof TOKENS)[number], Rgb> | null>(null);
  // Read before the first paint, so the cells never flash uncoloured.
  useLayoutEffect(() => {
    if (root.current) setColours(readColours(root.current, TOKENS));
  }, [tick]);

  const byId = (id: string) => spec.matrices.find((m) => m.id === id);
  const digits = matrixDigits(spec, [...Object.values(values), ...(result && op?.type !== 'softmax-rows' ? [result] : [])]);
  const grid = (id: string): Grid => {
    const m = byId(id)!;
    const big = m.rows.length > MATRIX_MAX_NUMBERS || (m.rows[0]?.length ?? 0) > MATRIX_MAX_NUMBERS;
    return {
      key: id,
      name: m.label ?? id,
      values: values[id]!,
      rowLabels: m.rowLabels,
      colLabels: m.colLabels,
      // A diverging scale with nothing below zero is a sequential one (no unused blue half, no "0 blank").
      scale: big && m.scale === 'none' ? 'seq' : m.scale === 'div' && !values[id]!.flat().some((v) => v < 0) ? 'seq' : m.scale,
      numbers: m.show !== 'color' && !big,
      format: (v) => fixed(v, digits),
    };
  };

  // ----- the grids and what is lit, per op -----
  const grids: Record<string, Grid> = {};
  const lights: Lights = {};
  let readout: string | null = null;
  /** The result's name for the hint, whatever stage it shows. */
  let resultName = '';
  let layout: 'falk' | 'flow' | 'row' = 'row';

  if (op?.type === 'matmul' && result) {
    layout = 'falk';
    const A = grid(op.a);
    const B = grid(op.b!);
    const p = result[0]?.length ?? 0;
    const tooBig = result.length > MATRIX_MAX_NUMBERS || p > MATRIX_MAX_NUMBERS;
    const C: Grid = { key: MATRIX_RESULT, name: op.label ?? `${A.name}${B.name}`, values: result, rowLabels: A.rowLabels, colLabels: B.colLabels, scale: byId(op.a)!.scale === 'none' && !tooBig ? 'none' : 'seq', numbers: (A.numbers || B.numbers) && !tooBig, format: A.format };
    if (current?.type === 'cell') C.blank = (i, j) => i * p + j > current.i * p + current.j;
    if (current?.type === 'row') C.blank = (i) => i > current.i;
    grids.A = A;
    grids.B = B;
    grids.C = C;
    const focus = hover?.grid === MATRIX_RESULT ? { i: hover.i, j: hover.j } : current?.type === 'cell' ? { i: current.i, j: current.j } : current?.type === 'row' ? { i: current.i, j: -1 } : null;
    if (focus) {
      lights[op.a] = { rows: [focus.i] };
      lights[op.b!] = focus.j >= 0 ? { cols: [focus.j] } : undefined;
      lights[MATRIX_RESULT] = focus.j >= 0 ? { cells: [[focus.i, focus.j]] } : { rows: [focus.i] };
      if (hover && focus.j >= 0) readout = `${C.name}[${focus.i + 1}][${focus.j + 1}] = ${matmulTerms(A.values, B.values, focus.i, focus.j, digits)}`;
    }
  } else if (op && result) {
    layout = 'flow';
    const A = grid(op.a);
    grids.A = A;
    const name = op.label ?? (op.type === 'softmax-rows' ? `softmax(${A.name})` : op.type === 'transpose' ? `${A.name}ᵀ` : `${A.name} scaled`);
    resultName = name;
    if (op.type === 'softmax-rows') {
      const phase = current?.type === 'softmax' ? current.phase : 2;
      const shown = phase === 0 ? A.values : phase === 1 ? expMatrix(A.values) : result;
      const d = Math.max(2, spec.digits ?? 2);
      const exp = expMatrix(A.values);
      const chars = Math.max(...[A.values, exp, result].flatMap((m, k) => [...m.flat(), ...rowSums(m)].map((v) => (k === 1 ? sig(v, d) : fixed(v, d)).length)));
      grids.R = { key: MATRIX_RESULT, name: phase === 0 ? `${name}: raw` : phase === 1 ? `exp(${A.name})` : name, values: shown, rowLabels: A.rowLabels, colLabels: A.colLabels, scale: phase === 0 ? A.scale : 'seq', range: phase === 2 ? [0, 1] : undefined, numbers: A.numbers, sums: rowSums(shown), format: (v) => (phase === 1 ? sig(v, d) : fixed(v, d)), chars };
      if (hover?.grid === MATRIX_RESULT) {
        lights[op.a] = { rows: [hover.i] };
        lights[MATRIX_RESULT] = { cells: [[hover.i, hover.j]] };
        const s = A.values[hover.i]?.[hover.j] ?? 0;
        const sum = rowSums(exp)[hover.i] ?? 1;
        readout = `${A.rowLabels?.[hover.i] ?? `row ${hover.i + 1}`} → ${A.colLabels?.[hover.j] ?? `column ${hover.j + 1}`}: e^${fixed(s, d)} ÷ ${sig(sum, d)} = ${fixed(Math.exp(s) / sum, d)}`;
      }
    } else {
      grids.R = { key: MATRIX_RESULT, name, values: result, rowLabels: op.type === 'transpose' ? A.colLabels : A.rowLabels, colLabels: op.type === 'transpose' ? A.rowLabels : A.colLabels, scale: A.scale, numbers: A.numbers, format: A.format };
      if (hover?.grid === MATRIX_RESULT) {
        lights[op.a] = { cells: [op.type === 'transpose' ? [hover.j, hover.i] : [hover.i, hover.j]] };
        lights[MATRIX_RESULT] = { cells: [[hover.i, hover.j]] };
      }
    }
    // Other matrices stand after the flow.
    for (const m of spec.matrices) if (m.id !== op.a) grids[m.id] = grid(m.id);
  } else {
    for (const m of spec.matrices) grids[m.id] = grid(m.id);
  }

  if (current?.type === 'light') {
    const [first, ...rest] = current.cells;
    lights[current.m] = { rows: current.rows, cols: current.cols, cells: first ? [first] : [], reads: rest };
  }
  if (!readout && hover) {
    const g = Object.values(grids).find((x) => x.key === hover.grid);
    const v = g?.values[hover.i]?.[hover.j];
    if (g && v !== undefined) readout = `${g.name}, ${g.rowLabels?.[hover.i] ?? `row ${hover.i + 1}`}, ${g.colLabels?.[hover.j] ?? `column ${hover.j + 1}`}: ${g.format(v)}`;
  }

  // ----- sizes: every grid shares one cell size, so a product's rows and columns line up -----
  const list = Object.values(grids);
  const labelW = (g: Grid) => (g.rowLabels?.length ? Math.min(LABEL_MAX, Math.max(...g.rowLabels.map((l) => l.length))) * MONO_CH + 10 : 0);
  const widest = Math.max(1, ...list.filter((g) => g.numbers).flatMap((g) => [g.chars ?? 0, ...g.values.flat().map((v) => g.format(v).length), ...(g.sums ?? []).map((v) => g.format(v).length)]));
  const anyNumbers = list.some((g) => g.numbers);
  const cellMax = anyNumbers ? Math.max(30, Math.round(widest * MONO_CH + 12)) : 26;
  const cols = (g: Grid) => (g.values[0]?.length ?? 0) + (g.sums ? 1 : 0);
  const need = Math.round(widest * MONO_CH + 6);
  const fit = (cells: number, fixed: number) => Math.floor((width - fixed) / Math.max(1, cells));
  let cell: number;
  if (layout === 'falk') cell = fit(cols(grids.A!) + cols(grids.C!), labelW(grids.A!) + 52);
  else {
    const labels = list.reduce((n, g) => n + (layout === 'flow' && g === grids.R && spec.op?.type !== 'transpose' ? 0 : labelW(g)), 0);
    cell = fit(list.reduce((n, g) => n + cols(g), 0), labels + 34 * list.length + (layout === 'flow' ? 72 : 0));
    // Too tight for the numbers in one row: the matrices wrap, one under the other, and each gets the whole width.
    if (cell < need && list.length > 1) cell = fit(Math.max(...list.map(cols)), Math.max(...list.map(labelW)) + 12);
  }
  // Plain numbers (no colour to fall back on) keep their width; the figure scrolls sideways before they are lost.
  const plain = list.some((g) => g.scale === 'none' && g.numbers);
  cell = Math.max(plain ? need : 12, Math.min(cellMax, cell));
  const showNumbers = cell >= need;

  const paint = (g: Grid) => {
    if (!colours || g.scale === 'none') return () => null;
    const [lo, hi] = extent(g.values, g.range);
    const paper = colours.surface;
    const top = 0.88;
    return (v: number): { bg: Rgb; ink: Rgb } => {
      let ground: Rgb;
      if (g.scale === 'div') {
        const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
        const t = Math.max(-1, Math.min(1, v / m));
        ground = mix(paper, t < 0 ? colours['mv-neg'] : colours['mv-pos'], Math.abs(t) * top);
      } else {
        const t = hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : 0;
        ground = mix(paper, colours.accent, t * top);
      }
      return { bg: ground, ink: inkOn(ground, colours.ink, colours.bg) };
    };
  };

  const draw = (g: Grid, opts: { labels?: 'left' | 'none'; header?: boolean } = {}) => (
    <MatrixGrid key={g.key} grid={g} paint={paint(g)} cell={cell} numbers={g.numbers && showNumbers} light={lights[g.key]} rowLabels={opts.labels !== 'none'} header={opts.header !== false} hover={hover?.grid === g.key ? hover : null} onHover={(i, j) => setHover(i < 0 ? null : { grid: g.key, i, j })} />
  );

  // A key only where the colour carries what the numbers do not: no numbers shown, or a signed (diverging) scale.
  const legend = list.filter((g) => g.scale !== 'none' && colours && (!(g.numbers && showNumbers) || g.scale === 'div')).map((g) => <Legend key={g.key} grid={g} paint={paint(g)} />);

  return (
    <div className="vz-mv" ref={root} data-layout={layout} style={{ '--mv-cell': `${cell}px` } as CSSProperties} onPointerLeave={() => setHover(null)}>
      {layout === 'falk' ? (
        <div className="vz-mv-falk">
          <div className="vz-mv-corner" aria-hidden="true">
            <span className="mono">{grids.A!.name} × {grids.B!.name}</span>
          </div>
          {draw(grids.B!, { labels: 'none' })}
          {draw(grids.A!, { header: false })}
          {draw(grids.C!, { labels: 'none', header: false })}
        </div>
      ) : layout === 'flow' ? (
        <div className="vz-mv-flow">
          {draw(grids.A!)}
          <span className="vz-mv-arrow" aria-hidden="true">
            <span>{spec.op!.type === 'softmax-rows' ? 'softmax by row' : spec.op!.type === 'transpose' ? 'transpose' : 'scale'}</span>
          </span>
          {draw(grids.R!, { labels: spec.op!.type === 'transpose' ? 'left' : 'none' })}
          {list.filter((g) => g !== grids.A && g !== grids.R).map((g) => draw(g))}
        </div>
      ) : (
        <div className="vz-mv-row">{list.map((g) => draw(g))}</div>
      )}
      {legend.length > 0 && <div className="vz-mv-legends">{legend}</div>}
      <p className="vz-readline mono vz-mv-read" aria-live="polite">
        {readout ?? (!touched.current && (op?.type === 'matmul' || op?.type === 'softmax-rows') ? <span className="vz-mv-hint">Choose a cell of {op.type === 'matmul' ? grids.C!.name : resultName} to see where it comes from.</span> : ' ')}
      </p>
    </div>
  );
}

/** One matrix: its name, column labels (turned when long), row labels, cells, brackets. */
function MatrixGrid({ grid: g, paint, cell, numbers, light, rowLabels, header, hover, onHover }: { grid: Grid; paint: (v: number) => { bg: Rgb; ink: Rgb } | null; cell: number; numbers: boolean; light?: Lights[string]; rowLabels: boolean; header: boolean; hover: { i: number; j: number } | null; onHover: (i: number, j: number) => void }) {
  const rows = g.values.length;
  const cols = g.values[0]?.length ?? 0;
  const labels = rowLabels && g.rowLabels?.length ? g.rowLabels : null;
  const heads = header && g.colLabels?.length ? g.colLabels : null;
  const longest = heads ? Math.max(...heads.map((h) => short(h).length)) : 0;
  const turned = heads ? longest * MONO_CH > cell - 4 : false;
  const lit = (i: number, j: number) => Boolean(light?.rows?.includes(i) || light?.cols?.includes(j) || light?.cells?.some(([r, c]) => r === i && c === j));
  const now = (i: number, j: number) => Boolean(light?.cells?.some(([r, c]) => r === i && c === j));
  const col0 = labels ? 2 : 1;
  const row0 = heads ? 2 : 1;
  const read = (i: number, j: number) => Boolean(light?.reads?.some(([r, c]) => r === i && c === j));
  const dimming = Boolean(light && (light.rows?.length || light.cols?.length || light.cells?.length));
  const move = (di: number, dj: number) => {
    const at = hover ?? { i: 0, j: 0 };
    onHover(Math.max(0, Math.min(rows - 1, at.i + di)), Math.max(0, Math.min(cols - 1, at.j + dj)));
  };
  return (
    <section className="vz-mv-m" aria-label={g.name}>
      <p className="vz-mv-name" title={g.name}>
        {g.name}
        <span className="vz-mv-dim mono">
          {rows}×{cols}
        </span>
      </p>
      <div
        className="vz-mv-grid"
        role="grid"
        aria-label={`${g.name}, ${rows} by ${cols}`}
        tabIndex={0}
        data-turned={turned || undefined}
        data-labels={labels ? '' : undefined}
        style={{ gridTemplateColumns: `${labels ? 'auto ' : ''}repeat(${cols}, var(--mv-cell))${g.sums ? ' var(--mv-cell)' : ''}`, gridTemplateRows: `${heads ? 'auto ' : ''}repeat(${rows}, var(--mv-cell-h, var(--mv-cell)))` } as CSSProperties}
        onKeyDown={(e) => {
          const d = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
          if (!d) return;
          e.preventDefault();
          move(d[0]!, d[1]!);
        }}
        onFocus={() => !hover && onHover(0, 0)}
        onBlur={() => onHover(-1, -1)}
      >
        {heads && (
          <div className="vz-mv-heads" role="row">
            {labels && <span className="vz-mv-corner-cell" aria-hidden="true" />}
            {Array.from({ length: cols }, (_, j) => (
              <span key={j} role="columnheader" className="vz-mv-head" title={heads[j]}>
                {heads[j] !== undefined ? short(heads[j]!) : ''}
              </span>
            ))}
            {g.sums && (
              <span role="columnheader" className="vz-mv-head vz-mv-sumhead" title="row sum">
                Σ
              </span>
            )}
          </div>
        )}
        {g.values.map((row, i) => (
          <div key={i} role="row" className="vz-mv-r">
            {labels && (
              <span role="rowheader" className="vz-mv-label" title={labels[i]}>
                {labels[i] !== undefined ? short(labels[i]!) : ''}
              </span>
            )}
            {row.map((v, j) => {
              const blank = g.blank?.(i, j) && !(hover?.i === i && hover.j === j);
              const look = blank ? null : paint(v);
              return (
                <span
                  key={j}
                  role="gridcell"
                  className="vz-mv-c"
                  data-lit={now(i, j) || undefined}
                  data-read={read(i, j) || undefined}
                  data-dim={(dimming && !lit(i, j) && !read(i, j)) || undefined}
                  data-blank={blank || undefined}
                  data-fill={look ? '' : undefined}
                  data-hover={(hover?.i === i && hover.j === j) || undefined}
                  aria-label={`${g.rowLabels?.[i] ?? `row ${i + 1}`}, ${g.colLabels?.[j] ?? `column ${j + 1}`}: ${blank ? 'not yet' : g.format(v)}`}
                  style={look ? { background: css(look.bg), color: css(look.ink) } : undefined}
                  onPointerEnter={() => onHover(i, j)}
                >
                  {numbers && !blank ? g.format(v) : ''}
                </span>
              );
            })}
            {g.sums && (
              <span role="gridcell" className="vz-mv-c vz-mv-sum" data-dim={(dimming && !light?.rows?.includes(i) && !light?.cells?.some(([r]) => r === i)) || undefined}>
                {g.format(g.sums[i] ?? 0)}
              </span>
            )}
          </div>
        ))}
        {/* A lit row or column is one band (matrixmultiplication.xyz), not a box per cell. */}
        {(light?.rows ?? []).map((i) => (
          <span key={`r${i}`} className="vz-mv-band" aria-hidden="true" style={{ gridColumn: `${col0} / span ${cols}`, gridRow: `${row0 + i} / span 1` }} />
        ))}
        {(light?.cols ?? []).map((j) => (
          <span key={`c${j}`} className="vz-mv-band" aria-hidden="true" style={{ gridColumn: `${col0 + j} / span 1`, gridRow: `${row0} / span ${rows}` }} />
        ))}
        <span className="vz-mv-bracket" aria-hidden="true" style={{ gridColumn: `${labels ? 2 : 1} / span ${cols}`, gridRow: `${heads ? 2 : 1} / span ${rows}` }} />
      </div>
    </section>
  );
}

/** A small min-to-max key: the ramp and its ends (zero in the middle of a diverging one). */
function Legend({ grid: g, paint }: { grid: Grid; paint: (v: number) => { bg: Rgb } | null }) {
  const [lo, hi] = extent(g.values, g.range);
  const m = Math.max(Math.abs(lo), Math.abs(hi));
  const [a, b] = g.scale === 'div' ? [-m, m] : [lo, hi];
  const stops = Array.from({ length: 9 }, (_, k) => {
    const c = paint(a + ((b - a) * k) / 8);
    return c ? `${css(c.bg)} ${(k / 8) * 100}%` : 'transparent';
  });
  const label = (v: number) => (g.range ? fixed(v, 0) : g.format(v));
  return (
    <p className="vz-mv-legend">
      <span className="vz-mv-legend-name">{g.name}</span>
      <span className="mono">{label(a)}</span>
      <span className="vz-mv-ramp" style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }} aria-hidden="true" />
      <span className="mono">{label(b)}</span>
      {g.scale === 'div' && <span className="vz-mv-zero mono">0 blank</span>}
    </p>
  );
}
