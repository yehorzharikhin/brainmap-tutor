import { hopDistances } from './graph';
import type { Ctx } from './mastery';
import type { Level } from './schema';

export interface MissingPrereq {
  topicId: string;
  requiredLevel: Level;
  /** Effective level the learner currently has. */
  haveLevel: number;
  /** Which level of the dependent topic this requirement gates. */
  targetLevel: Level;
}

/**
 * Prerequisites still standing between the learner and `targetLevel` of a topic.
 * A prereq edge applies when its targetLevel is at or below the level aimed for.
 * When several edges from the same topic apply, the strictest one is reported.
 */
export function missingPrereqs(ctx: Ctx, topicId: string, targetLevel: Level): MissingPrereq[] {
  const strictest = new Map<string, MissingPrereq>();
  for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
    const gate = e.targetLevel ?? 1;
    const required = e.requiredLevel ?? 1;
    if (gate > targetLevel) continue;
    const have = ctx.eff(e.from);
    if (have >= required) continue;
    const prev = strictest.get(e.from);
    if (!prev || required > prev.requiredLevel) {
      strictest.set(e.from, { topicId: e.from, requiredLevel: required, haveLevel: have, targetLevel: gate });
    }
  }
  return [...strictest.values()];
}

/** A topic is ready at a level when no applicable prerequisite is missing. Helpful edges never block. */
export function isReady(ctx: Ctx, topicId: string, targetLevel: Level): boolean {
  for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
    if ((e.targetLevel ?? 1) > targetLevel) continue;
    if (ctx.eff(e.from) < (e.requiredLevel ?? 1)) return false;
  }
  return true;
}

/** The next level to learn for a topic, or null when it is already Mastered. */
export function nextLevel(ctx: Ctx, topicId: string): Level | null {
  const level = ctx.level(topicId);
  return level >= 3 ? null : ((level + 1) as Level);
}

/** Topics further than this many hops from anything known are hidden in fog. */
export const FOG_HOPS = 2;

const PREREQ_ONLY: ReadonlySet<'prereq'> = new Set(['prereq']);

/**
 * Hop distance of every topic from the nearest known topic (level >= 1), along
 * prerequisite links in either direction. Bridges and helpful links are loose
 * associations and would make everything look close. Unreachable topics are absent.
 */
export function knownDistances(ctx: Ctx): Map<string, number> {
  const known: string[] = [];
  for (const t of ctx.index.graph.topics) {
    if (ctx.level(t.id) >= 1) known.push(t.id);
  }
  return hopDistances(ctx.index, known, PREREQ_ONLY);
}

/**
 * Fog of war: an unknown topic far from anything known. A topic that can be
 * started right now is never fogged, however isolated: it is the frontier.
 */
export function isFogged(ctx: Ctx, distances: Map<string, number>, topicId: string): boolean {
  if (ctx.level(topicId) >= 1 || isReady(ctx, topicId, 1)) return false;
  const d = distances.get(topicId);
  return d === undefined || d > FOG_HOPS;
}
