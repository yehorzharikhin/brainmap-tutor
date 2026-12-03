import { VERDICT_LABELS, VISUAL_LABELS, describeRanking, type VisualKind, type VisualOverride } from '@brain/core';
import { useCallback, useEffect, useState } from 'react';
import { visualsApi, type VisualPreferences } from '../lib/visuals';

/** What each kind is for, short enough for one row (the prompt's fuller text is VISUAL_USES). */
const SHORT_USE: Record<VisualKind, string> = {
  explorable: 'A model with sliders',
  'plot-lab': 'Functions, curves, fields',
  stepper: 'Code run step by step',
  'system-flow': 'Flow through parts with limits',
  'memory-layout': 'Bytes, padding, cache lines',
  'scene-3d': 'Geometry in space',
  graph: 'Graphs and trees',
  array: 'Sorting, searching, pointers',
  'state-machine': 'States and transitions on an input',
  timeline: 'Work over time in lanes',
  'sim-sandbox': 'Bodies following simple rules',
  'zoom-stack': 'One system at nested scales',
  'mini-lab': 'A plane with points to drag',
  'concept-map': 'The big picture of a topic',
  contrast: 'Two ideas that get mixed up',
  derivation: 'A derivation line by line',
  'computation-graph': 'Values forward, gradients back',
  transform: 'A matrix bending the plane',
  'distribution-lab': 'Sampling, tails, base rates',
  'matrix-view': 'Matrices in numbers and colour',
  phasor: 'Circles that add up to a wave',
  composite: 'Linked panels that step together',
  explorer: 'A whole concept in stages',
};

const CHOICES: Array<{ id: VisualOverride | null; label: string }> = [
  { id: null, label: 'Auto' },
  { id: 'prefer', label: 'Prefer' },
  { id: 'avoid', label: 'Off' },
];

/**
 * Settings → Visuals (A3): what the ratings under visuals have taught the
 * tutor, per domain, and the learner's own say: prefer a kind, or turn it off.
 * Row controls appear on hover or focus; a set override always shows.
 */
export function VisualSettings() {
  const [domain, setDomain] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<VisualPreferences | null>(null);
  const load = useCallback(async () => setPrefs(await visualsApi.preferences(domain).catch(() => null)), [domain]);
  useEffect(() => void load(), [load]);
  if (!prefs) return null;
  const ranking = domain ? prefs.ranking : prefs.overall;
  const { best, less } = describeRanking(ranking);
  const set = async (kind: VisualKind, value: VisualOverride | null) => {
    await visualsApi.override(kind, value);
    await load();
  };
  return (
    <section className="settings-block" aria-labelledby="visuals-h">
      <header>
        <h2 id="visuals-h">Visuals</h2>
        <p>The tutor learns which kinds of visual help you. Prefer a kind or turn one off; your choice wins.</p>
      </header>
      <div className="settings-body">
        {prefs.domains.length > 0 && (
          <div className="vs-domains" role="group" aria-label="Part of the map">
            <button type="button" className="text-button" aria-pressed={domain === null} onClick={() => setDomain(null)}>
              <span className="vz-choice-name">Everywhere</span>
            </button>
            {prefs.domains.map((d) => (
              <button key={d.id} type="button" className="text-button" aria-pressed={domain === d.id} onClick={() => setDomain(d.id)}>
                <span className="vz-choice-name">{d.label}</span>
                <span className="mono vs-n">{d.rated}</span>
              </button>
            ))}
          </div>
        )}
        <p className="vs-summary">
          {ranking.rated === 0 && !best.length && !less.length && !ranking.kinds.some((k) => k.used > 0) ? (
            'Nothing learned yet. Use a few visuals in a session, or answer "Did this help?" under one, and this fills in.'
          ) : (
            <>
              {best.length > 0 && (
                <>
                  You learn best from <b>{best.join(', ')}</b>.{' '}
                </>
              )}
              {less.length > 0 && <>Less from {less.join(', ')}.</>}
              {ranking.tilt === 'simpler' && ' Visuals are kept simpler: they were often too much.'}
              {ranking.tilt === 'deeper' && ' Visuals go deeper: they were often too simple.'}
            </>
          )}
        </p>
        <ol className="vs-kinds">
          {ranking.kinds.map((k) => {
            const counts = (Object.keys(k.counts) as Array<keyof typeof k.counts>).filter((v) => k.counts[v] > 0).map((v) => `${k.counts[v]} ${VERDICT_LABELS[v].toLowerCase()}`);
            // S-214: the counts say it; "from use" and "from ratings" explained nothing.
            if (k.used > 0) counts.push(`${k.used} used`);
            return (
              <li key={k.kind} className="vs-kind" data-override={k.override}>
                <span className="vs-name">{VISUAL_LABELS[k.kind]}</span>
                <span className="vs-use">{SHORT_USE[k.kind]}</span>
                <span className="vs-counts mono" title="How often you used this kind, and what you said of it">
                  {counts.join(' · ')}
                </span>
                <span className="vs-choice" role="radiogroup" aria-label={`${VISUAL_LABELS[k.kind]}: use`}>
                  {CHOICES.map((c) => (
                    <button key={c.label} type="button" role="radio" className="text-button" aria-checked={(k.override ?? null) === c.id} onClick={() => void set(k.kind, c.id)}>
                      {c.label}
                    </button>
                  ))}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
