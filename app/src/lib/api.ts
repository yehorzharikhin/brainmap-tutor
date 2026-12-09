import type { CourseView, ExamView } from '@brain/server/courses';
import type { LevelSteps, StepProgress } from '@brain/server/steps';
import type { Profile, SessionPayload, StylePreference } from '@brain/core';
import type { SessionDiff, TopicContext } from '@brain/server/tutor';
import type { FrontierItemView, GraphView as BaseGraphView, TodayItem, TodayView as BaseTodayView, TopicView as BaseTopicView } from '@brain/server/views';

export type { FrontierItemView, Profile, SessionPayload, StylePreference, TodayItem, TopicContext };

/** A tutoring session that has been started and not yet recorded. */
export interface OpenSession {
  id?: string;
  topicId: string;
  title: string;
  type: string;
  startedAt?: string;
  /** Time the app has seen the learner active in it (S-66). */
  activeMs?: number;
}
export type { CourseView, ExamView, LevelSteps, StepProgress };
/** S-323: the topic with the minutes spent on it in all (`GET /api/topics/:id` adds them). */
export type TopicView = BaseTopicView & { timeSpentMin: number };
export type GraphView = BaseGraphView & {
  /** Load-bearing gaps: topic id -> how many topics it holds back. */
  gaps: Record<string, number>;
  /** A25: the learner's courses (missing in a preview graph built before courses existed). */
  courses?: CourseView[];
  /** S-211: Today's picks in its order (up to ten); the Map's Next view lights these. */
  picks?: string[];
  /** S-126: step progress of topics that have steps done (topic id -> the level worked toward, steps done, in all). */
  steps?: Record<string, { level: number; done: number; total: number }>;
};

export interface ReviewItem {
  topicId: string;
  title: string;
  clusterName: string;
  domainId: string;
  level: number;
  recall: number;
  overdueDays: number;
  state: 'due' | 'rusty' | 'faded';
  holdsBack: number;
}

export interface FoundationItem {
  topicId: string;
  title: string;
  clusterName: string;
  domainId: string;
  kind: 'missing' | 'fading';
  haveLevel: number;
  neededLevel: number;
  recall: number;
  holdsBack: number;
  goalTopics: number;
  examples: string[];
}

export interface GoalPath {
  goal: { id: string; title: string; priority: number };
  hoursRemaining: number;
  /** Share of the goal already covered, 0..1. */
  progress: number;
  steps: Array<{ topicId: string; title: string; hours: number }>;
}

export interface CalibrationSet {
  cluster: { id: string; name: string; domainId: string; domainName: string };
  focus: string | null;
  unchecked: number;
  topics: Array<{ topicId: string; title: string; summary: string; tier: string; level: number; evidence: string; confidence: number }>;
}

export type TodayView = BaseTodayView & {
  session: OpenSession | null;
  reviewCount: number;
  foundations: FoundationItem[];
  tune: { lastTuneAt: string | null; sessionsSince: number; feedbackSessions: number; suggested: boolean };
};

export type LaunchAction = 'learn' | 'quiz' | 'review' | 'know' | 'calibrate' | 'today' | 'next';
export interface LaunchReply {
  ok: true;
  /** Whether a terminal window was opened. */
  launched: boolean;
  terminal: string | null;
  /** The command to run by hand when it was not. */
  command: string;
}

export interface Settings {
  tutorModel: 'opus' | 'sonnet' | 'haiku' | 'fable';
  terminal: string;
  demo: boolean;
  vaultDir: string | null;
}

export interface InboxItem {
  id: string;
  text: string;
  topicGuess: string | null;
  createdAt: string;
}

export type PastePreview = { ok: true; applied: false; payload: SessionPayload; title: string; levelBefore: number };
export type PasteApplied = EditReply & { applied: true; diff: SessionDiff };

export interface TuneEntry {
  id: string;
  at: string;
  kind: 'add' | 'rewrite' | 'retire';
  text: string;
  before?: string;
  why: string;
  state: 'applied' | 'pending' | 'reverted' | 'dismissed';
}
export interface TuneView {
  auto: boolean;
  log: TuneEntry[];
  suggested: boolean;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${url} failed with ${res.status}`);
  return (await res.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** What every edit answers with: enough to describe it and to take it back. */
export interface EditReply {
  ok: true;
  undoId: number;
  label: string;
  topicIds: string[];
}

/** An edit the server refused, with a sentence the learner can act on. */
export class EditRefused extends Error {}

async function edit(url: string, init: RequestInit): Promise<EditReply> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new EditRefused(body.error ?? 'That did not work. Check that Brain is still running.');
  return body as EditReply;
}

const topicUrl = (id: string) => `/api/topics/${encodeURIComponent(id)}`;

/**
 * S-205: while the sample is on (a newcomer's tour), the map and Today are the
 * sample learner's. Where its topics settle is kept here for the tab, never saved.
 */
let sample = false;
const sampleLayout: { layout: GraphView['layout']; regions: GraphView['regions'] } = { layout: {}, regions: {} };
export const setSampleData = (on: boolean): void => {
  sample = on;
};
/** The sample map, with the places its topics settled at earlier in this tab. */
export async function sampleGraph(): Promise<GraphView> {
  const graph = await request<GraphView>('/api/sample/graph');
  return { ...graph, layout: { ...graph.layout, ...sampleLayout.layout }, regions: { ...graph.regions, ...sampleLayout.regions } };
}
export function keepSampleLayout(entries: Array<{ topicId: string; x: number; y: number; pinned: boolean }>, regions: Array<{ id: string; x: number; y: number }>): void {
  for (const e of entries) sampleLayout.layout[e.topicId] = { x: e.x, y: e.y, pinned: e.pinned };
  for (const r of regions) sampleLayout.regions[r.id] = { x: r.x, y: r.y };
}

/** S-229: how a cheat sheet is asked for: the learner's own instructions and how many printed pages it fills. */
export interface SheetOptions {
  instructions: string;
  pages: number;
}

export const api = {
  graph: () => (sample ? sampleGraph() : request<GraphView>('/api/graph')),
  today: () => request<TodayView>(sample ? '/api/sample/today' : '/api/today'),
  topic: (id: string) => request<TopicView>(topicUrl(id)),
  frontier: (limit = 20) => request<FrontierItemView[]>(`/api/frontier?limit=${limit}`),
  saveLayout: (
    entries: Array<{ topicId: string; x: number; y: number; pinned: boolean }>,
    regions: Array<{ id: string; x: number; y: number }> = [],
  ) => {
    if (sample) {
      keepSampleLayout(entries, regions);
      return Promise.resolve({ saved: 0 });
    }
    return request<{ saved: number }>('/api/layout', json('PUT', { entries, regions }));
  },
  skip: (id: string) => request<{ ok: boolean }>(`${topicUrl(id)}/skip`, { method: 'POST' }),

  setLevel: (id: string, level: number) => edit(`${topicUrl(id)}/mastery`, json('POST', { level })),
  rename: (id: string, title: string) => edit(topicUrl(id), json('PATCH', { title })),
  addPrereq: (id: string, from: string) => edit(`${topicUrl(id)}/prereqs`, json('POST', { from })),
  removePrereq: (id: string, from: string) => edit(`${topicUrl(id)}/prereqs/${encodeURIComponent(from)}`, { method: 'DELETE' }),
  addTopic: (title: string, clusterId: string, prereqs: string[]) => edit('/api/topics', json('POST', { title, clusterId, prereqs })),
  split: (id: string, titles: string[]) => edit(`${topicUrl(id)}/split`, json('POST', { titles })),

  context: (id: string) => request<TopicContext>(`${topicUrl(id)}/context`),
  /** S-126: the steps of about half an hour each level is walked in, and where the learner stands. */
  steps: (id: string) => request<{ levels: LevelSteps[]; progress: StepProgress | null }>(`${topicUrl(id)}/steps`),
  setStep: (id: string, level: number, position: number, done: boolean) => request<{ ok: true; progress: StepProgress | null }>(`${topicUrl(id)}/steps/${level}/${position}`, json('POST', { done })),
  addExam: (courseId: string, exam: { title: string; date?: string | null; scope?: string; topicIds?: string[] }) => request<{ ok: true; exam: ExamView }>(`/api/courses/${encodeURIComponent(courseId)}/exams`, json('POST', exam)),
  updateExam: (id: string, patch: { title?: string; date?: string | null; topicIds?: string[]; result?: string | null }) => request<{ ok: true }>(`/api/exams/${encodeURIComponent(id)}`, json('PATCH', patch)),
  removeExam: (id: string) => request<{ ok: true }>(`/api/exams/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addCourseMaterial: (courseId: string, name: string, text: string, examId?: string | null) => request<{ ok: true; exams?: { added: string[]; updated: string[] } }>(`/api/courses/${encodeURIComponent(courseId)}/materials`, json('POST', { name, text, examId: examId ?? null })),
  removeMaterial: (id: number) => request<{ ok: true }>(`/api/materials/${id}`, { method: 'DELETE' }),
  /** S-210: an exam's notes in one piece, and its one-page cheat sheet (written by the learner's AI). */
  examNotes: (id: string) => request<{ title: string; date: string | null; topics: { id: string; title: string; level: number; hasNote: boolean }[]; markdown: string; cheatsheet: string | null; sheetOptions?: SheetOptions }>(`/api/exams/${encodeURIComponent(id)}/notes`),
  /** S-229: with instructions and a page count, or none to ask again as last time (Rewrite). */
  writeCheatsheet: (id: string, options: Partial<SheetOptions> = {}) => request<{ ok: true; title: string; markdown: string; options: SheetOptions }>(`/api/exams/${encodeURIComponent(id)}/cheatsheet`, json('POST', options)),
  launch: (action: LaunchAction, topicId?: string, level?: number) => edit('/api/launch', json('POST', { action, topicId, level })) as unknown as Promise<LaunchReply>,
  prompt: (id: string, type: 'learn' | 'quiz' | 'review', level?: number) =>
    request<{ prompt: string }>(`${topicUrl(id)}/prompt?type=${type}${level ? `&level=${level}` : ''}`),
  pastePreview: (text: string) => edit('/api/sessions/paste', json('POST', { text })) as unknown as Promise<PastePreview>,
  pasteApply: (text: string) => edit('/api/sessions/paste', json('POST', { text, apply: true })) as Promise<PasteApplied>,
  openSession: () => request<{ session: OpenSession | null }>('/api/sessions/open'),
  /** `stopped`: the learner's stop button, which is final (the session is not taken up or saved later). */
  closeSession: (stopped = false) => request<{ ok: true; closed: number }>('/api/sessions/close', json('POST', stopped ? { stopped: true } : {})),
  profile: () => request<Profile>('/api/profile'),
  settings: () => request<Settings>('/api/settings'),
  saveSettings: (patch: Partial<Pick<Settings, 'tutorModel' | 'terminal'>>) => request<{ ok: true }>('/api/profile/settings', json('PUT', patch)),
  addPreference: (text: string) => request<{ ok: true; preference: StylePreference | null }>('/api/profile/preferences', json('POST', { text })),
  updatePreference: (id: string, patch: { text?: string; active?: boolean }) =>
    request<{ ok: true }>(`/api/profile/preferences/${encodeURIComponent(id)}`, json('PATCH', patch)),
  removePreference: (id: string) => request<{ ok: true }>(`/api/profile/preferences/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  tuneLog: () => request<TuneView>('/api/tune/log'),
  tuneAuto: (auto: boolean) => request<TuneView>('/api/tune/auto', json('PUT', { auto })),
  tuneRevert: (id: string) => request<TuneView>(`/api/tune/log/${id}/revert`, { method: 'POST' }),
  tuneDecide: (id: string, accept: boolean) => request<TuneView>(`/api/tune/log/${id}/decide`, json('POST', { accept })),
  inbox: () => request<InboxItem[]>('/api/inbox'),
  reviews: () => request<ReviewItem[]>('/api/reviews'),
  /** S-143: the topics to walk for a wish in the learner's own words. */
  planWish: (text: string) => request<{ title: string; topics: { topicId: string; title: string; level: number }[]; missing: string[]; byModel: boolean }>('/api/learn/plan', json('POST', { text })),
  goalPath: (id: string) => request<GoalPath>(`/api/goals/${encodeURIComponent(id)}/path`),
  foundations: () => request<FoundationItem[]>('/api/foundations'),
  calibration: (id: string) => request<CalibrationSet>(`/api/calibration/${encodeURIComponent(id)}`),
  rate: (entries: Array<{ topicId: string; level: number }>, where?: string) => edit('/api/calibration', json('POST', { entries, where })),
  moveCluster: (clusterId: string, domainId: string) => edit(`/api/clusters/${encodeURIComponent(clusterId)}/move`, json('POST', { domainId })),
  undo: (undoId: number) => request<{ ok: true; label: string; topicIds: string[] }>(`/api/undo/${undoId}`, { method: 'POST' }),
};

export type LiveEvent =
  | { type: 'hello'; demo: boolean }
  | { type: 'state-changed'; topicIds?: string[]; toast?: { text: string; undoId?: number } }
  | { type: 'session'; session: OpenSession | null }
  | { type: 'proposal'; id: string | null };

/** Opens the live-update socket and reports each event from the server. */
export function connectLive(onEvent: (event: LiveEvent) => void): () => void {
  let socket: WebSocket | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new WebSocket(`${protocol}://${location.host}/ws`);
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as LiveEvent;
        if (typeof data?.type === 'string') onEvent(data);
      } catch {
        // Ignore anything that is not one of our events.
      }
    };
    socket.onclose = () => {
      if (!closed) retry = setTimeout(open, 2000);
    };
  };
  open();
  return () => {
    closed = true;
    clearTimeout(retry);
    socket?.close();
  };
}
