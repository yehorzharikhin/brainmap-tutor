import type { ZoomStackVisual } from '@brain/core';

/**
 * A system at nested scales (5D): a trail of the levels above, then the
 * current level's parts as boxes; the part the next level opens is marked
 * and can be clicked to zoom in. The player steps level by level.
 */
export function ZoomStackFigure({ spec, step, setStep }: { spec: ZoomStackVisual; step: number; setStep: (n: number) => void }) {
  const index = Math.max(0, Math.min(spec.levels.length - 1, step + 1));
  const level = spec.levels[index]!;
  const next = index < spec.levels.length - 1 ? spec.levels[index + 1] : undefined;
  return (
    <div className="vz-zoom">
      <ol className="vz-zoom-trail" aria-label="Levels">
        {spec.levels.map((l, i) => (
          <li key={i} data-state={i === index ? 'here' : i < index ? 'above' : undefined}>
            <button type="button" className="text-button" onClick={() => setStep(i - 1)} disabled={i === index}>
              {l.label}
            </button>
          </li>
        ))}
      </ol>
      <div className="vz-zoom-level" key={index} data-depth={index}>
        <p className="vz-zoom-name">{level.label}</p>
        <ul className="vz-zoom-parts">
          {level.parts.map((p, i) => {
            const opens = next && level.focus === i;
            return (
              <li key={i} data-focus={opens || undefined}>
                {opens ? (
                  <button type="button" className="vz-zoom-part" onClick={() => setStep(index)} title={`Zoom into ${p.label}`}>
                    <span className="vz-zoom-label">{p.label}</span>
                    {p.note && <span className="vz-zoom-note">{p.note}</span>}
                    <span className="vz-zoom-in mono">zoom in</span>
                  </button>
                ) : (
                  <div className="vz-zoom-part">
                    <span className="vz-zoom-label">{p.label}</span>
                    {p.note && <span className="vz-zoom-note">{p.note}</span>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
