import { create } from 'zustand';
import { api, EditRefused, setSampleData, type EditReply, type GraphView, type LaunchAction, type LiveEvent, type OpenSession } from './api';
import { needsConnection } from './connect';
import { useLearn, type ModeId } from './learn';
import { useMapEdit } from './mapedit';
import type { ThemeName } from './theme';
import { isMotionLevel, isPalette, sceneFor, themeById, themeOf, type MotionLevel, type PaletteName, type ThemeId } from './themes';

export type { PaletteName } from './themes';

export type Screen = 'today' | 'graph' | 'learn' | 'settings' | 'design' | 'connect';
/** Where sessions run: inside the app (default) or, as an advanced fallback, in a terminal. */
export type SessionPlace = 'app' | 'terminal';
/** The three map views (S-130): what I know, what I could learn next, what the rest stands on. */
export type Lens = 'mastery' | 'frontier' | 'foundations';
/** A focus on the Map: a domain or cluster (by its name), or a course's topics (A25, the Course view). */
export interface MapScope {
  kind: 'domain' | 'region' | 'course';
  id: string;
  /** Set from outside the map (search, S-190): the camera goes to it once. */
  fly?: boolean;
}

interface Route {
  screen: Screen;
  topicId: string | null;
}

function readRoute(): Route {
  const p = location.pathname;
  const screen: Screen = p.startsWith('/graph') ? 'graph' : p.startsWith('/learn') ? 'learn' : p.startsWith('/settings') ? 'settings' : p.startsWith('/design') ? 'design' : p.startsWith('/connect') ? 'connect' : 'today';
  return { screen, topicId: new URLSearchParams(location.search).get('topic') };
}

function writeRoute(route: Route, replace = false): void {
  const path = route.screen === 'today' ? '/' : `/${route.screen}`;
  const url = route.topicId ? `${path}?topic=${encodeURIComponent(route.topicId)}` : path;
  if (url === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
}

interface AppState extends Route {
  theme: ThemeName;
  /** Which of the three palettes is in use (ADR 0026). */
  palette: PaletteName;
  /** The theme's animated scene is wanted (`data-scene`; never drawn when the system asks for less motion). */
  animated: boolean;
  /** How much a scene moves, Calm or Lively (`data-motion`, set whenever `data-scene` is). */
  motion: MotionLevel;
  lens: Lens;
  fog: boolean;
  /** A domain or cluster the map is focused on (its name was clicked); the rest is veiled. */
  scope: MapScope | null;
  searchOpen: boolean;
  graph: GraphView | null;
  error: string | null;
  toast: { id: number; text: string; undoId?: number; failed?: boolean; onUndo?: () => void; at?: 'threads' } | null;
  /** Topics lit on the map for a moment (a course or an exam under the pointer in My courses); the rest steps back. */
  /** S-243: `strong` (an exam pointed at): the rest stays dimmed as around a course, its own topics marked more strongly, the camera still. */
  highlight: { topicIds: string[]; key: string; label?: string; quiet?: boolean; strong?: boolean } | null;
  /**
   * S-226: an exam clicked in the course card: its topics stay lit (the rest dimmed, the map where it
   * is) until it is clicked again, Escape is pressed or the course is let go. A pointed-at exam or
   * course (`highlight`) shows over it for as long as it is pointed at.
   */
  examPin: string | null;
  /** A course topic pointed at, in the course card (its mark pulses) or on the map (its row lights up). S-181. */
  pointed: { id: string; from: 'card' | 'map' } | null;
  /** The map's key is open: names keep clear of it. */
  keyOpen: boolean;
  /** The dialog for adding a topic, with what it starts from. */
  newTopic: { clusterId?: string; prereq?: string } | null;
  /** Bumped to ask the map to fly to the selected topic. */
  flyTo: number;
  /** The tutoring session in progress, if any. */
  session: OpenSession | null;
  /** The dialog for a result pasted from another chat; holds the pasted text. */
  paste: { text: string } | null;
  /** Whether the selected topic's full entry is open (otherwise only its card shows). */
  entry: boolean;
  /** The self-rating sheet, for a cluster or a topic's cluster. */
  rating: string | null;

  setTheme(theme: ThemeName): void;
  /** One of the six themes, still or animated: sets the mode, the palette and animation in one go. */
  setThemeId(id: ThemeId, animated: boolean): void;
  setMotion(motion: MotionLevel): void;
  navigate(screen: Screen): void;
  /** Selects a topic (opening the map if needed). `fly` moves the camera to it. */
  select(topicId: string | null, options?: { fly?: boolean }): void;
  setLens(lens: Lens): void;
  toggleFog(): void;
  setScope(scope: MapScope | null): void;
  setSearchOpen(open: boolean): void;
  loadGraph(): Promise<void>;
  /** S-205: the map and Today show the sample learner (a newcomer's tour); nothing of it is saved. */
  sample: boolean;
  setSample(on: boolean): Promise<void>;
  /** `onUndo` (S-295) is an Undo handled by the caller instead of the server's undo log; `ms` how long it stays. */
  showToast(text: string, options?: { undoId?: number; failed?: boolean; onUndo?: () => void; ms?: number; at?: 'threads' }): void;
  setHighlight(highlight: { topicIds: string[]; key: string; label?: string; quiet?: boolean; strong?: boolean } | null): void;
  setExamPin(examId: string | null): void;
  setPointed(pointed: { id: string; from: 'card' | 'map' } | null): void;
  setKeyOpen(open: boolean): void;
  /** Bumped to ask the map to show everything again. */
  refit: number;
  fitMap(): void;
  openNewTopic(start: { clusterId?: string; prereq?: string } | null): void;
  /**
   * Runs an edit, refreshes the map and offers Undo. Resolves to the reply, or
   * null when the server refused (the reason is shown).
   */
  edit(action: () => Promise<EditReply>): Promise<EditReply | null>;
  undo(undoId: number): Promise<void>;
  syncRoute(): void;
  /** Opens a tutoring session in a terminal; falls back to copying the command. */
  launch(action: LaunchAction, topicId?: string, level?: number): Promise<void>;
  /** Opens the topic's thread on the Learn screen, optionally starting a session in a mode. */
  learnTopic(topicId: string, mode?: ModeId, target?: number): void;
  sessionPlace: SessionPlace;
  setSessionPlace(place: SessionPlace): void;
  /** Handles an event pushed by the server. */
  onLive(event: LiveEvent): void;
  openPaste(paste: { text: string } | null): void;
  openRating(target: string | null): void;
  openEntry(open: boolean): void;
}

const savedPalette = (): PaletteName => {
  try {
    const saved = localStorage.getItem('brain.palette');
    return isPalette(saved) ? saved : 'chart';
  } catch {
    return 'chart';
  }
};

const savedAnimated = (): boolean => {
  try {
    return localStorage.getItem('brain.animated') === '1';
  } catch {
    return false;
  }
};

const savedMotion = (): MotionLevel => {
  try {
    const saved = localStorage.getItem('brain.motion');
    return isMotionLevel(saved) ? saved : 'high';
  } catch {
    return 'high';
  }
};

const save = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice simply will not persist.
  }
};

const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/**
 * `data-scene` on <html>: the theme's animated twin, or none, and with it `data-motion` (index.html sets both
 * the same way before first paint).
 */
function syncScene({ theme, palette, animated, motion }: Pick<AppState, 'theme' | 'palette' | 'animated' | 'motion'>): void {
  const scene = sceneFor(themeOf(theme, palette).id, animated, reducedMotion?.matches ?? false);
  const root = document.documentElement.dataset;
  if (scene) {
    root.scene = scene;
    root.motion = motion;
  } else {
    delete root.scene;
    delete root.motion;
  }
  // ADR 0029: Warm light's paper grain (its twin's too), and a scene's quiet backdrop on every screen; both load
  // only for the themes that use them.
  const style = document.documentElement.style;
  if (theme === 'light' && palette === 'chart') void import('./grain').then((g) => g.applyGrain()).catch(() => undefined);
  else style.removeProperty('--paper-grain');
  if (scene) void import('../scenes/backdrop').then((b) => b.applyBackdrop(scene)).catch(() => undefined);
  else {
    style.removeProperty('--scene-backdrop');
    style.removeProperty('--scene-backdrop-size');
  }
}

const savedTheme = (): ThemeName => {
  try {
    return localStorage.getItem('brain.theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The reload a change made elsewhere asks for (the tutor, another tab) waits a moment: a row of changes is then one
 * load, and an edit made here, whose notice comes just ahead of its own reload, loads the map once and not twice.
 */
let liveReload: ReturnType<typeof setTimeout> | undefined;
export const LIVE_RELOAD_MS = 100;

export const useApp = create<AppState>((set, get) => ({
  ...readRoute(),
  theme: savedTheme(),
  palette: savedPalette(),
  animated: savedAnimated(),
  motion: savedMotion(),
  lens: 'mastery',
  fog: true,
  scope: null,
  searchOpen: false,
  graph: null,
  error: null,
  toast: null,
  highlight: null,
  examPin: null,
  pointed: null,
  keyOpen: false,
  refit: 0,
  newTopic: null,
  flyTo: 0,
  session: null,
  paste: null,
  rating: null,
  entry: false,
  sessionPlace: (() => {
    try {
      return localStorage.getItem('brain.sessions') === 'terminal' ? 'terminal' : 'app';
    } catch {
      return 'app';
    }
  })() as SessionPlace,

  setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    save('brain.theme', theme);
    set({ theme });
    syncScene(get());
  },

  setThemeId(id, animated) {
    const { mode: theme, palette } = themeById(id);
    const root = document.documentElement.dataset;
    root.theme = theme;
    root.palette = palette;
    save('brain.theme', theme);
    save('brain.palette', palette);
    save('brain.animated', animated ? '1' : '0');
    set({ theme, palette, animated });
    syncScene(get());
  },

  setMotion(motion) {
    save('brain.motion', motion);
    set({ motion });
    syncScene(get());
  },

  navigate(screen) {
    const route = { screen, topicId: screen === 'graph' || screen === 'learn' ? get().topicId : null };
    if (screen === get().screen && route.topicId === get().topicId) return;
    writeRoute(route);
    set(route);
  },

  select(topicId, options) {
    const route: Route = { screen: topicId ? 'graph' : get().screen, topicId };
    writeRoute(route, get().screen === route.screen);
    // A different topic starts as a card again.
    set({ ...route, entry: topicId !== null && topicId === get().topicId ? get().entry : false, flyTo: options?.fly ? get().flyTo + 1 : get().flyTo });
  },

  setLens: (lens) => set({ lens }),
  toggleFog: () => set({ fog: !get().fog }),
  setScope: (scope) => set({ scope, highlight: null, examPin: null }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),

  async loadGraph() {
    clearTimeout(liveReload);
    liveReload = undefined;
    try {
      set({ graph: await api.graph(), error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },

  sample: false,
  async setSample(on) {
    if (get().sample === on) return;
    setSampleData(on);
    set({ sample: on, topicId: null, scope: null, highlight: null, examPin: null, lens: 'mastery' });
    await get().loadGraph();
  },

  showToast(text, options) {
    clearTimeout(toastTimer);
    const id = Date.now();
    const { ms, ...rest } = options ?? {};
    set({ toast: { id, text, ...rest } });
    // Something that can be undone stays up longer.
    toastTimer = setTimeout(
      () => {
        if (get().toast?.id === id) set({ toast: null });
      },
      ms ?? (options?.undoId ? 9000 : 3600),
    );
  },

  setHighlight: (highlight) => set({ highlight }),
  setExamPin: (examPin) => set({ examPin }),
  setPointed: (pointed) => set({ pointed }),
  setKeyOpen: (keyOpen) => set({ keyOpen }),
  fitMap: () => set({ refit: get().refit + 1 }),

  openNewTopic: (newTopic) => set({ newTopic }),

  async edit(action) {
    try {
      const reply = await action();
      await get().loadGraph();
      get().showToast(reply.label, { undoId: reply.undoId });
      return reply;
    } catch (e) {
      get().showToast(e instanceof EditRefused ? e.message : 'That did not work. Check that Brain is still running.', { failed: true });
      return null;
    }
  },

  async undo(undoId) {
    try {
      const reply = await api.undo(undoId);
      // If the topic on screen no longer exists (an added topic was undone), close its panel.
      await get().loadGraph();
      const { topicId, graph } = get();
      if (topicId && graph && !graph.topics.some((x) => x.id === topicId)) get().select(reply.topicIds[0] ?? null);
      get().showToast(reply.label);
      // S-330: an undone session result leaves its session unsaved, so End is offered again without a reload.
      void useLearn.getState().refresh();
      // Undo means the map as it was before (R2 friction 6): the draft does not come back as a preview.
      // Only a first map does, because without it there is nothing but an empty start page and a two-minute draft is lost.
      const mapEdit = useMapEdit.getState();
      mapEdit.dismissApplied();
      const state = (await fetch('/api/map/state').then((r) => r.json()).catch(() => null)) as { proposal: { id: string; origin: string; status: string } | null } | null;
      const reopened = state?.proposal?.status === 'open' ? state.proposal : null;
      if (reopened?.origin === 'build') await mapEdit.loadOpen();
      else if (reopened) {
        await fetch(`/api/map/proposals/${encodeURIComponent(reopened.id)}/drop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
        useMapEdit.setState({ proposal: null, leaveOut: [], marks: {} });
      }
    } catch {
      get().showToast('That could not be undone.', { failed: true });
    }
  },

  syncRoute: () => set(readRoute()),

  async launch(action, topicId, level) {
    // With sessions in the app, nothing ever opens a terminal: checking a level
    // (calibrate, know) is an in-app quiz, which tests until the level is clear.
    if (get().sessionPlace === 'app') {
      if (!topicId) {
        get().showToast('Pick a topic to start a session.');
        return;
      }
      const mode = action === 'learn' || action === 'review' ? action : 'quiz';
      get().learnTopic(topicId, mode, action === 'learn' ? level : undefined);
      return;
    }
    try {
      const reply = await api.launch(action, topicId, level);
      if (reply.launched) {
        get().showToast('Opening your session in a terminal…');
        return;
      }
      try {
        await navigator.clipboard.writeText(reply.command);
        get().showToast(`Copied: ${reply.command}`);
      } catch {
        get().showToast(`Run in a terminal: ${reply.command}`);
      }
    } catch (e) {
      get().showToast(e instanceof EditRefused ? e.message : 'The session could not be started. Check that Brain is still running.', { failed: true });
    }
  },

  onLive(event) {
    if (event.type === 'hello') {
      // S-331: a page that outlives a restart of Brain reads the session in progress again (the one it showed was
      // closed at the start, and the bar's stop could not clear it).
      void api.openSession().then(({ session }) => set({ session })).catch(() => {});
    } else if (event.type === 'session') {
      set({ session: event.session });
      // A stop, a pause or a save changes what the open chat offers (End, the starters).
      void useLearn.getState().refresh();
    } else if (event.type === 'proposal') {
      void useMapEdit.getState().loadOpen(event.id);
      if (event.id && get().screen !== 'graph' && !useMapEdit.getState().drafting) get().showToast('A change to your map is ready to look at on the Map.');
    } else if (event.type === 'state-changed') {
      liveReload ??= setTimeout(() => void get().loadGraph(), LIVE_RELOAD_MS);
      // Changes made by the tutor arrive with their own line and Undo.
      if (event.toast) get().showToast(event.toast.text, { undoId: event.toast.undoId });
    }
  },

  learnTopic(topicId, mode, target) {
    if (needsConnection('Learning', () => get().learnTopic(topicId, mode, target))) return;
    const route: Route = { screen: 'learn', topicId };
    writeRoute(route, get().screen === 'learn' && get().topicId === topicId);
    set({ ...route, entry: false });
    // A topic already in session is gone on with: a start control (Today's walk line, a study round) started it over
    // from the top, and the answers given could no longer be saved (S-332).
    if (!mode || get().session?.topicId === topicId) return;
    // Open the thread, then start the session once it is loaded.
    void useLearn
      .getState()
      .open(topicId)
      .then(() => {
        const learn = useLearn.getState();
        if (learn.thread?.topicId === topicId && !learn.live) void learn.turn({ mode, target });
      });
  },

  setSessionPlace(sessionPlace) {
    try {
      localStorage.setItem('brain.sessions', sessionPlace);
    } catch {
      // Not persisted in private mode.
    }
    set({ sessionPlace });
  },

  openPaste: (paste) => set({ paste }),
  openRating: (rating) => set({ rating }),
  openEntry: (entry) => set({ entry }),
}));

syncScene(useApp.getState());
reducedMotion?.addEventListener('change', () => syncScene(useApp.getState()));
