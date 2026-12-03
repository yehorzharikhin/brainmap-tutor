import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type CalibrationSet } from '../lib/api';
import { useApp } from '../lib/store';
import { LEVEL_NAMES } from '../lib/format';
import { LevelMark } from './LevelMark';

// S-128: one set of level words everywhere.
const CHOICES = LEVEL_NAMES;

/**
 * Tier A calibration: every topic of a cluster on one sheet, one choice each,
 * in the order that makes later answers easier. Keys 1-4 rate the row in focus
 * and move on; nothing is saved until "Save".
 */
export function RatingSheet() {
  const target = useApp((s) => s.rating);
  const close = () => useApp.getState().openRating(null);
  const [set, setSet] = useState<CalibrationSet | null>(null);
  const [picks, setPicks] = useState<Record<string, number>>({});
  const [row, setRow] = useState(0);
  const [failed, setFailed] = useState(false);
  const rows = useRef<Array<HTMLLIElement | null>>([]);

  useEffect(() => {
    setSet(null);
    setPicks({});
    setRow(0);
    setFailed(false);
    if (!target) return;
    api
      .calibration(target)
      .then((s) => {
        setSet(s);
        // Start at the topic that was open, if any.
        const at = s.focus ? s.topics.findIndex((t) => t.topicId === s.focus) : -1;
        setRow(Math.max(0, at));
      })
      .catch(() => setFailed(true));
  }, [target]);

  useEffect(() => {
    rows.current[row]?.scrollIntoView({ block: 'nearest' });
  }, [row, set]);

  const count = Object.keys(picks).length;
  const changed = useMemo(
    () => (set ? set.topics.filter((t) => picks[t.topicId] !== undefined && (picks[t.topicId] !== t.level || t.evidence === 'estimated')) : []),
    [set, picks],
  );

  if (!target) return null;

  const pick = (topicId: string, level: number, index: number) => {
    setPicks((p) => ({ ...p, [topicId]: level }));
    if (set && index < set.topics.length - 1) setRow(index + 1);
  };
  const save = async () => {
    if (!set || changed.length === 0) return close();
    const reply = await useApp.getState().edit(() =>
      api.rate(
        changed.map((t) => ({ topicId: t.topicId, level: picks[t.topicId]! })),
        set.cluster.name,
      ),
    );
    if (reply) close();
  };

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="dialog dialog-wide sheet"
        role="dialog"
        aria-label="Rate what you know"
        tabIndex={-1}
        ref={(el) => {
          el?.focus({ preventScroll: true });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          } else if (set && /^[1-4]$/.test(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            const t = set.topics[row];
            if (t) pick(t.topicId, Number(e.key) - 1, row);
          } else if (set && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setRow((r) => Math.max(0, Math.min(set.topics.length - 1, r + (e.key === 'ArrowDown' ? 1 : -1))));
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            void save();
          }
        }}
      >
        <header className="sheet-head">
          <h2>{set ? set.cluster.name : 'Rate what you know'}</h2>
          <p>
            {set
              ? `${set.topics.length} topics. One choice each; keys 1 to 4 rate the marked row and move on.`
              : failed
                ? 'This cluster could not be loaded.'
                : 'Loading…'}
          </p>
        </header>

        {set && (
          <ol className="sheet-rows">
            {set.topics.map((t, i) => {
              const chosen = picks[t.topicId];
              return (
                <li
                  key={t.topicId}
                  ref={(el) => {
                    rows.current[i] = el;
                  }}
                  className="sheet-row"
                  data-current={i === row || undefined}
                  onClick={() => setRow(i)}
                >
                  <LevelMark level={chosen ?? t.level} size={20} color={`var(--d-${set.cluster.domainId}, var(--ink-2))`} />
                  <span className="sheet-title" title={t.summary}>
                    {t.title}
                  </span>
                  <span className="sheet-choices" role="radiogroup" aria-label={t.title}>
                    {CHOICES.map((name, level) => (
                      <button
                        key={name}
                        role="radio"
                        aria-checked={chosen === level}
                        data-was={chosen === undefined && t.evidence !== 'estimated' && t.level === level ? true : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          pick(t.topicId, level, i);
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        <div className="dialog-actions">
          <span className="dialog-note sheet-count">{count === 0 ? 'Skip any topic you are unsure about.' : `${count} rated`}</span>
          <button type="button" className="text-button" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={changed.length === 0} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
