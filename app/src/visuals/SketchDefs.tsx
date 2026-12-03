// On its own, away from Visual.tsx: the app mounts it at start, and the figures stay in their lazy chunk.
/**
 * A22: the hand-drawn look. One seeded turbulence displaces every stroke a
 * little, the same way each time, so a sketch is stable and stays readable.
 */
export function SketchDefs() {
  return (
    <svg className="vz-sketch-defs" aria-hidden="true" width="0" height="0">
      {/* User-space region, so a horizontal line (no height of its own) is not clipped away. */}
      <filter id="vz-sketch" filterUnits="userSpaceOnUse" x="-50" y="-50" width="2000" height="2000">
        <feTurbulence type="fractalNoise" baseFrequency="0.02" numOctaves="1" seed="7" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale="4" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  );
}
