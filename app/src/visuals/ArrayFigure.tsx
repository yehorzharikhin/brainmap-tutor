import type { ArrayVisual } from '@brain/core';
import type { FrameState } from './frames';

const CELL = 52;

export interface StripProps {
  items: Array<string | number>;
  highlight?: number[];
  done?: number[];
  pointers?: Array<{ label: string; index: number }>;
  label?: string;
}

/** A row of cells with indices, highlighted and finished cells, and pointers under them. */
export function ArrayStrip({ items, highlight = [], done = [], pointers = [], label = 'Array' }: StripProps) {
  const lit = new Set(highlight);
  const fin = new Set(done);
  const w = Math.max(items.length * CELL + 2, 200);
  const h = CELL + (pointers.length ? 52 : 24);
  return (
    <svg className="vz-svg" viewBox={`-1 -20 ${w} ${h + 20}`} role="img" aria-label={label} style={{ maxWidth: Math.min(w * 1.15, 900) }}>
      {items.map((item, i) => {
        const state = lit.has(i) ? 'active' : fin.has(i) ? 'done' : undefined;
        return (
          <g key={i} className="vz-cell" data-state={state}>
            <rect x={i * CELL} y={0} width={CELL} height={CELL} />
            <text x={i * CELL + CELL / 2} y={CELL / 2} dy="0.35em">
              {String(item)}
            </text>
            <text x={i * CELL + CELL / 2} y={-8} className="vz-index">
              {i}
            </text>
          </g>
        );
      })}
      {pointers.map((p, k) => {
        const x = p.index * CELL + CELL / 2;
        const y = CELL + 12 + (pointers.filter((q, j) => j < k && q.index === p.index).length ? 18 : 0);
        return (
          <g key={`${p.label}-${k}`} className="vz-pointer">
            <path d={`M${x} ${y} l-5 8 h10 z`} />
            <text x={x} y={y + 22}>
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function ArrayFigure({ spec, frame }: { spec: ArrayVisual; frame: FrameState<ArrayVisual> }) {
  return <ArrayStrip items={frame.items ?? spec.items} highlight={frame.highlight} done={frame.done} pointers={frame.pointers} label={spec.title} />;
}
