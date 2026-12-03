import { placeLayout, simulateAccesses, type MemoryLayoutVisual } from '@brain/core';
import { useEffect, useId, useMemo, useState } from 'react';

const W = 640;
const ADDR = 70;
const ROW_H = 34;

const hex = (n: number) => `0x${n.toString(16).padStart(4, '0')}`;

/**
 * Bytes in rows with their addresses: fields, the padding between them,
 * cache-line boundaries and an access sequence with hits and misses. Switch
 * layouts to compare; hover a byte to read it.
 */
export function MemoryLayoutFigure({ spec, step, onLayout }: { spec: MemoryLayoutVisual; step: number; onLayout?: () => void }) {
  const hatch = useId();
  const [which, setWhich] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => setWhich(0), [spec]);
  const placements = useMemo(() => spec.layouts.map((l) => placeLayout(l)), [spec]);
  const placed = placements[which]!;
  const results = useMemo(() => simulateAccesses(spec, placed), [spec, placed]);
  const lineBytes = spec.lineBytes === 0 ? 0 : (spec.lineBytes ?? 64);
  const rowBytes = spec.rowBytes ?? Math.min(16, lineBytes || 16);
  const total = Math.max(...placements.map((p) => p.total), 1);
  const rows = Math.ceil(total / rowBytes);
  const cell = (W - ADDR) / rowBytes;
  const base = spec.base ?? 0;
  const h = rows * ROW_H + 26;

  const fieldAt = (byte: number) => placed.fields.find((f) => byte >= f.offset && byte < f.offset + f.bytes);
  const padAt = (byte: number) => placed.padding.some(([o, n]) => byte >= o && byte < o + n);
  const current = step >= 0 ? results[step] : undefined;
  const so = results.slice(0, step + 1);
  const hits = so.filter((r) => r.hit).length;
  const misses = so.filter((r) => !r.hit && r.span).length;
  const fieldIndex = new Map(spec.layouts[which]!.fields.map((f, i) => [f.name, i]));

  // A field becomes one rect per row it covers.
  const spans: Array<{ key: string; x: number; y: number; w: number; label?: string; tone: number }> = [];
  for (const f of placed.fields) {
    for (let at = f.offset; at < f.offset + f.bytes; ) {
      const row = Math.floor(at / rowBytes);
      const end = Math.min(f.offset + f.bytes, (row + 1) * rowBytes);
      const label = at === f.offset ? (f.count > 1 ? `${f.name}[${f.count}]` : placed.fields.length > spec.layouts[which]!.fields.length ? `${f.name}${f.element}` : f.name) : undefined;
      spans.push({ key: `${f.name}-${f.element}-${at}`, x: ADDR + (at % rowBytes) * cell, y: 20 + row * ROW_H, w: (end - at) * cell, label, tone: (fieldIndex.get(f.name) ?? 0) % 2 });
      at = end;
    }
  }

  const hovered = hover !== null ? { byte: hover, field: fieldAt(hover), pad: padAt(hover) } : null;

  return (
    <div className="vz-memory">
      {spec.layouts.length > 1 && (
        <div className="vz-choice" role="group" aria-label="Layout">
          {spec.layouts.map((l, i) => (
            <button
              key={l.name}
              type="button"
              className="text-button"
              aria-pressed={i === which}
              onClick={() => {
                setWhich(i);
                onLayout?.();
              }}
            >
              <span className="vz-choice-name">{l.name}</span>
              <span className="mono vz-choice-n">{placements[i]!.total} B</span>
            </button>
          ))}
        </div>
      )}
      <svg className="vz-svg" viewBox={`0 0 ${W} ${h}`} role="img" aria-label={spec.title ?? 'Memory layout'} onPointerLeave={() => setHover(null)}>
        <defs>
          <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" className="vz-hatch" />
          </pattern>
        </defs>
        {Array.from({ length: rowBytes }, (_, c) =>
          c % Math.max(1, Math.ceil(rowBytes / 16)) === 0 ? (
            <text key={c} x={ADDR + c * cell + cell / 2} y={12} className="vz-index">
              +{c}
            </text>
          ) : null,
        )}
        {Array.from({ length: rows }, (_, r) => (
          <g key={r}>
            <text x={ADDR - 10} y={20 + r * ROW_H + (ROW_H - 6) / 2 - (lineBytes > 0 && (r * rowBytes) % lineBytes === 0 ? 5 : 0)} dy="0.35em" className="vz-addr" textAnchor="end">
              {hex(base + r * rowBytes)}
            </text>
            {lineBytes > 0 && (r * rowBytes) % lineBytes === 0 && (
              <text x={ADDR - 10} y={20 + r * ROW_H + (ROW_H - 6) / 2 + 8} dy="0.35em" className="vz-line-label" textAnchor="end">
                line {(r * rowBytes) / lineBytes}
              </text>
            )}
          </g>
        ))}
        {current?.lines.map((l) => {
          const from = l * lineBytes;
          const to = from + lineBytes;
          return Array.from({ length: rows }, (_, r) => {
            const a = Math.max(from, r * rowBytes);
            const b = Math.min(to, (r + 1) * rowBytes);
            return b > a ? <rect key={`${l}-${r}`} className="vz-line-band" data-miss={!current.hit || undefined} x={ADDR + (a % rowBytes) * cell} y={20 + r * ROW_H - 3} width={(b - a) * cell} height={ROW_H} /> : null;
          });
        })}
        {Array.from({ length: rows * rowBytes }, (_, byte) => {
          const r = Math.floor(byte / rowBytes);
          const c = byte % rowBytes;
          const inside = byte < placed.total;
          return (
            <rect
              key={byte}
              className="vz-byte"
              data-out={!inside || undefined}
              data-pad={(inside && padAt(byte)) || undefined}
              x={ADDR + c * cell}
              y={20 + r * ROW_H}
              width={cell}
              height={ROW_H - 6}
              onPointerEnter={() => setHover(byte)}
              style={inside && padAt(byte) ? { fill: `url(#${hatch})` } : undefined}
            />
          );
        })}
        {spans.map((s) => (
          <g key={s.key} className="vz-field" data-tone={s.tone}>
            <rect x={s.x + 1} y={s.y + 1} width={s.w - 2} height={ROW_H - 8} />
            {s.label && s.w > s.label.length * 6.5 + 6 && (
              <text x={s.x + 6} y={s.y + (ROW_H - 6) / 2} dy="0.35em">
                {s.label}
              </text>
            )}
          </g>
        ))}
        {current?.span && (
          <rect className="vz-access" x={ADDR + (current.span[0] % rowBytes) * cell} y={20 + Math.floor(current.span[0] / rowBytes) * ROW_H} width={Math.min(current.span[1], rowBytes - (current.span[0] % rowBytes)) * cell} height={ROW_H - 6} />
        )}
        {lineBytes > 0 &&
          Array.from({ length: Math.ceil((rows * rowBytes) / lineBytes) + 1 }, (_, l) => {
            const byte = l * lineBytes;
            if (byte > rows * rowBytes) return null;
            const r = Math.floor(byte / rowBytes);
            const c = byte % rowBytes;
            if (c === 0)
              return (
                <g key={l} className="vz-cacheline">
                  <line x1={ADDR - 4} x2={W} y1={20 + r * ROW_H - 3} y2={20 + r * ROW_H - 3} />
                </g>
              );
            return (
              <g key={l} className="vz-cacheline">
                <line x1={ADDR + c * cell} x2={ADDR + c * cell} y1={20 + r * ROW_H - 3} y2={20 + r * ROW_H + ROW_H - 3} />
              </g>
            );
          })}
        {(spec.regions ?? []).map((g, i) => {
          const r = Math.floor(g.from / rowBytes);
          return (
            <text key={i} x={ADDR + (g.from % rowBytes) * cell + 2} y={20 + r * ROW_H + ROW_H - 9} className="vz-region-label">
              {g.label}
            </text>
          );
        })}
      </svg>
      <p className="vz-readline mono" aria-live="polite">
        {hovered ? (
          <>
            {hex(base + hovered.byte)} · {hovered.field ? `${hovered.field.name}${hovered.field.type ? ` (${hovered.field.type})` : ''} · byte ${hovered.byte - hovered.field.offset} of ${hovered.field.bytes}` : hovered.pad ? 'padding' : 'unused'}
            {lineBytes > 0 && ` · line ${Math.floor(hovered.byte / lineBytes)}`}
          </>
        ) : current ? (
          <>
            {current.by !== 'cpu' && `${current.by} `}
            {spec.accesses![step]!.write ? 'writes' : 'reads'} {spec.accesses![step]!.field ?? hex(base + (current.span?.[0] ?? 0))}
            {' · '}
            <span className="vz-hitword" data-miss={!current.hit || undefined}>
              {current.hit ? 'hit' : current.stolen ? 'miss: another core wrote this line' : 'miss'}
            </span>
            {current.invalidated.length > 0 && ` · drops the line from ${current.invalidated.join(', ')}`}
            {`  ·  ${hits} hits, ${misses} misses so far`}
          </>
        ) : (
          <>
            {placed.structSize} bytes{spec.layouts[which]!.repeat ? ` per struct × ${spec.layouts[which]!.repeat}` : ''}
            {placed.padding.length > 0 && ` · ${placed.padding.reduce((s, [, n]) => s + n, 0) / (spec.layouts[which]!.repeat ?? 1)} of them padding`}
            {lineBytes > 0 && ` · ${lineBytes}-byte cache lines`}
          </>
        )}
      </p>
    </div>
  );
}
