import { useEffect, useState } from 'react';
import { useLearners } from '../lib/learners';
import { useApp } from '../lib/store';
import { Icon, IconButton } from './Icon';

/**
 * Settings → Learners (S-77, S-119): who learns on this computer. Each has a
 * map, levels and notes of their own; a guest learns in a sandbox. Pointing at
 * a learner shows a trash icon; deleting asks once more.
 */
export function LearnerSettings() {
  const state = useLearners((s) => s.state);
  const switching = useLearners((s) => s.switching);
  const showToast = useApp((s) => s.showToast);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  useEffect(() => {
    void useLearners.getState().load();
  }, []);
  if (!state?.enabled) return null;

  const run = async (task: Promise<string | null>) => {
    const error = await task;
    if (error) showToast(error, { failed: true });
  };
  const guestOn = state.current === 'guest';
  const people = state.learners.filter((l) => l.kind !== 'guest' && l.kind !== 'sandbox');

  return (
    <section className="settings-block settings-row">
      <h2 title="Each person has their own map, levels, notes and conversations. Switching restarts Brain for a moment">Learners</h2>
      <div className="settings-body">
        {!state.canSwitch ? (
          <p className="settings-empty">Start Brain with node brain.mjs to switch learners.</p>
        ) : (
          <>
            <div className="word-choices learners" role="radiogroup" aria-label="Learner">
              {people.map((l) => (
                <span key={l.id} className="learner">
                  <button role="radio" aria-checked={state.current === l.id} className="word-choice" disabled={Boolean(switching)} onClick={() => void run(useLearners.getState().switchTo(l.id))}>
                    {l.kind === 'main' ? 'You' : l.name}
                  </button>
                  {l.kind !== 'main' && state.current !== l.id && <IconButton name="trash" label={`Delete ${l.name}`} size={13} className="learner-remove" onClick={() => setAsking(l.id)} />}
                </span>
              ))}
              <button role="radio" aria-checked={guestOn} className="word-choice" disabled={Boolean(switching)} onClick={() => !guestOn && void run(useLearners.getState().switchTo('guest'))} title="A separate sandbox for someone trying Brain; nothing they do reaches anyone else">
                Guest
              </button>
              {!adding && (
                <button className="text-button" onClick={() => setAdding(true)}>
                  <Icon name="plus" size={12} /> Add
                </button>
              )}
            </div>
            {asking && (
              <p className="backup-ask" role="alertdialog" aria-label="Delete this learner">
                Delete {people.find((l) => l.id === asking)?.name} and everything they learned?
                <button
                  className="text-button"
                  onClick={() => {
                    void run(useLearners.getState().remove(asking));
                    setAsking(null);
                  }}
                >
                  Delete
                </button>
                <button className="text-button" onClick={() => setAsking(null)}>
                  Cancel
                </button>
              </p>
            )}
            {guestOn && (
              <button className="text-button" disabled={Boolean(switching)} onClick={() => void run(useLearners.getState().switchTo('guest', { fresh: true }))}>
                Start the guest over
              </button>
            )}
            {adding && (
              <form
                className="pref-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim()) void run(useLearners.getState().add(name.trim()));
                }}
              >
                <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAdding(false)} placeholder="Their name" aria-label="Learner's name" autoFocus />
                <button className="text-button" type="submit" disabled={!name.trim() || Boolean(switching)}>
                  Add and switch
                </button>
              </form>
            )}
            {state.dev && state.current !== 'sandbox' && (
              <button className="text-button" disabled={Boolean(switching)} onClick={() => void run(useLearners.getState().sandbox())}>
                Developer: try things in a sandbox copy
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
