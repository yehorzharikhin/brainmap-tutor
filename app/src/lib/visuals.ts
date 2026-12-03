import type { KindScore, VisualKind, VisualOverride, VisualRanking, VisualVerdict } from '@brain/core';
import { create } from 'zustand';

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error ?? `Brain answered ${res.status}.`);
  return data;
}
const send = (method: string, url: string, body: unknown) => json<{ ok: true }>(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export interface VisualPreferences {
  ranking: VisualRanking;
  overall: VisualRanking;
  domains: Array<{ id: string; label: string; rated: number }>;
  overrides: Partial<Record<VisualKind, VisualOverride>>;
}
export type { KindScore };

export const visualsApi = {
  preferences: (domain?: string | null) => json<VisualPreferences>(`/api/visuals/preferences${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`),
  override: (kind: VisualKind, override: VisualOverride | null) => send('PUT', '/api/visuals/overrides', { kind, override }),
};

interface VerdictState {
  threadId: string | null;
  verdicts: Record<string, VisualVerdict>;
  load(threadId: string): Promise<void>;
  rate(input: { key: string; kind: VisualKind; verdict: VisualVerdict | null; topicId?: string; threadId?: string }): Promise<void>;
}

/** A3: the learner's verdicts on the visuals in the open thread. */
export const useVerdicts = create<VerdictState>((set, get) => ({
  threadId: null,
  verdicts: {},
  async load(threadId) {
    if (get().threadId === threadId) return;
    set({ threadId, verdicts: {} });
    try {
      const { verdicts } = await json<{ verdicts: Record<string, VisualVerdict> }>(`/api/visuals/feedback?threadId=${encodeURIComponent(threadId)}`);
      if (get().threadId === threadId) set({ verdicts });
    } catch {
      /* ratings are optional; the line simply starts empty */
    }
  },
  async rate({ key, kind, verdict, topicId, threadId }) {
    const before = get().verdicts[key];
    const next = { ...get().verdicts };
    if (verdict) next[key] = verdict;
    else delete next[key];
    set({ verdicts: next });
    try {
      await send('POST', '/api/visuals/feedback', { key, kind, verdict, topicId, threadId });
    } catch {
      set({ verdicts: { ...get().verdicts, ...(before ? { [key]: before } : {}) } });
    }
  },
}));

// ----- A23: how visuals are used, without a rating -----

interface PendingUse {
  key: string;
  kind: VisualKind;
  topicId?: string;
  threadId?: string;
  interactions: number;
  viewMs: number;
}

const pending = new Map<string, PendingUse>();
let timer: ReturnType<typeof setInterval> | null = null;

/** Sends what was counted since the last report. Called every 15 s, before each turn and when the page goes away. */
export async function flushVisualUse(beacon = false): Promise<void> {
  const signals = [...pending.values()].filter((p) => p.interactions > 0 || p.viewMs >= 250);
  pending.clear();
  if (!signals.length) return;
  const body = JSON.stringify({ signals: signals.map((s) => ({ ...s, viewMs: Math.round(s.viewMs) })) });
  if (beacon && navigator.sendBeacon) {
    navigator.sendBeacon('/api/visuals/signals', new Blob([body], { type: 'application/json' }));
    return;
  }
  await fetch('/api/visuals/signals', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
}

function entry(meta: Omit<PendingUse, 'interactions' | 'viewMs'>): PendingUse {
  let p = pending.get(meta.key);
  if (!p) {
    p = { ...meta, interactions: 0, viewMs: 0 };
    pending.set(meta.key, p);
  }
  if (!timer) {
    timer = setInterval(() => void flushVisualUse(), 15_000);
    addEventListener('pagehide', () => void flushVisualUse(true));
  }
  return p;
}

/**
 * Watches one drawn visual: interactions inside it (a press, a key, a wheel
 * turn, a slider, at most one per 600 ms) and the time at least half of it is
 * on screen while the page is visible.
 */
export function watchVisualUse(figure: HTMLElement, meta: Omit<PendingUse, 'interactions' | 'viewMs'>): () => void {
  let last = 0;
  const touch = (event: Event) => {
    // Rating it is not using it.
    if ((event.target as Element | null)?.closest?.('.vz-verdict')) return;
    const now = performance.now();
    if (now - last < 600) return;
    last = now;
    entry(meta).interactions++;
  };
  const events = ['pointerdown', 'keydown', 'wheel', 'input'] as const;
  for (const e of events) figure.addEventListener(e, touch, { passive: true });

  let since: number | null = null;
  const stop = () => {
    if (since !== null) entry(meta).viewMs += performance.now() - since;
    since = null;
  };
  let inView = false;
  const update = () => (inView && document.visibilityState === 'visible' ? (since ??= performance.now()) : stop());
  const observer = new IntersectionObserver(([e]) => {
    inView = Boolean(e?.isIntersecting);
    update();
  }, { threshold: 0.5 });
  observer.observe(figure);
  document.addEventListener('visibilitychange', update);
  // Time keeps adding up in steps, so a report never waits for the visual to leave the screen.
  const tick = setInterval(() => {
    if (since !== null) {
      stop();
      update();
    }
  }, 5000);
  return () => {
    stop();
    clearInterval(tick);
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    for (const e of events) figure.removeEventListener(e, touch);
  };
}
