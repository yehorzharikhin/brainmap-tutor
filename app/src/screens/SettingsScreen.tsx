import { useCallback, useEffect, useRef, useState } from 'react';
import { PLANS, planOfProvider, planShare, type PlanId } from '@brain/core';
import { Choices } from '../components/Choices';
import { ConnectAi } from '../components/ConnectAi';
import { Icon, IconButton } from '../components/Icon';
import { MicButton } from '../components/MicButton';
import { useDictation } from '../lib/dictation';
import { KeySettings } from '../components/KeySettings';
import { LearnerSettings } from '../components/LearnerSettings';
import { ModelSettings } from '../components/TutorSettings';
import { ThemePicker } from '../components/ThemePicker';
import { TuneLog } from '../components/TuneLog';
import { UsageSummary } from '../components/UsageSummary';
import { VisualSettings } from '../components/VisualSettings';
import { api, type Profile, type Settings, type StylePreference } from '../lib/api';
import { aiApi, useLearn } from '../lib/learn';
import { useMapEdit } from '../lib/mapedit';
import { useSettings, type LearningMode } from '../lib/settings';
import { keyName, keyOf } from '../lib/keys';
import { useApp } from '../lib/store';
import { themeOf } from '../lib/themes';
import { useHelp, type Changes } from '../lib/help';
import { useUpkeep } from '../lib/upkeep';

const GOALS = [15, 30, 45, 60, 90];
// The first number names the unit; the ones after it are read the same way.
const BUDGETS: Array<[number, string, string]> = [
  [0, 'No limit', 'Never stop me.'],
  [300_000, '300k tokens', 'About three or four sessions a day.'],
  [1_000_000, '1M', 'A long day of study.'],
  [5_000_000, '5M', 'Only a guard against runaways.'],
];
const MODES: Array<[LearningMode, string, string]> = [
  ['efficient', 'Token-efficient', 'Short explanations, a visual only when nothing else will do.'],
  ['balanced', 'Balanced', 'The default: a visual where a picture helps.'],
  ['max', 'Max learning', 'More visuals and depth, mini-labs to play with; uses more tokens.'],
];
/** S-284: what an hour in a mode takes from the plan the connected AI runs on (an estimate; `core/src/plan-estimates.ts`). */
function modeShare(plan: PlanId, mode: LearningMode): string {
  const { low, high } = planShare(plan, mode);
  const p = (n: number) => (n < 0.1 ? n.toFixed(2) : n < 1 ? n.toFixed(1) : String(Math.round(n)));
  const range = p(low) === p(high) ? `${p(high)}%` : `${p(low)}-${p(high)}%`;
  return `about ${range} of your ${PLANS[plan].label} ${PLANS[plan].period} per study hour`;
}

const HISTORY_ASK = 'This is my learning history from another AI. Set starting levels for what I evidently know, and add the areas that are missing from my map.';

/** One setting: its name on the left, its choices as words on the right. */
function Row({ name, children, hint, lead }: { name: string; children: React.ReactNode; hint?: string; lead?: string }) {
  return (
    <section className="settings-block settings-row">
      {lead ? (
        // /jury (Phase 9, option 9b): where the name alone does not say what the setting does, one muted line says it.
        <header>
          <h2 title={hint}>{name}</h2>
          <p>{lead}</p>
        </header>
      ) : (
        <h2 title={hint}>{name}</h2>
      )}
      {/* The hint is a tooltip for the mouse; a screen reader gets it as text after the name. */}
      {hint && <p className="visually-hidden">{hint}</p>}
      <div className="settings-body">{children}</div>
    </section>
  );
}

function PreferenceRow({ preference, onChange }: { preference: StylePreference; onChange: () => void }) {
  const [text, setText] = useState(preference.text);
  useEffect(() => {
    setText(preference.text);
  }, [preference.text]);
  const changed = text.trim().length >= 2 && text.trim() !== preference.text;
  const save = async () => {
    if (!changed) return setText(preference.text);
    await api.updatePreference(preference.id, { text });
    onChange();
  };

  return (
    <li className="pref" data-off={!preference.active || undefined} data-source={preference.source}>
      <textarea
        className="pref-text"
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), e.preventDefault())}
        aria-label="Preference"
      />
      <button
        className="tick"
        role="switch"
        aria-checked={preference.active}
        aria-label={`Use "${preference.text}"`}
        onClick={async () => {
          await api.updatePreference(preference.id, { active: !preference.active });
          onChange();
        }}
      >
        <Icon name="check" size={13} />
      </button>
      <IconButton
        name="trash"
        size={14}
        className="pref-remove"
        label={`Delete "${preference.text}"`}
        onClick={async () => {
          await api.removePreference(preference.id);
          onChange();
        }}
      />
    </li>
  );
}

/** Advanced: what the tutor goes by when it teaches this learner, editable, and what it changed by itself. */
function TutorInstructions({ profile, reload }: { profile: Profile; reload(): void }) {
  const [draft, setDraft] = useState('');
  const showToast = useApp((s) => s.showToast);
  // S-214: an instruction can be said instead of typed.
  const dictation = useDictation(draft, setDraft);
  const add = async () => {
    const text = (dictation.settle ? await dictation.settle() : draft).trim();
    if (text.length < 2) return;
    const { preference } = await api.addPreference(text);
    setDraft('');
    if (!preference) showToast('That is already on the list');
    reload();
  };
  return (
    <section className="settings-block">
      <header>
        <h2>How the tutor teaches you</h2>
        <p>Every session starts from this list. Type over a line to change it.</p>
      </header>
      <div className="settings-body">
        {profile.learningStyle.length > 0 && (
          <ul className="style-base">
            {profile.learningStyle.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {profile.learnedPreferences.length > 0 && (
          <ul className="prefs">
            {profile.learnedPreferences.map((preference) => (
              <PreferenceRow key={preference.id} preference={preference} onChange={reload} />
            ))}
          </ul>
        )}
        <form
          className="pref-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={dictation.listening ? 'Listening…' : 'Add an instruction: start with a worked example…'} aria-label="Add an instruction" />
          <MicButton dictation={dictation} />
          <button className="text-button" type="submit" disabled={draft.trim().length < 2 && !dictation.listening}>
            Add
          </button>
        </form>
        <TuneLog onChange={reload} />
      </div>
    </section>
  );
}

/** Advanced: every backup of this learner, newest first, each with Restore (asked twice: it replaces what is there). */
function Backups() {
  const backups = useUpkeep((s) => s.backups);
  const showToast = useApp((s) => s.showToast);
  const [asking, setAsking] = useState<string | null>(null);
  // S-214: the five newest; the rest unfold.
  const [all, setAll] = useState(false);
  if (!backups?.enabled) return null;
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const LABEL: Record<string, string> = { daily: 'daily', manual: 'made by you', 'before-update': 'before an update', 'before-restore': 'before a restore' };
  return (
    <section className="settings-block">
      <header>
        <h2>Backups</h2>
        <p>One a day by itself; the last ten are kept. Restoring first keeps what is there now.</p>
      </header>
      <div className="settings-body">
        {backups.backups.length === 0 ? (
          <p className="settings-empty">None yet. The first one is made a moment after Brain starts.</p>
        ) : (
          <ul className="backups" aria-label="Backups">
            {(all ? backups.backups : backups.backups.slice(0, 5)).map((b) => (
              <li key={b.name}>
                <span className="mono">{when(b.takenAt)}</span>
                <span className="backup-label">{LABEL[b.label] ?? ''}</span>
                {asking === b.name ? (
                  <span className="backup-ask">
                    Replace what is there now?
                    <button
                      className="text-button"
                      onClick={async () => {
                        const error = await useUpkeep.getState().restore(b.name);
                        if (error) showToast(error, { failed: true });
                        setAsking(null);
                      }}
                    >
                      Restore
                    </button>
                    <button className="text-button" onClick={() => setAsking(null)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  backups.canRestore && (
                    <button className="text-button row-act" onClick={() => setAsking(b.name)}>
                      Restore
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
        {backups.backups.length > 5 && (
          <button className="text-button backups-more" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Fewer' : `All ${backups.backups.length}`}
          </button>
        )}
      </div>
    </section>
  );
}

/** S-214: a choice that is not on the row: "Other" opens a small number field in its place. */
function OtherValue({ unit, min, max, onPick }: { unit: string; min: number; max: number; onPick(value: number): void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const n = Number(value);
  const ok = value.trim() !== '' && Number.isFinite(n) && n >= min && n <= max;
  if (!open) {
    return (
      <button className="word-choice other-choice" onClick={() => setOpen(true)}>
        Other
      </button>
    );
  }
  return (
    <form
      className="other-value"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        onPick(Math.round(n));
        setOpen(false);
        setValue('');
      }}
    >
      <input autoFocus inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ''))} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))} onBlur={() => !value && setOpen(false)} aria-label={`Your own value, ${unit}`} />
      <span>{unit}</span>
      <button className="text-button" type="submit" disabled={!ok}>
        Set
      </button>
    </form>
  );
}

/** S-214: which file "Import learning history" wants, said plainly, per source. */
function ImportHistory({ onFiles }: { onFiles(files: FileList): void }) {
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Import learning history
      </button>
      {open && (
        <div className="import-steps">
          <dl>
            <dt>ChatGPT</dt>
            <dd>Settings, Data controls, Export data. The zip comes by email.</dd>
            <dt>Claude</dt>
            <dd>Settings, Privacy, Export data. The zip comes by email.</dd>
            <dt>Anything else</dt>
            <dd>Notes, a transcript, a CV: a file that shows what you know.</dd>
          </dl>
          <p>
            <button className="text-button" onClick={() => picker.current?.click()}>
              <Icon name="attach" size={13} /> Choose the file
            </button>
            <span className="settings-note">Brain proposes starting levels; you see them before anything is kept.</span>
          </p>
        </div>
      )}
      <input ref={picker} type="file" multiple hidden accept=".zip,.json,.md,.markdown,.txt,.pdf,.docx,.html" onChange={(e) => (e.target.files?.length && onFiles(e.target.files), (e.target.value = ''))} data-testid="history-input" />
    </>
  );
}

const tokensWord = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`);

const ADVANCED = 'brain.settings.advanced';

export function SettingsScreen() {
  const stamp = useApp((s) => s.graph?.generatedAt);
  const emptyMap = useApp((s) => s.graph !== null && s.graph.topics.length === 0);
  const showToast = useApp((s) => s.showToast);
  const palette = useApp((s) => s.palette);
  const theme = useApp((s) => s.theme);
  const animated = useApp((s) => s.animated);
  const motion = useApp((s) => s.motion);
  const setThemeId = useApp((s) => s.setThemeId);
  const setMotion = useApp((s) => s.setMotion);
  const ai = useLearn((s) => s.ai);
  const plan = planOfProvider(ai?.settings.provider);
  const loadAi = useLearn((s) => s.loadAi);
  const app = useSettings();
  const backups = useUpkeep((s) => s.backups);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [failed, setFailed] = useState(false);
  const [advanced, setAdvanced] = useState(() => {
    try {
      return localStorage.getItem(ADVANCED) === '1';
    } catch {
      return false;
    }
  });

  const load = useCallback(() => {
    Promise.all([api.profile(), api.settings()])
      .then(([p, s]) => {
        setProfile(p);
        setSettings(s);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load, stamp]);
  useEffect(() => {
    void loadAi();
    void useSettings.getState().load();
    void useUpkeep.getState().loadBackups();
  }, [loadAi]);

  if (!profile || !settings) {
    return (
      <main className="settings">
        <p className="screen-note" role={failed ? 'alert' : 'status'}>{failed ? 'Settings could not be loaded. Check that Brain is still running.' : 'Loading…'}</p>
      </main>
    );
  }

  const toggleAdvanced = () => {
    const next = !advanced;
    setAdvanced(next);
    try {
      localStorage.setItem(ADVANCED, next ? '1' : '0');
    } catch {
      // Private mode: it opens folded next time.
    }
  };
  const budget = async (value: number) => {
    try {
      await aiApi.settings({ dailyBudget: value });
      await loadAi();
    } catch (e) {
      showToast((e as Error).message, { failed: true });
    }
  };
  // "Bring what you already know" (S-120): the export goes to the model like any source, and the levels it proposes are previewed.
  const importHistory = (files: FileList) => {
    const edit = useMapEdit.getState();
    if (!edit.openComposer(emptyMap ? 'build' : 'add')) return;
    useMapEdit.setState({ files: [] });
    edit.setText(HISTORY_ASK);
    void edit.addFiles(files);
    if (emptyMap) useApp.getState().navigate('today');
  };

  return (
    <main className="settings">
      <h1 className="settings-title">Settings</h1>

      <Row name="Your AI">
        <ConnectAi quiet />
      </Row>
      <Row name="Daily goal" hint="Minutes of learning a day; Today measures against it">
        <Choices label="Daily goal" value={app.dailyGoalMin} options={[...new Set([...GOALS, app.dailyGoalMin])].sort((a, b) => a - b).map((m) => [m, `${m} min`])} onPick={(dailyGoalMin) => void app.save({ dailyGoalMin })} />
        <OtherValue unit="min" min={5} max={600} onPick={(dailyGoalMin) => void app.save({ dailyGoalMin })} />
      </Row>
      {ai && (
        <Row name="Daily budget" lead="Tokens a day; Brain asks before going over." hint="Tokens a day, cached reads counted at a tenth. When it runs out, Brain asks before sending more">
          <Choices label="Daily budget" value={ai.settings.dailyBudget} options={BUDGETS.some(([v]) => v === ai.settings.dailyBudget) ? BUDGETS : [...BUDGETS, [ai.settings.dailyBudget, tokensWord(ai.settings.dailyBudget), 'Your own value'] as [number, string, string]]} onPick={(v) => void budget(v)} />
          <OtherValue unit="thousand tokens" min={10} max={100000} onPick={(k) => void budget(k * 1000)} />
        </Row>
      )}
      {ai?.usage.periods && (
        <Row name="Usage" hint="Tokens your AI used so far, and what they cost where the price is known">
          <UsageSummary periods={ai.usage.periods} />
        </Row>
      )}
      <Row name="Learning mode" lead="How rich the explanations and visuals are." hint="How rich the tutor's explanations and visuals are">
        <Choices label="Learning mode" value={app.learningMode} options={plan ? MODES.map(([id, name, note]) => [id, name, `${note} Estimate: ${modeShare(plan, id)}.`]) : MODES} onPick={(learningMode) => void app.save({ learningMode })} />
        {plan && <p className="settings-note mode-share" data-testid="mode-share">{MODES.find(([id]) => id === app.learningMode)?.[1]}: {modeShare(plan, app.learningMode)} (estimate).</p>}
      </Row>
      <Row name="Theme">
        {/* ADR 0026: six still themes, and under each its animated twin once that scene is built. */}
        <ThemePicker value={themeOf(theme, palette).id} animated={animated} motion={motion} onPick={setThemeId} onMotion={setMotion} />
      </Row>
      <Row name="Top bar">
        <Choices
          label="Top bar"
          value={app.barAutoHide}
          options={[
            [false, 'Always visible'],
            [true, 'Auto-hide', 'On the Map and in Learn the bar slides away and comes back when the pointer reaches the top edge'],
          ]}
          onPick={(barAutoHide) => void app.save({ barAutoHide })}
        />
      </Row>
      <Row name="Voice key" hint="Starts dictation into the text field you are in, on any screen. Change the key under Advanced, Key bindings">
        <Choices
          label="Voice key"
          value={app.voiceHold}
          options={[
            [false, `Press ${keyName(keyOf('voice', app.keys))}`, 'Press once to start speaking, again to stop'],
            [true, `Hold ${keyName(keyOf('voice', app.keys))}`, 'Hold the key while you speak'],
          ]}
          onPick={(voiceHold) => void app.save({ voiceHold })}
        />
      </Row>
      <LearnerSettings />
      <Row name="Your data" hint={settings.demo ? 'This is the demo: a made-up learner, kept apart from any real data' : 'Everything stays on this computer'}>
        <div className="word-acts">
          {backups?.enabled && (
            <button
              className="text-button"
              onClick={async () => {
                const error = await useUpkeep.getState().backupNow();
                showToast(error ?? 'Backed up', error ? { failed: true } : undefined);
              }}
            >
              <Icon name="download" size={13} /> Back up now
            </button>
          )}
          <ImportHistory onFiles={importHistory} />
        </div>
      </Row>
      <Row name="Other chats" lead="Studied with another AI? Bring the result back." hint="Studied with another AI (Claude, ChatGPT, Cursor…)? Bring the result back: Brain updates your levels, and you see it first">
        <div className="word-acts">
          <button className="text-button" onClick={() => useApp.getState().openPaste({ text: '' })}>
            <Icon name="plus" size={13} /> Add a session result
          </button>
        </div>
      </Row>
      <Row name="Help">
        <div className="word-acts" data-tour="help">
          <button className="text-button" onClick={() => useHelp.getState().openFeedback(true)} title="A few words and, if you like, a screenshot. It is saved on this computer; you decide whether it goes anywhere.">
            Send feedback
          </button>
          <button className="text-button" onClick={() => useHelp.getState().startTour()}>
            Take the tour
          </button>
          <button
            className="text-button"
            onClick={() =>
              void fetch('/api/whats-new')
                .then((r) => r.json())
                .then((d: { latest: Changes | null }) => (d.latest ? useHelp.getState().showChanges(d.latest) : showToast('Nothing new to show.')))
                .catch(() => showToast('That did not work. Check that Brain is still running.', { failed: true }))
            }
          >
            What's new
          </button>
        </div>
      </Row>

      <button className="text-button settings-advanced" aria-expanded={advanced} onClick={toggleAdvanced}>
        <Icon name="chevron" size={12} /> Advanced
      </button>

      {advanced && (
        <div className="settings-more">
          <TutorInstructions profile={profile} reload={load} />
          <VisualSettings />
          <KeySettings />
          <ModelSettings settings={settings} onSettings={setSettings} />
          <Backups />
          {settings.vaultDir && (
            <Row name="Notes folder" hint="Plain Markdown files, one per topic">
              <p className="mono settings-path">{settings.vaultDir}</p>
            </Row>
          )}
        </div>
      )}
    </main>
  );
}
