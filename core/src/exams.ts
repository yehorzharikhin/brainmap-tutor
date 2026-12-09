/**
 * S-226: how ready the learner is for an exam, from its topics' effective
 * levels against the level the exam asks for (Solid unless it says
 * otherwise). Pure: the caller hands in each topic's effective level (memory
 * already taken into account: a rusty Solid topic counts as Basics), its
 * recall and its hours per level.
 */

/** A day written YYYY-MM-DD that is on the calendar: 2027-02-30 and 2027-13-45 have the shape and are no day. */
export const isCalendarDay = (day: string): boolean => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
};

/** The most exams one material or one course draft adds: a ninth used to fail the whole list, the midterm and the final included. */
export const MOST_EXAMS = 8;

/** How much an exam counts, for the cut: the final first, then a midterm or an exam, then the rest, quizzes last. */
const examWeight = (title: string) => (/\bfinals?\b/i.test(title) ? 0 : /\b(?:mid-? ?terms?|exam(?:ination)?s?)\b/i.test(title) ? 1 : /\bquiz(?:zes)?\b/i.test(title) ? 3 : 2);

/**
 * At most `most` exams, in the order given: past that, those that count most are kept (the first eight by date could
 * be weekly quizzes, and the final was dropped).
 */
export function keepExams<T extends { title: string }>(exams: T[], most = MOST_EXAMS): T[] {
  if (exams.length <= most) return exams;
  return exams
    .map((e, i) => ({ e, i }))
    .sort((a, b) => examWeight(a.e.title) - examWeight(b.e.title) || a.i - b.i)
    .slice(0, most)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.e);
}

/** The level an exam asks of its topics when it names none: Solid. */
export const EXAM_LEVEL = 2;

export interface ExamTopicState {
  id: string;
  /** Effective level (`effectiveLevel`): the stored level, one lower once a Solid or Mastered topic has faded. */
  eff: number;
  /** Recall now, 0..1 (1 for a topic without a memory card). */
  r?: number;
  /** Hours for levels 1..3; a level without hours counts as one. */
  hours?: number[];
}

export interface TopicReadiness {
  id: string;
  /** The share of the topic's work up to the exam's level that is done, 0..1. */
  credit: number;
  r: number;
}

export interface ExamReadiness {
  /** 0..100: the share of the exam's work (hours up to its level, over all its topics) that is done. */
  percent: number;
  /** Topics at or above the exam's level. */
  ready: number;
  total: number;
  /** Each topic, in the order given. */
  topics: TopicReadiness[];
}

const levelWeight = (t: ExamTopicState, level: number) => {
  const h = t.hours?.[level - 1];
  return h && h > 0 ? h : 1;
};

/**
 * Readiness, weighted by work: each level a topic still lacks below the
 * exam's level counts by its hours, so a long topic left at New weighs more
 * than a short one. An exam without topics is 0 %.
 */
export function examReadiness(topics: ExamTopicState[], need: number = EXAM_LEVEL): ExamReadiness {
  const goal = Math.max(1, Math.min(3, Math.round(need)));
  let done = 0;
  let all = 0;
  const out: TopicReadiness[] = topics.map((t) => {
    let have = 0;
    let want = 0;
    for (let level = 1; level <= goal; level++) {
      const w = levelWeight(t, level);
      want += w;
      if (t.eff >= level) have += w;
    }
    done += have;
    all += want;
    return { id: t.id, credit: want ? have / want : 0, r: t.r ?? 1 };
  });
  return {
    percent: all ? Math.round((100 * done) / all) : 0,
    ready: topics.filter((t) => t.eff >= goal).length,
    total: topics.length,
    topics: out,
  };
}

/**
 * The exam's topics weakest first: the least done toward the exam's level,
 * then the lowest recall; ties keep the order given (the learning order).
 */
export function weakestFirst(topics: ExamTopicState[], need: number = EXAM_LEVEL): string[] {
  return examReadiness(topics, need)
    .topics.map((t, i) => ({ ...t, i }))
    .sort((a, b) => a.credit - b.credit || a.r - b.r || a.i - b.i)
    .map((t) => t.id);
}
