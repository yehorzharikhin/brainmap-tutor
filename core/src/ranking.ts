import { goalNeeds, type Need } from './goals';
import { withAssumedLevel, type Ctx } from './mastery';
import { isReady, nextLevel } from './readiness';
import type { Goal, Level } from './schema';

export interface ScoreParts {
  goal: number;
  unlock: number;
  interest: number;
  bridge: number;
  variety: number;
  cost: number;
  skip: number;
}

export interface RankedItem {
  topicId: string;
  clusterId: string;
  domainId: string;
  /** Level this recommendation would take the topic to. */
  targetLevel: Level;
  score: number;
  /** Signed contribution of each term, already multiplied by its weight. */
  parts: ScoreParts;
  /** Personal estimate for this one level. */
  hours: number;
  /** Topics whose next level becomes ready once this one is done. */
  unlocks: string[];
  /** Goal this topic is on the path to, if any. */
  goalId: string | null;
  /** Short human-readable reasons, most important first. */
  reasons: string[];
}

export interface FrontierOptions {
  limit?: number;
  /** Only topics in this domain. */
  domain?: string;
  /** Only topics on the path to this goal. */
  goal?: string;
}

const SKIP_DECAY_DAYS = 7;
const MS_PER_DAY = 86_400_000;

/** How strongly a goal pulls a needed topic: full for a target, tapering with distance. */
function goalPull(goal: Goal, need: Need): number {
  return goal.priority * (0.5 + 0.5 / (1 + need.depth));
}

/** Dependents whose next level becomes ready once `topicId` reaches `targetLevel`. */
function unlockedBy(ctx: Ctx, topicId: string, targetLevel: Level): string[] {
  const after = withAssumedLevel(ctx, topicId, targetLevel);
  const unlocked: string[] = [];
  const seen = new Set<string>();
  for (const e of ctx.index.prereqsFrom.get(topicId) ?? []) {
    if (seen.has(e.to)) continue;
    seen.add(e.to);
    const next = nextLevel(ctx, e.to);
    if (next === null) continue;
    if (!isReady(ctx, e.to, next) && isReady(after, e.to, next)) unlocked.push(e.to);
  }
  return unlocked;
}

/** 0..1: how many well-known topics in other domains this one bridges to. */
function bridgeBonus(ctx: Ctx, topicId: string): { value: number; domainId: string | null } {
  let count = 0;
  let domainId: string | null = null;
  for (const e of ctx.index.incident.get(topicId) ?? []) {
    if (e.type !== 'bridge') continue;
    const other = e.from === topicId ? e.to : e.from;
    if (ctx.eff(other) >= 2) {
      count++;
      domainId ??= ctx.index.domainOf.get(other) ?? null;
    }
  }
  return { value: Math.min(1, count / 2), domainId };
}

function skipPenalty(ctx: Ctx, topicId: string): number {
  const at = ctx.state.skips?.get(topicId);
  if (!at) return 0;
  const days = (ctx.now.getTime() - Date.parse(at)) / MS_PER_DAY;
  return Math.max(0, Math.min(1, 1 - days / SKIP_DECAY_DAYS));
}

/**
 * A time to learn, as people say it (S-208): under an hour in quarters (15, 30, 45 min; a very short one is 5 min),
 * from an hour up in half hours ("1 h", "1.5 h"), from ten hours whole. Never a fraction sign.
 */
export function formatHours(hours: number): string {
  const minutes = hours * 60;
  if (minutes < 10) return '5 min';
  if (minutes < 52.5) return `${Math.max(15, Math.round(minutes / 15) * 15)} min`;
  if (hours >= 10) return `${Math.round(hours)} h`;
  return `${Math.max(1, Math.round(hours * 2) / 2)} h`;
}

/**
 * The frontier: every topic whose next level is ready to learn, ranked.
 *
 *   score = wGoal*goalRelevance + wUnlock*ln(1 + unlocks) + wInterest*interest
 *         + wBridge*bridgeBonus + wVariety*variety - wCost*hours - wSkip*recentlySkipped
 *
 * Variety depends on what was already picked, so the list is built greedily:
 * each pick lowers the score of later candidates from the same cluster and domain.
 */
export function frontier(ctx: Ctx, options: FrontierOptions = {}): RankedItem[] {
  const w = ctx.state.profile.weights;
  const activeGoals = ctx.state.goals.filter((g) => g.active && (!options.goal || g.id === options.goal));
  const needsByGoal = activeGoals.map((goal) => ({ goal, needs: goalNeeds(ctx, goal) }));

  const candidates: RankedItem[] = [];
  for (const topic of ctx.index.graph.topics) {
    const domainId = ctx.index.domainOf.get(topic.id);
    if (!domainId) continue;
    if (options.domain && domainId !== options.domain) continue;
    // A topic whose memory has slipped belongs in the review queue, not here.
    if (ctx.eff(topic.id) < ctx.level(topic.id)) continue;
    const target = nextLevel(ctx, topic.id);
    if (target === null || !isReady(ctx, topic.id, target)) continue;

    let goalValue = 0;
    let goalId: string | null = null;
    for (const { goal, needs } of needsByGoal) {
      const need = needs.get(topic.id);
      if (!need || need.level < target) continue;
      const pull = goalPull(goal, need);
      if (pull > goalValue) {
        goalValue = pull;
        goalId = goal.id;
      }
    }
    if (options.goal && goalId === null) continue;

    const unlocks = unlockedBy(ctx, topic.id, target);
    const bridge = bridgeBonus(ctx, topic.id);
    const hours = ctx.hours(topic, target);

    const parts: ScoreParts = {
      goal: w.goal * goalValue,
      unlock: w.unlock * Math.log(1 + unlocks.length),
      interest: w.interest * topic.interestWeight,
      bridge: w.bridge * bridge.value,
      variety: 0,
      cost: -w.cost * hours,
      skip: -w.skip * skipPenalty(ctx, topic.id),
    };

    const reasons: string[] = [];
    if (topic.kind === 'project' && ctx.level(topic.id) === 0) reasons.push('Project available');
    if (goalId) reasons.push(`On path to ${activeGoals.find((g) => g.id === goalId)!.title}`);
    if (unlocks.length > 0) reasons.push(`unlocks ${unlocks.length} topic${unlocks.length === 1 ? '' : 's'}`);
    if (bridge.value > 0 && bridge.domainId) {
      reasons.push(`bridges to ${ctx.index.domainById.get(bridge.domainId)?.name ?? bridge.domainId}`);
    }
    if (reasons.length === 0 && topic.interestWeight >= 0.75) reasons.push('High interest');
    reasons.push(formatHours(hours));

    candidates.push({
      topicId: topic.id,
      clusterId: topic.clusterId,
      domainId,
      targetLevel: target,
      score: 0,
      parts,
      hours,
      unlocks,
      goalId,
      reasons,
    });
  }

  const base = (c: RankedItem) =>
    c.parts.goal + c.parts.unlock + c.parts.interest + c.parts.bridge + c.parts.cost + c.parts.skip;

  // Greedy selection with a variety term.
  const clusterCount = new Map<string, number>();
  const domainCount = new Map<string, number>();
  (ctx.state.recentClusters ?? []).slice(0, 5).forEach((clusterId) => {
    clusterCount.set(clusterId, (clusterCount.get(clusterId) ?? 0) + 0.5);
    const domainId = ctx.index.clusterById.get(clusterId)?.domainId;
    if (domainId) domainCount.set(domainId, (domainCount.get(domainId) ?? 0) + 0.5);
  });
  const variety = (c: RankedItem) =>
    1 - Math.min(2, (clusterCount.get(c.clusterId) ?? 0) + 0.34 * (domainCount.get(c.domainId) ?? 0));

  const limit = Math.min(options.limit ?? candidates.length, candidates.length);
  const pool = candidates.map((c) => ({ c, base: base(c) })).sort((a, b) => b.base - a.base);
  const result: RankedItem[] = [];
  while (result.length < limit && pool.length > 0) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const entry = pool[i]!;
      // Variety can add at most w.variety; the pool is sorted, so stop early.
      if (entry.base + w.variety <= bestScore) break;
      const score = entry.base + w.variety * variety(entry.c);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    const [picked] = pool.splice(bestIndex, 1);
    const item = picked!.c;
    item.parts.variety = w.variety * variety(item);
    item.score = bestScore;
    clusterCount.set(item.clusterId, (clusterCount.get(item.clusterId) ?? 0) + 1);
    domainCount.set(item.domainId, (domainCount.get(item.domainId) ?? 0) + 1);
    result.push(item);
  }
  return result;
}
