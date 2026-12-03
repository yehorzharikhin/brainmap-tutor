import { goalFoundation } from './goals';
import { memoryState, type Ctx } from './mastery';
import { nextLevel } from './readiness';
import type { Level } from './schema';

/**
 * Load-bearing gaps (experimental): weak or fading topics that many others
 * rest on. Self-contained so it can be removed without touching the ranking.
 */
export interface FoundationGap {
  topicId: string;
  /** Level the topic should hold for what depends on it. */
  neededLevel: Level;
  haveLevel: number;
  /** Why it counts as a gap. */
  kind: 'missing' | 'fading';
  /** Topics it holds back, directly or through others. */
  holdsBack: string[];
  /** How many of those are on the way to an active goal. */
  goalTopics: number;
  score: number;
}

export function foundationGaps(ctx: Ctx, limit = 10): FoundationGap[] {
  // What each topic should reach: its next level, or more if a goal rests on it.
  const goalLevel = new Map<string, Level>();
  for (const goal of ctx.state.goals) {
    if (!goal.active) continue;
    for (const [id, level] of goalFoundation(ctx, goal)) {
      if ((goalLevel.get(id) ?? 0) < level) goalLevel.set(id, level);
    }
  }
  const wanted = (id: string): number => Math.max(nextLevel(ctx, id) ?? 0, goalLevel.get(id) ?? 0);

  const gaps: FoundationGap[] = [];
  for (const topic of ctx.index.graph.topics) {
    const out = ctx.index.prereqsFrom.get(topic.id);
    if (!out || out.length === 0) continue;
    const have = ctx.eff(topic.id);

    // Direct dependents this topic is blocking right now.
    let needed = 0;
    const blocked = new Set<string>();
    for (const e of out) {
      const required = e.requiredLevel ?? 1;
      if (have >= required || (e.targetLevel ?? 1) > wanted(e.to)) continue;
      blocked.add(e.to);
      needed = Math.max(needed, required);
    }
    if (blocked.size === 0) continue;

    // Everything further downstream is held back too.
    const held = new Set(blocked);
    const queue = [...blocked];
    for (let i = 0; i < queue.length; i++) {
      for (const e of ctx.index.prereqsFrom.get(queue[i]!) ?? []) {
        if (!held.has(e.to) && e.to !== topic.id) {
          held.add(e.to);
          queue.push(e.to);
        }
      }
    }

    const mastery = ctx.state.mastery.get(topic.id);
    const fading = (mastery?.level ?? 0) >= needed && memoryState(mastery, ctx.now) !== 'fresh';
    let goalTopics = 0;
    let score = 0;
    for (const id of held) {
      const onGoal = goalLevel.has(id);
      if (onGoal) goalTopics++;
      // Direct dependents count in full; distant ones less.
      score += (blocked.has(id) ? 1 : 0.35) * (onGoal ? 3 : 1);
    }
    // A fading topic is cheap to repair, so it ranks a little higher.
    if (fading) score *= 1.25;

    gaps.push({
      topicId: topic.id,
      neededLevel: needed as Level,
      haveLevel: have,
      kind: fading ? 'fading' : 'missing',
      holdsBack: [...held],
      goalTopics,
      score: Number(score.toFixed(2)),
    });
  }
  return gaps.sort((a, b) => b.score - a.score || a.topicId.localeCompare(b.topicId)).slice(0, limit);
}

/** A prerequisite line as `foundationLayers` reads it (defaults as in `Edge`: both levels 1). */
export interface LayerEdge {
  from: string;
  to: string;
  requiredLevel?: number;
  targetLevel?: number;
}

export interface FoundationLayerInput {
  /** The weak foundations already pointed at (layer 0), most important first. */
  roots: string[];
  /** Prerequisite lines only. */
  edges: Iterable<LayerEdge>;
  level: (id: string) => number;
  /** A topic held once but slipping from memory. */
  fading: (id: string) => boolean;
  /** Deepest layer walked (default 3). */
  maxDepth?: number;
  /** Weak prerequisites followed from each topic (default 3, the weakest first). */
  perTopic?: number;
  /** Topics found below layer 0 in all (default 18). */
  limit?: number;
  /**
   * Walk only through weak prerequisites (default). With false, every prerequisite counts, the weak ones first:
   * what the basics rest on, even where it holds (the map shows those fainter).
   */
  weakOnly?: boolean;
}

export interface FoundationLayer {
  topicId: string;
  /** Short of what the topic above needs, or fading (with `weakOnly: false` a layer may also hold firm). */
  weak: boolean;
  /** 1 = a prerequisite of a root, 2 = of that one, up to `maxDepth`. */
  depth: number;
  /** The topic one layer up that it holds back. */
  supports: string;
  /** The level it should reach for that topic. */
  needLevel: number;
}

/**
 * S-225: the layers under the weak foundations. From each root it walks prerequisites of
 * prerequisites, but only through topics that are themselves weak: below the level the topic
 * above needs from them, or fading. Breadth first, so the shallow layers fill before the deep
 * ones; a topic reached twice keeps its first, shallowest place. Pure and deterministic.
 */
export function foundationLayers(input: FoundationLayerInput): FoundationLayer[] {
  const maxDepth = input.maxDepth ?? 3;
  const perTopic = input.perTopic ?? 3;
  const limit = input.limit ?? 18;
  const into = new Map<string, LayerEdge[]>();
  for (const e of input.edges) {
    const list = into.get(e.to);
    if (list) list.push(e);
    else into.set(e.to, [e]);
  }

  const seen = new Set(input.roots);
  const out: FoundationLayer[] = [];
  // A root is short of its next level (or fading at its own): what it needs from below is what that level asks.
  let layer = input.roots.map((id) => ({ id, need: Math.min(3, input.level(id) + 1) }));
  for (let depth = 1; depth <= maxDepth && layer.length > 0 && out.length < limit; depth++) {
    const next: Array<{ id: string; need: number }> = [];
    for (const child of layer) {
      // What the child's needed level asks of each prerequisite: the highest required level among its lines.
      const asks = new Map<string, number>();
      for (const e of into.get(child.id) ?? []) {
        if ((e.targetLevel ?? 1) > child.need) continue;
        asks.set(e.from, Math.max(asks.get(e.from) ?? 0, e.requiredLevel ?? 1));
      }
      const weak = [...asks]
        .filter(([id]) => !seen.has(id))
        .map(([id, required]) => {
          const have = input.level(id);
          return { id, required, have, short: required - have, fading: have > 0 && input.fading(id) };
        })
        .filter((p) => input.weakOnly === false || p.short > 0 || p.fading)
        .sort((a, b) => b.short - a.short || Number(b.fading) - Number(a.fading) || a.id.localeCompare(b.id))
        .slice(0, perTopic);
      for (const p of weak) {
        if (out.length >= limit) break;
        seen.add(p.id);
        const needLevel = Math.max(p.required, p.fading ? p.have : 0);
        out.push({ topicId: p.id, weak: p.short > 0 || p.fading, depth, supports: child.id, needLevel });
        next.push({ id: p.id, need: needLevel });
      }
    }
    layer = next;
  }
  return out;
}
