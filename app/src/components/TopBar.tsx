import { useEffect, useState } from 'react';
import { TICK_MS, useActivity } from '../lib/activity';
import type { OpenSession } from '../lib/api';
import { useConnect } from '../lib/connect';
import { useLearn } from '../lib/learn';
import { otherLearner, useLearners } from '../lib/learners';
import { useMapEdit } from '../lib/mapedit';
import { keyName, keyOf } from '../lib/keys';
import { useSettings } from '../lib/settings';
import { api } from '../lib/api';
import { useApp, type Screen } from '../lib/store';
import { IconButton } from './Icon';

const SCREENS: Array<{ id: Screen; label: string; key: string }> = [
  { id: 'today', label: 'Today', key: 'T' },
  { id: 'graph', label: 'Map', key: 'G' },
  { id: 'learn', label: 'Learn', key: 'L' },
];

/**
 * The session's clock. In the app it shows active time only (S-66): it runs
 * while the learner is there on the Learn screen and holds still otherwise.
 * A terminal session, which the app cannot see, shows time since it started.
 */
function Elapsed({ session }: { session: OpenSession }) {
  const [now, setNow] = useState(() => Date.now());
  const activity = useActivity();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const live = activity.sessionId === session.id;
  const ms = live
    ? activity.activeMs + (activity.active ? Math.min(now - activity.syncedAt, TICK_MS * 2) : 0)
    : (session.activeMs ?? 0) > 0
      ? session.activeMs!
      : session.startedAt
        ? now - Date.parse(session.startedAt)
        : null;
  if (ms === null) return null;
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return <span className="mono session-time">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>;
}

/**
 * Whether the tutor is ready (S-109): a small quiet dot, soft green or red. Pointed at, the tutor's name slides out
 * to its left (S-206); with no AI the words "No AI" stand there always, so the red dot is never a riddle (S-170).
 * A click opens "Connect your AI".
 */
function AiStatus() {
  const ai = useLearn((s) => s.ai);
  if (!ai) return null;
  const chosen = ai.providers.find((p) => p.id === ai.settings.provider);
  const label = ai.connected && chosen ? `Tutor ready · ${chosen.label}` : chosen ? `Tutor not ready · ${chosen.label} is not set up` : 'No AI connected';
  return (
    <button className="bar-ai" data-ready={ai.connected || undefined} onClick={() => useConnect.getState().open()} aria-label={label}>
      <span className="bar-ai-name">{ai.connected && chosen ? chosen.label : 'No AI'}</span>
      <span className="bar-ai-dot" aria-hidden="true" />
    </button>
  );
}

/** S-77: when someone other than the main learner is learning, the bar says so (a click opens Settings → Who is learning). */
function LearnerMark() {
  const state = useLearners((s) => s.state);
  useEffect(() => {
    void useLearners.getState().load();
  }, []);
  const other = otherLearner(state);
  if (!other) return null;
  return (
    <button className="text-button bar-learner" onClick={() => useApp.getState().navigate('settings')} title="Who is learning">
      Learning as {other.name}
    </button>
  );
}

/** One quiet line across the top: where you are, the session in progress, and two word actions. */
export function TopBar() {
  const screen = useApp((s) => s.screen);
  const theme = useApp((s) => s.theme);
  const navigate = useApp((s) => s.navigate);
  const setTheme = useApp((s) => s.setTheme);
  const setSearchOpen = useApp((s) => s.setSearchOpen);
  const session = useApp((s) => s.session);
  const select = useApp((s) => s.select);
  const keys = useSettings((s) => s.keys);
  const hasMap = useApp((s) => s.graph === null || s.graph.topics.length > 0);
  const autoHide = useSettings((s) => s.barAutoHide);
  // S-214: auto-hide on every screen: the bar slides away when the pointer has left the top of the window, and comes
  // back the moment it reaches the top edge (or the keyboard reaches the bar).
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!autoHide) return setAway(false);
    let timer: number | undefined;
    const onMove = (e: MouseEvent) => {
      if (e.clientY <= 10) {
        window.clearTimeout(timer);
        timer = undefined;
        setAway(false);
      } else if (e.clientY > 90 && timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!document.querySelector('.bar:hover, .bar:focus-within')) setAway(true);
        }, 900);
      } else if (e.clientY <= 90) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    timer = window.setTimeout(() => setAway(true), 1600);
    window.addEventListener('mousemove', onMove);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousemove', onMove);
    };
  }, [autoHide]);

  return (
    <header className="bar" data-floating={screen === 'graph'} data-autohide={autoHide || undefined} data-away={(autoHide && away) || undefined} onFocus={() => setAway(false)}>
      <button className="bar-mark" onClick={() => navigate('today')} aria-label="Brain, go to Today">
        Brain
      </button>
      <nav className="bar-nav" aria-label="Screens">
        {SCREENS.map((s) => (
          <button key={s.id} className="bar-link" data-screen={s.id} aria-current={screen === s.id ? 'page' : undefined} onClick={() => navigate(s.id)}>
            {s.label}
          </button>
        ))}
      </nav>
      {session && (
        <button className="bar-session" onClick={() => (useApp.getState().sessionPlace === 'app' ? useApp.getState().learnTopic(session.topicId) : select(session.topicId, { fly: true }))} title="A session is in progress. Go to it">
          <span className="bar-session-dot" aria-hidden="true" />
          <span className="bar-session-label">In session</span>
          <span className="bar-session-title">{session.title}</span>
          <Elapsed session={session} />
        </button>
      )}
      {session && <IconButton name="stop" size={12} className="bar-session-end" label="Stop this session without saving" onClick={() => void api.closeSession(true)} />}
      <div className="bar-tools">
        <LearnerMark />
        <AiStatus />
        {/* With no map yet there is one thing to do: build it. Add and Find come with the map. */}
        {hasMap && (
          <>
            <IconButton name="plus" size={19} className="bar-add" label={`Add to your map [${keyName(keyOf('add', keys))}]`} onClick={() => useMapEdit.getState().openComposer('add')} />
            <IconButton name="search" label={`Find a topic [${keyName(keyOf('find', keys))}]`} onClick={() => setSearchOpen(true)} />
          </>
        )}
        <IconButton name={theme === 'dark' ? 'sun' : 'moon'} label={theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />
        {/* Phase 9: Settings is a tool, not a place to go every day: the last icon on the bar. */}
        <IconButton name="settings" className="bar-settings" label="Settings" aria-current={screen === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')} />
      </div>
    </header>
  );
}
