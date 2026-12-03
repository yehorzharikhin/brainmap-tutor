import { compileValue, labMove, labPointNames, labStart, type Env, type MiniLabVisual } from '@brain/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from './PlotCanvas';

type Place = MiniLabVisual['shapes'][number] extends infer S ? (S extends { from: infer P } ? P : never) : never;

const W = 720;

function show(v: number, digits?: number): string {
  if (!Number.isFinite(v)) return '—';
  if (digits !== undefined) return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return fmt(v);
}

/**
 * A mini-lab (S-156): a plane with points to drag, shapes built on them and
 * quantities that follow live, larger than the other visuals. Points move by
 * pointer or by the arrow keys; an optional goal says when a small task is
 * reached. Everything is the spec's own formulas; nothing a model writes runs
 * as code.
 */
export function MiniLabFigure({ spec, env }: { spec: MiniLabVisual; env: Env }) {
  const [pts, setPts] = useState<Env>(() => labStart(spec));
  const [held, setHeld] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => setPts(labStart(spec)), [spec]);

  const [x0, x1] = spec.view.x;
  const [y0, y1] = spec.view.y;
  // Tall enough to work in, short enough that the readouts, the plane and the task fit one screen.
  const H = Math.round(Math.min(420, Math.max(280, (W * (y1 - y0)) / (x1 - x0))));
  const sx = (x: number) => ((x - x0) / (x1 - x0)) * W;
  const sy = (y: number) => H - ((y - y0) / (y1 - y0)) * H;

  // Compiled once per spec: the names are fixed, only the values change while dragging.
  const compiled = useMemo(() => {
    const names = [...(spec.params ?? []).map((p) => p.id), ...labPointNames(spec)];
    const derived = (spec.derived ?? []).map((d) => {
      const f = compileValue(d.expr, [...names]);
      names.push(d.id);
      return { id: d.id, f };
    });
    const value = (v: number | string) => compileValue(v, names);
    const place = (at: Place) => (typeof at === 'string' ? { id: at } : { x: value(at[0]), y: value(at[1]) });
    return {
      derived,
      shapes: spec.shapes.map((s) => {
        switch (s.type) {
          case 'segment':
          case 'vector':
            return { s, from: place(s.from), to: place(s.to) };
          case 'line':
            return { s, from: place(s.through[0]), to: place(s.through[1]) };
          case 'circle':
            return { s, from: place(s.center), r: value(s.r) };
          case 'polygon':
            return { s, all: s.points.map(place) };
          case 'curve':
            return { s, fn: compileValue(s.fn, ['x', ...names]) };
          case 'point':
            return { s, from: { x: value(s.at[0]), y: value(s.at[1]) } };
        }
      }),
      readouts: spec.readouts.map((r) => ({ ...r, f: value(r.expr) })),
      goal: spec.goal ? value(spec.goal.expr) : null,
    };
  }, [spec]);

  const full: Env = { ...env, ...pts };
  for (const d of compiled.derived) full[d.id] = d.f(full);
  const at = (p: { id: string } | { x: (e: Env) => number; y: (e: Env) => number }): [number, number] => ('id' in p ? [full[`${p.id}x`] ?? 0, full[`${p.id}y`] ?? 0] : [p.x(full), p.y(full)]);
  const ok = (...v: number[]) => v.every(Number.isFinite);

  const move = (id: string, x: number, y: number) => {
    const next = labMove(spec, id, x, y);
    setPts((before) => ({ ...before, [`${id}x`]: next.x, [`${id}y`]: next.y }));
  };
  const fromPointer = (e: React.PointerEvent): [number, number] => {
    const box = svg.current!.getBoundingClientRect();
    return [x0 + ((e.clientX - box.left) / box.width) * (x1 - x0), y1 - ((e.clientY - box.top) / box.height) * (y1 - y0)];
  };
  const reached = compiled.goal ? compiled.goal(full) > 0 : false;
  const moved = spec.points.some((p) => pts[`${p.id}x`] !== p.x || pts[`${p.id}y`] !== p.y);

  // Grid lines on whole numbers, thinned when the view is wide.
  const every = (span: number) => (span > 40 ? 10 : span > 16 ? 2 : 1);
  const ticks = (a: number, b: number) => {
    const step = every(b - a);
    const out: number[] = [];
    for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(v);
    return out;
  };

  return (
    <div className="vz-lab">
      {(compiled.readouts.length > 0 || spec.goal) && (
        <div className="vz-lab-top">
          {compiled.readouts.length > 0 && (
            <dl className="vz-readouts">
              {compiled.readouts.map((r) => (
                <div key={r.label} className="vz-readout">
                  <dt>{r.label}</dt>
                  <dd className="mono">
                    {show(r.f(full), r.digits)}
                    {r.unit && <span className="vz-unit">{r.unit}</span>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {spec.goal && (
            <p className="vz-lab-goal" data-done={reached || undefined} role="status">
              <i aria-hidden="true" />
              <span className="vz-lab-goal-word">{reached ? 'Done' : 'Goal'}</span>
              {spec.goal.label}
              {reached && <span className="visually-hidden"> (done)</span>}
            </p>
          )}
        </div>
      )}
      <svg ref={svg} className="vz-lab-plane" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="A plane with points to drag" data-held={held ?? undefined}>
        <defs>
          <marker id="vz-lab-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" className="vz-lab-head" />
          </marker>
        </defs>
        {spec.grid && (
          <g className="vz-lab-grid">
            {ticks(x0, x1).map((v) => (
              <path key={`x${v}`} d={`M${sx(v)} 0V${H}`} />
            ))}
            {ticks(y0, y1).map((v) => (
              <path key={`y${v}`} d={`M0 ${sy(v)}H${W}`} />
            ))}
          </g>
        )}
        <g className="vz-lab-axes">
          {y0 <= 0 && y1 >= 0 && <path d={`M0 ${sy(0)}H${W}`} />}
          {x0 <= 0 && x1 >= 0 && <path d={`M${sx(0)} 0V${H}`} />}
        </g>
        {compiled.shapes.map((c, i) => {
          const s = c.s;
          const dash = s.dashed ? '5 4' : undefined;
          const label = (x: number, y: number) =>
            s.label && ok(x, y) ? (
              <text className="vz-lab-label" x={sx(x) + 10} y={sy(y) + 18}>
                {s.label}
              </text>
            ) : null;
          if ((s.type === 'segment' || s.type === 'vector') && 'to' in c && c.from && c.to) {
            const [ax, ay] = at(c.from);
            const [bx, by] = at(c.to);
            if (!ok(ax, ay, bx, by)) return null;
            return (
              <g key={i}>
                <path className="vz-lab-shape" d={`M${sx(ax)} ${sy(ay)}L${sx(bx)} ${sy(by)}`} strokeDasharray={dash} markerEnd={s.type === 'vector' ? 'url(#vz-lab-arrow)' : undefined} />
                {label((ax + bx) / 2, (ay + by) / 2)}
              </g>
            );
          }
          if (s.type === 'line' && 'to' in c && c.from && c.to) {
            const [ax, ay] = at(c.from);
            const [bx, by] = at(c.to);
            if (!ok(ax, ay, bx, by) || (ax === bx && ay === by)) return null;
            // Far past both edges of the view; the plane clips it.
            const k = (Math.abs(x1 - x0) + Math.abs(y1 - y0)) * 4 / Math.hypot(bx - ax, by - ay);
            return <path key={i} className="vz-lab-shape" d={`M${sx(ax - (bx - ax) * k)} ${sy(ay - (by - ay) * k)}L${sx(ax + (bx - ax) * k)} ${sy(ay + (by - ay) * k)}`} strokeDasharray={dash} />;
          }
          if (s.type === 'circle' && 'r' in c && c.from && c.r) {
            const [cx, cy] = at(c.from);
            const r = Math.abs(c.r(full));
            if (!ok(cx, cy, r)) return null;
            return (
              <g key={i}>
                <ellipse className="vz-lab-shape" cx={sx(cx)} cy={sy(cy)} rx={(r / (x1 - x0)) * W} ry={(r / (y1 - y0)) * H} strokeDasharray={dash} />
                {label(cx + r * 0.7, cy + r * 0.7)}
              </g>
            );
          }
          if (s.type === 'polygon' && 'all' in c && c.all) {
            const list = c.all.map(at);
            if (!list.every(([x, y]) => ok(x, y))) return null;
            return <path key={i} className="vz-lab-shape vz-lab-area" d={`${list.map(([x, y], j) => `${j ? 'L' : 'M'}${sx(x)} ${sy(y)}`).join('')}Z`} strokeDasharray={dash} />;
          }
          if (s.type === 'curve' && 'fn' in c && c.fn) {
            let d = '';
            let pen = false;
            for (let j = 0; j <= 240; j++) {
              const x = x0 + ((x1 - x0) * j) / 240;
              const y = c.fn({ ...full, x });
              // A gap where the curve is undefined or far off the plane.
              if (!Number.isFinite(y) || Math.abs(y) > 1e4) {
                pen = false;
                continue;
              }
              d += `${pen ? 'L' : 'M'}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`;
              pen = true;
            }
            return <path key={i} className="vz-lab-shape" d={d} strokeDasharray={dash} />;
          }
          if (s.type === 'point' && c.from) {
            const [px, py] = at(c.from);
            if (!ok(px, py)) return null;
            return (
              <g key={i}>
                <circle className="vz-lab-dot" cx={sx(px)} cy={sy(py)} r="3.5" />
                {label(px, py)}
              </g>
            );
          }
          return null;
        })}
        {spec.points.map((p) => {
          const x = pts[`${p.id}x`] ?? p.x;
          const y = pts[`${p.id}y`] ?? p.y;
          const step = p.snap ?? Math.max((x1 - x0) / 60, 0.05);
          return (
            <g
              key={p.id}
              className="vz-lab-handle"
              data-held={held === p.id || undefined}
              tabIndex={0}
              role="slider"
              aria-label={`Point ${p.label ?? p.id}`}
              aria-valuetext={`${fmt(x)}, ${fmt(y)}. Arrow keys move it.`}
              aria-valuenow={x}
              onPointerDown={(e) => {
                (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
                setHeld(p.id);
              }}
              onPointerMove={(e) => held === p.id && move(p.id, ...fromPointer(e))}
              onPointerUp={() => setHeld(null)}
              onPointerCancel={() => setHeld(null)}
              onKeyDown={(e) => {
                const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
                if (!d) return;
                e.preventDefault();
                move(p.id, x + d[0]! * step * (e.shiftKey ? 5 : 1), y + d[1]! * step * (e.shiftKey ? 5 : 1));
              }}
            >
              <circle className="vz-lab-hit" cx={sx(x)} cy={sy(y)} r="18" />
              <circle className="vz-lab-ring" cx={sx(x)} cy={sy(y)} r="9" />
              <circle className="vz-lab-core" cx={sx(x)} cy={sy(y)} r="4" />
              <text className="vz-lab-label vz-lab-name" x={sx(x) + 12} y={sy(y) - 10}>
                {p.label ?? p.id}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="vz-lab-foot">
        <span>Drag the points</span>
        {moved && (
          <button type="button" className="text-button" onClick={() => setPts(labStart(spec))}>
            Reset
          </button>
        )}
      </p>
    </div>
  );
}
