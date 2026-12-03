import { compileValue, type Env, type PlotLabVisual } from '@brain/core';
import { useMemo } from 'react';
import { PlotCanvas, type PlotModel } from './PlotCanvas';

/** Functions, curves, fields and heat maps with sliders; pan, zoom and trace. */
export function PlotLabFigure({ spec, env }: { spec: PlotLabVisual; env: Env }) {
  const model = useMemo<PlotModel>(() => {
    const ps = (spec.params ?? []).map((p) => p.id);
    const curves = spec.series.map((s) => {
      if (s.fn) {
        const f = compileValue(s.fn, ['x', ...ps]);
        return { label: s.label, f: (x: number) => f({ ...env, x }) };
      }
      if (s.parametric) {
        const fx = compileValue(s.parametric.x, ['t', ...ps]);
        const fy = compileValue(s.parametric.y, ['t', ...ps]);
        const [t0, t1] = s.parametric.t;
        const points: Array<[number, number]> = [];
        for (let i = 0; i <= 400; i++) {
          const t = t0 + ((t1 - t0) * i) / 400;
          points.push([fx({ ...env, t }), fy({ ...env, t })]);
        }
        return { label: s.label, points, labelAt: 'start' as const };
      }
      return { label: s.label, points: [...(s.points ?? [])].sort((a, b) => a[0] - b[0]) };
    });
    const field = spec.field
      ? (() => {
          const dx = compileValue(spec.field.dx, ['x', 'y', ...ps]);
          const dy = compileValue(spec.field.dy, ['x', 'y', ...ps]);
          return { label: spec.field.label, f: (x: number, y: number): [number, number] => [dx({ ...env, x, y }), dy({ ...env, x, y })] };
        })()
      : undefined;
    const heat = spec.heat
      ? (() => {
          const z = compileValue(spec.heat.fn, ['x', 'y', ...ps]);
          return { label: spec.heat.label, f: (x: number, y: number) => z({ ...env, x, y }) };
        })()
      : undefined;
    // A field or heat map with no y range uses the x range, so the plane is not squashed.
    const yRange: [number | undefined, number | undefined] = [spec.y?.min ?? (field || heat ? spec.x.min : undefined), spec.y?.max ?? (field || heat ? spec.x.max : undefined)];
    return {
      x: [spec.x.min, spec.x.max],
      y: yRange,
      xLabel: spec.x.label,
      yLabel: spec.y?.label,
      curves,
      field,
      heat,
      marks: (spec.marks ?? []).map((m) => ({ x: compileValue(m.x, ps)(env), y: compileValue(m.y, ps)(env), label: m.label })),
    };
  }, [spec, env]);
  return <PlotCanvas model={model} resetKey={spec} />;
}
