import { baseFrequency, compileFormula, compilePhasors, dft, enoughTerms, fixed, phasorResultant, phasorSource, phasorView, resampleClosed, type Env, type PhasorTerm, type PhasorVisual } from '@brain/core';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const W = 640;
const CHAIN_W = 220;
const WAVE_H = 240;
const PATH_H = 340;
/** Samples of a trace across its window, and of the tip's path over one period. */
const TRACE_N = 180;
const PATH_N = 360;
/** The fading tail is drawn as this many pieces, each fainter than the one before. */
const TAIL_PIECES = 14;
/** Components drawn as their own waves, at most. */
const COMPONENTS_MAX = 8;
const N_MAX = 64;

/** A name like V_R with its subscript. */
const nameOf = (label: string) => (
  <>
    {label.split('_')[0]}
    {label.includes('_') && (
      <tspan className="vz-ph-sub" dy="3">
        {label.split('_').slice(1).join('_')}
      </tspan>
    )}
  </>
);

const reduced = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const TAU = 2 * Math.PI;

/** Everything a frame needs, recomputed only when the spec, the sliders or the number of circles change. */
interface Model {
  arms: PhasorTerm[];
  /** Where the chain starts, in the spec's units (a drawing's mean). */
  start: [number, number];
  /** The world point at the middle of the chain's panel. */
  middle: [number, number];
  scale: number;
  /** One period of the base frequency. */
  period: number;
  /** The chain's panel: its centre on screen. */
  ox: number;
  oy: number;
  wave: boolean;
  tail: boolean;
  /** The tip's path over one period, on screen. */
  orbit: Array<[number, number]>;
  target: ((t: number) => number) | null;
  components: number;
  guide: boolean;
  circles: boolean;
}

/**
 * 8C: rotating circles that add up (Jack Schaedler's circles and sines,
 * 3Blue1Brown's epicycles). Wave view: the chain on the left, the trace of
 * its tip's height to the right over one period, a guide between them; path
 * view: the chain drawing a shape in 2D with a tail that fades over one
 * period. The chain is fitted to its panel, each component quieter the
 * further out it is, the sum in the accent and the target as a dashed ghost.
 * Frames are drawn straight into the SVG from requestAnimationFrame, never
 * through React; the loop runs only while playing and on screen, and the
 * learner who prefers less motion starts paused.
 */
export function PhasorFigure({ spec, env }: { spec: PhasorVisual; env: Env }) {
  const source = phasorSource(spec);
  const view = phasorView(spec);
  const compiled = useMemo(() => compilePhasors(spec), [spec]);
  const drawing = useMemo(() => (spec.points ? { ...dft(spec.points), ring: resampleClosed(spec.points) } : null), [spec]);
  const enough = useMemo(() => (spec.points ? enoughTerms(spec.points) : 0), [spec]);
  const [count, setCount] = useState(enough);
  useEffect(() => setCount(enough), [enough]);
  const all = useMemo(() => compiled(env), [compiled, env]);
  const arms = useMemo(() => (source === 'points' ? all.slice(0, Math.max(1, Math.min(count, N_MAX))) : all), [all, source, count]);
  const target = useMemo(() => {
    if (!spec.target) return null;
    const f = compileFormula(spec.target, [...(spec.params ?? []).map((p) => p.id), 't']);
    return (t: number) => f({ ...env, t });
  }, [spec, env]);

  const wave = view !== 'path';
  const H = wave ? WAVE_H : PATH_H;
  // The path view is a square on the left edge, like the transform's plane (design pass 8C).
  const VW = wave ? W : PATH_H;
  const model = useMemo<Model>(() => {
    const period = 1 / baseFrequency(arms);
    const start: [number, number] = drawing ? drawing.center : [0, 0];
    const reach = arms.reduce((s, p) => s + p.amp, 0) || 1;
    let middle: [number, number] = start;
    let extent = reach;
    if (!wave && drawing) {
      // A drawing is fitted by its own outline; outer circles may run past the edge.
      const xs = drawing.ring.map((p) => p[0]);
      const ys = drawing.ring.map((p) => p[1]);
      middle = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
      extent = Math.max((Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2) * 1.12 || 1;
    }
    if (wave && target) {
      for (let k = 0; k < 120; k++) extent = Math.max(extent, Math.abs(target((k / 120) * period)) || 0);
    }
    const ox = wave ? CHAIN_W / 2 : PATH_H / 2;
    const oy = H / 2;
    const room = (wave ? Math.min(CHAIN_W / 2, H / 2) : H / 2) - 14;
    const scale = room / extent;
    const orbit: Array<[number, number]> = [];
    const tail = view !== 'wave';
    if (tail) {
      for (let k = 0; k <= PATH_N; k++) {
        const t = (k / PATH_N) * period;
        let x = start[0];
        let y = start[1];
        for (const p of arms) {
          const a = TAU * p.freq * t + p.phase;
          x += p.amp * Math.cos(a);
          y += p.amp * Math.sin(a);
        }
        orbit.push([ox + (x - middle[0]) * scale, oy - (y - middle[1]) * scale]);
      }
    }
    const show = spec.show ?? {};
    return {
      arms,
      start,
      middle,
      scale,
      period,
      ox,
      oy,
      wave,
      tail,
      orbit,
      target,
      components: wave && (show.components ?? (source === 'phasors' && arms.length <= 4)) ? Math.min(COMPONENTS_MAX, arms.length) : 0,
      guide: wave && (show.guide ?? true),
      circles: show.circles ?? true,
    };
  }, [arms, drawing, target, wave, view, H, spec.show, source]);

  // ----- the frame, drawn straight into the SVG -----
  const svg = useRef<SVGSVGElement>(null);
  const circles = useRef<Array<SVGCircleElement | null>>([]);
  const labels = useRef<Array<SVGTextElement | null>>([]);
  const chain = useRef<SVGPathElement>(null);
  const tip = useRef<SVGCircleElement>(null);
  const trace = useRef<SVGPathElement>(null);
  const ghost = useRef<SVGPathElement>(null);
  const guide = useRef<SVGLineElement>(null);
  const head = useRef<SVGCircleElement>(null);
  const parts = useRef<Array<SVGPathElement | null>>([]);
  const partNames = useRef<Array<SVGTextElement | null>>([]);
  const sumArrow = useRef<SVGLineElement>(null);
  const tail = useRef<Array<SVGPolylineElement | null>>([]);
  const scrub = useRef<HTMLInputElement>(null);
  const readT = useRef<HTMLSpanElement>(null);
  const readY = useRef<HTMLSpanElement>(null);
  const time = useRef(0);
  const modelRef = useRef(model);
  modelRef.current = model;

  const traceX0 = CHAIN_W + 28;
  const traceW = W - traceX0 - 10;

  const draw = () => {
    const m = modelRef.current;
    const t = time.current;
    const px = (x: number) => m.ox + (x - m.middle[0]) * m.scale;
    const py = (y: number) => m.oy - (y - m.middle[1]) * m.scale;
    let x = m.start[0];
    let y = m.start[1];
    let d = `M${px(x).toFixed(1)} ${py(y).toFixed(1)}`;
    m.arms.forEach((p, n) => {
      const c = circles.current[n];
      if (c) {
        c.setAttribute('cx', px(x).toFixed(1));
        c.setAttribute('cy', py(y).toFixed(1));
      }
      const a = TAU * p.freq * t + p.phase;
      const nx = x + p.amp * Math.cos(a);
      const ny = y + p.amp * Math.sin(a);
      const l = labels.current[n];
      if (l) {
        // Beside the middle of its arm, off to one side, so the name never sits on the line.
        const dx = px(nx) - px(x);
        const dy = py(ny) - py(y);
        const len = Math.hypot(dx, dy) || 1;
        l.setAttribute('x', ((px(x) + px(nx)) / 2 - (dy / len) * 11).toFixed(1));
        l.setAttribute('y', ((py(y) + py(ny)) / 2 + (dx / len) * 11).toFixed(1));
      }
      x = nx;
      y = ny;
      d += `L${px(x).toFixed(1)} ${py(y).toFixed(1)}`;
    });
    chain.current?.setAttribute('d', d);
    // The resultant: one arrow from the centre to the tip, in the accent.
    if (sumArrow.current) {
      sumArrow.current.setAttribute('x1', px(m.start[0]).toFixed(1));
      sumArrow.current.setAttribute('y1', py(m.start[1]).toFixed(1));
      sumArrow.current.setAttribute('x2', px(x).toFixed(1));
      sumArrow.current.setAttribute('y2', py(y).toFixed(1));
    }
    tip.current?.setAttribute('cx', px(x).toFixed(1));
    tip.current?.setAttribute('cy', py(y).toFixed(1));
    const phase = (((t / m.period) % 1) + 1) % 1;
    if (readT.current) readT.current.textContent = fixed(phase, 2);
    if (readY.current) readY.current.textContent = fixed(y - m.start[1], 2);
    if (scrub.current) {
      scrub.current.value = String(Math.round(phase * 1000));
      scrub.current.style.setProperty('--at', `${(phase * 100).toFixed(1)}%`);
    }

    if (m.wave) {
      const tipY = py(y);
      guide.current?.setAttribute('x1', px(x).toFixed(1));
      guide.current?.setAttribute('y1', tipY.toFixed(1));
      guide.current?.setAttribute('y2', tipY.toFixed(1));
      head.current?.setAttribute('cy', tipY.toFixed(1));
      // The trace: the tip's height a moment ago, further right the longer ago (one period across).
      let w = '';
      let g = '';
      const comps = Array.from({ length: m.components }, () => '');
      for (let k = 0; k <= TRACE_N; k++) {
        const s = (k / TRACE_N) * m.period;
        const at = t - s;
        let sum = 0;
        m.arms.forEach((p, n) => {
          const v = p.amp * Math.sin(TAU * p.freq * at + p.phase);
          sum += v;
          if (n < m.components) comps[n] += `${k ? 'L' : 'M'}${(traceX0 + (k / TRACE_N) * traceW).toFixed(1)} ${(m.oy - v * m.scale).toFixed(1)}`;
        });
        const sx = (traceX0 + (k / TRACE_N) * traceW).toFixed(1);
        w += `${k ? 'L' : 'M'}${sx} ${(m.oy - sum * m.scale).toFixed(1)}`;
        if (m.target) {
          const wrapped = ((at % m.period) + m.period) % m.period;
          const v = m.target(wrapped);
          g += Number.isFinite(v) ? `${g ? 'L' : 'M'}${sx} ${(m.oy - v * m.scale).toFixed(1)}` : '';
        }
      }
      trace.current?.setAttribute('d', w);
      if (m.target) ghost.current?.setAttribute('d', g);
      comps.forEach((c, n) => parts.current[n]?.setAttribute('d', c));
      // Each component wave named at its right end, so two grey waves can be told apart.
      m.arms.slice(0, m.components).forEach((p, n) => {
        const v = p.amp * Math.sin(TAU * p.freq * (t - m.period) + p.phase);
        partNames.current[n]?.setAttribute('y', (m.oy - v * m.scale - 6).toFixed(1));
      });
    }
    if (m.tail && m.orbit.length) {
      // The tip's path over the last period, in pieces that fade with age.
      const at = phase * PATH_N;
      const now = Math.floor(at);
      const piece = PATH_N / TAIL_PIECES;
      for (let c = 0; c < TAIL_PIECES; c++) {
        const pts: string[] = c === 0 ? [`${px(x).toFixed(1)},${py(y).toFixed(1)}`] : [];
        for (let k = Math.floor(c * piece); k <= Math.ceil((c + 1) * piece); k++) {
          const idx = (((now - k) % PATH_N) + PATH_N) % PATH_N;
          const p = m.orbit[idx]!;
          pts.push(`${p[0].toFixed(1)},${p[1].toFixed(1)}`);
        }
        tail.current[c]?.setAttribute('points', pts.join(' '));
      }
    }
  };

  // Redraw whenever what is drawn changes (a slider, the number of circles), playing or not.
  useLayoutEffect(draw);

  // Calm by default (DESIGN §0): one period on first sight, then it rests on Play; less motion: still.
  const [playing, setPlaying] = useState(() => !reduced());
  const firstRun = useRef(!reduced());
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const speed = spec.speed ?? 0.25;
  useEffect(() => {
    if (!playing || !visible) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const m = modelRef.current;
      // `speed` turns a second of the base frequency; t counts turns of frequency 1.
      time.current = (time.current + dt * speed * m.period) % (m.period * 1000);
      if (firstRun.current && time.current >= m.period) {
        firstRun.current = false;
        time.current = m.period;
        draw();
        setPlaying(false);
        return;
      }
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, visible, speed]);

  const resultant = useMemo(() => (source === 'phasors' ? phasorResultant(arms) : null), [arms, source]);
  const ringPath = drawing && !wave ? `M${drawing.ring.map((p) => `${(model.ox + (p[0] - model.middle[0]) * model.scale).toFixed(1)} ${(model.oy - (p[1] - model.middle[1]) * model.scale).toFixed(1)}`).join('L')}Z` : null;
  const outer = Math.max(1, arms.length);

  return (
    <div className="vz-ph" data-view={view}>
      <svg ref={svg} className="vz-svg vz-ph-svg" viewBox={`0 0 ${VW} ${H}`} role="img" aria-label={`${spec.title ?? 'Rotating phasors'}: ${arms.length} ${arms.length === 1 ? 'circle' : 'circles'}`}>
        <defs>
          <marker id="vz-ph-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path className="vz-ph-head" d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
        {wave && (
          <g className="vz-ph-axes" aria-hidden="true">
            <line x1={traceX0} x2={traceX0 + traceW} y1={H / 2} y2={H / 2} />
            <line x1={traceX0} x2={traceX0} y1={10} y2={H - 10} />
            <text x={traceX0 + traceW} y={H - 6} textAnchor="end" className="vz-ph-axis-word">
              one period ago
            </text>
            <text x={traceX0 + 4} y={H - 6} className="vz-ph-axis-word">
              now
            </text>
          </g>
        )}
        {ringPath && <path className="vz-ph-target" d={ringPath} />}
        {wave && target && <path ref={ghost} className="vz-ph-target" />}
        {Array.from({ length: model.components }, (_, n) => (
          <path key={`p${n}-${outer}`} ref={(el) => void (parts.current[n] = el)} className="vz-ph-part" />
        ))}
        {source === 'phasors' &&
          arms.slice(0, model.components).map((p, n) =>
            p.label ? (
              <text key={`pn${n}-${outer}`} ref={(el) => void (partNames.current[n] = el)} className="vz-ph-label vz-ph-partname" x={traceX0 + traceW} textAnchor="end">
                {nameOf(p.label)}
              </text>
            ) : null,
          )}
        {model.circles &&
          arms.map((p, n) => (
            <circle key={`c${n}-${outer}`} ref={(el) => void (circles.current[n] = el)} className="vz-ph-circle" r={Math.max(0.5, p.amp * model.scale)} style={{ strokeOpacity: Math.max(0.16, 0.75 * (1 - n / outer)) }} />
          ))}
        {model.tail &&
          Array.from({ length: TAIL_PIECES }, (_, c) => (
            <polyline key={`t${c}`} ref={(el) => void (tail.current[c] = el)} className="vz-ph-tail" style={{ strokeOpacity: 1 - c / TAIL_PIECES }} />
          ))}
        <path ref={chain} className="vz-ph-chain" />
        {resultant && arms.length > 1 && <line ref={sumArrow} className="vz-ph-resultant" markerEnd="url(#vz-ph-head)" />}
        {source === 'phasors' &&
          arms.map((p, n) =>
            p.label ? (
              <text key={`l${n}`} ref={(el) => void (labels.current[n] = el)} className="vz-ph-label" textAnchor="middle" dominantBaseline="middle">
                {nameOf(p.label)}
              </text>
            ) : null,
          )}
        {wave && model.guide && <line ref={guide} className="vz-ph-guide" x2={traceX0} />}
        {wave && <path ref={trace} className="vz-ph-sum" />}
        {wave && <circle ref={head} className="vz-ph-tip" cx={traceX0} r={3.5} />}
        <circle ref={tip} className="vz-ph-tip" r={3.5} />
      </svg>
      <div className="vz-ph-controls">
        <button type="button" className="text-button vz-play" onClick={() => ((firstRun.current = false), setPlaying(!playing))}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          ref={scrub}
          className="vz-scrub"
          type="range"
          min={0}
          max={999}
          step={1}
          defaultValue={0}
          aria-label="Time in the period"
          onChange={(e) => {
            setPlaying(false);
            firstRun.current = false;
            time.current = (Number(e.target.value) / 1000) * model.period;
            draw();
          }}
        />
        <span className="vz-count mono vz-ph-read">
          t = <span ref={readT}>0.00</span> period
          {wave && (
            <>
              {' '}
              · height <span ref={readY}>0.00</span>
            </>
          )}
          {resultant && (
            <>
              {' '}
              · sum {fixed(resultant.amp, 2)} ∠ {fixed((resultant.phase * 180) / Math.PI, 0)}°
            </>
          )}
        </span>
      </div>
      {source === 'points' && (
        <div className="vz-controls">
          <label className="vz-slider">
            <span className="vz-slider-name">Circles</span>
            <input type="range" min={1} max={Math.min(N_MAX, all.length)} step={1} value={Math.min(count, N_MAX)} onChange={(e) => setCount(Number(e.target.value))} aria-valuetext={`${count} circles`} />
            <span className="vz-slider-value mono">{Math.min(count, N_MAX)}</span>
          </label>
        </div>
      )}
    </div>
  );
}
