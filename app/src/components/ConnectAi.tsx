import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useConnect } from '../lib/connect';
import { aiApi, useLearn, type AiView, type ProviderView } from '../lib/learn';
import { useApp } from '../lib/store';
import { Icon, IconButton } from './Icon';

/**
 * A short state for each option, under its name. A subscription CLI that can
 * say it is signed in shows "ready"; Claude Code cannot, so "found" is not
 * "ready" until it has answered.
 */
function statusLine(p: ProviderView, ai: AiView): string {
  if (p.setup) {
    if (p.status.cli === 'signed-out') return 'not signed in';
    if (!p.status.ready) return 'not found here';
    return p.status.cli === 'ready' || (ai.connected && ai.settings.provider === p.id) ? 'ready' : 'found on this computer';
  }
  if (p.id === 'openai') return !p.status.ready ? 'no key yet' : ai.settings.baseUrl ? ai.settings.baseUrl.replace(/^https?:\/\//, '') : 'key saved';
  if (p.id === 'scripted') return 'tests only';
  return p.status.ready ? 'key saved' : 'no key yet';
}

const nameOf = (p: ProviderView) => (p.id === 'openai' ? 'OpenAI key or compatible' : p.label);

/** One line under the choices on what each way is, shown on hover as well. */
const ABOUT: Record<string, string> = {
  'claude-code': 'Claude Code on this computer, as you signed in to it, under Anthropic’s terms and your plan’s limits; for shared or heavy use, add an API key. Brain gives it only its own tools: no files, no shell, no web.',
  codex: 'OpenAI’s Codex CLI on this computer, signed in with your ChatGPT account, under OpenAI’s terms and your plan’s limits. Brain runs it read-only, with no tools: no file changes, no shell, no web.',
  cursor: 'The Cursor CLI on this computer, as you signed in to it, under Cursor’s terms and your plan’s limits. Brain runs it in ask mode, with no tools: no file changes, no shell, no web.',
  'gemini-cli': 'Google’s Gemini CLI on this computer, as you signed in to it. Google’s terms warn that a Google sign-in used through other tools may get the account suspended; the Gemini API key option is the safe way. Brain runs it with no tools: no files, no shell, no web.',
  anthropic: 'Claude with your own Anthropic API key. You pay Anthropic for what you use.',
  gemini: 'Gemini with your own API key from Google AI Studio. A free key covers the Flash models up to a daily limit.',
  openai: 'An OpenAI API key (paid per use, not your ChatGPT plan), or any compatible service or local model by its address.',
};

/** Whose key a key field holds: its variable, its name and where it goes. */
const KEY_VENDOR = {
  anthropic: { env: 'ANTHROPIC_API_KEY', name: 'Anthropic', to: 'Anthropic' },
  openai: { env: 'OPENAI_API_KEY', name: 'OpenAI', to: 'the service you use' },
  gemini: { env: 'GEMINI_API_KEY', name: 'Gemini', to: 'Google' },
};

/** A key being saved: "Test connection" waits for it, so a key typed and tested in one go is the key that is tested. */
let saving: Promise<void> = Promise.resolve();

/** One field for an API key: it saves when left or on Enter; a saved key shows as a placeholder with Remove. */
export function KeyField({ provider, file, onSaved, getUrl }: { provider: ProviderView; file: string; onSaved(): void; getUrl?: string }) {
  const [key, setKey] = useState('');
  const showToast = useApp((s) => s.showToast);
  const id = provider.id as 'anthropic' | 'openai' | 'gemini';
  const vendor = KEY_VENDOR[id];
  const save = (value: string | null) => {
    saving = (async () => {
      try {
        await aiApi.setKey(id, value);
        setKey('');
        showToast(value ? 'Key saved on this computer' : 'Key removed');
        onSaved();
      } catch (e) {
        showToast((e as Error).message, { failed: true });
      }
    })();
  };
  if (provider.keySource === 'environment') return <p className="settings-note">The key comes from the environment ({vendor.env}).</p>;
  return (
    <form
      className="pref-add key-field"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) save(key.trim());
      }}
    >
      <input
        type="password"
        title={`Saved only on this computer, in ${file}, and sent only to ${vendor.to}.`}
        autoComplete="off"
        spellCheck={false}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onBlur={() => key.trim() && save(key.trim())}
        placeholder={provider.keySource === 'file' ? 'A key is saved. Paste a new one to replace it.' : `Paste your ${vendor.name} key`}
        aria-label={`${provider.label} key`}
      />
      {provider.keySource === 'file' ? (
        <button className="text-button" type="button" onClick={() => save(null)}>
          Remove
        </button>
      ) : (
        getUrl && (
          <a className="connect-get" href={getUrl} target="_blank" rel="noreferrer">
            Get a key
          </a>
        )
      )}
    </form>
  );
}

/** A command to type, on a line of its own, with Copy. */
function Command({ text }: { text: string }) {
  const showToast = useApp((s) => s.showToast);
  const copy = () =>
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showToast('Copied'))
      .catch(() => showToast('Select the command and copy it'));
  return (
    <span className="connect-command-line">
      <code className="mono connect-command">{text}</code>
      <IconButton name="copy" label="Copy" type="button" onClick={copy} />
    </span>
  );
}

/** What the chosen option still needs: steps when a subscription CLI is missing or signed out, a key, an address. Nothing when it needs nothing. */
function Detail({ provider, ai, onChange }: { provider: ProviderView; ai: AiView; onChange(): void }) {
  const [baseUrl, setBaseUrl] = useState(ai.settings.baseUrl);
  // The address is for the few who run a local or another service; everyone else never sees the field.
  const [other, setOther] = useState(Boolean(ai.settings.baseUrl));
  const showToast = useApp((s) => s.showToast);
  useEffect(() => setBaseUrl(ai.settings.baseUrl), [ai.settings.baseUrl]);

  if (provider.setup) {
    if (provider.status.ready) return provider.status.warning ? <p className="settings-note connect-warning">{provider.status.warning}</p> : null;
    const { tool, url, install, signIn } = provider.setup;
    const terminal = /Windows/i.test(navigator.userAgent) ? ' (PowerShell)' : /Mac/i.test(navigator.userAgent) ? ' (the Terminal app)' : '';
    // Installed but signed out: the state under the name says so; one step is left.
    if (provider.status.cli === 'signed-out') {
      return (
        <div className="connect-steps">
          <p className="connect-step">
            To sign in to {tool}, open a terminal, type <code className="mono connect-command">{signIn}</code> and sign in in the browser.
          </p>
          <button className="text-button" onClick={onChange}>
            Check again
          </button>
        </div>
      );
    }
    return (
      <div className="connect-steps">
        <ol>
          <li>
            Install{' '}
            <a href={url} target="_blank" rel="noreferrer">
              {tool}
            </a>
            : open a terminal{terminal}, paste this and press Enter:
            <Command text={install} />
          </li>
          <li>
            Then open a new terminal, type <code className="mono connect-command">{signIn}</code> and sign in in the browser.
          </li>
        </ol>
        <button className="text-button" onClick={onChange}>
          Check again
        </button>
      </div>
    );
  }
  if (provider.id === 'anthropic') {
    return (
      <div className="connect-steps">
        <KeyField provider={provider} file={ai.keysFile} onSaved={onChange} getUrl="https://console.anthropic.com/settings/keys" />
      </div>
    );
  }
  if (provider.id === 'gemini') {
    return (
      <div className="connect-steps">
        <KeyField provider={provider} file={ai.keysFile} onSaved={onChange} getUrl="https://aistudio.google.com/apikey" />
      </div>
    );
  }
  if (provider.id === 'openai') {
    const saveAddress = async () => {
      if (baseUrl.trim() === ai.settings.baseUrl) return;
      try {
        await aiApi.settings({ baseUrl: baseUrl.trim() });
        showToast(baseUrl.trim() ? `Using ${baseUrl.trim()}` : 'Using OpenAI');
        onChange();
      } catch (err) {
        showToast((err as Error).message, { failed: true });
      }
    };
    return (
      <div className="connect-steps">
        <KeyField provider={provider} file={ai.keysFile} onSaved={onChange} getUrl="https://platform.openai.com/api-keys" />
        <p className="settings-note connect-plan-note">A ChatGPT subscription isn’t an API key; use the Codex CLI option, signed in with ChatGPT.</p>
        {other ? (
          <form
            className="pref-add"
            onSubmit={(e) => {
              e.preventDefault();
              void saveAddress();
            }}
          >
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => void saveAddress()} placeholder="http://localhost:11434/v1" aria-label="Base URL" title="The address of a local model (Ollama, LM Studio) or another compatible service; a local model needs no key. Empty means ChatGPT (OpenAI)." autoFocus={!ai.settings.baseUrl} />
          </form>
        ) : (
          <button className="text-button connect-other" type="button" onClick={() => setOther(true)} title="Ollama, LM Studio or another compatible service, by its address">
            Local or other service
          </button>
        )}
      </div>
    );
  }
  return null;
}

/** How long "Connected" stands before the screen moves on, in ms. */
const CONNECTED_MS = 2000;

/**
 * Choose a model and check it (the "Connect your AI" setup, also at the top
 * of Settings): the options with their state, what to do for the chosen
 * one, and one Test connection. A test that passes says Connected in soft
 * green for a moment, then `next` runs; one that fails says Failed, and the
 * button becomes Test again. `later` sits in the free cell beside the options.
 * In Settings (`quiet`) a connected AI is one line with Change and no test.
 */
export function ConnectAi({ next, later, quiet = false }: { next?: { run(): void }; later?: { label: string; run(): void }; quiet?: boolean }) {
  const ai = useLearn((s) => s.ai);
  const loadAi = useLearn((s) => s.loadAi);
  const testing = useConnect((s) => s.testing);
  const result = useConnect((s) => s.result);
  const [choice, setChoice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const run = useRef(next?.run);
  // S-232: "Connect later" sits on the Test connection row, its right edge under the right edge of the
  // subscriptions above (the right-most one side by side, the widest one when they stack).
  const root = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const plans = [...el.querySelectorAll<HTMLElement>('.connect-choices .model[data-plan]')];
      if (plans.length === 0) return el.style.removeProperty('--plans-right');
      const right = Math.max(...plans.map((b) => b.getBoundingClientRect().right)) - el.getBoundingClientRect().left;
      el.style.setProperty('--plans-right', `${Math.round(right)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });
  run.current = next?.run;

  useEffect(() => {
    void loadAi();
  }, [loadAi]);
  // Back from a terminal where the learner installed or signed in: look again by itself.
  useEffect(() => {
    const again = () => {
      const now = useLearn.getState().ai;
      const p = now?.providers.find((x) => x.id === (now.settings.provider ?? ''));
      if (p?.setup && !p.status.ready) void loadAi();
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [loadAi]);

  const passedFor = result?.ok ? result.provider : null;
  // Connected: said for a moment, then on with what asked (in Settings, back to one line).
  useEffect(() => {
    if (!passedFor) return;
    const timer = window.setTimeout(() => {
      useConnect.getState().clearResult();
      setOpen(false);
      setChoice(null);
      run.current?.();
    }, CONNECTED_MS);
    return () => window.clearTimeout(timer);
  }, [passedFor]);

  if (!ai) return <p className="settings-note">Checking what is set up…</p>;
  // The scripted model exists only in browser tests.
  const visible = ai.providers;
  // The saved choice, else the first option that is ready (Claude Code found on this computer), else the subscription.
  const chosenId = choice ?? ai.settings.provider ?? visible.find((p) => p.status.ready)?.id ?? 'claude-code';
  const chosen = visible.find((p) => p.id === chosenId) ?? visible[0];
  if (!chosen) return <p className="settings-note">No way to connect a model was found.</p>;
  const shown = result && result.provider === chosen.id ? result : null;
  const passed = shown?.ok === true;
  const failed = shown?.ok === false;
  // A plan whose tool is missing or signed out cannot answer yet: the steps are the one thing to do.
  const blocked = Boolean(chosen.setup && (chosen.status.cli === 'missing' || chosen.status.cli === 'signed-out'));
  // In Settings, an AI that is connected needs no test: it is one line, with Change.
  const current = ai.connected ? ai.settings.provider : null;
  const calm = quiet && current === chosen.id && !passed;
  const folded = calm && !open;

  const pick = (id: string) => {
    // In Settings, the one in use closes the list again: nothing changed.
    if (quiet && id === current && chosen.id === id) return setOpen(false);
    setChoice(id);
    useConnect.getState().clearResult();
    void aiApi.settings({ provider: id }).then(() => loadAi());
  };
  const test = () => void saving.then(() => useConnect.getState().test(chosen.id));

  return (
    <div className="connect" data-quiet={quiet || undefined} ref={root}>
      {folded ? (
        <p className="connect-now">
          <i className="model-dot" data-ready aria-hidden="true" />
          <span className="connect-now-name">{nameOf(chosen)}</span>
          <button className="text-button connect-change" onClick={() => setOpen(true)}>
            Change
          </button>
        </p>
      ) : (
        <div className="models models-wide connect-choices" role="radiogroup" aria-label="Your AI">
          {visible.map((p) => (
            <button key={p.id} role="radio" aria-checked={chosen.id === p.id} className="model" data-plan={p.setup ? '' : undefined} onClick={() => pick(p.id)} title={`${statusLine(p, ai)}. ${ABOUT[p.id] ?? p.blurb}`}>
              <span className="model-name">
                <i className="model-dot" data-ready={(ai.connected && ai.settings.provider === p.id) || undefined} data-found={p.status.ready || undefined} aria-hidden="true" />
                {nameOf(p)}
              </span>
              {/* Always there, shown only for the chosen one, so the rows never move. */}
              <span className="model-status mono" data-ready={p.status.ready || undefined} aria-hidden={chosen.id !== p.id || undefined} data-hidden={chosen.id !== p.id || undefined}>
                {statusLine(p, ai)}
              </span>
            </button>
          ))}
        </div>
      )}

      {!folded && <Detail key={chosen.id} provider={chosen} ai={ai} onChange={() => void loadAi()} />}

      {(!calm || (later && !passed)) && (
        <div className="connect-test">
          {calm ? null : passed ? (
            <p className="connect-result" role="status" data-ok>
              <Icon name="check" size={15} /> Connected
            </p>
          ) : (
            <>
              <button className="btn btn-primary" onClick={test} disabled={testing !== null || blocked} title={blocked ? 'Follow the steps above first' : undefined}>
                {failed ? 'Test again' : 'Test connection'}
              </button>
              <p className="connect-result" role="status" data-failed={failed || undefined}>
                {testing === chosen.id ? (
                  <>
                    <span className="draft-dot" aria-hidden="true" /> Asking…
                  </>
                ) : failed ? (
                  <>
                    <b>Failed</b>
                    <span className="connect-why">{shown.detail}</span>
                  </>
                ) : (
                  ''
                )}
              </p>
            </>
          )}
          {later && !passed && (
            <button className="text-button connect-later" onClick={later.run}>
              {later.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
