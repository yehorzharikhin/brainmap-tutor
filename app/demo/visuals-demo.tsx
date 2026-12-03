import '@fontsource-variable/hanken-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource-variable/newsreader';
import { parseVisual, VISUAL_LABELS, VISUAL_MORE_SAMPLES, VISUAL_SAMPLES, type VisualSpec } from '@brain/core';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/learn.css';
import '../src/styles/visuals.css';
import '../src/styles/visuals-concept.css';
import '../src/styles/visuals-maths.css';
import '../src/styles/visuals-matrix.css';
import { VisualFrame } from '../src/visuals/Visual';
import TUTOR from './tutor-wrote.json';

/**
 * 8C: the newest visual kinds as the tutor would write them, drawn by the
 * app's own components, in any of the six palettes, light or dark. The batch
 * shown is the list below; each kind has its sample and one or two more.
 */
const EXTRA: Record<string, unknown[]> = {
  'computation-graph': [
    {
      kind: 'computation-graph',
      title: 'A sigmoid, gate by gate',
      params: [
        { id: 'w', label: 'w', min: -3, max: 3, step: 0.1, value: 2 },
        { id: 'x', label: 'x', min: -3, max: 3, step: 0.1, value: -1 },
      ],
      nodes: [
        { id: 'w', op: 'input', param: 'w' },
        { id: 'x', op: 'input', param: 'x' },
        { id: 'z', op: 'mul', of: ['w', 'x'] },
        { id: 'nz', op: 'neg', of: ['z'] },
        { id: 'e', op: 'exp', of: ['nz'] },
        { id: 'one', op: 'const', value: 1 },
        { id: 'd', op: 'add', of: ['one', 'e'] },
        { id: 's', op: 'div', of: ['one', 'd'], label: 'σ' },
      ],
      output: 's',
      groups: [{ of: ['nz', 'e', 'one', 'd', 's'], label: 'sigmoid' }],
      try: ['Step back to the sigmoid group: is its gradient σ(1 − σ)?'],
    },
  ],
  transform: [
    { kind: 'transform', title: 'A reflection flips the orientation', matrix: [[0, 1], [1, 0]], show: { basis: true, square: true, eigen: true, det: true }, try: ['Play it: which way does the square turn over?'] },
    {
      kind: 'transform',
      title: 'A rotation has no real eigen-direction',
      params: [{ id: 'a', label: 'angle', min: 0, max: 180, step: 5, value: 90 }],
      matrix: [['cos(a*pi/180)', '-sin(a*pi/180)'], ['sin(a*pi/180)', 'cos(a*pi/180)']],
      interp: 'rotate',
      show: { basis: true, square: true, eigen: true, det: true },
      try: ['Set the angle to 180: now every direction stays on its line. Why?'],
    },
  ],
  'distribution-lab': [
    { kind: 'distribution-lab', title: 'How surprising is z = 2.1?', mode: 'tail', dist: { type: 'normal', mu: 0, sigma: 1, label: 'the null' }, params: [{ id: 'z', label: 'z', min: 0, max: 3.5, step: 0.05, value: 2.1 }], tail: { side: 'two', at: 'z', label: 'p' } },
    { kind: 'distribution-lab', title: 'A positive test', mode: 'icons', icons: { total: 1000, prior: 0.01, hit: 0.9, falseAlarm: 0.09, labels: ['has it', 'tests positive'] } },
  ],
  'matrix-view': [
    VISUAL_MORE_SAMPLES['matrix-view'],
    {
      kind: 'matrix-view',
      title: 'Edit distance from "cat" to "cart"',
      matrices: [
        {
          id: 'D',
          label: 'Edits needed',
          rows: [
            [0, 1, 2, 3, 4],
            [1, 0, 1, 2, 3],
            [2, 1, 0, 1, 2],
            [3, 2, 1, 1, 1],
          ],
          rowLabels: ['∅', 'c', 'a', 't'],
          colLabels: ['∅', 'c', 'a', 'r', 't'],
          scale: 'seq',
          show: 'both',
        },
      ],
      steps: [
        { light: { m: 'D', cells: [[1, 1], [0, 0], [0, 1], [1, 0]] }, note: 'c and c match: copy the diagonal, 0 edits.' },
        { light: { m: 'D', cells: [[2, 3], [1, 2], [2, 2], [1, 3]] }, note: 'a and r differ: 1 + the smallest of the three neighbours (0), so 1.' },
        { light: { m: 'D', cells: [[3, 4], [2, 3]] }, note: 't and t match: copy the diagonal. The answer, bottom right: 1 edit (insert r).' },
      ],
    },
  ],
  phasor: [
    VISUAL_MORE_SAMPLES.phasor,
    {
      kind: 'phasor',
      title: 'Voltages across R and L add as phasors',
      params: [{ id: 'XL', label: 'L voltage', min: 0, max: 2, step: 0.1, value: 1 }],
      phasors: [
        { freq: 1, amp: 1, phase: 0, label: 'V_R' },
        { freq: 1, amp: 'XL', phase: 90, label: 'V_L' },
      ],
      view: 'wave',
      try: ['Set the L voltage to 1: why is the sum 1.41, not 2?'],
    },
  ],
  'concept-map': [
    {
      kind: 'concept-map',
      title: 'The memory hierarchy, as one idea',
      root: { label: 'Make slow storage look fast', note: 'Keep what is used now close and small; fetch the rest when needed.' },
      nodes: [
        { id: 'cache', parent: 'root', label: 'Caching', rel: 'done by' },
        { id: 'loc', parent: 'cache', label: 'Locality', note: 'Programs reuse recent data (time) and its neighbours (space).' },
        { id: 'l1', parent: 'loc', label: 'CPU L1 and L2', example: true },
        { id: 'tlb', parent: 'loc', label: 'The TLB', example: true },
        { id: 'web', parent: 'loc', label: 'A browser cache', example: true },
        { id: 'vm', parent: 'root', label: 'Virtual memory', rel: 'and by' },
        { id: 'pages', parent: 'vm', label: 'Pages and page tables' },
        { id: 'swap', parent: 'vm', label: 'Swapping to disk' },
        { id: 'cost', parent: 'root', label: 'The price', rel: 'paid in' },
        { id: 'miss', parent: 'cost', label: 'Misses and their latency' },
      ],
      links: [{ from: 'tlb', to: 'pages', label: 'caches' }],
    },
  ],
  contrast: [
    {
      kind: 'contrast',
      title: 'P(A | B) or P(B | A)?',
      a: { label: 'Sensitivity', tex: 'P(+\\mid D)', note: 'what the test maker reports' },
      b: { label: 'What the patient wants', tex: 'P(D\\mid +)', note: 'what the doctor must work out' },
      rows: [
        { aspect: 'Given', a: 'that you have the disease', b: 'that the test is positive' },
        { aspect: 'Depends on how rare the disease is', a: 'no', b: 'yes, strongly', key: true },
        { aspect: 'Typical value', a: '0.99', b: 'often under 0.10', key: true },
        { aspect: 'Changes with the test', a: 'yes', b: 'yes' },
      ],
      trap: 'Reading a 99% sensitive test as "a positive result means a 99% chance of being ill".',
      takeaway: 'Turning one into the other needs the base rate: that is Bayes\' rule.',
      check: [
        { case: 'The chance that a mail flagged as spam really is spam', answer: 'b', why: 'Given the flag (the evidence), the chance of spam: the posterior.' },
        { case: 'The share of spam mails the filter catches', answer: 'a', why: 'Given spam, the chance it is flagged: the sensitivity.' },
      ],
    },
  ],
  derivation: [
    {
      kind: 'derivation',
      title: 'Least squares, in five lines',
      keys: { a: 'the residual', b: 'the weights' },
      steps: [
        { tex: 'L(\\hl{b}{w}) = \\lVert \\hl{a}{Xw - y} \\rVert^2' },
        { tex: 'L(\\hl{b}{w}) = (\\hl{a}{Xw - y})^\\top (\\hl{a}{Xw - y})', why: 'a squared length is a dot product with itself' },
        { tex: '\\nabla L(\\hl{b}{w}) = 2X^\\top(\\hl{a}{Xw - y})', why: 'differentiate: the chain rule through $Xw$' },
        { tex: 'X^\\top X\\,\\hl{b}{w} = X^\\top y', why: 'at the minimum the gradient is zero', ask: { q: 'What do we set to zero?', choices: ['The loss', 'The gradient', 'The weights'], answer: 1 } },
        { tex: '\\hl{b}{w} = (X^\\top X)^{-1} X^\\top y', why: 'solve, when $X^\\top X$ can be inverted' },
      ],
    },
  ],
};

const BATCH = ['concept-map', 'contrast', 'derivation', 'computation-graph', 'transform', 'distribution-lab', 'matrix-view', 'phasor'] as const;
const THEMES = [
  ['Warm light', 'chart', 'light'],
  ['Warm dark', 'chart', 'dark'],
  ['White', 'graphite', 'light'],
  ['Black', 'graphite', 'dark'],
  ['Lime', 'earth', 'light'],
  ['Brown', 'earth', 'dark'],
] as const;

function Demo() {
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const [, palette, mode] = THEMES[theme]!;
    document.documentElement.dataset.theme = mode;
    if (palette === 'chart') delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = palette;
  }, [theme]);
  return (
    <main className="demo">
      <header className="demo-head">
        <h1>New visual kinds</h1>
        <p>Drawn by Brain's own components. Click and step through them; switch the theme to see each in light and dark.</p>
        <div className="demo-themes" role="radiogroup" aria-label="Theme">
          {THEMES.map(([name], i) => (
            <button key={name} type="button" role="radio" aria-checked={i === theme} onClick={() => setTheme(i)}>
              {name}
            </button>
          ))}
        </div>
      </header>
      {BATCH.map((kind) => (
        <section key={kind} className="demo-kind">
          <h2>{VISUAL_LABELS[kind]}</h2>
          {[VISUAL_SAMPLES[kind], ...(EXTRA[kind] ?? []), ...((TUTOR as Record<string, { topic: string; ask: string; spec: unknown }[]>)[kind] ?? []).map((t) => ({ ...(t.spec as object), __asked: t.ask }))].map((raw, i) => {
            const parsed = parseVisual(JSON.stringify(raw));
            if (!parsed.ok) return <p key={i}>{parsed.error}</p>;
            const spec: VisualSpec = parsed.spec;
            return (
              <div key={i} className="demo-figure msg-tutor">
                {(raw as { __asked?: string }).__asked && (
                  <p className="demo-asked">
                    <b>Written by the tutor (Sonnet, Max learning)</b> when the learner asked: "{(raw as { __asked: string }).__asked}"
                  </p>
                )}
                <VisualFrame spec={spec} />
              </div>
            );
          })}
        </section>
      ))}
    </main>
  );
}

const style = document.createElement('style');
style.textContent = `
/* The app's shell fixes the page to one screen; the demo is a long page that scrolls. */
html, body, #root { height: auto; min-height: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--font-ui); overflow: auto; overflow-x: clip; }
.demo { max-width: 760px; margin: 0 auto; padding: 32px max(5vw, 16px) 96px; }
.demo-head h1 { font-size: 32px; letter-spacing: -0.02em; margin: 0 0 6px; }
.demo-head p { color: var(--ink-2); margin: 0 0 16px; }
.demo-themes { display: flex; flex-wrap: wrap; gap: 6px; position: sticky; top: 0; padding: 8px 0; background: var(--bg); z-index: 2; }
.demo-themes button { font: inherit; font-size: 13px; padding: 6px 10px; border: 1px solid var(--line-strong); border-radius: 3px; background: transparent; color: var(--ink); cursor: pointer; }
.demo-themes button[aria-checked='true'] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.demo-kind { margin-top: 48px; border-top: 2px solid var(--ink); padding-top: 12px; }
.demo-kind h2 { font-size: 22px; margin: 0 0 8px; }
.demo-figure { margin: 24px 0 40px; }
.demo-asked { font-size: 13px; color: var(--ink-2); margin: 0 0 8px; padding-left: 10px; border-left: 2px solid var(--line-strong); }
`;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
