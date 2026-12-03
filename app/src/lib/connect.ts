import { create } from 'zustand';
import { aiApi, useLearn, type AiView, type ConnectionTest } from './learn';
import { useApp, type Screen } from './store';

/**
 * "Connect your AI": the one place a learner chooses and checks their model.
 * It is the first screen until a model is connected, and any AI action taken
 * without one opens it, then carries on once the model answers.
 */
interface ConnectState {
  /** The action that asked for a model, done after Continue. */
  pending: { reason: string; then: () => void } | null;
  /** Where Continue goes back to. */
  back: Screen;
  testing: string | null;
  result: ConnectionTest | null;
  open(pending?: { reason: string; then: () => void }): void;
  test(provider: string): Promise<boolean>;
  /** Back to the app, and on with the action that asked for a model. */
  carryOn(): void;
  /** "Look around first": no setup on boot again in this tab. */
  later(): void;
  /** "Not now": back, without the action that asked. */
  cancel(): void;
  clearResult(): void;
}

const SKIP = 'brain.connect-later';

export const useConnect = create<ConnectState>((set, get) => ({
  pending: null,
  back: 'today',
  testing: null,
  result: null,

  open(pending) {
    const app = useApp.getState();
    set({ pending: pending ?? null, back: app.screen === 'connect' ? get().back : app.screen, result: null });
    app.navigate('connect');
  },

  async test(provider) {
    set({ testing: provider, result: null });
    let result: ConnectionTest;
    try {
      // The chosen option is saved first, so a passing test leaves it connected.
      await aiApi.settings({ provider });
      result = await aiApi.test(provider);
    } catch (e) {
      result = { ok: false, provider, detail: (e as Error).message };
    }
    await useLearn.getState().loadAi();
    set({ testing: null, result });
    return result.ok;
  },

  carryOn() {
    const { pending, back } = get();
    set({ pending: null, result: null });
    useApp.getState().navigate(back === 'connect' ? 'today' : back);
    pending?.then();
  },

  later() {
    try {
      sessionStorage.setItem(SKIP, '1');
    } catch {
      // Private mode: the setup may show again on the next load.
    }
    get().carryOn();
  },

  cancel() {
    set({ pending: null });
    get().carryOn();
  },

  clearResult: () => set({ result: null }),
}));

/**
 * Call before anything that needs the model: when none is connected it opens
 * the setup (and returns true), and the action runs after Continue.
 * While the AI state is still loading, the action goes ahead.
 */
export function needsConnection(reason: string, then: () => void): boolean {
  const ai = useLearn.getState().ai;
  if (!ai || ai.connected) return false;
  useConnect.getState().open({ reason, then });
  return true;
}

/** On boot: with no model connected, the setup is the first screen (unless put off in this tab). */
export function connectFirst(ai: AiView): void {
  const screen = useApp.getState().screen;
  let later = false;
  try {
    later = sessionStorage.getItem(SKIP) === '1';
  } catch {
    // ignore
  }
  const empty = useApp.getState().graph?.topics.length === 0;
  if (!ai.connected && !later && !empty && (screen === 'today' || screen === 'graph')) useConnect.getState().open();
}
