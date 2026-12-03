import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { SketchDefs } from './visuals/SketchDefs';
import { MapComposer } from './components/MapComposer';
import { NewTopicDialog } from './components/NewTopicDialog';
import { RatingSheet } from './components/RatingSheet';
import { SearchPalette } from './components/SearchPalette';
import { TopBar } from './components/TopBar';
import { api, connectLive } from './lib/api';
import { connectFirst } from './lib/connect';
import { useLearn } from './lib/learn';
import { useMapEdit } from './lib/mapedit';
import { actionFor } from './lib/keys';
import { useLearners } from './lib/learners';
import { useSettings } from './lib/settings';
import { useApp } from './lib/store';
import { UpdateBanner } from './components/UpdateBanner';
import { FeedbackDialog, Tour, WhatsNew } from './components/Help';
import { copyDiagnostics, useHelp } from './lib/help';
import { useUpkeep } from './lib/upkeep';
import { listenForVoiceKey } from './lib/voice';
import { ConnectScreen } from './screens/ConnectScreen';
import { TodayScreen } from './screens/TodayScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';

// The map, the tutor, Settings and the showcase load on first use, so Today starts without them.
const GraphScreen = lazy(() => import('./screens/GraphScreen').then((m) => ({ default: m.GraphScreen })));
const LearnScreen = lazy(() => import('./screens/LearnScreen').then((m) => ({ default: m.LearnScreen })));
const SettingsScreen = lazy(() => import('./screens/SettingsScreen').then((m) => ({ default: m.SettingsScreen })));
// Asked for by hand and rarely: it brings the maths and Markdown renderer, so it loads when first opened and then stays.
const PasteDialog = lazy(() => import('./components/PasteDialog').then((m) => ({ default: m.PasteDialog })));
const DesignScreen = lazy(() => import('./screens/DesignScreen').then((m) => ({ default: m.DesignScreen })));

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('input, textarea, [contenteditable], [cmdk-root]') !== null;

const SCREEN_TITLES: Partial<Record<string, string>> = { today: 'Today', graph: 'Map', learn: 'Learn', settings: 'Settings', connect: 'Connect your AI' };

export function App() {
  const screen = useApp((s) => s.screen);
  const pasteOpen = useApp((s) => s.paste !== null);
  const [pasteSeen, setPasteSeen] = useState(false);
  if (pasteOpen && !pasteSeen) setPasteSeen(true);
  const toast = useApp((s) => s.toast);
  // /jury (S-301): the tab, the history and a screen reader name the screen, not only "Brain".
  useEffect(() => {
    const name = SCREEN_TITLES[screen];
    document.title = name ? `${name} · Brain` : 'Brain';
  }, [screen]);
  // S-295: where the last toast stood, kept through its fade-out so the emptying box does not jump.
  const toastAt = useRef<'threads' | undefined>(undefined);
  if (toast) toastAt.current = toast.at;
  const loadGraph = useApp((s) => s.loadGraph);
  // An empty map of the learner's own starts with "Build my map", until a first map is previewed.
  const empty = useApp((s) => s.graph !== null && s.graph.topics.length === 0);
  const previewing = useMapEdit((s) => s.proposal !== null);
  const switching = useLearners((s) => s.switching);
  const busy = useUpkeep((s) => s.busy);
  const sample = useApp((s) => s.sample);
  const touring = useHelp((s) => s.tour !== null);
  // Phase 9: a newcomer (an empty map) builds their own map first; the tour and an example map are there to look at.
  const settingsLoaded = useSettings((s) => s.loaded);
  const graphLoaded = useApp((s) => s.graph !== null);
  const settled = settingsLoaded && graphLoaded;

  useEffect(() => {
    const graphReady = loadGraph();
    void useSettings.getState().load();
    void useMapEdit.getState().loadOpen();
    // With no model connected, "Connect your AI" is the first screen.
    // A newcomer with an empty map is asked about themselves first: Connect comes when they press Build.
    void Promise.all([useLearn.getState().loadAi(), graphReady])
      .then(() => {
        const ai = useLearn.getState().ai;
        if (ai) connectFirst(ai);
      });
    // /jury (Phase 9, option 2b): the other screens' code loads while the first one sits idle, so a tab opens at once
    // (a throttled phone waited ~5 s on "One moment…").
    const idle = (run: () => void) => (typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(run, { timeout: 4000 }) : setTimeout(run, 2500));
    idle(() => {
      void import('./screens/GraphScreen');
      void import('./screens/LearnScreen');
      void import('./screens/SettingsScreen');
    });
    const disconnect = connectLive((event) => useApp.getState().onLive(event));
    void api.openSession().then(({ session }) => useApp.setState({ session })).catch(() => {});
    // A session result pasted anywhere outside a text field opens the paste dialog.
    const onPaste = (event: ClipboardEvent) => {
      // S-212: a screenshot can be pasted anywhere. The boxes that take pictures (Learn, Add, Build, a session result,
      // feedback, a course's materials) have handled it by now; anywhere else it opens Add with the picture attached.
      const pictures = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (pictures.length > 0 && !event.defaultPrevented && !useApp.getState().sample && !useApp.getState().paste) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        // Inside a dialog that does not take pictures (a rename, a key field) it is simply not for here.
        if (!target?.closest('[role="dialog"]')) {
          event.preventDefault();
          const mapEdit = useMapEdit.getState();
          if (mapEdit.composer || mapEdit.openComposer('add')) void mapEdit.addFiles(pictures);
          return;
        }
      }
      if (isTyping(event.target) || useApp.getState().paste) return;
      const text = event.clipboardData?.getData('text') ?? '';
      if (/"topicId"\s*:/.test(text) && /"levelAfter"\s*:/.test(text)) {
        event.preventDefault();
        useApp.getState().openPaste({ text });
      }
    };
    window.addEventListener('paste', onPaste);
    const onPop = () => useApp.getState().syncRoute();
    window.addEventListener('popstate', onPop);
    return () => {
      disconnect();
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('paste', onPaste);
    };
  }, [loadGraph]);

  // S-209: the voice key works on every screen and in every dialog.
  useEffect(() => listenForVoiceKey(isTyping), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const app = useApp.getState();
      if (event.key === 'Escape') {
        const mapEdit = useMapEdit.getState();
        if (mapEdit.composer && mapEdit.composer.kind !== 'build') mapEdit.closeComposer();
        else if (app.rating) app.openRating(null);
        else if (app.paste) app.openPaste(null);
        else if (app.newTopic) app.openNewTopic(null);
        else if (app.searchOpen) app.setSearchOpen(false);
        else if (app.topicId) app.select(null);
        // S-226: a pinned exam is let go before its course.
        else if (app.examPin) app.setExamPin(null);
        else if (app.scope || app.highlight) app.setScope(null);
        return;
      }
      // A newcomer's tour runs on the sample map: it is looked at, not used.
      if (app.sample) return;
      // An open dialog owns the keyboard.
      if (app.rating || app.paste || app.newTopic || useMapEdit.getState().composer) return;
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          app.setSearchOpen(!app.searchOpen);
        }
        return;
      }
      const action = actionFor(event.key, useSettings.getState().keys);
      if (action === 'find') {
        event.preventDefault();
        app.setSearchOpen(true);
      } else if (action === 'map') app.navigate('graph');
      else if (action === 'today') app.navigate('today');
      else if (action === 'learn') app.navigate('learn');
      else if (action === 'settings') app.navigate('settings');
      else if (action === 'newTopic') {
        event.preventDefault();
        app.openNewTopic({});
      } else if (action === 'add') {
        event.preventDefault();
        useMapEdit.getState().openComposer('add');
      } else if (action === 'entry') {
        // Open the full entry of the topic whose card is showing.
        if (app.screen === 'graph' && app.topicId) app.openEntry(!app.entry);
      } else if (action === 'rate') {
        // "I know this": rate the open topic's cluster.
        if (app.topicId) app.openRating(app.topicId);
      } else if (/^[0-3]$/.test(event.key) && app.screen === 'graph' && app.topicId) {
        // With a topic open on the map, the number keys set its level.
        const id = app.topicId;
        void app.edit(() => api.setLevel(id, Number(event.key)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app" data-screen={screen} data-sample={sample || undefined}>
      {/* The first stop for a keyboard: past the top bar's tabs and tools, to the screen itself. */}
      <a className="skip-link" href="#" onClick={(e) => { e.preventDefault(); const main = document.querySelector<HTMLElement>('.app > main, .app main'); if (main) { main.tabIndex = -1; main.focus(); } }}>
        Skip to content
      </a>
      <TopBar />
      {(!settled && screen === 'connect') || (sample && !touring) ? (
        // Not known yet whether this is a newcomer (or the sample is being put away): nothing flashes by.
        <main className="first" />
      ) : screen === 'connect' ? (
        <ConnectScreen />
      ) : empty && !previewing && (screen === 'today' || screen === 'graph') ? (
        <WelcomeScreen />
      ) : empty && previewing && screen === 'today' ? (
        <main className="first">
          <div className="first-col">
            <h1 className="first-title">Your map draft is waiting</h1>
            <p className="first-lead">Nothing is kept until you apply it.</p>
            <div className="first-actions">
              <button className="btn btn-primary" onClick={() => useApp.getState().navigate('graph')}>
                Open the draft
              </button>
            </div>
          </div>
        </main>
      ) : screen === 'graph' || screen === 'learn' || screen === 'settings' || screen === 'design' ? (
        <Suspense fallback={<main className="graph-screen"><p className="screen-note">One moment…</p></main>}>
          {screen === 'graph' ? <GraphScreen /> : screen === 'learn' ? <LearnScreen /> : screen === 'settings' ? <SettingsScreen /> : <DesignScreen />}
        </Suspense>
      ) : (
        <TodayScreen />
      )}
      {previewing && !empty && screen !== 'graph' && screen !== 'connect' && (
        <div className="update-banner" role="status">
          <span>A draft for your map is waiting.</span>
          <button className="text-button" onClick={() => useApp.getState().navigate('graph')}>
            Open it
          </button>
        </div>
      )}
      <UpdateBanner />
      {(switching || busy) && (
        <div className="switching" role="status">
          <span className="draft-dot" aria-hidden="true" />
          {busy ?? 'Switching learner…'}
        </div>
      )}
      <SearchPalette />
      <NewTopicDialog />
      <MapComposer />
      <SketchDefs />
      {pasteSeen && (
        <Suspense fallback={null}>
          <PasteDialog />
        </Suspense>
      )}
      <RatingSheet />
      <div className="toast" role="status" aria-live="polite" data-visible={toast !== null} data-failed={toast?.failed || undefined} data-at={toastAt.current}>
        <span>{toast?.text}</span>
        {toast?.onUndo ? (
          <button onClick={toast.onUndo}>Undo</button>
        ) : (
          toast?.undoId !== undefined && <button onClick={() => void useApp.getState().undo(toast.undoId!)}>Undo</button>
        )}
        {/* S-122: something went wrong; what runs here is one click from the clipboard. */}
        {toast?.failed && <button onClick={() => void copyDiagnostics()}>Copy diagnostics</button>}
      </div>
      <FeedbackDialog />
      <WhatsNew />
      <Tour />
    </div>
  );
}
