import type { Ctx } from './mastery';
import type { Evidence, MasteryLevel } from './schema';

export interface MasteryChange {
  topicId: string;
  level: MasteryLevel;
  evidence: Evidence;
  confidence: number;
}

/** Confidence given to a level that follows from a verified one. */
export const INFERRED_CONFIDENCE = 0.7;

/**
 * What follows from topics verified at Solid or above: their prerequisites
 * must be at least at the level the edge requires. Those are raised and marked
 * `inferred`, transitively. Only guesses are overwritten; levels the learner
 * rated or proved are left alone, and nothing is ever lowered.
 */
export function inferFromVerified(ctx: Ctx, verified: Array<{ topicId: string; level: number }>): MasteryChange[] {
  const changes = new Map<string, MasteryChange>();
  const queue = verified.filter((v) => v.level >= 2).map((v) => ({ ...v }));
  const seen = new Map<string, number>();
  for (let i = 0; i < queue.length; i++) {
    const { topicId, level } = queue[i]!;
    if ((seen.get(topicId) ?? 0) >= level) continue;
    seen.set(topicId, level);
    for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
      if ((e.targetLevel ?? 1) > level) continue;
      const required = (e.requiredLevel ?? 1) as MasteryLevel;
      const current = ctx.state.mastery.get(e.from);
      const evidence = current?.evidence ?? 'estimated';
      const have = Math.max(current?.level ?? 0, changes.get(e.from)?.level ?? 0);
      if (evidence === 'self' || evidence === 'verified') continue;
      if (have < required) {
        changes.set(e.from, { topicId: e.from, level: required, evidence: 'inferred', confidence: INFERRED_CONFIDENCE });
      }
      queue.push({ topicId: e.from, level: Math.max(have, required) });
    }
  }
  // The verified topics themselves are never part of the result.
  for (const v of verified) changes.delete(v.topicId);
  return [...changes.values()];
}

/**
 * A prerequisite turned out lower than believed: guesses about what builds on
 * it are now less trustworthy. Returns the lowered confidence for each
 * dependent (one and two steps away) whose level is still only a guess.
 */
export function doubtDependents(ctx: Ctx, failed: Array<{ topicId: string; level: number }>): Array<{ topicId: string; confidence: number }> {
  const lowered = new Map<string, number>();
  const visit = (topicId: string, level: number, factor: number, depth: number) => {
    for (const e of ctx.index.prereqsFrom.get(topicId) ?? []) {
      if ((e.requiredLevel ?? 1) <= level) continue;
      const mastery = ctx.state.mastery.get(e.to);
      if (!mastery || mastery.evidence !== 'estimated' || mastery.level < (e.targetLevel ?? 1)) continue;
      const next = Number(Math.max(0.1, mastery.confidence * factor).toFixed(3));
      if (next < (lowered.get(e.to) ?? mastery.confidence)) lowered.set(e.to, next);
      if (depth < 2) visit(e.to, 0, 0.8, depth + 1);
    }
  };
  for (const f of failed) visit(f.topicId, f.level, 0.6, 1);
  for (const f of failed) lowered.delete(f.topicId);
  return [...lowered].map(([topicId, confidence]) => ({ topicId, confidence }));
}

export interface CalibrationRow {
  topicId: string;
  level: MasteryLevel;
  evidence: Evidence;
  confidence: number;
}

/**
 * The topics of a cluster in the order to check them: foundations first, so a
 * weak answer early explains the ones after it.
 */
export function calibrationOrder(ctx: Ctx, clusterId: string): CalibrationRow[] {
  const ids = ctx.index.graph.topics.filter((t) => t.clusterId === clusterId).map((t) => t.id);
  const inCluster = new Set(ids);
  const depth = new Map<string, number>();
  const depthOf = (id: string, trail: Set<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return 0;
    trail.add(id);
    let d = 0;
    for (const e of ctx.index.prereqsInto.get(id) ?? []) if (inCluster.has(e.from)) d = Math.max(d, depthOf(e.from, trail) + 1);
    trail.delete(id);
    depth.set(id, d);
    return d;
  };
  return ids
    .map((id, order) => ({ id, order, d: depthOf(id, new Set()) }))
    .sort((a, b) => a.d - b.d || a.order - b.order)
    .map(({ id }) => {
      const m = ctx.state.mastery.get(id);
      return { topicId: id, level: m?.level ?? 0, evidence: m?.evidence ?? 'estimated', confidence: m?.confidence ?? 0.5 };
    });
}
