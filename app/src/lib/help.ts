import { create } from 'zustand';
import { useConnect } from './connect';
import { useLearn } from './learn';
import { useSettings } from './settings';
import { useApp, type Screen } from './store';

/**
 * Help (6B-4): the feedback dialog, the tour and "what's new" are opened from
 * several places (Settings, Today, an error), so their state lives here.
 */
export interface Changes {
  id: string;
  title: string;
  items: string[];
}

export interface TourStep {
  screen: Screen;
  /** The element the step points at (it gets a ring); none for a step about the whole screen. */
  target?: string;
  /** What is pressed to get here from the step before: the tour shows the press, then goes. */
  via?: string;
  title: string;
  text: string;
}

/** About a minute: one sentence per place (S-205). A newcomer walks it on the sample map, before their own exists. */
export const TOUR: TourStep[] = [
  { screen: 'today', target: '.tdy-lead .btn-primary | .tdy-title', title: 'Today', text: 'Every day starts here, with one topic picked for you. Press Start session and the tutor teaches it.' },
  { screen: 'graph', via: '.bar-link[data-screen="graph"]', target: '.views', title: 'Map', text: 'Everything you know, as land that rises as you learn. These views show what you know and what comes next.' },
  { screen: 'graph', target: '.bar-add', title: 'Add', text: 'Grow the map from words, a file, a link or a course. You preview it before anything is kept.' },
  { screen: 'learn', via: '.bar-link[data-screen="learn"]', target: '.learn-start form | .learn-head', title: 'Learn', text: 'Say what you want to learn. The tutor finds the topics and walks you through them.' },
  { screen: 'settings', via: '.bar-settings', target: '.settings-title', title: 'Settings', text: 'Your daily goal, how rich the teaching is, your data. This tour is under Help.' },
  { screen: 'settings', target: '.bar-ai', title: 'Your AI', text: 'Brain teaches with your own AI: a Claude, ChatGPT or Cursor plan, or an API key. The dot turns green once it is connected.' },
];

interface HelpState {
  feedback: boolean;
  /** The step of the tour in progress, or null. */
  tour: number | null;
  /** The entry being shown as "what's new", or null. */
  changes: Changes | null;
  openFeedback(open: boolean): void;
  startTour(): void;
  tourTo(step: number | null): void;
  /** Done or Skip: the tour is noted as seen; a newcomer goes on to "Connect your AI". */
  endTour(how?: 'done' | 'skipped'): void;
  showChanges(changes: Changes | null): void;
}

export const useHelp = create<HelpState>((set) => ({
  feedback: false,
  tour: null,
  changes: null,
  openFeedback: (feedback) => set({ feedback }),
  startTour: () => {
    const app = useApp.getState();
    // The screens it visits are fetched now, so none of them shows "One moment" on the way.
    void import('../screens/GraphScreen');
    void import('../screens/LearnScreen');
    void import('../screens/SettingsScreen');
    const begin = () => {
      app.select(null);
      app.navigate(TOUR[0]!.screen);
      set({ tour: 0 });
    };
    // Nothing of their own to show yet: the tour walks the sample map.
    if (app.graph !== null && app.graph.topics.length === 0) void app.setSample(true).then(begin);
    else begin();
  },
  tourTo: (tour) => {
    if (tour !== null && TOUR[tour]) {
      useApp.getState().select(null);
      useApp.getState().navigate(TOUR[tour]!.screen);
    }
    set({ tour: tour !== null && TOUR[tour] ? tour : null });
  },
  endTour: (how = 'done') => {
    const app = useApp.getState();
    if (!useSettings.getState().seen.tour || how === 'done') void useSettings.getState().save({ seen: { ...useSettings.getState().seen, tour: how } });
    const newcomer = app.sample || (app.graph !== null && app.graph.topics.length === 0);
    set({ tour: null });
    if (!newcomer) return;
    // A newcomer's next step is their AI, then their map.
    if (useLearn.getState().ai?.connected === false) {
      useConnect.getState().open();
      useConnect.setState({ back: 'today' });
    }
    else app.navigate('today');
    void app.setSample(false);
  },
  showChanges: (changes) => set({ changes }),
}));

/** What runs here, as text: from the server when it answers, from the browser alone when it does not. */
export async function diagnosticsText(): Promise<string> {
  const here = `Page: ${location.pathname}${location.search}\nBrowser: ${navigator.userAgent}`;
  try {
    const res = await fetch('/api/diagnostics');
    if (!res.ok) throw new Error(String(res.status));
    return `${((await res.json()) as { text: string }).text}\n${here}`;
  } catch (e) {
    return `Brain did not answer (${(e as Error).message}).\n${here}`;
  }
}

/** S-122: copies the diagnostics, for a message to whoever helps. */
export async function copyDiagnostics(): Promise<void> {
  const text = await diagnosticsText();
  try {
    await navigator.clipboard.writeText(text);
    useApp.getState().showToast('Diagnostics copied. Paste them into your message.');
  } catch {
    useApp.getState().showToast('Could not copy. Use Send feedback in Settings instead.', { failed: true });
  }
}
