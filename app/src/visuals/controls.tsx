import { clampParam, type Env, type Param } from '@brain/core';
import { useEffect, useRef, useState } from 'react';
import { fmt } from './PlotCanvas';

export interface Toggle {
  id: string;
  label: string;
}

/** Sliders (and on/off words) that set a visual's names; values sit in mono next to the label. */
export function Sliders({ params, toggles = [], env, onChange }: { params: readonly Param[]; toggles?: readonly Toggle[]; env: Env; onChange: (env: Env) => void }) {
  if (!params.length && !toggles.length) return null;
  return (
    <div className="vz-controls">
      {params.map((p) => {
        const step = p.step ?? niceStep(p.max - p.min);
        const value = env[p.id] ?? p.min;
        return (
          <label key={p.id} className="vz-slider">
            <span className="vz-slider-name">{p.label ?? p.id}</span>
            <input
              type="range"
              min={p.min}
              max={p.max}
              step={step}
              value={value}
              onChange={(e) => onChange({ ...env, [p.id]: clampParam(p, Number(e.target.value)) })}
              aria-valuetext={`${fmt(value)}${p.unit ? ` ${p.unit}` : ''}`}
            />
            <span className="vz-slider-value mono">
              {fmt(value)}
              {p.unit && <span className="vz-unit">{p.unit}</span>}
            </span>
          </label>
        );
      })}
      {toggles.map((t) => {
        const on = (env[t.id] ?? 0) > 0;
        return (
          <button key={t.id} type="button" className="text-button vz-toggle" aria-pressed={on} onClick={() => onChange({ ...env, [t.id]: on ? 0 : 1 })}>
            <span className="vz-toggle-box" aria-hidden="true" />
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

function niceStep(span: number): number {
  const raw = span / 100;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
}

/**
 * Back, play / pause, next and a scrubber for anything with steps. Step -1 is
 * the starting state. Arrow keys work while the player has focus.
 */
/** `compact`: no scrubber and no count (a figure that already shows everything, walked only on request). */
export function Player({ steps, step, onStep, label = 'Steps', compact = false, start = 'Step through' }: { steps: number; step: number; onStep: (n: number) => void; label?: string; compact?: boolean; start?: string }) {
  const [playing, setPlaying] = useState(false);
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!playing) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = setInterval(() => {
      if (stepRef.current >= steps - 1) {
        setPlaying(false);
        return;
      }
      onStep(stepRef.current + 1);
    }, reduced ? 1600 : 1100);
    return () => clearInterval(timer);
  }, [playing, steps, onStep]);
  if (steps <= 0) return null;
  const play = () => {
    if (step >= steps - 1) onStep(-1);
    setPlaying(!playing);
  };
  return (
    <div
      className="vz-player"
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' && step < steps - 1) onStep(step + 1);
        else if (e.key === 'ArrowLeft' && step > -1) onStep(step - 1);
        else if (e.key === ' ') {
          e.preventDefault();
          play();
        } else return;
        e.stopPropagation();
      }}
    >
      <button type="button" className="text-button" disabled={step < 0} onClick={() => onStep(step - 1)}>
        Back
      </button>
      <button type="button" className="text-button vz-play" onClick={play}>
        {playing ? 'Pause' : step >= steps - 1 ? 'Replay' : 'Play'}
      </button>
      <button type="button" className="text-button" disabled={step >= steps - 1} onClick={() => onStep(step + 1)}>
        {step < 0 ? start : 'Next'}
      </button>
      {!compact && (
      <input
        className="vz-scrub"
        type="range"
        min={-1}
        max={steps - 1}
        step={1}
        value={step}
        aria-label="Scrub"
        onChange={(e) => {
          setPlaying(false);
          onStep(Number(e.target.value));
        }}
        style={{ ['--at' as string]: `${((step + 1) / steps) * 100}%` }}
      />
      )}
      {/* Every counter in the family reads "n of m" (a compact player too, once it has started). */}
      {(!compact || step >= 0) && <span className="mono vz-count">{step < 0 ? `start · ${steps} ${steps === 1 ? 'step' : 'steps'}` : `${step + 1} of ${steps}`}</span>}
    </div>
  );
}
