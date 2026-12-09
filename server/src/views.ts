import {
  dailyCard,
  frontier,
  goalNeeds,
  isFogged,
  knownDistances,
  memoryState,
  missingPrereqs,
  nextLevel,
  retrievability,
  type Ctx,
  type FrontierOptions,
  type Level,
  type RankedItem,
} from '@brain/core';
import type { Store } from './store';

/** How many further ready topics Today lists under the card. */
const MORE_COUNT = 30;

/** True when a topic's level was confirmed (in a session, by the learner, or inferred from one), not guessed. */
function isChecked(ctx: Ctx, topicId: string): boolean {
  return (ctx.state.mastery.get(topicId)?.evidence ?? 'estimated') !== 'estimated';
}

/** Mastery as the UI needs it: stored values plus what memory currently makes of them. */
function masteryView(ctx: Ctx, topicId: string) {
  const m = ctx.state.mastery.get(topicId);
  return {
    level: m?.level ?? 0,
    evidence: m?.evidence ?? 'estimated',
    confidence: m?.confidence ?? 0.5,
    r: Number(retrievability(m, ctx.now).toFixed(3)),
    eff: ctx.eff(topicId),
    memory: memoryState(m, ctx.now),
  };
}

export function rankedView(ctx: Ctx, item: RankedItem) {
  const topic = ctx.index.topicById.get(item.topicId)!;
  return {
    ...item,
    title: topic.title,
    clusterName: ctx.index.clusterById.get(item.clusterId)?.name ?? item.clusterId,
    domainName: ctx.index.domainById.get(item.domainId)?.name ?? item.domainId,
    command: `/learn ${item.topicId} L${item.targetLevel}`,
  };
}

/** Everything the graph screen needs in one payload (topics without their level text). */
export function graphView(store: Store, now: Date = new Date()) {
  const ctx = store.ctx(now);
  const graph = store.graph();
  const distances = knownDistances(ctx);
  const ranked = frontier(ctx);

  const mastery: Record<string, ReturnType<typeof masteryView>> = {};
  /** Topics hidden in fog: unknown, not startable, and far from anything known. */
  const fogged: string[] = [];
  for (const topic of graph.topics) {
    mastery[topic.id] = masteryView(ctx, topic.id);
    if (isFogged(ctx, distances, topic.id)) fogged.push(topic.id);
  }

  const frontierMap: Record<string, { level: Level; rank: number }> = {};
  ranked.forEach((item, rank) => {
    frontierMap[item.topicId] = { level: item.targetLevel, rank };
  });

  const layout: Record<string, { x: number; y: number; pinned: boolean }> = {};
  for (const entry of store.layout()) layout[entry.topicId] = { x: entry.x, y: entry.y, pinned: entry.pinned };

  /** `verified` counts topics above New whose level is more than a guess. */
  const domainStats: Record<string, { total: number; known: number; working: number; verified: number }> = {};
  for (const topic of graph.topics) {
    const domainId = ctx.index.domainOf.get(topic.id);
    if (!domainId) continue;
    const s = (domainStats[domainId] ??= { total: 0, known: 0, working: 0, verified: 0 });
    s.total++;
    const level = ctx.level(topic.id);
    if (level >= 1) s.known++;
    if (level >= 1 && isChecked(ctx, topic.id)) s.verified++;
    if (level >= 2) s.working++;
  }

  return {
    generatedAt: now.toISOString(),
    domains: graph.domains,
    clusters: graph.clusters,
    topics: graph.topics.map((topic) => ({
      id: topic.id,
      title: topic.title,
      clusterId: topic.clusterId,
      kind: topic.kind,
      tier: topic.tier,
      summary: topic.summary,
      tags: topic.tags,
      interestWeight: topic.interestWeight,
      hours: [1, 2, 3].map((l) => Number(ctx.hours(topic, l as Level).toFixed(2))),
    })),
    edges: graph.edges,
    mastery,
    fogged,
    frontier: frontierMap,
    layout,
    regions: Object.fromEntries(store.regions().map((r) => [r.id, { x: r.x, y: r.y }])),
    goals: ctx.state.goals.map((goal) => ({
      id: goal.id,
      title: goal.title,
      priority: goal.priority,
      active: goal.active,
      targets: goal.targetTopics,
      path: [...goalNeeds(ctx, goal).keys()],
    })),
    domainStats,
  };
}

export function frontierView(store: Store, options: FrontierOptions, now: Date = new Date()) {
  const ctx = store.ctx(now);
  return frontier(ctx, options).map((item) => rankedView(ctx, item));
}

export function todayView(store: Store, now: Date = new Date()) {
  const ctx = store.ctx(now);
  const card = dailyCard(ctx);
  const reviews = card.reviews.map((review) => {
    const topic = ctx.index.topicById.get(review.topicId)!;
    const domainId = ctx.index.domainOf.get(topic.id) ?? '';
    return {
      kind: 'review' as const,
      topicId: topic.id,
      title: topic.title,
      clusterId: topic.clusterId,
      clusterName: ctx.index.clusterById.get(topic.clusterId)?.name ?? topic.clusterId,
      domainId,
      domainName: ctx.index.domainById.get(domainId)?.name ?? domainId,
      targetLevel: ctx.level(topic.id),
      hours: 0.15,
      reasons: [review.reason, `recall ${Math.round(review.retrievability * 100)}%`, '10 min'],
      command: `/review ${topic.id}`,
    };
  });
  const suggestions = card.suggestions.map((item) => ({ kind: 'learn' as const, ...rankedView(ctx, item) }));

  let known = 0;
  let verified = 0;
  for (const topic of ctx.index.graph.topics) {
    if (ctx.level(topic.id) < 1) continue;
    known++;
    if (isChecked(ctx, topic.id)) verified++;
  }

  // What else is ready, beyond the card: the same ranking, continued.
  const onCard = new Set(card.suggestions.map((s) => s.topicId));
  const more = frontier(ctx, { limit: card.suggestions.length + MORE_COUNT })
    .filter((item) => !onCard.has(item.topicId))
    .slice(0, MORE_COUNT)
    .map((item) => rankedView(ctx, item));

  // Progress by domain: how many topics sit at each level.
  // `levels` counts every topic by level; `verifiedLevels` only those whose level is more than a guess.
  const domains = ctx.index.graph.domains.map((d) => ({ id: d.id, name: d.name, total: 0, verified: 0, levels: [0, 0, 0, 0], verifiedLevels: [0, 0, 0, 0] }));
  const byDomain = new Map(domains.map((d) => [d.id, d]));
  for (const topic of ctx.index.graph.topics) {
    const d = byDomain.get(ctx.index.domainOf.get(topic.id) ?? '');
    if (!d) continue;
    d.total++;
    d.levels[ctx.level(topic.id)]!++;
    if (ctx.level(topic.id) >= 1 && isChecked(ctx, topic.id)) {
      d.verified++;
      d.verifiedLevels[ctx.level(topic.id)]!++;
    }
  }

  return {
    // The learner's day, not Greenwich's: in the evening west of it the tutor was told tomorrow's date.
    date: now.toLocaleDateString('en-CA'),
    items: [...reviews, ...suggestions],
    more,
    readyCount: frontier(ctx).length,
    domains,
    time: { todayMinutes: 0, weekMinutes: 0, days: [] as { date: string; minutes: number }[], history: [] as { date: string; minutes: number }[] },
    xp: { today: 0, goal: ctx.state.profile.dailyXpGoal },
    streak: 0,
    inboxCount: 0,
    territory: { known, verified, total: ctx.index.graph.topics.length },
    goals: ctx.state.goals.filter((g) => g.active).map((g) => ({ id: g.id, title: g.title, priority: g.priority })),
  };
}

/** Full detail for one topic: definition, mastery, prerequisites and what it leads to. */
export function topicView(store: Store, topicId: string, now: Date = new Date()) {
  const ctx = store.ctx(now);
  const topic = ctx.index.topicById.get(topicId);
  if (!topic) return null;
  const cluster = ctx.index.clusterById.get(topic.clusterId);
  const domain = cluster ? ctx.index.domainById.get(cluster.domainId) : undefined;

  const ref = (id: string) => {
    const other = ctx.index.topicById.get(id);
    return {
      topicId: id,
      title: other?.title ?? id,
      domainId: ctx.index.domainOf.get(id) ?? '',
      level: ctx.level(id),
    };
  };

  const next = nextLevel(ctx, topicId);
  const missing = next ? missingPrereqs(ctx, topicId, next) : [];

  // One row per prerequisite topic, with the requirement for each level it gates.
  const prereqRows = new Map<string, { requirements: Array<{ requiredLevel: number; targetLevel: number }> }>();
  for (const e of ctx.index.prereqsInto.get(topicId) ?? []) {
    const row = prereqRows.get(e.from) ?? { requirements: [] };
    row.requirements.push({ requiredLevel: e.requiredLevel ?? 1, targetLevel: e.targetLevel ?? 1 });
    prereqRows.set(e.from, row);
  }
  const prereqs = [...prereqRows].map(([id, row]) => {
    const have = ctx.eff(id);
    const applicable = row.requirements.filter((r) => !next || r.targetLevel <= next);
    const needed = Math.max(0, ...applicable.map((r) => r.requiredLevel));
    return { ...ref(id), have, needed, met: have >= needed, requirements: row.requirements };
  });

  const unlocks = [...new Set((ctx.index.prereqsFrom.get(topicId) ?? []).map((e) => e.to))].map(ref);
  const others = (type: 'helpful' | 'bridge' | 'appliesTo') =>
    (ctx.index.incident.get(topicId) ?? [])
      .filter((e) => e.type === type)
      .map((e) => ({ ...ref(e.from === topicId ? e.to : e.from), direction: e.from === topicId ? 'out' : 'in' }));

  const goals = ctx.state.goals
    .filter((g) => g.active)
    .flatMap((g) => {
      const target = g.targetTopics.find((x) => x.topicId === topicId);
      const need = goalNeeds(ctx, g).get(topicId);
      if (!target && !need) return [];
      return [{ id: g.id, title: g.title, level: target?.level ?? need!.level, isTarget: Boolean(target) }];
    });

  const rank = frontier(ctx).find((item) => item.topicId === topicId);

  return {
    topic,
    cluster,
    domain,
    mastery: masteryView(ctx, topicId),
    hours: [1, 2, 3].map((l) => Number(ctx.hours(topic, l as Level).toFixed(2))),
    nextLevel: next,
    ready: next !== null && missing.length === 0,
    missing: missing.map((m) => ({ ...ref(m.topicId), requiredLevel: m.requiredLevel, haveLevel: m.haveLevel })),
    prereqs,
    unlocks,
    helpful: others('helpful'),
    bridges: others('bridge'),
    goals,
    rank: rank ? rankedView(ctx, rank) : null,
    isDraft: topic.tags.includes('draft'),
    project: topic.project ?? null,
  };
}

export type GraphView = ReturnType<typeof graphView>;
export type TodayView = ReturnType<typeof todayView>;
export type TodayItem = TodayView['items'][number];
export type TopicView = NonNullable<ReturnType<typeof topicView>>;
export type FrontierItemView = ReturnType<typeof frontierView>[number];
