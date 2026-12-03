import type { ContrastVisual, PanelSpec } from '@brain/core';
import katex from 'katex';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

type Side = 'a' | 'b';
const ANSWERS = ['a', 'b', 'both'] as const;

/** A short formula, typeset; plain text when it does not parse. */
function Tex({ tex }: { tex: string }) {
  const html = useMemo(() => katex.renderToString(tex, { throwOnError: false, output: 'html', strict: 'ignore' }), [tex]);
  return <span className="vz-ct-tex" dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * 8C (S-298): two ideas learners mix up, side by side (Rittle-Johnson, Star
 * and Durkin: both visible at once, aligned, described in the same words).
 * Rows that are the real difference carry a mark; the others can be hidden.
 * The confusion is said out loud above the table (refutation text), and a few
 * cases ask "which one is this?", one at a time, with the reason at once; the
 * take-away comes after them. The sides are told apart by a letter and a
 * shape, not by colour, so neither reads as the right one.
 */
export function ContrastFigure({ spec, picture }: { spec: ContrastVisual; picture: (panel: PanelSpec) => ReactNode }) {
  const [onlyKey, setOnlyKey] = useState(false);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<(typeof ANSWERS)[number] | null>(null);
  const [right, setRight] = useState(0);
  useEffect(() => {
    setAt(0);
    setPicked(null);
    setRight(0);
  }, [spec]);
  const hasKey = spec.rows.some((r) => r.key);
  const rows = onlyKey ? spec.rows.filter((r) => r.key) : spec.rows;
  const cases = spec.check ?? [];
  const current = cases[at];
  const finished = cases.length > 0 && at >= cases.length;
  const name = (s: Side) => spec[s].label;

  const answer = (choice: (typeof ANSWERS)[number]) => {
    if (picked || !current) return;
    setPicked(choice);
    if (choice === current.answer) setRight((n) => n + 1);
  };

  return (
    <div className="vz-ct">
      {spec.trap && (
        <p className="vz-ct-trap">
          <span className="vz-ct-trap-word">The trap</span> {spec.trap}
        </p>
      )}
      <div className="vz-ct-grid" role="table" aria-label={`${name('a')} and ${name('b')}, side by side`}>
        <div className="vz-ct-row vz-ct-head" role="row">
          <span role="columnheader">
            {hasKey && (
              <button type="button" className="text-button vz-ct-filter" aria-pressed={onlyKey} onClick={() => setOnlyKey(!onlyKey)}>
                {onlyKey ? 'Show every row' : 'Only the differences'}
              </button>
            )}
          </span>
          {(['a', 'b'] as const).map((s) => (
            <div key={s} className="vz-ct-side" data-side={s} role="columnheader">
              <p className="vz-ct-name">
                <span className="vz-ct-mark" aria-hidden="true" />
                {spec[s].label}
              </p>
              {spec[s].tex && <Tex tex={spec[s].tex!} />}
              {spec[s].note && <p className="vz-ct-sidenote">{spec[s].note}</p>}
            </div>
          ))}
        </div>
        {(spec.a.picture || spec.b.picture) && (
          // Pictures get a row of their own, side by side when there is room, else one above the other:
          // squeezed into half a column their labels would be too small to read.
          <div className="vz-ct-pictures" role="row">
            {(['a', 'b'] as const).map((s) =>
              spec[s].picture ? (
                <div key={s} className="vz-ct-picture" data-side={s} role="cell">
                  <p className="vz-ct-name vz-ct-picture-name">
                    <span className="vz-ct-mark" aria-hidden="true" />
                    {spec[s].label}
                  </p>
                  {picture(spec[s].picture as PanelSpec)}
                </div>
              ) : null,
            )}
          </div>
        )}
        {rows.map((r, i) => (
          <div key={i} className="vz-ct-row" role="row" data-key={r.key || undefined} data-quiet={(hasKey && !r.key) || undefined}>
            <span className="vz-ct-aspect" role="rowheader">
              {r.aspect}
            </span>
            <span className="vz-ct-cell" role="cell" data-side="a">
              {r.a}
            </span>
            <span className="vz-ct-cell" role="cell" data-side="b">
              {r.b}
            </span>
          </div>
        ))}
      </div>
      {cases.length > 0 && (
        <section className="vz-ct-check" aria-label="Which one is this?">
          {!finished && current ? (
            <>
              <p className="vz-ct-count mono">
                {at + 1} of {cases.length}
              </p>
              <p className="vz-ct-case">{current.case}</p>
              <div className="vz-ct-choices">
                {ANSWERS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="vz-ct-choice"
                    data-side={c}
                    data-picked={picked === c || undefined}
                    data-right={(picked && c === current.answer) || undefined}
                    disabled={Boolean(picked)}
                    onClick={() => answer(c)}
                  >
                    {c !== 'both' && <span className="vz-ct-mark" aria-hidden="true" />}
                    {c === 'both' ? 'Both' : name(c)}
                  </button>
                ))}
              </div>
              {picked && (
                <p className="vz-ct-why" data-right={picked === current.answer || undefined}>
                  <b>{picked === current.answer ? 'Right.' : `Not quite: ${current.answer === 'both' ? 'both' : name(current.answer)}.`}</b> {current.why}
                </p>
              )}
              {picked && (
                <button type="button" className="text-button vz-ct-next" onClick={() => (setAt(at + 1), setPicked(null))}>
                  {at + 1 < cases.length ? 'Next case' : 'See the take-away'}
                </button>
              )}
            </>
          ) : (
            <p className="vz-ct-score">
              <b>
                {right} of {cases.length} right.
              </b>{' '}
              <button type="button" className="text-button" onClick={() => (setAt(0), setPicked(null), setRight(0))}>
                Try again
              </button>
            </p>
          )}
        </section>
      )}
      {spec.takeaway && (cases.length === 0 || finished) && <p className="vz-ct-takeaway">{spec.takeaway}</p>}
    </div>
  );
}
