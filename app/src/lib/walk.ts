import { examReadiness, weakestFirst, type ExamTopicState } from '@brain/core';
import { create } from 'zustand';
import { api, type GraphView } from './api';
import { sessionIn, useLearn, type ThreadMessage } from './learn';
import { useApp } from './store';

/**
 * A walk (S-142, S-143): a short list of topics learned one after another,
 * with Next between them. "Prepare for exam" walks an exam's topics to
 * Solid; "I want to learn X for Y" walks what the wish calls for, each one
 * level up. One walk at a time; it is kept in the browser so a reload or the
 * next day picks it up where it was.
 *
 * S-210: preparing for an exam is a lasting workspace, not a walk that ends:
 * every exam with topics is listed in Learn, opening one puts its bar over
 * its topics' threads (the same threads the topics have on their own), and
 * the place last open in it is remembered. Only a wish walk can be stopped.
 */
export interface Walk {
  kind: 'exam' | 'wish';
  title: string;
  examId?: string;
  topicIds: string[];
  /** The level each topic had when the walk began (a wish asks for one level more). */
  from: Record<string, number>;
  /**
   * S-226: "Study for this exam": the exam's topics weakest first, each opened
   * as a review; `reviewed` are the ones gone through in this round.
   */
  mode?: 'review';
  reviewed?: string[];
}

const KEY = 'brain.walk';
const saved = (): Walk | null => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Walk | null;
    return raw && Array.isArray(raw.topicIds) && raw.topicIds.length ? raw : null;
  } catch {
    return null;
  }
};
const keep = (walk: Walk | null) => {
  try {
    if (walk) localStorage.setItem(KEY, JSON.stringify(walk));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode: the walk lasts as long as the tab.
  }
};

/** Where each exam's workspace was last open (exam id → topic id). */
const LAST = 'brain.exam.last';
const lastIn = (examId: string): string | null => {
  try {
    return (JSON.parse(localStorage.getItem(LAST) ?? '{}') as Record<string, string>)[examId] ?? null;
  } catch {
    return null;
  }
};
export const rememberIn = (examId: string, topicId: string): void => {
  try {
    localStorage.setItem(LAST, JSON.stringify({ ...(JSON.parse(localStorage.getItem(LAST) ?? '{}') as Record<string, string>), [examId]: topicId }));
  } catch {
    // Private mode: it opens at the first topic still to learn.
  }
};

/** Prerequisites first among the chosen topics, otherwise the order given. */
export function teachingOrder(graph: Pick<GraphView, 'edges'>, ids: string[]): string[] {
  const chosen = new Set(ids);
  const needs = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  for (const e of graph.edges) {
    if (e.type === 'prereq' && chosen.has(e.from) && chosen.has(e.to) && e.from !== e.to) needs.get(e.to)!.add(e.from);
  }
  const out: string[] = [];
  const left = [...ids];
  while (left.length) {
    const at = left.findIndex((id) => [...needs.get(id)!].every((p) => out.includes(p)));
    out.push(...left.splice(at < 0 ? 0 : at, 1));
  }
  return out;
}

/**
 * S-226: what readiness needs of each topic, from the graph the app already has (effective level,
 * recall, hours). Computed here rather than on the server: the map reloads the graph after every
 * change, so the percentage follows each session at once without a field of its own in `ExamView`.
 */
export const examTopicStates = (graph: Pick<GraphView, 'mastery' | 'topics'>, ids: string[]): ExamTopicState[] =>
  ids.map((id) => ({ id, eff: graph.mastery[id]?.eff ?? 0, r: graph.mastery[id]?.r ?? 1, hours: graph.topics.find((t) => t.id === id)?.hours }));
export const readinessOf = (graph: Pick<GraphView, 'mastery' | 'topics'>, ids: string[]) => examReadiness(examTopicStates(graph, ids));

/**
 * Only End records a session, and going on to the next topic closes the one in progress: a session with answers on
 * the topic being left is written up first (six reviews in a row were all left unsaved, and every one stayed due).
 * 'busy' while the reply to an answer is still coming (the chat holds the answer only once the reply is done; going
 * on then dropped the session), 'failed' when it could not be saved: the walk then stays where it is.
 */
async function endFirst(current: string | null | undefined): Promise<true | 'busy' | 'failed'> {
  const learn = useLearn.getState();
  if (!current || learn.thread?.topicId !== current) return true;
  const unsaved = (messages: ThreadMessage[]) => sessionIn(messages).unsaved;
  const here = sessionIn(learn.thread.messages);
  const answering = Boolean(learn.live?.sent || learn.live?.attached?.length);
  // An opening reply in flight is no answer: the walk goes on, as before.
  if (!here.began || here.saved || !(here.unsaved || answering)) return true;
  // A reply this page did not send is being written too (an End that ran on after a reload): a second End was refused.
  if (learn.live || learn.thread.running) return 'busy';
  await learn.turn({ end: true });
  const after = useLearn.getState().thread;
  return after?.topicId !== current || !unsaved(after.messages) ? true : 'failed';
}

/** A review where there is something to review; a topic still at New is learned from Basics. */
const openForReview = (id: string) => {
  const app = useApp.getState();
  if ((app.graph?.mastery[id]?.level ?? 0) > 0) app.learnTopic(id, 'review');
  else app.learnTopic(id, 'learn', 1);
};

/** The level a topic of the walk should reach: Solid for an exam, one level up for a wish. */
export const goalOf = (walk: Walk, topicId: string): number => (walk.kind === 'exam' ? 2 : Math.min(3, (walk.from[topicId] ?? 0) + 1));

/** The exam a walk prepares for, as the course has it now. */
export const examOf = (walk: Walk | null, graph: GraphView | null) => (walk?.examId ? graph?.courses?.flatMap((c) => c.exams.map((e) => ({ ...e, course: c.title, courseId: c.id }))).find((e) => e.id === walk.examId) : undefined);

export function walkProgress(walk: Walk, graph: GraphView | null) {
  const level = (id: string) => graph?.mastery[id]?.level ?? 0;
  // An exam's topics are the course's own list (in learning order), so a change to the exam shows at once.
  // S-226: studying keeps its weakest-first order, less any topic the exam no longer covers.
  const exam = examOf(walk, graph);
  if (walk.mode === 'review') {
    const ids = walk.topicIds.filter((id) => (!exam || exam.topicIds.includes(id)) && (!graph || graph.topics.some((t) => t.id === id)));
    const reviewed = new Set(walk.reviewed ?? []);
    return { topicIds: ids, done: ids.filter((id) => reviewed.has(id)).length, total: ids.length, isDone: (id: string) => reviewed.has(id) };
  }
  const ids = exam?.topicIds ?? walk.topicIds;
  const here = ids.filter((id) => !graph || graph.topics.some((t) => t.id === id));
  const done = here.filter((id) => level(id) >= goalOf(walk, id));
  return { topicIds: here, done: done.length, total: here.length, isDone: (id: string) => level(id) >= goalOf(walk, id) };
}

interface WalkState {
  walk: Walk | null;
  /** While the learner's wish is being turned into a walk. */
  planning: boolean;
  /** What the last wish asked for that the map does not have. */
  missing: string[];
  /** S-143: "I want to learn X for Y": finds the topics and starts walking them. False when the map has nothing for it. */
  wish(text: string): Promise<boolean>;
  /** Starts a walk and opens its first topic that still has something to learn. */
  start(walk: Omit<Walk, 'from'>): void;
  /** Opens the next topic after `current` that is not done yet (the first, when `current` is not in the walk); a session with answers on `current` is ended first. */
  next(current?: string | null): Promise<void>;
  /** S-210: the topic before or after `current` in the walk's order, done or not. */
  step(current: string | null, by: 1 | -1): void;
  /** S-210: opens an exam's workspace where it was last left (else at its first topic still to learn). */
  /** `start`: also begin a session on the first topic still to learn (the Prepare button); without it the topic just opens. */
  openExam(examId: string, options?: { start?: boolean }): void;
  /** S-226: "Study for this exam": its topics weakest first, the weakest opened as a review; Next goes on to the next weakest. */
  study(examId: string): void;
  stop(): void;
}

export const useWalk = create<WalkState>((set, get) => ({
  walk: saved(),
  planning: false,
  missing: [],

  async wish(text) {
    set({ planning: true, missing: [] });
    try {
      const plan = await api.planWish(text);
      set({ missing: plan.missing });
      if (plan.topics.length === 0) return false;
      get().start({ kind: 'wish', title: plan.title, topicIds: plan.topics.map((t) => t.topicId) });
      return true;
    } catch {
      useApp.getState().showToast('That did not work. Check that Brain is still running.', { failed: true });
      return false;
    } finally {
      set({ planning: false });
    }
  },

  start(input) {
    const graph = useApp.getState().graph;
    const topicIds = graph ? teachingOrder(graph, input.topicIds.filter((id) => graph.topics.some((t) => t.id === id))) : input.topicIds;
    if (topicIds.length === 0) return;
    const walk: Walk = { ...input, topicIds, from: Object.fromEntries(topicIds.map((id) => [id, graph?.mastery[id]?.level ?? 0])) };
    keep(walk);
    set({ walk });
    void get().next(null);
  },

  async next(current) {
    const going = get().walk;
    if (!going) return;
    // Today's line ("go on where you left off") goes back to a walk topic in session, whichever it is (S-332).
    const before = useApp.getState();
    if (!current && before.session && walkProgress(going, before.graph).topicIds.includes(before.session.topicId)) return before.learnTopic(before.session.topicId);
    const ended = await endFirst(current);
    const app = useApp.getState();
    if (ended !== true) {
      // Said, not silent: the bar stayed put without a word.
      if (ended === 'busy') app.showToast('The tutor is still answering. Press Next topic when it has finished.');
      else if (!useLearn.getState().budgetAsk && app.screen === 'learn') app.showToast('This session is not saved yet, so you are still on this topic.', { failed: true });
      return;
    }
    const { walk } = get();
    if (!walk) return;
    // The write-up took a while and the learner went elsewhere meanwhile: nothing is opened under them.
    const moved = Boolean(current) && (app.screen !== 'learn' || app.topicId !== current);
    if (walk.mode === 'review') {
      // The topic left counts as gone through; the next weakest not yet gone through opens.
      const reviewed = [...new Set([...(walk.reviewed ?? []), ...(current && walk.topicIds.includes(current) ? [current] : [])])];
      const now = { ...walk, reviewed };
      keep(now);
      set({ walk: now });
      const p = walkProgress(now, app.graph);
      const at = current ? p.topicIds.indexOf(current) : -1;
      const open = [...p.topicIds.slice(at + 1), ...p.topicIds.slice(0, Math.max(0, at))].find((id) => !p.isDone(id));
      if (open) return moved ? undefined : openForReview(open);
      // Every topic gone through: the round is over and the exam's workspace stays as it was.
      app.showToast(`You went through all ${p.total} topics of ${walk.title}`);
      const rest: Walk = { kind: 'exam', title: walk.title, examId: walk.examId, topicIds: walk.topicIds, from: walk.from };
      keep(rest);
      set({ walk: rest });
      return;
    }
    if (moved) return;
    const p = walkProgress(walk, app.graph);
    const at = current ? p.topicIds.indexOf(current) : -1;
    const order = [...p.topicIds.slice(at + 1), ...p.topicIds.slice(0, Math.max(0, at))];
    const open = order.find((id) => !p.isDone(id));
    const level = (id: string) => app.graph?.mastery[id]?.level ?? 0;
    if (open) app.learnTopic(open, 'learn', Math.min(3, level(open) + 1));
    else {
      // Everything has reached its goal: one more pass is a review of the next topic.
      const again = order[0] ?? p.topicIds[0];
      if (again) app.learnTopic(again, level(again) > 0 ? 'review' : 'learn', level(again) > 0 ? undefined : 1);
    }
  },

  step(current, by) {
    const { walk } = get();
    const app = useApp.getState();
    if (!walk) return;
    // S-226: forward while studying is the next weakest, as a review.
    if (walk.mode === 'review' && by === 1) return void get().next(current);
    const ids = walkProgress(walk, app.graph).topicIds;
    const at = current ? ids.indexOf(current) : -1;
    const to = ids[at + by];
    if (to) app.learnTopic(to);
  },

  openExam(examId, options = {}) {
    const app = useApp.getState();
    const exam = app.graph?.courses?.flatMap((c) => c.exams.map((e) => ({ ...e, course: c.title }))).find((e) => e.id === examId);
    if (!exam || exam.topicIds.length === 0) return;
    const walk: Walk = { kind: 'exam', title: exam.title, examId, topicIds: exam.topicIds, from: Object.fromEntries(exam.topicIds.map((id) => [id, app.graph?.mastery[id]?.level ?? 0])) };
    keep(walk);
    set({ walk, missing: [] });
    const last = lastIn(examId);
    if (last && exam.topicIds.includes(last)) app.learnTopic(last);
    else if (options.start) void get().next(null);
    else {
      // QA 6C: opening a workspace from the list is looking, not starting: the first topic still to learn opens, no session begins.
      const p = walkProgress(walk, app.graph);
      app.learnTopic(p.topicIds.find((id) => !p.isDone(id)) ?? p.topicIds[0]!);
    }
  },

  study(examId) {
    const app = useApp.getState();
    const graph = app.graph;
    const exam = graph?.courses?.flatMap((c) => c.exams).find((e) => e.id === examId);
    if (!graph || !exam) return;
    const topicIds = weakestFirst(examTopicStates(graph, exam.topicIds.filter((id) => graph.topics.some((t) => t.id === id))));
    if (topicIds.length === 0) return;
    const walk: Walk = { kind: 'exam', mode: 'review', reviewed: [], title: exam.title, examId, topicIds, from: Object.fromEntries(topicIds.map((id) => [id, graph.mastery[id]?.level ?? 0])) };
    keep(walk);
    set({ walk, missing: [] });
    openForReview(topicIds[0]!);
  },

  stop() {
    keep(null);
    set({ walk: null, missing: [] });
  },
}));
