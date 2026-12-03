import { compileValue, type Env, type ExplorableVisual } from '@brain/core';
import { useMemo } from 'react';
import { fmt, PlotCanvas, type PlotModel } from './PlotCanvas';

/** Every name an explorable's formulas can read, with derived values worked out in order. */
export function explorableEnv(spec: ExplorableVisual, env: Env): Env {
  const names = [...spec.params.map((p) => p.id), ...(spec.toggles ?? []).map((t) => t.id)];
  const out: Env = { ...env };
  for (const d of spec.derived ?? []) {
    out[d.id] = compileValue(d.expr, names)(out);
    names.push(d.id);
  }
  return out;
}

function show(v: number, digits?: number): string {
  if (!Number.isFinite(v)) return '—';
  if (digits !== undefined) return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : fmt(v);
}

/** A model with sliders: live readouts, and a chart that follows them. */
export function ExplorableFigure({ spec, env }: { spec: ExplorableVisual; env: Env }) {
  const full = useMemo(() => explorableEnv(spec, env), [spec, env]);
  const names = useMemo(() => Object.keys(full), [full]);
  const readouts = spec.readouts.map((r) => ({ ...r, value: compileValue(r.expr, names)(full) }));
  const model = useMemo<PlotModel | null>(() => {
    const chart = spec.chart;
    if (!chart) return null;
    return {
      x: [compileValue(chart.x.min, names)(full), compileValue(chart.x.max, names)(full)],
      y: [chart.y?.min, chart.y?.max],
      xLabel: chart.x.label,
      yLabel: chart.y?.label,
      curves: chart.series.map((s) => {
        const f = compileValue(s.fn, ['x', ...names]);
        return { label: s.label, f: (x: number) => f({ ...full, x }) };
      }),
      marks: (chart.marks ?? []).map((m) => ({ x: compileValue(m.x, names)(full), y: compileValue(m.y, names)(full), label: m.label })),
    };
  }, [spec, full, names]);
  return (
    <div className="vz-explorable">
      {readouts.length > 0 && (
        <dl className="vz-readouts">
          {readouts.map((r) => (
            <div key={r.label} className="vz-readout">
              <dt>{r.label}</dt>
              <dd className="mono">
                {r.unit === '$' && '$'}
                {show(r.value, r.digits)}
                {r.unit && r.unit !== '$' && <span className="vz-unit">{r.unit}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {model && <PlotCanvas model={model} resetKey={spec} />}
    </div>
  );
}
