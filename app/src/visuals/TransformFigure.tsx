import { det2, eigen2, matrixAt, transformMap, transformMatrix, type Env, type Mat2, type TransformVisual } from '@brain/core';
import katex from 'katex';
import { useEffect, useMemo, useRef, useState } from 'react';
import { num } from './ComputationGraphFigure';

const SIZE = 380;

/**
 * 8C (S-298): the plane under a matrix or a map (3Blue1Brown, Setosa,
 * Immersive Linear Algebra): a faint copy of the grid stays where it was while
 * the grid itself bends from identity as t goes 0 → 1 (Play, or the t slider).
 * î is in the accent, ĵ dashed; the unit square shows the determinant as its
 * area (hatched when the orientation flips); eigen-lines are long dashes with
 * their λ, or a line saying the matrix only turns and stretches. The matrix
 * and the readouts stand beside the plane.
 */
export function TransformFigure({ spec, env }: { spec: TransformVisual; env: Env }) {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const raf = useRef(0);
  useEffect(() => {
    setT(0);
    setPlaying(false);
  }, [spec]);
  useEffect(() => {
    if (!playing) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setT(1);
      setPlaying(false);
      return;
    }
    const start = performance.now() - t * 1200;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 1200);
      setT(p);
      if (p < 1) raf.current = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
    // t is read only once, when play starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const full = useMemo(() => transformMatrix(spec, env), [spec, env]);
  const map = useMemo(() => transformMap(spec), [spec]);
  // The range fits what lands: the basis's and the vectors' images stay inside the frame (design review 8C).
  const R = useMemo(() => {
    const pts: [number, number][] = [[1, 0], [0, 1], ...(spec.vectors ?? []).map((v): [number, number] => [v.x, v.y])];
    const reach = full ? Math.max(...pts.flatMap(([x, y]) => [Math.abs(x), Math.abs(y), Math.abs(full[0][0] * x + full[0][1] * y), Math.abs(full[1][0] * x + full[1][1] * y)])) : 0;
    return Math.min(6, Math.max(spec.range ?? 3, Math.ceil(reach + 0.6)));
  }, [spec, full]);
  const S = SIZE / (2 * R);
  const X = (x: number) => SIZE / 2 + x * S;
  const Y = (y: number) => SIZE / 2 - y * S;
  const clampPt = (v: number) => Math.max(-10 * R, Math.min(10 * R, v));
  // Ease in and out, so the motion starts and lands softly.
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  const M: Mat2 | null = full ? matrixAt(full, e, spec.interp ?? 'linear') : null;
  const apply = (x: number, y: number): [number, number] => {
    if (M) return [M[0][0] * x + M[0][1] * y, M[1][0] * x + M[1][1] * y];
    const [fx, fy] = map!(x, y, env);
    return [clampPt(x + (fx - x) * e), clampPt(y + (fy - y) * e)];
  };
  const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join('');

  const lines = (moved: boolean) => {
    const f = moved ? apply : (x: number, y: number): [number, number] => [x, y];
    const E = Math.ceil(R * (M ? 2 : 1));
    const steps = M ? 1 : 48;
    const out: string[] = [];
    if ((spec.grid ?? 'square') === 'polar' && !M) {
      for (let k = 1; k <= 4; k++) out.push(path(Array.from({ length: 65 }, (_, i) => f(((k * R) / 4) * Math.cos((i / 64) * 2 * Math.PI), ((k * R) / 4) * Math.sin((i / 64) * 2 * Math.PI)))));
      for (let a = 0; a < 12; a++) out.push(path(Array.from({ length: 25 }, (_, i) => f(((i / 24) * R) * Math.cos((a / 12) * 2 * Math.PI), ((i / 24) * R) * Math.sin((a / 12) * 2 * Math.PI)))));
      return out.join('');
    }
    for (let i = -E; i <= E; i++) {
      out.push(path(Array.from({ length: steps + 1 }, (_, k) => f(i, -E + (2 * E * k) / steps))));
      out.push(path(Array.from({ length: steps + 1 }, (_, k) => f(-E + (2 * E * k) / steps, i))));
    }
    return out.join('');
  };

  const show = { basis: true, square: true, eigen: Boolean(full), det: Boolean(full), ...spec.show };
  const det = full ? det2(full) : null;
  const detNow = M ? det2(M) : null;
  const eig = full ? eigen2(full) : null;
  const e1 = apply(1, 0);
  const e2 = apply(0, 1);
  const square = [apply(0, 0), e1, apply(1, 1), e2];
  const orbit = useMemo(() => {
    if (!full || !spec.iterate || !spec.vectors?.length) return [];
    const pts: [number, number][] = [[spec.vectors[0]!.x, spec.vectors[0]!.y]];
    for (let i = 0; i < spec.iterate; i++) {
      const [x, y] = pts.at(-1)!;
      pts.push([full[0][0] * x + full[0][1] * y, full[1][0] * x + full[1][1] * y]);
    }
    return pts;
  }, [full, spec]);
  const arrow = (x: number, y: number) => `M${X(0)},${Y(0)} L${X(x)},${Y(y)}`;
  // The matrix as it is now (M(t) while it plays), its first column in î's accent: the columns are where î and ĵ land (3Blue1Brown).
  const shownM = M && t > 0 && t < 1 ? M : full;
  const matrixTex = shownM ? `${t > 0 && t < 1 ? 'M(t) = ' : ''}\\begin{pmatrix} \\htmlClass{tf-i}{${num(shownM[0][0])}} & ${num(shownM[0][1])} \\\\ \\htmlClass{tf-i}{${num(shownM[1][0])}} & ${num(shownM[1][1])} \\end{pmatrix}`.replace(/−/g, '-') : null;
  const matrixHtml = useMemo(
    () => (matrixTex ? katex.renderToString(matrixTex, { throwOnError: false, output: 'html', strict: 'ignore', trust: (c: { command: string; class?: string }) => c.command === '\\htmlClass' && c.class === 'tf-i' }) : ''),
    [matrixTex],
  );
  // Labels stay inside the frame, turned to the inside near an edge.
  const label = (x: number, y: number, dx = 6, dy = -6) => {
    const px = Math.max(10, Math.min(SIZE - 10, X(x) + dx));
    const py = Math.max(14, Math.min(SIZE - 6, Y(y) + dy));
    return { x: px, y: py, textAnchor: (px > SIZE - 28 ? 'end' : 'start') as 'end' | 'start' };
  };

  const eigenLabel = (vx: number, vy: number) => {
    const len = Math.hypot(vx, vy) || 1;
    // The normal on the right of the line (above it when the line is level): text running rightwards from there never crosses it.
    let nx = vy / len;
    let ny = vx / len;
    if (nx < -1e-9 || (Math.abs(nx) <= 1e-9 && ny > 0)) (nx = -nx), (ny = -ny);
    return { x: X(vx * R * 0.82) + 16 * nx, y: Y(vy * R * 0.82) + 16 * ny + (ny > 0.3 ? 10 : 0), textAnchor: 'start' as const };
  };
  // A basis label 13 px off its arrow's middle, along the arrow's normal, on the side away from the other arrow (design pass 8C).
  const basisLabel = (e: [number, number], other: [number, number]) => {
    const dx = X(e[0]) - X(0);
    const dy = Y(e[1]) - Y(0);
    const len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len;
    let ny = dx / len;
    if (nx * (X(other[0]) - X(0)) + ny * (Y(other[1]) - Y(0)) > 0) (nx = -nx), (ny = -ny);
    const at = label(e[0] / 2, e[1] / 2, nx * 13, ny * 13 + 4);
    return { x: at.x, y: at.y };
  };

  return (
    <div className="vz-tf">
      <div className="vz-tf-in">
      <svg className="vz-svg vz-tf-plane" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={full ? 'The plane under the matrix' : 'The plane under the map'}>
        <defs>
          <clipPath id="vz-tf-clip">
            <rect width={SIZE} height={SIZE} />
          </clipPath>
          <pattern id="vz-tf-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" className="vz-tf-hatch" />
          </pattern>
          {/* Arrowheads by class, not context-stroke (not supported everywhere). */}
          <marker id="vz-tf-head-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path className="vz-tf-head-accent" d="M0,0 L10,5 L0,10 z" />
          </marker>
          <marker id="vz-tf-head-ink" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path className="vz-tf-head-ink" d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
        <g clipPath="url(#vz-tf-clip)">
          <path className="vz-tf-ghost" d={lines(false)} />
          <path className="vz-tf-grid" d={lines(true)} />
          {show.eigen &&
            eig?.real &&
            eig.vectors.map(([vx, vy], i) => (
              <g key={i} className="vz-tf-eigen">
                <line x1={X(-vx * 3 * R)} y1={Y(-vy * 3 * R)} x2={X(vx * 3 * R)} y2={Y(vy * 3 * R)} />
                {/* Off the line, 10 px along its normal, on the side above it. */}
                <text {...eigenLabel(vx, vy)}>
                  λ = {num(eig.values[eig.vectors.length === 1 ? 0 : i])}
                </text>
              </g>
            ))}
          {show.square && <path className="vz-tf-square" data-flipped={(detNow ?? 1) < 0 || undefined} d={`${path(square)}Z`} />}
          <line className="vz-tf-axis" x1={0} y1={Y(0)} x2={SIZE} y2={Y(0)} />
          <line className="vz-tf-axis" x1={X(0)} y1={0} x2={X(0)} y2={SIZE} />
          {orbit.length > 1 && (
            <g className="vz-tf-orbit">
              <path d={path(orbit)} />
              {orbit.map(([x, y], i) => (
                <circle key={i} cx={X(x)} cy={Y(y)} r={2.6} />
              ))}
            </g>
          )}
          {(spec.vectors ?? []).map((v, i) => {
            const [x, y] = apply(v.x, v.y);
            return (
              <g key={i} className="vz-tf-vector">
                <path className="vz-tf-before" d={arrow(v.x, v.y)} />
                <path d={arrow(x, y)} markerEnd="url(#vz-tf-head-ink)" />
              </g>
            );
          })}
          {show.basis && (
            <g className="vz-tf-basis">
              <path data-axis="i" d={arrow(e1[0], e1[1])} markerEnd="url(#vz-tf-head-accent)" />
              <path data-axis="j" d={arrow(e2[0], e2[1])} markerEnd="url(#vz-tf-head-ink)" />
            </g>
          )}
        </g>
        {/* Labels outside the clip, kept inside the frame: î under its arrow's middle, ĵ beside its middle. */}
        {show.basis && (
          <g className="vz-tf-basis">
            <text data-axis="i" {...basisLabel(e1, e2)} textAnchor="middle">
              î
            </text>
            <text data-axis="j" {...basisLabel(e2, e1)} textAnchor="middle">
              ĵ
            </text>
          </g>
        )}
        {(spec.vectors ?? []).map((v, i) => {
          if (!v.label) return null;
          const [x, y] = apply(v.x, v.y);
          const at = label(x, y);
          return (
            <text key={i} className="vz-tf-vlabel" x={at.x} y={at.y} textAnchor={at.textAnchor}>
              {v.label}
            </text>
          );
        })}
      </svg>
      <div className="vz-tf-side">
        {matrixHtml && <div className="vz-tf-matrix" dangerouslySetInnerHTML={{ __html: matrixHtml }} />}
        {!full && spec.map && (
          <p className="vz-tf-map mono">
            ({spec.map.x}, {spec.map.y})
          </p>
        )}
        {show.det && det !== null && (
          <p className="vz-tf-read">
            Area × <b>{num(Math.abs(detNow ?? 1))}</b>
            {t > 0 && t < 1 ? ' now' : ''}
            {det < 0 ? <span>; at the end the orientation is flipped</span> : det === 0 ? <span>; at the end the plane collapses onto a line</span> : null}
          </p>
        )}
        {show.eigen && eig && (
          <p className="vz-tf-read">
            {eig.real ? (
              eig.vectors.length === 2 && Math.abs(eig.values[0] - eig.values[1]) < 1e-9 ? (
                <>Every direction stays on its line (λ = {num(eig.values[0])}).</>
              ) : (
                <>
                  Stays on its line: {eig.vectors.length} direction{eig.vectors.length > 1 ? 's' : ''}, λ = {eig.values.slice(0, eig.vectors.length).map(num).join(' and ')}.
                </>
              )
            ) : (
              <>No real eigen-direction: it turns by {num(eig.turn)}° and stretches by {num(eig.scale)}.</>
            )}
          </p>
        )}
      </div>
      </div>
      {/* The shared player's look: Play, the scrubber, the value in mono. */}
      <div className="vz-player vz-tf-player" role="group" aria-label="From identity to the transform">
        <button type="button" className="text-button vz-play" onClick={() => (t >= 1 ? (setT(0), setPlaying(true)) : setPlaying(!playing))}>
          {playing ? 'Pause' : t >= 1 ? 'Replay' : t > 0 ? 'Go on' : 'Play'}
        </button>
        <input className="vz-scrub" type="range" min={0} max={1} step={0.01} value={t} aria-label="t: from identity to the transform" onChange={(ev) => (setPlaying(false), setT(Number(ev.target.value)))} style={{ ['--at' as string]: `${t * 100}%` }} />
        <span className="mono vz-count">t = {t.toFixed(2)}</span>
      </div>
    </div>
  );
}
