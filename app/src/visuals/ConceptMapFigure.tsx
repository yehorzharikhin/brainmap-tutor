import { conceptDepths, conceptPath, type ConceptMapVisual } from '@brain/core';
import { useMemo, useState, type ReactNode } from 'react';

type Node = ConceptMapVisual['nodes'][number];

/**
 * 8C (S-298): a topic's big picture as a column tree, the way a good map of a
 * subject reads (Novak's concept maps, Quanta's map of mathematics): the
 * general idea at the top, the big branches as columns, the general case and
 * its applications as indented chips under each, each link labelled so the map
 * reads as sentences. "You are here" is a ring, a word and the path from the
 * root in the accent; what is done is filled. Choosing a node shows its note
 * and its cross-links in one line under the map. The player walks it from the
 * root one level at a time; before the walk, all of it shows.
 */
export function ConceptMapFigure({ spec, step }: { spec: ConceptMapVisual; step: number }) {
  const depth = useMemo(() => conceptDepths(spec), [spec]);
  const children = useMemo(() => {
    const out = new Map<string, Node[]>();
    for (const n of spec.nodes) out.set(n.parent, [...(out.get(n.parent) ?? []), n]);
    return out;
  }, [spec]);
  const path = useMemo(() => new Set(conceptPath(spec, spec.here)), [spec]);
  const done = useMemo(() => new Set(spec.done ?? []), [spec]);
  const [chosen, setChosen] = useState<string | null>(null);
  // Before the walk (-1) every level shows; step k shows the root and k levels under it.
  const shows = (id: string) => step < 0 || (depth.get(id) ?? 0) <= step;
  const branches = children.get('root') ?? [];
  const chosenNode = chosen === 'root' ? { label: spec.root.label, note: spec.root.note } : spec.nodes.find((n) => n.id === chosen);
  const links = (spec.links ?? []).filter((l) => l.from === chosen || l.to === chosen);
  const label = (id: string) => (id === 'root' ? spec.root.label : (spec.nodes.find((n) => n.id === id)?.label ?? id));

  const chip = (id: string, text: string, extra: { rel?: string; example?: boolean } = {}) => (
    <button
      type="button"
      className="vz-cm-chip"
      data-here={spec.here === id || undefined}
      data-path={(path.has(id) && spec.here !== id) || undefined}
      data-done={done.has(id) || undefined}
      data-todo={(spec.here && !done.has(id) && !path.has(id)) || undefined}
      data-example={extra.example || undefined}
      data-chosen={chosen === id || undefined}
      aria-pressed={chosen === id}
      aria-label={extra.example ? `Example: ${text}` : undefined}
      onClick={() => setChosen(chosen === id ? null : id)}
    >
      <span className="vz-cm-label">{text}</span>
      {spec.here === id && <span className="vz-cm-here">you are here</span>}
    </button>
  );

  const tree = (parent: string): ReactNode => {
    const list = (children.get(parent) ?? []).filter((n) => shows(n.id));
    if (!list.length) return null;
    return (
      <ul className="vz-cm-tree">
        {list.map((n) => (
          <li key={n.id} data-path={path.has(n.id) || undefined}>
            {n.rel && <span className="vz-cm-rel">{n.rel}</span>}
            {chip(n.id, n.label, { example: n.example })}
            {tree(n.id)}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className="vz-cm" data-wide={branches.length > 4 || undefined}>
      <div className="vz-cm-root">{chip('root', spec.root.label)}</div>
      <ol className="vz-cm-branches" data-count={Math.min(branches.length, 4)}>
        {branches.filter((b) => shows(b.id)).map((b) => (
          <li key={b.id} className="vz-cm-branch" data-path={path.has(b.id) || undefined}>
            {b.rel && <span className="vz-cm-rel">{b.rel}</span>}
            {chip(b.id, b.label, { example: b.example })}
            {tree(b.id)}
          </li>
        ))}
      </ol>
      <p className="vz-cm-note" aria-live="polite">
        {chosenNode ? (
          <>
            <b>{chosenNode.label}</b>
            {chosenNode.note ? `: ${chosenNode.note}` : ''}
            {links.map((l, i) => (
              <span key={i} className="vz-cm-link">
                {chosenNode.note || i > 0 ? ' · ' : ' '}
                {l.from === chosen ? (
                  <>
                    <i>{l.label ?? 'relates to'}</i> {label(l.to)}
                  </>
                ) : (
                  <>
                    {label(l.from)} <i>{l.label ?? 'relates to'}</i> this
                  </>
                )}
              </span>
            ))}
          </>
        ) : (
          <span className="vz-cm-hint">Choose a part to read about it.</span>
        )}
      </p>
    </div>
  );
}
