import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export const W = 640;
export const H = 340;
const M = { l: 48, r: 18, t: 18, b: 36 };
const DASHES = ['', '6 4', '2 4', '10 4 2 4', '1 3'];

/** Round tick steps (1, 2, 5 × 10^k) for about `count` ticks. */
export function ticks(min: number, max: number, count = 6): number[] {
  const span = max - min || 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  // A step a little under the ideal keeps a range just over a round number from jumping to half as many ticks.
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw * 0.7) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export const fmt = (v: number) =>
  !Number.isFinite(v) ? '—' : Math.abs(v) >= 1e5 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(1) : String(Number(v.toFixed(Math.abs(v) >= 100 ? 0 : 3)));

export interface Curve {
  label?: string;
  /** y = f(x): sampled for the current view, traced on hover. */
  f?: (x: number) => number;
  /** Fixed points (data, or a parametric curve already sampled). */
  points?: Array<[number, number]>;
  /** Where the label sits: the end of the curve (default) or its start (parametric paths). */
  labelAt?: 'start' | 'end';
}

export interface PlotModel {
  x: [number, number];
  /** Fixed y range; when missing it is fitted once and only grows. */
  y?: [number | undefined, number | undefined];
  xLabel?: string;
  yLabel?: string;
  curves: Curve[];
  field?: { f: (x: number, y: number) => [number, number]; label?: string };
  heat?: { f: (x: number, y: number) => number; label?: string };
  marks?: Array<{ x: number; y: number; label?: string }>;
}

type View = [number, number, number, number];

function fitY(model: PlotModel): [number, number] {
  const [x0, x1] = model.x;
  const ys: number[] = [];
  for (const c of model.curves) {
    if (c.f) for (let i = 0; i <= 120; i++) ys.push(c.f(x0 + ((x1 - x0) * i) / 120));
    if (c.points) for (const [, y] of c.points) ys.push(y);
  }
  for (const m of model.marks ?? []) ys.push(m.y);
  const finite = ys.filter(Number.isFinite);
  let y0 = model.y?.[0] ?? (finite.length ? Math.min(...finite) : -1);
  let y1 = model.y?.[1] ?? (finite.length ? Math.max(...finite) : 1);
  if (y0 === y1) [y0, y1] = [y0 - 1, y1 + 1];
  const pad = (y1 - y0) * 0.08;
  return [model.y?.[0] ?? y0 - pad, model.y?.[1] ?? y1 + pad];
}

/**
 * The plotting surface shared by plot-lab and explorable charts: axes, curves,
 * a vector field, a heat map and marks, in Brain's ink. With `interactive`
 * the learner pans (drag), zooms (wheel) and traces (hover); double-click
 * goes back to the starting view.
 */
export function PlotCanvas({ model, interactive = true, resetKey }: { model: PlotModel; interactive?: boolean; resetKey?: unknown }) {
  const clip = useId();
  const svg = useRef<SVGSVGElement>(null);
  const home = useRef<View | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);

  // The y range is fitted once per spec and only grows as sliders move, so the axes hold still.
  const fitted = fitY(model);
  if (!home.current) home.current = [model.x[0], model.x[1], fitted[0], fitted[1]];
  else if (model.y?.[0] === undefined || model.y?.[1] === undefined) {
    const h = home.current;
    home.current = [model.x[0], model.x[1], Math.min(h[2], fitted[0]), Math.max(h[3], fitted[1])];
  } else home.current = [model.x[0], model.x[1], fitted[0], fitted[1]];
  useEffect(() => {
    home.current = null;
    setView(null);
  }, [resetKey]);

  const [x0, x1, y0, y1] = view ?? home.current;
  const sx = (x: number) => M.l + ((x - x0) / (x1 - x0)) * (W - M.l - M.r);
  const sy = (y: number) => H - M.b - ((y - y0) / (y1 - y0)) * (H - M.t - M.b);
  const ix = (px: number) => x0 + ((px - M.l) / (W - M.l - M.r)) * (x1 - x0);
  const iy = (py: number) => y0 + ((H - M.b - py) / (H - M.t - M.b)) * (y1 - y0);

  const paths = useMemo(
    () =>
      model.curves.map((c) => {
        const pts: Array<[number, number]> = c.points ? [...c.points] : [];
        if (c.f) for (let i = 0; i <= 320; i++) {
          const x = x0 + ((x1 - x0) * i) / 320;
          pts.push([x, c.f(x)]);
        }
        let d = '';
        let pen = false;
        const span = y1 - y0;
        for (const [x, y] of pts) {
          if (!Number.isFinite(y) || y < y0 - span * 3 || y > y1 + span * 3) {
            pen = false;
            continue;
          }
          d += `${pen ? 'L' : 'M'}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`;
          pen = true;
        }
        const inside = pts.filter(([x, y]) => Number.isFinite(y) && y >= y0 && y <= y1 && x >= x0 && x <= x1);
        return { d, last: c.labelAt === 'start' ? inside[0] : inside.at(-1) };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, x0, x1, y0, y1],
  );

  const heat = useMemo(() => {
    if (!model.heat) return null;
    const cols = 48;
    const rows = 28;
    const vals: number[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) vals.push(model.heat.f(x0 + ((c + 0.5) / cols) * (x1 - x0), y1 - ((r + 0.5) / rows) * (y1 - y0)));
    const finite = vals.filter(Number.isFinite);
    const lo = Math.min(...finite);
    const hi = Math.max(...finite);
    return { cols, rows, vals, lo, hi };
  }, [model, x0, x1, y0, y1]);

  const arrows = useMemo(() => {
    if (!model.field) return [];
    const cols = 17;
    const rows = 10;
    const raw: Array<{ x: number; y: number; dx: number; dy: number }> = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = x0 + ((c + 0.5) / cols) * (x1 - x0);
        const y = y0 + ((r + 0.5) / rows) * (y1 - y0);
        const [dx, dy] = model.field.f(x, y);
        if (Number.isFinite(dx) && Number.isFinite(dy)) raw.push({ x, y, dx: dx * ((W - M.l - M.r) / (x1 - x0)), dy: -dy * ((H - M.t - M.b) / (y1 - y0)) });
      }
    }
    const max = Math.max(1e-9, ...raw.map((a) => Math.hypot(a.dx, a.dy)));
    const cell = Math.min((W - M.l - M.r) / cols, (H - M.t - M.b) / rows) * 0.8;
    return raw.map((a) => {
      const len = Math.hypot(a.dx, a.dy);
      const k = len > 0 ? (cell * (0.35 + 0.65 * (len / max))) / len : 0;
      return { px: sx(a.x), py: sy(a.y), ux: a.dx * k, uy: a.dy * k, weight: len / max };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, x0, x1, y0, y1]);

  const toLocal = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!interactive) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toLocal(e);
    drag.current = { ...p, view: [x0, x1, y0, y1] };
  };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toLocal(e);
    if (drag.current) {
      const v = drag.current.view;
      const dx = ((p.x - drag.current.x) / (W - M.l - M.r)) * (v[1] - v[0]);
      const dy = ((p.y - drag.current.y) / (H - M.t - M.b)) * (v[3] - v[2]);
      setView([v[0] - dx, v[1] - dx, v[2] + dy, v[3] + dy]);
      return;
    }
    if (interactive && p.x >= M.l && p.x <= W - M.r && p.y >= M.t && p.y <= H - M.b) setHover({ x: ix(p.x), y: iy(p.y) });
    else setHover(null);
  };
  useEffect(() => {
    const el = svg.current;
    if (!el || !interactive) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const py = ((e.clientY - r.top) / r.height) * H;
      const [a, b, c, d] = view ?? home.current!;
      const fx = a + ((px - M.l) / (W - M.l - M.r)) * (b - a);
      const fy = c + ((H - M.b - py) / (H - M.t - M.b)) * (d - c);
      const k = Math.exp(Math.sign(e.deltaY) * 0.12);
      setView([fx - (fx - a) * k, fx + (b - fx) * k, fy - (fy - c) * k, fy + (d - fy) * k]);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [interactive, view]);

  const traced = hover === null ? [] : model.curves.map((c, i) => ({ i, y: c.f ? c.f(hover.x) : NaN })).filter((t) => Number.isFinite(t.y) && t.y >= y0 && t.y <= y1);

  return (
    // S-317: how to move it is a tooltip, not a line under every plot.
    <div className="vz-plot" title={interactive ? 'Drag to move, scroll to zoom, double-click to go back' : undefined}>
      <svg
        ref={svg}
        className="vz-svg"
        data-interactive={interactive || undefined}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Plot"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
        onPointerLeave={() => {
          drag.current = null;
          setHover(null);
        }}
        onDoubleClick={() => setView(null)}
      >
        <clipPath id={clip}>
          <rect x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} />
        </clipPath>
        {heat && (
          <g clipPath={`url(#${clip})`}>
            {heat.vals.map((v, k) => {
              const c = k % heat.cols;
              const r = Math.floor(k / heat.cols);
              const w = (W - M.l - M.r) / heat.cols;
              const h = (H - M.t - M.b) / heat.rows;
              const t = heat.hi > heat.lo && Number.isFinite(v) ? (v - heat.lo) / (heat.hi - heat.lo) : 0;
              return <rect key={k} className="vz-heat" x={M.l + c * w} y={M.t + r * h} width={w} height={h} style={{ opacity: 0.04 + 0.42 * t }} />;
            })}
          </g>
        )}
        {ticks(x0, x1).map((v) => (
          <g key={`x${v}`} className="vz-tick">
            <line x1={sx(v)} x2={sx(v)} y1={M.t} y2={H - M.b} data-zero={v === 0 || undefined} />
            <text x={sx(v)} y={H - M.b + 16}>
              {fmt(v)}
            </text>
          </g>
        ))}
        {ticks(y0, y1, 5).map((v) => (
          <g key={`y${v}`} className="vz-tick">
            <line x1={M.l} x2={W - M.r} y1={sy(v)} y2={sy(v)} data-zero={v === 0 || undefined} />
            <text x={M.l - 8} y={sy(v)} dy="0.35em" textAnchor="end">
              {fmt(v)}
            </text>
          </g>
        ))}
        {model.xLabel && (
          <text x={W - M.r} y={H - 4} className="vz-axis-label" textAnchor="end">
            {model.xLabel}
          </text>
        )}
        {model.yLabel && (
          <text x={M.l} y={M.t - 6} className="vz-axis-label" textAnchor="start">
            {model.yLabel}
          </text>
        )}
        <g clipPath={`url(#${clip})`}>
          {arrows.map((a, k) => (
            <g key={k} className="vz-arrow" style={{ opacity: 0.35 + 0.65 * a.weight }}>
              <line x1={a.px - a.ux / 2} y1={a.py - a.uy / 2} x2={a.px + a.ux / 2} y2={a.py + a.uy / 2} />
              <circle cx={a.px + a.ux / 2} cy={a.py + a.uy / 2} r={1.6} />
            </g>
          ))}
          {paths.map((p, i) => (
            <path key={i} d={p.d} className="vz-series" strokeDasharray={DASHES[i % DASHES.length]} />
          ))}
        </g>
        {(() => {
          // A label that would sit on an earlier one goes below its curve instead (§4: no overlapping text).
          const placed: number[] = [];
          return paths.map((p, i) => {
            if (!model.curves[i]!.label || !p.last) return null;
            const base = sy(p.last[1]);
            const y = placed.some((q) => Math.abs(q - (base - 8)) < 12) ? base + 16 : base - 8;
            placed.push(y);
            return (
              <text key={`l${i}`} x={Math.min(sx(p.last[0]), W - M.r) - 4} y={y} className="vz-series-label" textAnchor="end">
                {model.curves[i]!.label}
              </text>
            );
          });
        })()}
        {(model.marks ?? []).map((m, i) =>
          Number.isFinite(m.x) && Number.isFinite(m.y) && m.x >= x0 && m.x <= x1 && m.y >= y0 && m.y <= y1 ? (
            <g key={`m${i}`} className="vz-mark">
              <circle cx={sx(m.x)} cy={sy(m.y)} r={4} />
              {m.label && (
                <text x={sx(m.x) + 8} y={sy(m.y) - 8}>
                  {m.label}
                </text>
              )}
            </g>
          ) : null,
        )}
        {hover !== null && (
          <g className="vz-trace">
            <line x1={sx(hover.x)} x2={sx(hover.x)} y1={M.t} y2={H - M.b} />
            {traced.map((t) => (
              <circle key={t.i} cx={sx(hover.x)} cy={sy(t.y)} r={3.5} />
            ))}
          </g>
        )}
      </svg>
      <p className="vz-readline mono" aria-live="polite">
        {hover !== null ? (
          <>
            x = {fmt(hover.x)}
            {traced.map((t) => (
              <span key={t.i}>
                {'  ·  '}
                {model.curves[t.i]!.label ?? (traced.length > 1 ? `y${t.i + 1}` : 'y')} = {fmt(t.y)}
              </span>
            ))}
            {model.heat && (
              <span>
                {'  ·  '}
                y = {fmt(hover.y)}  ·  {model.heat.label ?? 'z'} = {fmt(model.heat.f(hover.x, hover.y))}
              </span>
            )}
          </>
        ) : (
          ' '
        )}
      </p>
    </div>
  );
}
