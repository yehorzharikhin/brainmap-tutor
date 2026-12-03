import { useCallback, useEffect, useState } from 'react';
import { Icon, IconButton } from './Icon';
import { PageCard, type PageRef } from './TutorPages';
import { MathText } from './RichText';

/**
 * S-231: "Materials for extra learning" in Learn's right panel: 3-6 resources the tutor found on the web for this
 * topic at the learner's level. Every link was seen by the model and opened by Brain before it is shown; a model
 * that cannot browse gives search terms instead. Done / Useful / Not useful steer the next Refresh.
 * S-230: the pages the tutor wrote for the topic are listed here too, to open again later.
 */

type Verdict = 'done' | 'useful' | 'not-useful';
interface Material {
  id: string;
  title: string;
  url: string;
  source: string;
  kind: string;
  length: string;
  why: string;
  paid: boolean;
  verdict: Verdict | null;
}
interface MaterialsView {
  items: Material[];
  searchTerms: string[];
  note: string | null;
  browses: boolean;
}

const VERDICT_LABEL: Record<Verdict, string> = { done: 'Done', useful: 'Useful', 'not-useful': 'Not useful' };

export function Materials({ topicId, version }: { topicId: string; version: number }) {
  const [view, setView] = useState<MaterialsView | null>(null);
  const [pages, setPages] = useState<(PageRef & { createdAt: string })[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    void fetch(`/api/topics/${encodeURIComponent(topicId)}/materials`)
      .then((r) => r.json())
      .then((d: MaterialsView) => alive && setView(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topicId]);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/topics/${encodeURIComponent(topicId)}/pages`)
      .then((r) => r.json())
      .then((d: { pages?: (PageRef & { createdAt: string })[] }) => alive && setPages(d.pages ?? []))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topicId, version]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/topics/${encodeURIComponent(topicId)}/materials/refresh`, { method: 'POST' });
      const body = (await res.json()) as MaterialsView & { error?: string };
      if (!res.ok) setError(body.error ?? 'Could not look for materials.');
      else setView(body);
    } catch {
      setError('Could not reach Brain.');
    } finally {
      setBusy(false);
    }
  }, [topicId]);

  const mark = async (item: Material, verdict: Verdict) => {
    const next = item.verdict === verdict ? null : verdict;
    setView((v) => (v ? { ...v, items: v.items.map((x) => (x.id === item.id ? { ...x, verdict: next } : x)) } : v));
    await fetch(`/api/extra-materials/${encodeURIComponent(item.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verdict: next }) }).catch(() => {});
  };

  // S-241: take a source away (it stays as history, so it steers the next search).
  const remove = async (item: Material) => {
    setView((v) => (v ? { ...v, items: v.items.filter((x) => x.id !== item.id) } : v));
    await fetch(`/api/extra-materials/${encodeURIComponent(item.id)}`, { method: 'DELETE' }).catch(() => {});
  };
  // S-241: the whole list can fold to one line per source, so it never covers the notes.
  const [folded, setFolded] = useState(() => {
    try {
      // S-247: folded unless the learner opened it.
      return localStorage.getItem('brain.materials.folded') !== 'off';
    } catch {
      return false;
    }
  });
  const fold = () => {
    setFolded(!folded);
    try {
      localStorage.setItem('brain.materials.folded', folded ? 'off' : 'on');
    } catch {
      // Not kept in private mode.
    }
  };
  const [openWhy, setOpenWhy] = useState<string | null>(null);

  const items = view?.items ?? [];
  return (
    <section className="learn-aside-block materials" aria-label="Materials for extra learning">
      <h2 className="learn-aside-h materials-h">
        {items.length > 0 ? (
          <button className="materials-fold" onClick={fold} aria-expanded={!folded} title={folded ? 'Show each source in full' : 'One line per source'}>
            Materials for extra learning
            <Icon name="chevron" size={11} />
          </button>
        ) : (
          'Materials for extra learning'
        )}
        {items.length > 0 && (
          <button className="text-button materials-refresh" onClick={() => void refresh()} disabled={busy} title="Find new ones; the ones you rated stay as your history">
            Refresh
          </button>
        )}
      </h2>
      {items.length > 0 && (
        <ul className="materials-list" data-folded={folded || undefined}>
          {items.map((item) => (
            <li key={item.id} className="material" data-verdict={item.verdict ?? undefined}>
              <a className="material-title" href={item.url} target="_blank" rel="noopener noreferrer" title={folded ? item.title : undefined}>
                {item.title}
              </a>
              {!folded && (
                <>
                  <p className="material-meta">
                    {[item.source, item.kind, item.length].filter(Boolean).join(' · ')}
                    {item.paid && <span className="material-paid">Paid</span>}
                  </p>
                  {item.why && (
                    <button className="material-why" data-open={openWhy === item.id || undefined} aria-expanded={openWhy === item.id} onClick={() => setOpenWhy(openWhy === item.id ? null : item.id)} title={openWhy === item.id ? 'Show less' : 'Show all'}>
                      <MathText text={item.why} />
                    </button>
                  )}
                </>
              )}
              {/* Optional, small, only under the pointer (or the keyboard): what you made of it, or take it away. */}
              <div className="material-verdicts" role="group" aria-label={`Your verdict on ${item.title}`}>
                {(Object.keys(VERDICT_LABEL) as Verdict[]).map((v) => (
                  <button key={v} className="material-verdict" aria-pressed={item.verdict === v} onClick={() => void mark(item, v)}>
                    {VERDICT_LABEL[v]}
                  </button>
                ))}
                <IconButton name="trash" size={12} className="material-remove" label={`Remove ${item.title}`} title="Remove this source; it is not offered again" onClick={() => void remove(item)} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {view && view.searchTerms.length > 0 && (
        <div className="materials-terms">
          <p className="mm-label mono">Search for</p>
          <ul>
            {view.searchTerms.map((term) => (
              <li key={term}>
                <span>{term}</span>
                <IconButton name="copy" size={12} label="Copy" onClick={() => void navigator.clipboard?.writeText(term)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {(view?.note || error) && <p className="learn-aside-note materials-note">{error ?? view?.note}</p>}
      {items.length === 0 && (
        <p className="learn-aside-note">
          {busy ? (
            'Searching the web and checking each link…'
          ) : (
            <>
              Videos, courses and problem sets at your level.{' '}
              <button className="text-button" onClick={() => void refresh()}>
                Find some
              </button>
            </>
          )}
        </p>
      )}
      {busy && items.length > 0 && <p className="learn-aside-note">Searching the web and checking each link…</p>}
      {pages.length > 0 && (
        <div className="materials-pages">
          <p className="mm-label mono">Pages from your tutor</p>
          {pages.map((p) => (
            <PageCard key={p.id} page={p} compact />
          ))}
        </div>
      )}
    </section>
  );
}
