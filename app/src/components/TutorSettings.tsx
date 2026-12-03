import { useEffect, useState } from 'react';
import { api, type Settings } from '../lib/api';
import { aiApi, useLearn, type ProviderView } from '../lib/learn';
import { useApp } from '../lib/store';

const TERMINAL_MODELS: Array<{ id: Settings['tutorModel']; name: string }> = [
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' },
  { id: 'haiku', name: 'Haiku' },
  { id: 'fable', name: 'Fable' },
];

/**
 * Advanced → Models (A18): which model teaches and which does the lighter
 * work, and where sessions run (the app, or a terminal with its own model).
 * Use so far is in the main list (Settings → Usage, S-195).
 */
export function ModelSettings({ settings, onSettings }: { settings: Settings; onSettings(next: Settings): void }) {
  const ai = useLearn((s) => s.ai);
  const loadAi = useLearn((s) => s.loadAi);
  const place = useApp((s) => s.sessionPlace);
  const setPlace = useApp((s) => s.setSessionPlace);
  const showToast = useApp((s) => s.showToast);

  useEffect(() => {
    void loadAi();
  }, [loadAi]);

  if (!ai) return null;
  const active = ai.providers.find((p) => p.id === ai.active);
  const model = async (provider: ProviderView, tier: 'strong' | 'light', value: string) => {
    try {
      await aiApi.settings({ models: { ...ai.settings.models, [provider.id]: { ...ai.settings.models[provider.id], [tier]: value } } });
      await loadAi();
    } catch (e) {
      showToast((e as Error).message, { failed: true });
    }
  };
  const terminalModel = async (tutorModel: Settings['tutorModel']) => {
    onSettings({ ...settings, tutorModel });
    await api.saveSettings({ tutorModel });
  };

  return (
    <section className="settings-block">
      <header>
        <h2>Models</h2>
        <p>{active ? `For ${active.label}. ` : ''}A strong model teaches and draws new maps; a lighter one does reviews, quizzes and small edits.</p>
      </header>
      <div className="settings-body">
        {active &&
          (['strong', 'light'] as const).map((tier) => (
            <div key={tier} className="tutor-models">
              <p className="tutor-models-label">{tier === 'strong' ? 'Teaching' : 'Reviews and quizzes'}</p>
              <div className="word-choices" role="radiogroup" aria-label={tier === 'strong' ? 'Teaching model' : 'Light model'}>
                {[...new Set([...active.models.choices, active.models[tier]])].filter(Boolean).map((m) => (
                  <button key={m} role="radio" aria-checked={active.models[tier] === m} className="word-choice" title={m} onClick={() => void model(active, tier, m)}>
                    {modelName(m)}
                  </button>
                ))}
                {/* S-214: any model the connected AI offers can be named, whichever provider it is. */}
                <OtherModel onPick={(m) => void model(active, tier, m)} />
              </div>
            </div>
          ))}

        {!active && <p className="settings-empty">Connect your AI first; its models show here.</p>}
        <div className="tutor-models">
          <p className="tutor-models-label">Sessions run</p>
          <div className="word-choices" role="radiogroup" aria-label="Where sessions run">
            <button role="radio" aria-checked={place === 'app'} className="word-choice" onClick={() => setPlace('app')}>
              In the app
            </button>
            <button role="radio" aria-checked={place === 'terminal'} className="word-choice" onClick={() => setPlace('terminal')} title="With Claude Code in a terminal window">
              In a terminal
            </button>
          </div>
        </div>
        {place === 'terminal' && (
          <div className="tutor-models">
            <p className="tutor-models-label">Terminal model</p>
            <div className="word-choices" role="radiogroup" aria-label="Session model">
              {TERMINAL_MODELS.map((m) => (
                <button key={m.id} role="radio" aria-checked={settings.tutorModel === m.id} className="word-choice" onClick={() => void terminalModel(m.id)}>
                  {m.name}
                </button>
              ))}
            </div>
          </div>
        )}

      </div>
    </section>
  );
}

/** How a model's id reads: the provider's own words for "you choose", else the id without its date stamp. */
const modelName = (id: string): string => (id === 'default' ? 'Default' : id === 'auto' ? 'Automatic' : id.replace(/-\d{8}$/, ''));

/** A model that is not among the choices, by its id. */
function OtherModel({ onPick }: { onPick(model: string): void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  if (!open) {
    return (
      <button className="word-choice other-choice" onClick={() => setOpen(true)} title="Type the id of another model this AI offers">
        Other
      </button>
    );
  }
  return (
    <form
      className="other-value"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim().length < 2) return;
        onPick(value.trim());
        setOpen(false);
        setValue('');
      }}
    >
      <input autoFocus className="mono" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))} onBlur={() => !value && setOpen(false)} placeholder="model id" aria-label="Model id" spellCheck={false} />
      <button className="text-button" type="submit" disabled={value.trim().length < 2}>
        Set
      </button>
    </form>
  );
}
