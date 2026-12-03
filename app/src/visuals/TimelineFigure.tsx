import { timelineRange, type TimelineVisual } from '@brain/core';
import { useId, useMemo, type CSSProperties } from 'react';
import { fmt } from './PlotCanvas';

const W = 640;
const LANE = 30;

/**
 * Work over time in lanes (5D): spans as bars (accent = look here, stall =
 * hatched, muted = background), marks as dashed lines, and a cursor that
 * steps one unit at a time.
 */
export function TimelineFigure({ spec, step }: { spec: TimelineVisual; step: number }) {
  const hatch = `vz-tl-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { from, to } = useMemo(() => timelineRange(spec), [spec]);
  // Room for the longest lane name.
  const LEFT = Math.min(200, Math.max(48, Math.max(...spec.lanes.map((l) => (l.label ?? l.id).length)) * 6.8 + 18));
  const x = (t: number) => LEFT + ((t - from) / (to - from)) * (W - LEFT - 12);
  // Mark labels take a second row when the next one would touch them; the right third end-anchors.
  const marks = [...(spec.marks ?? [])].sort((a, b) => a.at - b.at).map((m) => ({ ...m, row: 0, end: x(m.at) > W * 0.67 }));
  let lastEnd = [-Infinity, -Infinity];
  for (const m of marks) {
    const w = m.label.length * 6.2 + 8;
    const left = m.end ? x(m.at) - w : x(m.at);
    m.row = left > lastEnd[0]! ? 0 : left > lastEnd[1]! ? 1 : 0;
    lastEnd[m.row] = left + w;
  }
  const TOP = marks.some((m) => m.row === 1) ? 40 : 24;
  const H = TOP + spec.lanes.length * LANE + 24;
  const lane = new Map(spec.lanes.map((l, i) => [l.id, i]));
  const cursor = spec.cursor && step >= 0 ? from + step : null;
  const ticks = Array.from({ length: Math.min(to - from, 40) + 1 }, (_, i) => from + i * Math.max(1, Math.ceil((to - from) / 40)));
  return (
    <svg className="vz-svg vz-tl" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? 'Timeline'} style={{ '--tl-hatch': `url(#${hatch})` } as CSSProperties}>
      <defs>
        <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" className="vz-tl-hatch" />
        </pattern>
      </defs>
      {spec.lanes.map((l, i) => (
        <g key={l.id}>
          <line x1={LEFT} x2={W - 12} y1={TOP + (i + 1) * LANE} y2={TOP + (i + 1) * LANE} className="vz-tl-rule" />
          <text x={LEFT - 10} y={TOP + i * LANE + LANE / 2} dy="0.35em" textAnchor="end" className="vz-tl-lane">
            {l.label ?? l.id}
          </text>
        </g>
      ))}
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={H - 6} className="vz-tl-tick" textAnchor="middle">
          {fmt(t)}
        </text>
      ))}
      {spec.unit && (
        <text x={LEFT - 10} y={H - 6} className="vz-tl-tick vz-tl-unit" textAnchor="end">
          {spec.unit}
        </text>
      )}
      {spec.spans.map((s, i) => {
        const y = TOP + (lane.get(s.lane) ?? 0) * LANE + 4;
        const live = cursor === null || (s.start <= cursor && cursor < s.end) ? 'now' : s.end <= cursor ? 'past' : 'later';
        return (
          <g key={i} className="vz-tl-span" data-tone={s.tone ?? 'normal'} data-time={cursor === null ? undefined : live}>
            <rect x={x(s.start) + 1} y={y} width={Math.max(2, x(s.end) - x(s.start) - 2)} height={LANE - 8} rx={2} />
            {s.label && x(s.end) - x(s.start) > 22 && (
              <text x={(x(s.start) + x(s.end)) / 2} y={y + (LANE - 8) / 2} dy="0.35em" textAnchor="middle">
                {s.label}
              </text>
            )}
          </g>
        );
      })}
      {marks.map((m, i) => (
        <g key={i} className="vz-tl-mark">
          <line x1={x(m.at)} x2={x(m.at)} y1={TOP - 4 - m.row * 16} y2={TOP + spec.lanes.length * LANE} />
          <text x={m.end ? x(m.at) - 4 : x(m.at) + 4} y={TOP - 8 - m.row * 16} data-anchor={m.end ? 'end' : 'start'}>
            {m.label}
          </text>
        </g>
      ))}
      {cursor !== null && <rect className="vz-tl-cursor" x={x(cursor)} y={TOP} width={Math.max(2, x(cursor + 1) - x(cursor))} height={spec.lanes.length * LANE} />}
    </svg>
  );
}
