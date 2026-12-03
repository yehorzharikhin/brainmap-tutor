import { useCallback, useEffect, useState } from 'react';
import { Icon } from './Icon';
import { api, type TuneEntry, type TuneView } from '../lib/api';

const VERB: Record<TuneEntry['kind'], string> = { add: 'Added', rewrite: 'Reworded', retire: 'Switched off' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** One change the tutor made to how it teaches, or proposes: what, why on hover, and the way back. */
export function TuneRow({ entry, onRevert, onDecide }: { entry: TuneEntry; onRevert?: () => void; onDecide?: (accept: boolean) => void }) {
  const closed = entry.state === 'reverted' || entry.state === 'dismissed';
  return (
    <li className="tune-row" data-state={entry.state} title={entry.why || undefined}>
      <span className="tune-verb">{entry.state === 'pending' ? 'Proposed' : VERB[entry.kind]}</span>
      <span className="tune-text">{entry.text}</span>
      <span className="tune-date mono">{day(entry.at)}</span>
      <span className="tune-acts">
        {entry.state === 'applied' && (
          <button className="text-button" onClick={onRevert}>
            Revert
          </button>
        )}
        {entry.state === 'pending' && (
          <>
            <button className="text-button" onClick={() => onDecide?.(true)}>
              Apply
            </button>
            <button className="text-button" onClick={() => onDecide?.(false)}>
              Dismiss
            </button>
          </>
        )}
        {closed && <span className="tune-closed">{entry.state === 'reverted' ? 'Reverted' : 'Dismissed'}</span>}
      </span>
    </li>
  );
}

/** Settings: what the tutor changed about its own teaching (ADR 0022), each with Revert; big changes wait here for a yes. */
export function TuneLog({ onChange }: { onChange: () => void }) {
  const [view, setView] = useState<TuneView | null>(null);
  const load = useCallback(() => void api.tuneLog().then(setView).catch(() => setView(null)), []);
  useEffect(load, [load]);
  if (!view) return null;
  const done = (next: Promise<TuneView>) =>
    void next
      .then((v) => {
        setView(v);
        onChange();
      })
      .catch(load);

  return (
    <div className="tune">
      <label className="tune-auto">
        <button className="tick" role="switch" aria-checked={view.auto} aria-label="The tutor tunes itself" onClick={() => done(api.tuneAuto(!view.auto))}>
          <Icon name="check" size={13} />
        </button>
        The tutor adjusts this list itself from your feedback
      </label>
      {view.log.length > 0 && (
        <ul className="tune-log" aria-label="Changes the tutor made">
          {view.log.slice(0, 12).map((entry) => (
            <TuneRow key={entry.id} entry={entry} onRevert={() => done(api.tuneRevert(entry.id))} onDecide={(accept) => done(api.tuneDecide(entry.id, accept))} />
          ))}
        </ul>
      )}
    </div>
  );
}
