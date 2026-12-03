import type { GraphVisual } from '@brain/core';
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import { useMemo } from 'react';
import type { FrameState } from './frames';

const W = 640;
const H = 360;
const R = 17;

interface Pt extends SimulationNodeDatum {
  id: string;
}

/**
 * A neutral layout: given positions win; otherwise a settled force layout
 * (deterministic, it starts from d3's fixed spiral). Never layered by
 * distance from a start node, which would give a traversal's answer away.
 */
function layout(spec: GraphVisual): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const pad = R + 22;
  if (spec.nodes.every((n) => n.x !== undefined && n.y !== undefined)) {
    for (const n of spec.nodes) out.set(n.id, { x: pad + n.x! * (W - 2 * pad), y: pad + n.y! * (H - 2 * pad) });
    return out;
  }
  const pts: Pt[] = spec.nodes.map((n) => ({ id: n.id }));
  const links = spec.edges.map((e) => ({ source: e.from, target: e.to }));
  const sim = forceSimulation(pts)
    .force('link', forceLink<Pt, { source: string; target: string }>(links).id((d) => d.id).distance(78).strength(0.7))
    .force('charge', forceManyBody().strength(-420))
    .force('collide', forceCollide(R * 2.2))
    .force('x', forceX(0).strength(0.04))
    .force('y', forceY(0).strength(0.07))
    .stop();
  for (let i = 0; i < 320; i++) sim.tick();
  const xs = pts.map((p) => p.x ?? 0);
  const ys = pts.map((p) => p.y ?? 0);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sx = x1 > x0 ? (W - 2 * pad) / (x1 - x0) : 1;
  const sy = y1 > y0 ? (H - 2 * pad) / (y1 - y0) : 1;
  const s = Math.min(sx, sy, 1.6);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  for (const p of pts) out.set(p.id, { x: W / 2 + ((p.x ?? 0) - cx) * s, y: H / 2 + ((p.y ?? 0) - cy) * s });
  return out;
}

export function GraphFigure({ spec, frame }: { spec: GraphVisual; frame: FrameState<GraphVisual> }) {
  const pos = useMemo(() => layout(spec), [spec]);
  const active = new Set(frame.active ?? []);
  const visited = new Set(frame.visited ?? []);
  const heavy = new Set((frame.edges ?? []).flatMap(([a, b]) => [`${a}|${b}`, ...(spec.directed ? [] : [`${b}|${a}`])]));
  return (
    <svg className="vz-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? 'Graph'}>
      <defs>
        <marker id="vz-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 1 L9 5 L0 9 z" className="vz-arrowhead" />
        </marker>
      </defs>
      {spec.edges.map((e, i) => {
        const a = pos.get(e.from)!;
        const b = pos.get(e.to)!;
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const x1 = a.x + ux * R;
        const y1 = a.y + uy * R;
        const x2 = b.x - ux * (R + (spec.directed ? 3 : 0));
        const y2 = b.y - uy * (R + (spec.directed ? 3 : 0));
        const on = heavy.has(`${e.from}|${e.to}`);
        return (
          <g key={i}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} className="vz-edge" data-on={on || undefined} markerEnd={spec.directed ? 'url(#vz-arrow)' : undefined} />
            {e.label && (
              <text x={(x1 + x2) / 2 - uy * 10} y={(y1 + y2) / 2 + ux * 10} className="vz-edge-label">
                {e.label}
              </text>
            )}
          </g>
        );
      })}
      {spec.nodes.map((n) => {
        const p = pos.get(n.id)!;
        const state = active.has(n.id) ? 'active' : visited.has(n.id) ? 'visited' : undefined;
        const note = frame.labels?.[n.id];
        return (
          <g key={n.id} className="vz-node" data-state={state}>
            <circle cx={p.x} cy={p.y} r={R} />
            <text x={p.x} y={p.y} dy="0.35em" className="vz-node-label">
              {n.label ?? n.id}
            </text>
            {note && (
              <text x={p.x} y={p.y + R + 14} className="vz-note">
                {note}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
