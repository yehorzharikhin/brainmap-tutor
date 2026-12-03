import { useEffect, useState } from 'react';
import { api, type ReviewItem } from '../lib/api';
import { useApp } from '../lib/store';
import { IconButton } from './Icon';
import { LevelMark } from './LevelMark';

/**
 * Review topics (S-146): what is due, as a list, or lit on the map. Reviews
 * stay out of sight on Today until asked for.
 */
export function ReviewSheet({ onClose }: { onClose(): void }) {
  const launch = useApp((s) => s.launch);
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  useEffect(() => {
    void api
      .reviews()
      .then(setItems)
      .catch(() => setItems([]));
  }, []);

  const onMap = () => {
    const app = useApp.getState();
    app.setScope(null);
    app.setHighlight({ topicIds: (items ?? []).map((i) => i.topicId), key: `reviews:${items?.length ?? 0}`, label: `Due for review · ${items?.length ?? 0}` });
    app.navigate('graph');
    onClose();
  };
  const review = (topicId?: string) => {
    onClose();
    void launch('review', topicId);
  };

  return (
    <div className="dialog-veil" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog review-sheet" role="dialog" aria-label="Review topics" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
        <header className="review-head">
          <h2>Review topics</h2>
          <IconButton name="close" label="Close" onClick={onClose} autoFocus />
        </header>
        {items === null ? (
          <p className="settings-note">Looking…</p>
        ) : items.length === 0 ? (
          <p className="settings-note">Nothing is due.</p>
        ) : (
          <ol className="review-list">
            {items.map((i) => (
              <li key={i.topicId}>
                <LevelMark level={i.level} size={16} color={`var(--d-${i.domainId}, var(--ink-2))`} />
                <button className="review-title" onClick={() => review(i.topicId)} title="Review this one: about ten minutes">
                  {i.title}
                </button>
                <span className="review-where">{i.clusterName}</span>
                <span className="mono review-recall" title="About how much of it you still recall; a review brings it back">
                  recall {Math.round(i.recall * 100)}%
                </span>
              </li>
            ))}
          </ol>
        )}
        <footer className="review-foot">
          <button className="btn btn-primary" disabled={!items?.length} onClick={() => review(items?.[0]?.topicId)}>
            Start reviewing
          </button>
          <button className="text-button" disabled={!items?.length} onClick={onMap}>
            Show on the map
          </button>
        </footer>
      </div>
    </div>
  );
}
