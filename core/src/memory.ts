import { createEmptyCard, default_w, fsrs, generatorParameters, Rating, State, type Card } from 'ts-fsrs';
import { retrievability, type Ctx } from './mastery';
import type { Evidence, FsrsState, MasteryLevel } from './schema';
import type { FsrsRating } from './session';

const MS_PER_DAY = 86_400_000;

/**
 * FSRS with its default weights and the classic power curve (decay 0.5), the
 * one `retrievability` uses: recall is 0.9 when a stability's worth of days
 * has passed, about 0.75 after 3.3 of them and 0.4 after 22.
 */
const scheduler = fsrs(
  generatorParameters({ w: [...default_w.slice(0, 20), 0.5], request_retention: 0.9, enable_fuzz: false, enable_short_term: false }),
);

const RATINGS = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy } as const;

function toCard(state: FsrsState, now: Date): Card {
  const last = state.lastReview ? new Date(state.lastReview) : now;
  const due = state.due ? new Date(state.due) : new Date(last.getTime() + state.stability * MS_PER_DAY);
  return {
    due,
    stability: state.stability,
    difficulty: state.difficulty,
    elapsed_days: Math.max(0, (now.getTime() - last.getTime()) / MS_PER_DAY),
    scheduled_days: Math.max(0, Math.round((due.getTime() - last.getTime()) / MS_PER_DAY)),
    learning_steps: 0,
    reps: state.reps,
    lapses: state.lapses,
    state: State.Review,
    last_review: last,
  } as Card;
}

function fromCard(card: Card, now: Date): FsrsState {
  return {
    stability: Number(card.stability.toFixed(4)),
    difficulty: Number(card.difficulty.toFixed(4)),
    lastReview: now.toISOString(),
    // Due when recall is expected to reach 90%.
    due: new Date(now.getTime() + card.stability * MS_PER_DAY).toISOString(),
    reps: card.reps,
    lapses: card.lapses,
  };
}

/**
 * The memory card after a session, quiz or review rated by the tutor. Without
 * a card (something just learned) the rating sets the first stability:
 * roughly 5 hours, 1.3, 2.3 or 8.3 days.
 */
export function reviewCard(card: FsrsState | null, rating: FsrsRating, now: Date): FsrsState {
  const before = card?.lastReview ? toCard(card, now) : createEmptyCard(now);
  return fromCard(scheduler.next(before, now, RATINGS[rating]).card, now);
}

/** Days of stability for knowledge that predates Brain, by level (index) and how it was established. */
const KNOWN_STABILITY: Record<'self' | 'verified', [number, number, number, number]> = {
  self: [0, 45, 90, 180],
  verified: [0, 90, 180, 365],
};

/**
 * A card for knowledge the learner already had: rated by themselves, shown in
 * a quick check, or proven by real work. It has survived for a long time, so
 * it starts far more stable than something learned today. Levels that are
 * guessed or inferred get no card: nothing is known about that memory.
 */
export function knownCard(level: MasteryLevel, evidence: Evidence, now: Date): FsrsState | null {
  if (level === 0 || (evidence !== 'self' && evidence !== 'verified')) return null;
  const stability = KNOWN_STABILITY[evidence][level];
  return {
    stability,
    difficulty: 5,
    lastReview: now.toISOString(),
    due: new Date(now.getTime() + stability * MS_PER_DAY).toISOString(),
    reps: 1,
    lapses: 0,
  };
}

export interface SessionMemory {
  levelBefore: MasteryLevel;
  levelAfter: MasteryLevel;
  card: FsrsState | null;
  rating?: FsrsRating;
}

/**
 * The card after a session. A new level is new material, so its memory starts
 * over from the rating; the same level is a review of the existing card; a
 * lower level is a lapse.
 */
export function cardAfterSession({ levelBefore, levelAfter, card, rating }: SessionMemory, now: Date): FsrsState | null {
  if (levelAfter === 0) return null;
  if (levelAfter > levelBefore) return reviewCard(null, rating ?? 'good', now);
  if (levelAfter < levelBefore) return reviewCard(card, 'again', now);
  return reviewCard(card, rating ?? 'good', now);
}

export interface DueReview {
  topicId: string;
  /** Recall right now, 0..1. */
  retrievability: number;
  /** Days since recall was expected to reach 90%. */
  overdueDays: number;
}

/** Recall below this means a review is due. */
export const R_DUE = 0.9;

/** Every topic whose memory has slipped far enough to review, most forgotten first. */
export function dueReviews(ctx: Ctx): DueReview[] {
  const due: DueReview[] = [];
  for (const [topicId, mastery] of ctx.state.mastery) {
    if (mastery.level < 1 || !mastery.fsrs?.lastReview || !ctx.index.topicById.has(topicId)) continue;
    const r = retrievability(mastery, ctx.now);
    if (r >= R_DUE) continue;
    const dueAt = mastery.fsrs.due ? Date.parse(mastery.fsrs.due) : Date.parse(mastery.fsrs.lastReview) + mastery.fsrs.stability * MS_PER_DAY;
    due.push({ topicId, retrievability: r, overdueDays: Math.max(0, (ctx.now.getTime() - dueAt) / MS_PER_DAY) });
  }
  return due.sort((a, b) => a.retrievability - b.retrievability);
}
