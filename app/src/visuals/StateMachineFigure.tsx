import { runMachine, type StateMachineVisual } from '@brain/core';
import { useId, useMemo } from 'react';

const W = 640;
const R = 27;
/** Short names fit a circle; longer ones (ESTABLISHED) get a box sized to them. */
const boxWidth = (name: string) => (name.length > 5 ? Math.max(2 * R, name.length * 7.2 + 20) : 0);
const HALF_H = R * 0.8;

interface Pt {
  x: number;
  y: number;
}

/** States on a ring unless placed; the start state at the left. Many states get a taller ring. */
function layout(spec: StateMachineVisual): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const H = spec.states.length > 6 ? 470 : 360;
  const pad = R + 34;
  const widest = Math.max(2 * R, ...spec.states.map((s) => boxWidth(s.label ?? s.id)));
  if (spec.states.every((s) => s.x !== undefined && s.y !== undefined)) {
    for (const s of spec.states) out.set(s.id, { x: pad + s.x! * (W - 2 * pad), y: pad + s.y! * (H - 2 * pad) });
    return out;
  }
  const start = spec.start ?? spec.states[0]!.id;
  const order = [spec.states.find((s) => s.id === start)!, ...spec.states.filter((s) => s.id !== start)];
  const n = order.length;
  order.forEach((s, i) => {
    const a = Math.PI + (2 * Math.PI * i) / n;
    out.set(s.id, n === 1 ? { x: W / 2, y: H / 2 } : { x: W / 2 + Math.cos(a) * (W / 2 - widest / 2 - 60), y: H / 2 + Math.sin(a) * (H / 2 - pad - 34) });
  });
  return out;
}

/** How far from a state's centre a ray in direction (ux, uy) leaves its circle or box. */
function edgeOf(width: number, ux: number, uy: number): number {
  if (!width) return R;
  return Math.min(Math.abs(ux) > 1e-6 ? width / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? HALF_H / Math.abs(uy) : Infinity);
}

interface Label {
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  text: string;
  full: string;
  on: boolean;
}

/** A label beside a point, pushed along `n` and anchored so it grows away from the line. */
function besideLine(px: number, py: number, nx: number, ny: number, gap: number): Pick<Label, 'x' | 'y' | 'anchor'> {
  const anchor = Math.abs(nx) > 0.45 ? (nx > 0 ? 'start' : 'end') : 'middle';
  return { x: px + nx * gap, y: py + ny * gap + (anchor === 'middle' ? (ny > 0 ? 6 : -2) : 0), anchor };
}

/**
 * A state machine run on its input (5D): states as circles or boxes
 * (accepting ones outlined twice), transitions as labelled arrows, the input
 * as a tape (or, for long events, a sequence) with the one being read, and
 * the verdict at the end.
 */
export function StateMachineFigure({ spec, step }: { spec: StateMachineVisual; step: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const arrow = `vz-sm-arrow-${uid}`;
  const arrowOn = `vz-sm-arrow-on-${uid}`;
  const pos = useMemo(() => layout(spec), [spec]);
  const run = useMemo(() => runMachine(spec), [spec]);
  const input = spec.input ?? [];
  const at = run.states[step + 1] ?? run.states[0]!;
  const taken = step >= 0 ? (run.taken[step] ?? null) : null;
  const stuck = run.stuck !== null && step >= run.stuck;
  const done = step === input.length - 1;
  // A busy machine names each arrow by its event; the action shows on hover.
  const busy = spec.transitions.length > 6;
  const short = (label: string) => (busy ? label.split(' / ')[0]!.trim() : label);
  const start = spec.start ?? spec.states[0]!.id;
  const widthOf = useMemo(() => new Map(spec.states.map((s) => [s.id, boxWidth(s.label ?? s.id)])), [spec.states]);

  const drawing = useMemo(() => {
    const centre = { x: 0, y: 0 };
    for (const p of pos.values()) {
      centre.x += p.x / pos.size;
      centre.y += p.y / pos.size;
    }
    // Parallel transitions between the same two states share one arrow with joined labels.
    const byPair = new Map<string, { from: string; to: string; labels: string[]; indices: number[] }>();
    spec.transitions.forEach((t, i) => {
      const key = `${t.from}|${t.to}`;
      const a = byPair.get(key) ?? { from: t.from, to: t.to, labels: [], indices: [] };
      a.labels.push(t.on);
      a.indices.push(i);
      byPair.set(key, a);
    });
    const paths: { key: string; d: string; indices: number[] }[] = [];
    const labels: (Omit<Label, 'on'> & { indices: number[] })[] = [];
    const extents: Pt[] = [];
    for (const a of byPair.values()) {
      const p = pos.get(a.from)!;
      const q = pos.get(a.to)!;
      const text = a.labels.map(short).join(', ');
      const full = a.labels.join(', ');
      if (a.from === a.to) {
        // The loop points away from the middle, where the other arrows run; on the start state it turns up, clear of the start arrow.
        let ang = Math.hypot(p.x - centre.x, p.y - centre.y) < 1 ? -Math.PI / 2 : Math.atan2(p.y - centre.y, p.x - centre.x);
        if (a.from === start) ang -= Math.PI / 3;
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const px = -uy;
        const py = ux;
        const r0 = edgeOf(widthOf.get(a.from) ?? 0, ux, uy);
        const far = r0 + 44;
        const d = `M${p.x + ux * r0 + px * 10} ${p.y + uy * r0 + py * 10} C ${p.x + ux * far + px * 26} ${p.y + uy * far + py * 26}, ${p.x + ux * far - px * 26} ${p.y + uy * far - py * 26}, ${p.x + ux * r0 - px * 10} ${p.y + uy * r0 - py * 10}`;
        paths.push({ key: `${a.from}|${a.to}`, d, indices: a.indices });
        labels.push({ ...besideLine(p.x + ux * (far - 8), p.y + uy * (far - 8), ux, uy, 10), text, full, indices: a.indices });
        extents.push({ x: p.x + ux * (far + 30), y: p.y + uy * (far + 20) });
        continue;
      }
      // Two-way pairs bend apart so both arrows read.
      const back = byPair.has(`${a.to}|${a.from}`);
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const ux = (q.x - p.x) / len;
      const uy = (q.y - p.y) / len;
      const nx = -uy;
      const ny = ux;
      const off = back ? 6 : 0;
      const rFrom = edgeOf(widthOf.get(a.from) ?? 0, ux, uy);
      const rTo = edgeOf(widthOf.get(a.to) ?? 0, ux, uy);
      const sx = p.x + ux * rFrom + nx * off;
      const sy = p.y + uy * rFrom + ny * off;
      const ex = q.x - ux * (rTo + 2) + nx * off;
      const ey = q.y - uy * (rTo + 2) + ny * off;
      const bend = back ? 26 : 0;
      const mx = (sx + ex) / 2 + nx * bend;
      const my = (sy + ey) / 2 + ny * bend;
      paths.push({ key: `${a.from}|${a.to}`, d: back ? `M${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}` : `M${sx} ${sy} L ${ex} ${ey}`, indices: a.indices });
      // The label sits at the visible line's middle, on the bend's outside, or away from the figure's middle.
      const cx = back ? (sx + 2 * mx + ex) / 4 : (sx + ex) / 2;
      const cy = back ? (sy + 2 * my + ey) / 4 : (sy + ey) / 2;
      const away = (cx - centre.x) * nx + (cy - centre.y) * ny >= 0 ? 1 : -1;
      const side = back ? 1 : away;
      labels.push({ ...besideLine(cx, cy, nx * side, ny * side, 8), text, full, indices: a.indices });
    }
    // The frame fits what is drawn, with room for labels.
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [id, p] of pos) {
      const w = (widthOf.get(id) || 2 * R) / 2;
      xs.push(p.x - w - (id === start ? 36 : 0), p.x + w);
      ys.push(p.y - R, p.y + R);
    }
    for (const e of extents) {
      xs.push(e.x);
      ys.push(e.y);
    }
    for (const l of labels) {
      const w = l.text.length * 6.4;
      xs.push(l.anchor === 'end' ? l.x - w : l.anchor === 'middle' ? l.x - w / 2 : l.x, l.anchor === 'start' ? l.x + w : l.anchor === 'middle' ? l.x + w / 2 : l.x);
      ys.push(l.y - 10, l.y + 6);
    }
    const x0 = Math.min(...xs) - 12;
    const y0 = Math.min(...ys) - 12;
    const vb = { x: x0, y: y0, w: Math.max(...xs) + 12 - x0, h: Math.max(...ys) + 12 - y0 };
    return { paths, labels, vb };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, pos, widthOf, busy]);

  const s0 = pos.get(start)!;
  const s0w = (widthOf.get(start) || 2 * R) / 2;
  const tapeAsSequence = input.some((sym) => sym.length > 3);
  const verdict = stuck ? 'stuck: no transition' : done && run.accepted !== null ? (run.accepted ? 'accepted' : 'rejected') : '';
  const { vb } = drawing;
  return (
    <div className="vz-sm">
      <svg className="vz-svg" viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} role="img" aria-label={spec.title ?? 'State machine'} style={{ maxWidth: Math.min(680, vb.w * 1.06) }}>
        <defs>
          {[arrow, arrowOn].map((id) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto-start-reverse">
              <path d="M0 1 L9 5 L0 9 z" className={id === arrowOn ? 'vz-arrowhead vz-arrowhead-on' : 'vz-arrowhead'} />
            </marker>
          ))}
        </defs>
        <line x1={s0.x - s0w - 30} y1={s0.y} x2={s0.x - s0w - 3} y2={s0.y} className="vz-edge" markerEnd={`url(#${arrow})`} />
        {drawing.paths.map((p) => {
          const on = taken !== null && p.indices.includes(taken);
          return <path key={p.key} d={p.d} className="vz-edge vz-sm-curve" data-on={on || undefined} markerEnd={`url(#${on ? arrowOn : arrow})`} />;
        })}
        {spec.states.map((s) => {
          const p = pos.get(s.id)!;
          const box = widthOf.get(s.id) ?? 0;
          const here = s.id === at;
          return (
            <g key={s.id} className="vz-node" data-state={here ? (stuck ? 'visited' : 'active') : undefined}>
              {box ? <rect x={p.x - box / 2} y={p.y - HALF_H} width={box} height={HALF_H * 2} rx={3} /> : <circle cx={p.x} cy={p.y} r={R} />}
              {s.accept && (box ? <rect x={p.x - box / 2 + 4} y={p.y - HALF_H + 4} width={box - 8} height={HALF_H * 2 - 8} rx={2} className="vz-sm-accept" /> : <circle cx={p.x} cy={p.y} r={R - 5} className="vz-sm-accept" />)}
              <text x={p.x} y={p.y} dy="0.35em" className="vz-node-label">
                {s.label ?? s.id}
              </text>
            </g>
          );
        })}
        {/* Labels last, over the lines and states, each with a halo. */}
        {drawing.labels.map((l, i) => (
          <text key={i} x={l.x} y={l.y} dy="0.35em" textAnchor={l.anchor} className="vz-edge-label vz-sm-label" data-anchor={l.anchor} data-on={(taken !== null && l.indices.includes(taken)) || undefined}>
            <title>{l.full}</title>
            {l.text}
          </text>
        ))}
      </svg>
      {input.length > 0 && (
        <div className="vz-sm-tape" data-sequence={tapeAsSequence || undefined} aria-label="Input">
          {input.map((sym, i) => (
            <span key={i} className="mono" data-state={i === step ? 'reading' : i < step ? 'read' : undefined}>
              {sym}
            </span>
          ))}
          {verdict && (
            <span className="vz-sm-verdict mono" role="status">
              {verdict}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
