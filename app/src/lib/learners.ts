import { create } from 'zustand';

/** S-77: who is learning on this install; switching restarts Brain on that learner's data and the app reloads. */

export interface LearnerView {
  id: string;
  name: string;
  kind: 'main' | 'guest' | 'sandbox' | 'learner';
}

export interface LearnersState {
  enabled: boolean;
  current: string;
  learners: LearnerView[];
  canSwitch: boolean;
  /** Developer mode (`node brain.mjs --dev`): per-turn token meter, debug lines, the sandbox. */
  dev: boolean;
}

interface Store {
  state: LearnersState | null;
  switching: string | null;
  load(): Promise<void>;
  switchTo(id: string, options?: { fresh?: boolean }): Promise<string | null>;
  add(name: string): Promise<string | null>;
  sandbox(): Promise<string | null>;
  /** S-119: deletes a learner and everything of theirs. */
  remove(id: string): Promise<string | null>;
}

async function post(path: string, body: unknown): Promise<{ ok?: boolean; restarting?: boolean; error?: string }> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ error: `Brain answered ${res.status}.` }));
}

/** Waits for the restarted server to answer as the new learner, then reloads the page. */
async function reloadWhen(id: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const health = (await (await fetch('/api/health')).json()) as { learner?: string };
      if (health.learner === id) break;
    } catch {
      // The server is restarting.
    }
  }
  location.assign('/');
}

export const useLearners = create<Store>((set) => ({
  state: null,
  switching: null,
  async load() {
    try {
      set({ state: (await (await fetch('/api/learners')).json()) as LearnersState });
    } catch {
      // Older server or demo: no learners.
    }
  },
  async switchTo(id, options = {}) {
    set({ switching: id });
    const res = await post('/api/learners/switch', { id, fresh: options.fresh ?? false });
    if (res.error) {
      set({ switching: null });
      return res.error;
    }
    if (res.restarting) await reloadWhen(id);
    else set({ switching: null });
    return null;
  },
  async add(name) {
    const res = await post('/api/learners', { name });
    if (res.error) return res.error;
    set({ switching: (res as { id?: string }).id ?? null });
    await reloadWhen((res as { id: string }).id);
    return null;
  },
  async sandbox() {
    set({ switching: 'sandbox' });
    const res = await post('/api/learners/sandbox', {});
    if (res.error) {
      set({ switching: null });
      return res.error;
    }
    await reloadWhen('sandbox');
    return null;
  },
  async remove(id) {
    const res = await fetch(`/api/learners/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return body.error ?? `Brain answered ${res.status}.`;
    await useLearners.getState().load();
    return null;
  },
}));

const isDev = () => useLearners.getState().state?.dev === true;

/** The current learner when it is not the main one (shown in the top bar so nobody learns into someone else's map). */
export function otherLearner(state: LearnersState | null): LearnerView | null {
  if (!state?.enabled || state.current === 'main') return null;
  return state.learners.find((l) => l.id === state.current) ?? { id: state.current, name: state.current, kind: 'learner' };
}
