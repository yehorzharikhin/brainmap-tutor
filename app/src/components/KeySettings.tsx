import { useEffect, useState } from 'react';
import { FIXED_KEYS, keyName, keyOf, keyProblem, SHORTCUTS, type ShortcutId } from '../lib/keys';
import { useSettings } from '../lib/settings';

/**
 * Advanced → Key bindings (S-121): every shortcut, each changeable. Press a
 * row's key, then the new key; a key already in use is refused with the
 * reason; Esc keeps the old one.
 */
export function KeySettings() {
  const keys = useSettings((s) => s.keys);
  const save = useSettings((s) => s.save);
  const [capturing, setCapturing] = useState<ShortcutId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return setCapturing(null);
      const key = event.key.toLowerCase();
      if (['shift', 'control', 'alt', 'meta'].includes(key)) return;
      const why = keyProblem(capturing, key, keys);
      if (why) return setProblem(why);
      const isDefault = SHORTCUTS.find((s) => s.id === capturing)!.key === key;
      const { [capturing]: _old, ...rest } = keys;
      void save({ keys: isDefault ? rest : { ...rest, [capturing]: key } });
      setCapturing(null);
    };
    // Before the app's own shortcuts see the key.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing, keys, save]);

  const changed = Object.keys(keys).length > 0;
  return (
    <section className="settings-block">
      <header>
        <h2>Key bindings</h2>
        <p>Press a key on the right to change it.</p>
      </header>
      <div className="settings-body">
        <ul className="keys" aria-label="Key bindings">
          {SHORTCUTS.map((s) => (
            <li key={s.id}>
              <span>{s.label}</span>
              <button
                className="key-cap mono"
                data-capturing={capturing === s.id || undefined}
                data-changed={keys[s.id] !== undefined || undefined}
                aria-label={`${s.label}: ${keyName(keyOf(s.id, keys))}. Change`}
                onClick={() => {
                  setProblem(null);
                  setCapturing(capturing === s.id ? null : s.id);
                }}
              >
                {capturing === s.id ? 'press a key' : keyName(keyOf(s.id, keys))}
              </button>
            </li>
          ))}
          {FIXED_KEYS.map((f) => (
            <li key={f.keys} className="keys-fixed">
              <span>{f.label}</span>
              <span className="key-caps">
                {f.keys.split(' ').map((k) => (
                  <kbd key={k} className="key-cap mono">
                    {k}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
        {problem && capturing && (
          <p className="dialog-error" role="status">
            {problem}
          </p>
        )}
        {changed && (
          <button className="text-button" onClick={() => void save({ keys: {} })}>
            Reset to defaults
          </button>
        )}
      </div>
    </section>
  );
}
