import type { GraphIndex } from './graph';
import type { Goal, Level, Mastery, MasteryLevel, Profile, Topic } from './schema';

/** Everything the app knows about the learner at one moment. */
export interface LearnerState {
  /** topic id -> mastery. A missing entry means level 0, estimated. */
  mastery: Map<string, Mastery>;
  goals: Goal[];
  profile: Profile;
  /** topic id -> ISO time the learner last skipped a recommendation for it. */
  skips?: Map<string, string>;
  /** Cluster ids of recent sessions, most recent first. */
  recentClusters?: string[];
}

/** R at or above this counts as fully remembered. */
export const R_FRESH = 0.75;
/** R below this is shown as faded. */
export const R_FADED = 0.4;

export type MemoryState = 'fresh' | 'rusty' | 'faded';

const MS_PER_DAY = 86_400_000;
// FSRS power forgetting curve, R(t, S) = (1 + FACTOR * t / S) ^ DECAY, with R(S, S) = 0.9.
const FSRS_DECAY = -0.5;
const FSRS_FACTOR = 19 / 81;

/**
 * Probability the learner can still recall the topic right now, in [0, 1].
 * Topics that have never been reviewed have no memory card and count as 1.
 */
export function retrievability(mastery: Mastery | undefined, now: Date): number {
  const card = mastery?.fsrs;
  if (!card || !card.lastReview || card.stability <= 0) return 1;
  const days = Math.max(0, (now.getTime() - Date.parse(card.lastReview)) / MS_PER_DAY);
  return Math.pow(1 + (FSRS_FACTOR * days) / card.stability, FSRS_DECAY);
}

export function memoryState(mastery: Mastery | undefined, now: Date): MemoryState {
  const r = retrievability(mastery, now);
  if (r >= R_FRESH) return 'fresh';
  return r >= R_FADED ? 'rusty' : 'faded';
}

/**
 * The level that counts for prerequisites: the stored level while the memory
 * is fresh, one lower once a Solid or Mastered topic has gone rusty or faded.
 */
export function effectiveLevel(mastery: Mastery | undefined, now: Date): number {
  if (!mastery) return 0;
  if (mastery.level >= 2 && retrievability(mastery, now) < R_FRESH) return mastery.level - 1;
  return mastery.level;
}

/** A snapshot to run queries against: graph index + learner state + clock. */
export interface Ctx {
  index: GraphIndex;
  state: LearnerState;
  now: Date;
  /** Stored level of a topic. */
  level(topicId: string): MasteryLevel;
  /** Effective level of a topic (memory taken into account). */
  eff(topicId: string): number;
  /** Estimated hours for one level of a topic, scaled by the learner's pace in that domain. */
  hours(topic: Topic, level: Level): number;
}

/**
 * S-175: a topic's `estHours` are self-study hours (book and exercises, as the
 * seed and drafted topics state them). One-to-one tutoring covers the same
 * ground in about 0.4 of that time, so every hour shown or planned goes
 * through this. Rounded to a quarter hour, never under one.
 */
export const TUTOR_PACE = 0.4;
export function tutoredHours(estHours: number): number {
  if (estHours <= 0) return 0;
  return Math.max(0.25, Math.round(estHours * TUTOR_PACE * 4) / 4);
}

export function createContext(index: GraphIndex, state: LearnerState, now: Date = new Date()): Ctx {
  const effCache = new Map<string, number>();
  return {
    index,
    state,
    now,
    level: (id) => state.mastery.get(id)?.level ?? 0,
    eff(id) {
      let value = effCache.get(id);
      if (value === undefined) {
        value = effectiveLevel(state.mastery.get(id), now);
        effCache.set(id, value);
      }
      return value;
    },
    hours(topic, level) {
      const base = tutoredHours(topic.levels[level - 1]?.estHours ?? 0);
      const domainId = index.domainOf.get(topic.id);
      const multiplier = (domainId && state.profile.timeMultipliers[domainId]) || 1;
      return base * multiplier;
    },
  };
}

/** A copy of the context in which one topic is assumed to be at a given level. */
export function withAssumedLevel(ctx: Ctx, topicId: string, level: number): Ctx {
  return { ...ctx, eff: (id) => (id === topicId ? Math.max(level, ctx.eff(id)) : ctx.eff(id)) };
}
