import { create } from 'zustand';
import { flushVisualUse } from './visuals';
import { needsConnection } from './connect';

/** The in-app tutor's client side (A18): providers, threads and a streaming turn. */

export interface ProviderView {
  id: string;
  label: string;
  blurb: string;
  needsKey: boolean;
  /** For a subscription through the learner's own CLI: how to install it and sign in on this computer's OS. */
  setup: { tool: string; url: string; install: string; signIn: string } | null;
  keySource: 'environment' | 'file' | null;
  status: { ready: boolean; detail: string; cli?: 'missing' | 'signed-out' | 'ready'; warning?: string };
  models: { strong: string; light: string; choices: string[] };
}

export interface UsageDay {
  day: string;
  tokens: number;
  costUsd: number;
  calls: number;
}

export interface AiView {
  providers: ProviderView[];
  active: string | null;
  /** A provider is chosen and set up. Until then AI actions open "Connect your AI". */
  connected: boolean;
  settings: { provider: string | null; models: Record<string, { strong?: string; light?: string }>; baseUrl: string; dailyBudget: number };
  keysFile: string;
  usage: { today: UsageDay; week: UsageDay[]; budget: number; periods: UsagePeriods };
}

/** One period of `GET /api/ai` usage (S-195, `server/src/ai/usage.ts`). */
export interface PeriodUse {
  from: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  calls: number;
  costUsd: number | null;
  costPartial: boolean;
  planUsd: number | null;
  plan: boolean;
  models: { providerId: string; model: string; plan: boolean; inputTokens: number; outputTokens: number; cachedTokens: number; calls: number; costUsd: number | null }[];
}

export interface UsagePeriods {
  today: PeriodUse;
  week: PeriodUse;
  month: PeriodUse;
}

export interface ThreadSummary {
  id: string;
  topicId: string;
  title: string;
  level: number;
  mode: string;
  updatedAt: string;
  preview: string;
}

export interface ThreadMessage {
  id: number;
  role: 'user' | 'assistant' | 'event';
  content: string;
  meta: {
    /** The reply's steps; `undone`: a saved result whose Undo was pressed since (S-330). */
    tools?: { name: string; ok: boolean; undone?: boolean }[];
    error?: string;
    tokens?: number;
    costUsd?: number | null;
    model?: string;
    mode?: string;
    /** What the learner typed, when the message also carries attachments (S-63). */
    text?: string;
    attachments?: { kind: 'text' | 'image'; name: string; chars?: number; file?: string }[];
    /** S-72: topics the reply named that are not on the map. */
    offMap?: string[];
    /** S-320: the divider of a fresh start; what came before it is folded and no longer reaches the tutor. */
    fresh?: boolean;
    /** The line of a session the learner stopped with the stop button: it is over, unsaved, for good. */
    stopped?: boolean;
    /** S-75: where the tutor suggests going next after a skip. */
    next?: { topicId: string; title: string };
    /** The turn's tokens by kind and its duration (shown in developer mode). */
    usage?: { input: number; cacheRead: number; cacheWrite: number; output: number; ms: number };
  };
  createdAt: string;
}

/** How long a session that was not saved can still be ended: the server takes one up for six hours from its start. */
export const SESSION_KEPT_MS = 6 * 3600_000;

/** The level a session result leaves: one marked too little to tell (untested) changes none. */
export const levelLeft = (result: { untested?: boolean; levelAfter: number }, levelBefore: number): number => (result.untested ? levelBefore : result.levelAfter);

/**
 * Where a chat's session stands, read from its messages: begun (its opening line is the last divider), answered by
 * the learner, saved by End. Only End records a session, so one with answers that is not saved can still be ended
 * (`unsaved`), whatever closed it meanwhile (a half-hour pause, another session), but for the stop button, which is
 * final: for six hours after its last message. Past that it is an old conversation: a result written then would be
 * dated today.
 */
export function sessionIn(messages: ThreadMessage[], now = Date.now()): { began: boolean; answered: boolean; saved: boolean; unsaved: boolean } {
  const from = messages.findLastIndex((m) => m.role === 'event');
  const since = from < 0 ? [] : messages.slice(from + 1);
  const began = Boolean(messages[from]?.meta.mode);
  const answered = since.some((m) => m.role === 'user');
  // A result undone since (Undo on its toast) leaves the session unsaved: End saves it again.
  const saved = since.some((m) => (m.meta.tools ?? []).some((t) => t.name === 'record_session' && t.ok && !t.undone));
  // A message without a readable time is one just sent.
  const old = now - Date.parse(since.at(-1)?.createdAt ?? '') > SESSION_KEPT_MS;
  return { began, answered, saved, unsaved: began && answered && !saved && !old };
}

export interface ThreadView {
  id: string;
  topicId: string;
  title: string;
  mode: string;
  targetLevel: number | null;
  providerId: string;
  running: boolean;
  messages: ThreadMessage[];
}

export type ModeId = 'learn' | 'relearn' | 'review' | 'practice' | 'quiz';

/** Sent with a learner's message (S-63). */
export type TurnAttachment = { kind: 'text'; name: string; text: string } | { kind: 'image'; name: string; mime: string; data: string };

interface TurnInput {
  text?: string;
  attachments?: TurnAttachment[];
  mode?: ModeId;
  target?: number;
  end?: boolean;
  confirm?: boolean;
}

interface Live {
  /** The learner's message, shown at once while the reply streams. */
  sent: string | null;
  /** Names of what was attached to it. */
  attached?: { kind: 'text' | 'image'; name: string }[];
  label: string | null;
  text: string;
  tools: { name: string; phase: 'start' | 'end'; ok?: boolean }[];
}

interface LearnState {
  ai: AiView | null;
  threads: ThreadSummary[];
  thread: ThreadView | null;
  live: Live | null;
  error: string | null;
  /** The budget is used up; the turn waits for a yes. */
  budgetAsk: { used: number; budget: number; input: TurnInput } | null;
  lastTurn: { tokens: number; costUsd: number | null } | null;
  loadAi(): Promise<void>;
  loadThreads(): Promise<void>;
  /** Opens (or creates) the topic's thread. */
  open(topicId: string): Promise<void>;
  turn(input: TurnInput): Promise<void>;
  /** S-295: takes a chat out of the list at once and deletes it; on a refusal it comes back and the reason is thrown. */
  removeThread(id: string): Promise<void>;
  /** S-295: Undo of `removeThread`; the chat returns to its place in the list. */
  restoreThread(id: string): Promise<void>;
  /** S-320: a fresh start in the open chat; the conversation so far stays, folded. */
  freshStart(): Promise<void>;
  /** Reads the open chat again (a session stopped or undone elsewhere changes what it offers). */
  refresh(): Promise<void>;
  /**
   * While the open chat's reply is written by a request this page did not send (an End that ran on after a reload),
   * reads the chat again every 1.5 s until it lands. Returns the stop.
   */
  followRunning(): () => void;
  stop(): void;
  dismissBudget(): void;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error ?? `Brain answered ${res.status}.`);
  return data;
}

const put = (url: string, body: unknown) => json<{ ok: true }>(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const aiApi = {
  view: () => json<AiView>('/api/ai'),
  settings: (patch: Partial<AiView['settings']>) => put('/api/ai/settings', patch),
  setKey: (provider: 'anthropic' | 'openai' | 'gemini', key: string | null) => put(`/api/ai/keys/${provider}`, { key }),
  test: (provider: string) =>
    json<ConnectionTest>('/api/ai/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider }) }),
};

export type ConnectionTest = { ok: true; provider: string; model: string; ms: number; reply: string } | { ok: false; provider: string | null; detail: string };

let controller: AbortController | null = null;

const MODE_LABEL: Record<ModeId, string> = { learn: 'Learn', relearn: 'Relearn', review: 'Review', practice: 'Practice', quiz: 'Quiz' };

export const useLearn = create<LearnState>((set, get) => ({
  ai: null,
  threads: [],
  thread: null,
  live: null,
  error: null,
  budgetAsk: null,
  lastTurn: null,

  async loadAi() {
    try {
      set({ ai: await aiApi.view() });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },

  async loadThreads() {
    try {
      set({ threads: await json<ThreadSummary[]>('/api/threads') });
    } catch {
      // The list simply stays as it was.
    }
  },

  async open(topicId) {
    if (get().thread?.topicId === topicId) return;
    // The budget's question belongs to the chat it was asked in ("Send anyway" sent its request to the next one).
    set({ thread: null, live: null, error: null, lastTurn: null, budgetAsk: null });
    try {
      const { id } = await json<{ id: string }>('/api/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topicId }) });
      set({ thread: await json<ThreadView>(`/api/threads/${id}`) });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },

  async turn(input) {
    const thread = get().thread;
    if (!thread || get().live) return;
    if (needsConnection('Learning', () => void get().turn(input))) return;
    // A23: what the learner did with the last visuals reaches the server before it reads their next message.
    await flushVisualUse();
    const label = input.mode ? MODE_LABEL[input.mode] : input.end ? 'Ending the session' : null;
    set({ live: { sent: input.text ?? null, attached: input.attachments?.map((a) => ({ kind: a.kind, name: a.name })), label, text: '', tools: [] }, error: null, budgetAsk: null });
    controller = new AbortController();
    try {
      const res = await fetch(`/api/threads/${thread.id}/turn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Brain answered ${res.status}.`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as { type: string; text?: string; name?: string; phase?: 'start' | 'end'; ok?: boolean; message?: string; used?: number; budget?: number; tokens?: number; costUsd?: number | null };
          const live = get().live;
          if (!live) continue;
          if (ev.type === 'text') set({ live: { ...live, text: live.text + ev.text } });
          else if (ev.type === 'tool') set({ live: { ...live, tools: [...live.tools, { name: ev.name!, phase: ev.phase!, ok: ev.ok }] } });
          else if (ev.type === 'budget') set({ budgetAsk: { used: ev.used!, budget: ev.budget!, input } });
          else if (ev.type === 'error') set({ error: ev.message ?? 'The tutor stopped.' });
          else if (ev.type === 'done') set({ lastTurn: { tokens: ev.tokens ?? 0, costUsd: ev.costUsd ?? null } });
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') set({ error: (e as Error).message });
    } finally {
      controller = null;
      try {
        const fresh = await json<ThreadView>(`/api/threads/${thread.id}`);
        // In one update with the end of the stream, so the stored reply takes the streamed one's place (S-246).
        if (get().thread?.id === thread.id) set({ thread: fresh, live: null });
      } catch {
        // keep what is shown
      }
      set({ live: null });
      void get().loadThreads();
      void get().loadAi();
    }
  },

  async removeThread(id) {
    const before = get().threads;
    set({ threads: before.filter((x) => x.id !== id) });
    try {
      await json<{ ok: true }>(`/api/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (e) {
      set({ threads: before });
      throw e;
    }
    if (get().thread?.id === id) set({ thread: null, live: null, error: null, lastTurn: null, budgetAsk: null });
  },

  async freshStart() {
    const id = get().thread?.id;
    if (!id) return;
    await json<{ ok: true }>(`/api/threads/${encodeURIComponent(id)}/fresh`, { method: 'POST' });
    const next = await json<ThreadView>(`/api/threads/${encodeURIComponent(id)}`);
    if (get().thread?.id === id) set({ thread: next, lastTurn: null, budgetAsk: null });
  },

  async refresh() {
    const id = get().thread?.id;
    if (!id || get().live) return;
    try {
      const next = await json<ThreadView>(`/api/threads/${encodeURIComponent(id)}`);
      // Not over a reply that began meanwhile: its own end reads the chat again.
      if (get().thread?.id === id && !get().live) set({ thread: next });
    } catch {
      // keep what is shown
    }
  },

  async restoreThread(id) {
    await json<{ ok: true }>(`/api/threads/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    await get().loadThreads();
  },

  followRunning() {
    const timer = setInterval(() => {
      const { thread, live } = get();
      if (!thread?.running || live) clearInterval(timer);
      else void get().refresh();
    }, 1500);
    return () => clearInterval(timer);
  },

  stop() {
    // The server is told as well: an End runs on there when only the page lets go of it.
    const id = get().thread?.id;
    if (id) void fetch(`/api/threads/${encodeURIComponent(id)}/stop`, { method: 'POST' }).catch(() => undefined);
    controller?.abort();
  },

  dismissBudget: () => set({ budgetAsk: null }),
}));

/** Plain words for the tutor's tool calls, shown as one quiet line under a reply. */
export const TOOL_WORDS: Record<string, string> = {
  start_session: 'session started',
  step_done: 'step done',
  plan_steps: 'steps planned',
  repair_visual: 'picture redrawn',
  record_session: 'result saved',
  save_note: 'note saved',
  save_feedback: 'preference saved',
  update_profile: 'observation saved',
  set_mastery: 'level set',
  rate_topics: 'marked what you know',
  add_inbox: 'question parked',
  add_topics: 'topics added',
  update_topic: 'topic written',
  search_topics: 'looked up topics',
  get_topic_context: 'read a topic',
  get_today: 'read today',
  get_frontier: 'read what is ready',
  get_reviews: 'read reviews',
  get_calibration_set: 'read a cluster',
  get_foundations: 'read foundations',
};
