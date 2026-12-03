import { useEffect, useState } from 'react';
import { MODEL_MB, type Dictation } from '../lib/dictation';
import { Icon } from './Icon';

const TITLES: Record<string, string> = {
  idle: 'Speak instead of typing',
  listening: 'Listening: press to stop',
  recording: 'Recording: press to stop',
  transcribing: 'Writing it down…',
  loading: 'Getting the speech model…',
};

/**
 * The mic in every text field (S-62, S-112): an icon only. It turns to the
 * accent and breathes while it listens; where the browser has no dictation of
 * its own it records and writes the words down when stopped. A note appears
 * only when there is something to say: no microphone, a first-time download,
 * an error.
 */
export function MicButton({ dictation, disabled }: { dictation: Pick<Dictation, 'supported' | 'listening' | 'toggle'> & Partial<Dictation>; disabled?: boolean }) {
  const [hint, setHint] = useState(false);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(timer);
  }, [hint]);
  const phase = dictation.phase ?? (dictation.listening ? 'listening' : 'idle');
  const on = dictation.listening;
  const busy = phase === 'loading' || phase === 'transcribing';
  const note = !dictation.supported
    ? hint
      ? 'No microphone here: this browser cannot record audio. Type instead, or open Brain in another browser.'
      : null
    : phase === 'loading'
      ? `First time only: a speech model (about ${MODEL_MB} MB) is fetched and kept in this browser. Nothing you say leaves your computer.`
      : (dictation.error ?? null);
  const title = !dictation.supported ? 'Dictation is not available in this browser' : (TITLES[phase] ?? TITLES.idle!);
  return (
    <span className="mic-wrap">
      <button
        type="button"
        className="mic"
        data-on={on || undefined}
        data-busy={busy || undefined}
        data-unsupported={!dictation.supported || undefined}
        aria-pressed={on}
        aria-busy={busy || undefined}
        aria-label={title}
        title={title}
        disabled={disabled || busy}
        onClick={() => (dictation.supported ? dictation.toggle() : setHint(!hint))}
      >
        <Icon name="mic" />
        {phase === 'loading' && <span className="mic-progress mono">{Math.round((dictation.progress ?? 0) * 100)}%</span>}
      </button>
      {note && (
        <span className="mic-hint" role="status">
          {note}
        </span>
      )}
    </span>
  );
}
