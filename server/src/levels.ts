import { doubtDependents, inferFromVerified, knownCard, type Ctx, type Evidence, type FsrsState, type MasteryLevel } from '@brain/core';
import { eq } from 'drizzle-orm';
import * as t from './db/schema';
import type { Tx } from './edits';

/** A level stated directly: by the learner, the tutor, or evidence from outside. */
export interface LevelSet {
  topicId: string;
  level: MasteryLevel;
  evidence: Evidence;
  /** The memory card to store; when left out, one for long-held knowledge is made. */
  card?: FsrsState | null;
}

export interface LevelPlan {
  direct: Array<LevelSet & { confidence: number; card: FsrsState | null }>;
  /** Prerequisites raised because a verified level implies them. */
  inferred: Array<{ topicId: string; level: MasteryLevel; confidence: number }>;
  /** Guesses that became less certain because something beneath them was lower than believed. */
  doubted: Array<{ topicId: string; confidence: number }>;
  /** Every topic whose mastery row will change. */
  affected: string[];
}

const CONFIDENCE: Record<Evidence, number> = { verified: 0.9, self: 0.8, inferred: 0.7, estimated: 0.5 };

/** Works out everything that follows from a set of stated levels, before anything is written. */
export function planLevels(ctx: Ctx, sets: LevelSet[], now: Date): LevelPlan {
  // The last statement about a topic wins.
  const byId = new Map(sets.map((s) => [s.topicId, s]));
  const direct = [...byId.values()].map((s) => ({
    ...s,
    confidence: CONFIDENCE[s.evidence],
    card: s.card !== undefined ? s.card : knownCard(s.level, s.evidence, now),
  }));
  const stated = new Set(byId.keys());

  const inferred = inferFromVerified(
    ctx,
    direct.filter((s) => s.evidence === 'verified'),
  ).filter((c) => !stated.has(c.topicId));
  const raised = new Set(inferred.map((c) => c.topicId));

  const doubted = doubtDependents(
    ctx,
    direct.filter((s) => s.evidence !== 'estimated' && s.level < ctx.level(s.topicId)),
  ).filter((d) => !stated.has(d.topicId) && !raised.has(d.topicId));

  return {
    direct,
    inferred: inferred.map(({ topicId, level, confidence }) => ({ topicId, level, confidence })),
    doubted,
    affected: [...stated, ...raised, ...doubted.map((d) => d.topicId)],
  };
}

export function writeLevels(tx: Tx, plan: LevelPlan, iso: string): void {
  for (const s of plan.direct) {
    const row = { level: s.level, evidence: s.evidence, confidence: s.confidence, fsrs: s.card, updatedAt: iso };
    tx.insert(t.mastery).values({ topicId: s.topicId, ...row }).onConflictDoUpdate({ target: t.mastery.topicId, set: row }).run();
  }
  for (const c of plan.inferred) {
    // Nothing is known about how well an inferred level is remembered, so its card is left as it is.
    const row = { level: c.level, evidence: 'inferred' as const, confidence: c.confidence, updatedAt: iso };
    tx.insert(t.mastery).values({ topicId: c.topicId, fsrs: null, ...row }).onConflictDoUpdate({ target: t.mastery.topicId, set: row }).run();
  }
  for (const d of plan.doubted) {
    tx.update(t.mastery).set({ confidence: d.confidence }).where(eq(t.mastery.topicId, d.topicId)).run();
  }
}
