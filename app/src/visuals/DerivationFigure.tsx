import type { DerivationVisual } from '@brain/core';
import katex from 'katex';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const KEYS = ['a', 'b', 'c', 'd'] as const;

/**
 * A derivation line as HTML: `\hl{a}{…}` becomes a span of class `dk-a`. Only
 * that one command is trusted, and only with those four classes, so nothing
 * else in a line can put HTML on the page.
 */
export function derivationHtml(tex: string, display = true): string {
  return katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    output: 'html',
    strict: 'ignore',
    macros: { '\\hl': '\\htmlClass{dk-#1}{#2}' },
    trust: (context: { command: string; class?: string }) => context.command === '\\htmlClass' && /^dk-[a-d]$/.test(context.class ?? ''),
  });
}

/** A reason in words, its $…$ typeset (escaped text otherwise). */
function inlineMath(text: string): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split(/(\$[^$]+\$)/)
    .map((part) => (part.length > 2 && part.startsWith('$') && part.endsWith('$') ? derivationHtml(part.slice(1, -1), false) : esc(part)))
    .join('');
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * 8C (S-298): a derivation one line at a time (Manim's matched transforms,
 * BetterExplained's colourised equations, subgoal labels): the same quantity
 * keeps its colour and its underline from line to line and glides from where
 * it was to where it is now; each line says why it follows; a line may first
 * ask the learner to predict it. The current line is in full ink, earlier ones
 * quieter. The learner steps; nothing plays by itself.
 */
export function DerivationFigure({ spec }: { spec: DerivationVisual }) {
  const html = useMemo(() => spec.steps.map((s) => derivationHtml(s.tex)), [spec]);
  const [shown, setShown] = useState(1);
  const [guess, setGuess] = useState<Record<number, number>>({});
  const list = useRef<HTMLOListElement>(null);
  const before = useRef<Map<string, DOMRect> | null>(null);
  useEffect(() => {
    setShown(1);
    setGuess({});
  }, [spec]);

  const next = spec.steps[shown];
  const waiting = next?.ask && guess[shown] === undefined;
  const reveal = (n: number) => {
    // FLIP: where each key sits in the current last line, so the new line's copy can glide from there.
    const last = list.current?.querySelector<HTMLElement>(`li[data-n="${shown - 1}"]`);
    before.current = new Map();
    if (last) for (const k of KEYS) {
      const el = last.querySelector(`.dk-${k}`);
      if (el) before.current.set(k, el.getBoundingClientRect());
    }
    setShown(Math.max(1, Math.min(spec.steps.length, n)));
  };

  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!from || reduced()) return;
    const line = list.current?.querySelector<HTMLElement>(`li[data-n="${shown - 1}"]`);
    if (!line) return;
    const moves: Animation[] = [];
    for (const [k, rect] of from) {
      const el = line.querySelector<HTMLElement>(`.dk-${k}`);
      if (!el) continue;
      const now = el.getBoundingClientRect();
      const dx = rect.left - now.left;
      const dy = rect.top - now.top;
      if (Math.abs(dx) + Math.abs(dy) < 1) continue;
      moves.push(el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: 360, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' }));
    }
    if (!moves.length) return;
    // While the terms glide in from the line above, the line does not clip them (design review 8C).
    line.dataset.glide = '';
    void Promise.all(moves.map((m) => m.finished)).finally(() => delete line.dataset.glide);
  }, [shown]);

  const keys = KEYS.filter((k) => spec.keys?.[k]);
  return (
    <div className="vz-dv">
      {keys.length > 0 && (
        <ul className="vz-dv-keys" aria-label="Colours">
          {keys.map((k) => (
            <li key={k}>
              <span className={`vz-dv-key dk-${k}`}>{spec.keys![k]}</span>
            </li>
          ))}
        </ul>
      )}
      <ol className="vz-dv-lines" ref={list}>
        <li className="vz-dv-sizer" aria-hidden="true">
          <div className="vz-dv-math">
            {html.map((h, i) => (
              <div key={i} dangerouslySetInnerHTML={{ __html: h }} />
            ))}
          </div>
        </li>
        {spec.steps.slice(0, shown).map((s, i) => (
          <li key={i} data-n={i} data-now={i === shown - 1 || undefined}>
            <div className="vz-dv-math" dangerouslySetInnerHTML={{ __html: html[i]! }} />
            {s.why && <p className="vz-dv-why" dangerouslySetInnerHTML={{ __html: inlineMath(s.why) }} />}
          </li>
        ))}
      </ol>
      {waiting && next?.ask && (
        <div className="vz-dv-ask">
          <p className="vz-dv-q">{next.ask.q}</p>
          <div className="vz-dv-choices">
            {next.ask.choices.map((c, i) => (
              <button key={i} type="button" className="vz-dv-choice" onClick={() => (setGuess({ ...guess, [shown]: i }), reveal(shown + 1))}>
                {c}
              </button>
            ))}
          </div>
        </div>
      )}
      {guess[shown - 1] !== undefined && spec.steps[shown - 1]?.ask && (
        <p className="vz-dv-verdict" data-right={guess[shown - 1] === spec.steps[shown - 1]!.ask!.answer || undefined}>
          {guess[shown - 1] === spec.steps[shown - 1]!.ask!.answer ? 'Right.' : `Not quite: it is ${spec.steps[shown - 1]!.ask!.choices[spec.steps[shown - 1]!.ask!.answer]}.`}
        </p>
      )}
      <div className="vz-dv-nav">
        <button type="button" className="text-button" disabled={shown <= 1} onClick={() => reveal(shown - 1)}>
          Back
        </button>
        <span className="mono">
          {shown} of {spec.steps.length}
        </span>
        {!waiting && (
          <button type="button" className="text-button vz-dv-next" disabled={shown >= spec.steps.length} onClick={() => reveal(shown + 1)}>
            Next line
          </button>
        )}
        {shown < spec.steps.length && (
          <button type="button" className="text-button vz-dv-all" onClick={() => reveal(spec.steps.length)}>
            Show all
          </button>
        )}
      </div>
    </div>
  );
}
