import { useEffect, useMemo, useState } from 'react';
import type { Drafting } from '../lib/mapedit';

/** A closed, slightly irregular contour around the centre, as a smooth path. */
function contour(radius: number, seed: number): string {
  const points: Array<[number, number]> = [];
  const n = 28;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = radius * (1 + 0.1 * Math.sin(3 * a + seed) + 0.06 * Math.sin(5 * a + seed * 2.3) + 0.03 * Math.sin(8 * a + seed * 0.7));
    points.push([200 + r * Math.cos(a) * 1.25, 150 + r * Math.sin(a)]);
  }
  const at = (i: number) => points[(i + n) % n]!;
  let d = `M${at(0)[0].toFixed(1)} ${at(0)[1].toFixed(1)}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return `${d}Z`;
}

const RINGS = [128, 104, 80, 58, 38, 20];
/** Fixed places for the points that light up as topics arrive (a pseudo-random scatter inside the land). */
const POINTS = Array.from({ length: 36 }, (_, i) => {
  const a = i * 2.39996;
  const r = 14 + 100 * Math.sqrt((i + 0.5) / 36);
  return { x: 200 + r * Math.cos(a) * 1.2, y: 150 + r * Math.sin(a) * 0.92, size: 1.2 + ((i * 7) % 5) * 0.35 };
});

/**
 * "One moment" (S-113): what shows while the learner's model draws a first
 * map. Contour lines draw themselves and a point lights for every few topics
 * that arrive; no explanation, one quiet readout and a way to stop.
 */
export function Building({ drafting, onStop }: { drafting: Drafting; onStop(): void }) {
  const rings = useMemo(() => RINGS.map((r, i) => contour(r, i * 1.7 + 0.4)), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - drafting.startedAt) / 1000));
  const lit = Math.min(POINTS.length, Math.ceil(drafting.topics / 2.5));
  return (
    <div className="building" role="status" aria-live="polite" aria-label="Drawing your map">
      <svg className="building-art" viewBox="0 0 400 300" aria-hidden="true">
        {rings.map((d, i) => (
          <path key={i} className="building-ring" d={d} pathLength={1} style={{ animationDelay: `${i * 0.5}s` }} />
        ))}
        {POINTS.map((p, i) => (
          <circle key={i} className="building-point" data-lit={i < lit || undefined} cx={p.x} cy={p.y} r={p.size} />
        ))}
      </svg>
      <p className="building-title">One moment</p>
      <p className="building-read mono">
        {drafting.topics > 0 ? `${drafting.topics} topics · ` : ''}
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </p>
      <button className="text-button" onClick={onStop}>
        Stop
      </button>
    </div>
  );
}
