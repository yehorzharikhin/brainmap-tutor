import { flowColumns, solveFlow, type Env, type SystemFlowVisual } from '@brain/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from './PlotCanvas';

const W = 680;
const BOX_W = 104;
const BOX_H = 42;
const PAD = 26;

interface Box {
  id: string;
  label: string;
  note?: string;
  x: number;
  y: number;
}

function layout(spec: SystemFlowVisual): { boxes: Map<string, Box>; h: number } {
  const cols = flowColumns(spec);
  const ncol = Math.max(1, ...cols.values()) + 1;
  const perCol = new Map<number, string[]>();
  for (const n of spec.nodes) {
    const c = cols.get(n.id) ?? 0;
    perCol.set(c, [...(perCol.get(c) ?? []), n.id]);
  }
  const rows = Math.max(1, ...[...perCol.values()].map((l) => l.length));
  const h = Math.max(150, rows * 78 + 2 * PAD + (spec.groups?.length ? 22 : 0));
  const top = PAD + (spec.groups?.length ? 22 : 0);
  const boxes = new Map<string, Box>();
  for (const n of spec.nodes) {
    const c = cols.get(n.id) ?? 0;
    const list = perCol.get(c)!;
    const r = list.indexOf(n.id);
    const cx = n.x !== undefined ? n.x : ncol === 1 ? 0.5 : c / (ncol - 1);
    const cy = n.y !== undefined ? n.y : (r + 0.5) / list.length;
    boxes.set(n.id, {
      id: n.id,
      label: n.label ?? n.id,
      note: n.note,
      x: PAD + BOX_W / 2 + cx * (W - 2 * PAD - BOX_W),
      y: top + BOX_H / 2 + cy * (h - top - PAD - BOX_H),
    });
  }
  return { boxes, h };
}

/** Where the line from a box's centre towards (tx, ty) leaves the box. */
function edgePoint(b: Box, tx: number, ty: number): [number, number] {
  const dx = tx - b.x;
  const dy = ty - b.y;
  const k = Math.min(Math.abs((BOX_W / 2 + 3) / (dx || 1e-9)), Math.abs((BOX_H / 2 + 3) / (dy || 1e-9)));
  return [b.x + dx * k, b.y + dy * k];
}

/**
 * Components and the links between them, with what flows along each: live
 * throughput from the sliders, the limiting link named, moving dots whose
 * pace follows latency and whose density follows the rate. Click a link to
 * inspect it.
 */
export function SystemFlowFigure({ spec, env }: { spec: SystemFlowVisual; env: Env }) {
  const { boxes, h } = useMemo(() => layout(spec), [spec]);
  const sol = useMemo(() => solveFlow(spec, env), [spec, env]);
  const [picked, setPicked] = useState<number | null>(null);
  const [running, setRunning] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const dots = useRef<SVGGElement>(null);
  const unit = spec.unit ? ` ${spec.unit}` : '';
  const lat = spec.latencyUnit ? ` ${spec.latencyUnit}` : '';

  const segs = spec.links.map((l) => {
    const a = boxes.get(l.from)!;
    const b = boxes.get(l.to)!;
    const [x1, y1] = edgePoint(a, b.x, b.y);
    const [x2, y2] = edgePoint(b, a.x, a.y);
    return { x1, y1, x2, y2 };
  });

  // Particles: each flow's path as segments with a duration that follows latency (or length).
  const tracks = useMemo(() => {
    const maxLat = Math.max(0, ...sol.links.map((l) => l.latency));
    const maxRate = Math.max(1e-9, ...sol.flows.map((f) => f.delivered));
    return sol.flows.map((f) => {
      const parts = [];
      for (let i = 0; i + 1 < f.path.length; i++) {
        const a = boxes.get(f.path[i]!)!;
        const b = boxes.get(f.path[i + 1]!)!;
        const [x1, y1] = edgePoint(a, b.x, b.y);
        const [x2, y2] = edgePoint(b, a.x, a.y);
        const li = spec.links.findIndex((l) => (l.from === a.id && l.to === b.id) || (l.from === b.id && l.to === a.id));
        const latency = sol.links[li]?.latency ?? 0;
        const len = Math.hypot(x2 - x1, y2 - y1);
        const dur = maxLat > 0 ? 0.5 + 2.2 * (latency / maxLat) : len / 140;
        parts.push({ x1, y1, x2, y2, dur });
      }
      const total = parts.reduce((s, p) => s + p.dur, 0) || 1;
      const count = f.delivered > 0 ? Math.max(2, Math.round(2 + 8 * (f.delivered / maxRate))) : 0;
      return { parts, total, count, limited: f.limitedBy !== null };
    });
  }, [sol, boxes, spec.links]);

  useEffect(() => {
    const g = dots.current;
    if (!g) return;
    let raf = 0;
    const start = performance.now();
    const place = (now: number) => {
      const t = (now - start) / 1000;
      let k = 0;
      for (const tr of tracks) {
        for (let i = 0; i < tr.count; i++) {
          const el = g.children[k++] as SVGCircleElement | undefined;
          if (!el) continue;
          let at = ((t / tr.total + i / tr.count) % 1) * tr.total;
          const p = tr.parts.find((s) => (at -= s.dur) < 0) ?? tr.parts.at(-1)!;
          const u = 1 + at / p.dur;
          el.setAttribute('cx', (p.x1 + (p.x2 - p.x1) * u).toFixed(1));
          el.setAttribute('cy', (p.y1 + (p.y2 - p.y1) * u).toFixed(1));
        }
      }
      if (running) raf = requestAnimationFrame(place);
    };
    place(start + 400);
    if (running) raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [tracks, running]);

  const groups = (spec.groups ?? []).map((g) => {
    const members = spec.nodes.filter((n) => n.group === g.id).map((n) => boxes.get(n.id)!);
    if (!members.length) return null;
    const x0 = Math.min(...members.map((b) => b.x)) - BOX_W / 2 - 10;
    const x1 = Math.max(...members.map((b) => b.x)) + BOX_W / 2 + 10;
    const y0 = Math.min(...members.map((b) => b.y)) - BOX_H / 2 - 22;
    const y1 = Math.max(...members.map((b) => b.y)) + BOX_H / 2 + 10;
    return { ...g, x0, x1, y0, y1 };
  });

  const neck = sol.bottleneck !== null ? spec.links[sol.bottleneck]! : null;
  const inspect = picked !== null ? { link: spec.links[picked]!, state: sol.links[picked]! } : null;

  return (
    <div className="vz-flow">
      <svg className="vz-svg" viewBox={`0 0 ${W} ${h}`} role="img" aria-label={spec.title ?? 'System flow'}>
        {groups.map(
          (g) =>
            g && (
              <g key={g.id} className="vz-group">
                <rect x={g.x0} y={g.y0} width={g.x1 - g.x0} height={g.y1 - g.y0} />
                <text x={g.x0 + 8} y={g.y0 + 14}>
                  {g.label}
                </text>
              </g>
            ),
        )}
        {spec.links.map((l, i) => {
          const s = segs[i]!;
          const st = sol.links[i]!;
          const capped = Number.isFinite(st.capacity);
          const state = st.bottleneck && i === sol.bottleneck ? 'neck' : st.bottleneck ? 'full' : st.utilization >= 0.8 ? 'busy' : undefined;
          return (
            <g key={i} className="vz-link" data-state={state} data-picked={picked === i || undefined} onClick={() => setPicked(picked === i ? null : i)}>
              <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} className="vz-link-hit" />
              <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} className="vz-link-line" style={{ strokeWidth: 1.2 + 3 * Math.min(1, st.utilization) }} />
            </g>
          );
        })}
        <g ref={dots} className="vz-dots" aria-hidden="true">
          {tracks.flatMap((tr, fi) => Array.from({ length: tr.count }, (_, i) => <circle key={`${fi}-${i}`} r={2.6} data-limited={tr.limited || undefined} />))}
        </g>
        {[...boxes.values()].map((b) => (
          <g key={b.id} className="vz-box">
            <rect x={b.x - BOX_W / 2} y={b.y - BOX_H / 2} width={BOX_W} height={BOX_H} />
            <text x={b.x} y={b.note ? b.y - 4 : b.y} dy="0.35em" className="vz-box-label">
              {b.label}
            </text>
            {b.note && (
              <text x={b.x} y={b.y + 11} dy="0.35em" className="vz-box-note">
                {b.note}
              </text>
            )}
          </g>
        ))}
        {/* Labels last, over everything, with a halo: load / capacity in the spec's unit (named in the line below). */}
        {spec.links.map((l, i) => {
          const s = segs[i]!;
          const st = sol.links[i]!;
          const capped = Number.isFinite(st.capacity);
          const mx = (s.x1 + s.x2) / 2;
          const my = (s.y1 + s.y2) / 2;
          const vertical = Math.abs(s.x2 - s.x1) < Math.abs(s.y2 - s.y1);
          const text = l.label ?? (capped ? `${fmt(st.load)}/${fmt(st.capacity)}` : st.load > 0 ? fmt(st.load) : '');
          return text ? (
            <text key={i} x={mx + (vertical ? 8 : 0)} y={my + (vertical ? 4 : i % 2 ? 18 : -9)} textAnchor={vertical ? 'start' : 'middle'} className="vz-link-label" data-neck={(st.bottleneck && i === sol.bottleneck) || undefined}>
              {text}
            </text>
          ) : null;
        })}
      </svg>
      <div className="vz-flow-foot">
        <p className="vz-readline mono">
          Throughput {fmt(sol.delivered)} of {fmt(sol.demand)}
          {unit}
          {neck ? (
            <>
              {'  ·  '}
              <span className="vz-neck-word">
                limit: {boxes.get(neck.from)!.label} → {boxes.get(neck.to)!.label}
              </span>
            </>
          ) : (
            sol.demand > 0 && '  ·  nothing is full'
          )}
        </p>
        <button type="button" className="text-button" onClick={() => setRunning(!running)}>
          {running ? 'Pause flow' : 'Run flow'}
        </button>
      </div>
      {sol.flows.length > 1 && (
        <ul className="vz-flow-list mono">
          {sol.flows.map((f, i) => (
            <li key={i} data-limited={f.limitedBy !== null || undefined}>
              <span>{f.label ?? f.path.map((id) => boxes.get(id)!.label).join(' → ')}</span>
              <span>
                {fmt(f.delivered)} of {fmt(f.demand)}
                {unit}
                {f.latency > 0 && ` · ${fmt(f.latency)}${lat}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {inspect && (
        <dl className="vz-inspect mono" aria-label="Link">
          <div>
            <dt>Link</dt>
            <dd>
              {boxes.get(inspect.link.from)!.label} → {boxes.get(inspect.link.to)!.label}
            </dd>
          </div>
          <div>
            <dt>Capacity</dt>
            <dd>{Number.isFinite(inspect.state.capacity) ? `${fmt(inspect.state.capacity)}${unit}` : 'no limit'}</dd>
          </div>
          <div>
            <dt>Carrying</dt>
            <dd>
              {fmt(inspect.state.load)}
              {unit}
              {Number.isFinite(inspect.state.capacity) && ` · ${Math.round(inspect.state.utilization * 100)}% full`}
            </dd>
          </div>
          {inspect.state.latency > 0 && (
            <div>
              <dt>Latency</dt>
              <dd>
                {fmt(inspect.state.latency)}
                {lat}
              </dd>
            </div>
          )}
          <div>
            <dt>Flows</dt>
            <dd>{inspect.state.flows.map((fi) => sol.flows[fi]!.label ?? `flow ${fi + 1}`).join(', ') || 'none'}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
