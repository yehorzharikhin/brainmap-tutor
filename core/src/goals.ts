import { topologicalOrder } from './graph';
import type { Ctx } from './mastery';
import { isReady } from './readiness';
import type { Goal, Level } from './schema';

export interface Need {
  /** Level the topic must reach for the goal. */
  level: Level;
  /** 0 for a goal target itself, +1 for each prerequisite step away from it. */
  depth: number;
}

/**
 * Everything still to be learned for a goal: its unmet targets plus, transitively,
 * every unmet prerequisite of those. Topics already at the needed level are left out.
 */
export function goalNeeds(ctx: Ctx, goal: Goal): Map<string, Need> {
  const needs = new Map<string, Need>();
  const queue: Array<{ topicId: string; level: Level; depth: number }> = [];
  for (const target of goal.targetTopics) {
    if (ctx.index.topicById.has(target.topicId)) queue.push({ ...target, depth: 0 });
  }
  for (let i = 0; i < queue.length; i++) {
    const { topicId, level, depth } = queue[i]!;
    if (ctx.eff(topicId) >= level) continue;
    const prev = needs.get(topicId);
    if (prev && prev.level >= level && prev.depth <= depth) continue;
    needs.set(topicId, {
      level: (prev ? Math.max(prev.level, level) : level) as Level,
      depth: prev ? Math.min(prev.depth, depth) : depth,
    });
    for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
      if ((e.targetLevel ?? 1) > level) continue;
      const required = e.requiredLevel ?? 1;
      if (ctx.eff(e.from) < required) queue.push({ topicId: e.from, level: required, depth: depth + 1 });
    }
  }
  return needs;
}

/**
 * Everything a goal rests on: its targets and all their prerequisites, whether
 * already met or not, with the level each must hold. Used to decide which
 * fading topics are worth reviewing.
 */
export function goalFoundation(ctx: Ctx, goal: Goal): Map<string, Level> {
  const foundation = new Map<string, Level>();
  const queue: Array<{ topicId: string; level: Level }> = goal.targetTopics.filter((t) =>
    ctx.index.topicById.has(t.topicId),
  );
  for (let i = 0; i < queue.length; i++) {
    const { topicId, level } = queue[i]!;
    const prev = foundation.get(topicId);
    if (prev !== undefined && prev >= level) continue;
    foundation.set(topicId, level);
    for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
      if ((e.targetLevel ?? 1) > level) continue;
      queue.push({ topicId: e.from, level: e.requiredLevel ?? 1 });
    }
  }
  return foundation;
}

export interface GoalStep {
  topicId: string;
  fromLevel: number;
  toLevel: Level;
  hours: number;
  /** True when the very next level of this step can be started now. */
  ready: boolean;
  depth: number;
}

export interface GoalPath {
  goalId: string;
  /** Prerequisites first. */
  steps: GoalStep[];
  hoursRemaining: number;
  /** Share of the goal's total hours already covered, 0..1. */
  progress: number;
}

/** Ordered plan for a goal with hours remaining at the learner's pace. */
export function goalPath(ctx: Ctx, goal: Goal): GoalPath {
  const needs = goalNeeds(ctx, goal);
  const ids = [...needs.keys()];
  const idSet = new Set(ids);
  const edges = ctx.index.graph.edges.filter(
    (e) => e.type === 'prereq' && idSet.has(e.from) && idSet.has(e.to),
  );
  const order = topologicalOrder(ids, edges);

  let hoursRemaining = 0;
  const steps: GoalStep[] = order.map((topicId) => {
    const need = needs.get(topicId)!;
    const topic = ctx.index.topicById.get(topicId)!;
    const fromLevel = Math.min(ctx.eff(topicId), ctx.level(topicId));
    let hours = 0;
    for (let l = fromLevel + 1; l <= need.level; l++) hours += ctx.hours(topic, l as Level);
    hoursRemaining += hours;
    return {
      topicId,
      fromLevel,
      toLevel: need.level,
      hours,
      ready: isReady(ctx, topicId, (fromLevel + 1) as Level),
      depth: need.depth,
    };
  });

  // Progress is measured against the goal's own targets: hours of target levels
  // already reached versus hours of all target levels.
  let done = 0;
  let total = 0;
  for (const target of goal.targetTopics) {
    const topic = ctx.index.topicById.get(target.topicId);
    if (!topic) continue;
    const have = ctx.eff(target.topicId);
    for (let l = 1; l <= target.level; l++) {
      const h = ctx.hours(topic, l as Level);
      total += h;
      if (l <= have) done += h;
    }
  }

  return { goalId: goal.id, steps, hoursRemaining, progress: total > 0 ? done / total : 1 };
}
