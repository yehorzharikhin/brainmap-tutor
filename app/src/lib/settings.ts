import { create } from 'zustand';

/** How rich the tutor's visuals and explanations are (S-157). */
export type LearningMode = 'efficient' | 'balanced' | 'max';

/** Settings kept with the learner on the server (`/api/app-settings`), so they follow them across browsers. */
export interface AppSettings {
  dailyGoalMin: number;
  learningMode: LearningMode;
  barAutoHide: boolean;
  /** S-209: the voice key is held while speaking, instead of pressed to start and again to stop. */
  voiceHold: boolean;
  /** Shortcut overrides: action id → key. */
  keys: Record<string, string>;
  /** One-time things already shown. */
  seen: Record<string, string>;
}

const DEFAULTS: AppSettings = { dailyGoalMin: 45, learningMode: 'balanced', barAutoHide: false, voiceHold: false, keys: {}, seen: {} };

interface SettingsState extends AppSettings {
  loaded: boolean;
  load(): Promise<void>;
  save(patch: Partial<AppSettings>): Promise<void>;
}

export const useSettings = create<SettingsState>((set, get) => ({
  ...DEFAULTS,
  loaded: false,
  async load() {
    try {
      const res = await fetch('/api/app-settings');
      if (res.ok) set({ ...((await res.json()) as AppSettings), loaded: true });
    } catch {
      // The defaults stand until Brain answers.
    }
  },
  async save(patch) {
    // Shown at once; the server's answer is the truth.
    set(patch);
    try {
      const res = await fetch('/api/app-settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
      if (res.ok) set((await res.json()) as AppSettings);
      else await get().load();
    } catch {
      await get().load();
    }
  },
}));
