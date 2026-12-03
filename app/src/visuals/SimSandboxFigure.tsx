import { simInit, simStep, type Env, type SimSandboxVisual, type SimState } from '@brain/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from './PlotCanvas';

const W = 640;
const TRAIL = 40;

/**
 * A small world of bodies following the spec's rules (5D). The maths is
 * core's `simStep`; this draws it. Frames run outside React (positions are
 * written straight to the SVG), it starts paused when the learner prefers
 * less motion, and sliders change the rules without restarting.
 */
export function SimSandboxFigure({ spec, env }: { spec: SimSandboxVisual; env: Env }) {
  const { w, h } = spec.bounds;
  const H = Math.round(Math.min(420, Math.max(200, (W * h) / w)));
  const scale = Math.min((W - 20) / w, (H - 20) / h);
  const ox = 10;
  const oy = (H - h * scale) / 2;
  const sx = (x: number) => ox + x * scale;
  const sy = (y: number) => oy + (h - y) * scale;

  const [running, setRunning] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [time, setTime] = useState(0);
  const envRef = useRef(env);
  envRef.current = env;
  const state = useRef<SimState>(simInit(spec, env));
  const trails = useRef<Array<Array<[number, number]>>>([]);
  const dots = useRef<Array<SVGCircleElement | null>>([]);
  const lines = useRef<Array<SVGPolylineElement | null>>([]);
  const [epoch, setEpoch] = useState(0);

  const draw = () => {
    state.current.bodies.forEach((b, i) => {
      const dot = dots.current[i];
      if (dot) {
        dot.setAttribute('cx', String(sx(b.x)));
        dot.setAttribute('cy', String(sy(b.y)));
      }
      if (spec.trail) {
        const t = (trails.current[i] ??= []);
        t.push([sx(b.x), sy(b.y)]);
        if (t.length > TRAIL) t.shift();
        lines.current[i]?.setAttribute('points', t.map((p) => p.join(',')).join(' '));
      }
    });
  };

  // A new spec or a reset starts over from the init formulas.
  useEffect(() => {
    state.current = simInit(spec, envRef.current);
    trails.current = [];
    setTime(0);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, epoch]);

  // Runs only while on screen.
  const svg = useRef<SVGSVGElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!running || !visible) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let shown = 0;
    const tick = (now: number) => {
      // Real time drives the model: about one second of model time per second, at most 8 ticks a frame.
      acc += Math.min(0.1, (now - last) / 1000);
      last = now;
      let n = 0;
      while (acc >= spec.dt && n < 8) {
        state.current = simStep(state.current, spec, envRef.current);
        acc -= spec.dt;
        n++;
      }
      draw();
      if (now - shown > 200) {
        shown = now;
        setTime(state.current.t);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, visible, spec]);

  const start = useMemo(() => simInit(spec, env), [spec, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="vz-sim">
      <svg ref={svg} className="vz-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? 'Simulation'}>
        <rect className="vz-sim-box" x={ox} y={oy} width={w * scale} height={h * scale} />
        {spec.trail && start.bodies.map((_, i) => <polyline key={`t${i}-${epoch}`} ref={(el) => {
              lines.current[i] = el;
            }} className="vz-sim-trail" />)}
        {start.bodies.map((b, i) => (
          <circle key={`b${i}-${epoch}`} ref={(el) => {
            dots.current[i] = el;
          }} cx={sx(b.x)} cy={sy(b.y)} r={i === 0 ? 5 : 3.6} className="vz-sim-body" data-first={i === 0 || undefined} />
        ))}
      </svg>
      <div className="vz-steps vz-sim-controls">
        <button type="button" className="text-button" onClick={() => setRunning(!running)}>
          {running ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setEpoch(epoch + 1);
          }}
        >
          Reset
        </button>
        <span className="vz-count mono">t = {fmt(time)}</span>
      </div>
    </div>
  );
}
