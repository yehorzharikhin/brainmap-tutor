import { describe, expect, it } from 'vitest';
import {
  applyPriors,
  dailyCard,
  effectiveLevel,
  formatHours,
  frontier,
  goalNeeds,
  goalPath,
  isFogged,
  isReady,
  knownDistances,
  memoryState,
  missingPrereqs,
  nextLevel,
  PriorsSchema,
  retrievability,
  type FsrsState,
  type Mastery,
} from '../src';
import { ctxFor, fixtureGraph, goal, levels, NOW, prereqs, topic } from './helpers';

const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const card = (stability: number, lastReviewDaysAgo: number): FsrsState => ({
  stability,
  difficulty: 5,
  lastReview: daysAgo(lastReviewDaysAgo),
  due: null,
  reps: 1,
  lapses: 0,
});
const withCard = (topicId: string, level: 0 | 1 | 2 | 3, fsrs: FsrsState | null): Mastery => ({
  topicId,
  level,
  evidence: 'verified',
  confidence: 0.9,
  fsrs,
});

describe('readiness', () => {
  it('lets a root start and blocks a topic whose prerequisite is unknown', () => {
    const ctx = ctxFor({});
    expect(isReady(ctx, 'a', 1)).toBe(true);
    expect(isReady(ctx, 'b', 1)).toBe(false);
    expect(missingPrereqs(ctx, 'b', 1)).toEqual([
      { topicId: 'a', requiredLevel: 1, haveLevel: 0, targetLevel: 1 },
    ]);
  });

  it('needs Basics to start and Solid to go past Basics', () => {
    const ctx = ctxFor({ a: 1 });
    expect(isReady(ctx, 'b', 1)).toBe(true);
    expect(isReady(ctx, 'b', 2)).toBe(false);
    expect(missingPrereqs(ctx, 'b', 2)).toEqual([
      { topicId: 'a', requiredLevel: 2, haveLevel: 1, targetLevel: 2 },
    ]);
    expect(isReady(ctxFor({ a: 2 }), 'b', 3)).toBe(true);
  });

  it('honours an explicit required level', () => {
    expect(isReady(ctxFor({ a: 2, b: 1 }), 'c', 1)).toBe(false);
    expect(isReady(ctxFor({ a: 2, b: 2 }), 'c', 1)).toBe(true);
    expect(isReady(ctxFor({ a: 2, b: 2 }), 'c', 3)).toBe(true);
  });

  it('never blocks on helpful or bridge edges', () => {
    const g = fixtureGraph();
    g.edges.push({ from: 'e', to: 'a', type: 'helpful' });
    expect(isReady(ctxFor({}, {}, g), 'a', 1)).toBe(true);
    expect(isReady(ctxFor({}, {}, g), 'f', 1)).toBe(true);
  });

  it('reports the next level, and none past Mastered', () => {
    const ctx = ctxFor({ a: 3, b: 1 });
    expect(nextLevel(ctx, 'a')).toBeNull();
    expect(nextLevel(ctx, 'b')).toBe(2);
    expect(nextLevel(ctx, 'c')).toBe(1);
  });

  it('fogs topics more than two hops from anything known', () => {
    const g = fixtureGraph();
    g.topics.push(topic('g', 'c2'), topic('island', 'c2'), topic('island2', 'c2'));
    g.edges.push(...prereqs('g', 'e'), ...prereqs('island2', 'island'));
    const ctx = ctxFor({ a: 1 }, {}, g);
    const distances = knownDistances(ctx);
    expect(isFogged(ctx, distances, 'a')).toBe(false); // known
    expect(isFogged(ctx, distances, 'e')).toBe(false); // 2 hops
    expect(isFogged(ctx, distances, 'g')).toBe(true); // 3 hops
    expect(isFogged(ctx, distances, 'island2')).toBe(true); // unreachable and blocked
  });

  it('never fogs a topic that can be started now, and ignores bridges for distance', () => {
    const g = fixtureGraph();
    g.topics.push(topic('island', 'c2'), topic('island2', 'c2'));
    g.edges.push(...prereqs('island2', 'island'));
    const ctx = ctxFor({ a: 1 }, {}, g);
    const distances = knownDistances(ctx);
    expect(distances.has('f')).toBe(false); // only a bridge leads to it
    expect(isFogged(ctx, distances, 'f')).toBe(false); // but it is a root: ready
    expect(isFogged(ctx, distances, 'island')).toBe(false); // an unreachable root is still a starting point
    const nothing = ctxFor({}, {}, g);
    expect(isFogged(nothing, knownDistances(nothing), 'a')).toBe(false);
    expect(isFogged(nothing, knownDistances(nothing), 'b')).toBe(true);
  });
});

describe('memory', () => {
  it('has retrievability 0.9 when elapsed time equals stability', () => {
    expect(retrievability(withCard('a', 2, card(10, 10)), NOW)).toBeCloseTo(0.9, 5);
    expect(retrievability(withCard('a', 2, null), NOW)).toBe(1);
    expect(retrievability(undefined, NOW)).toBe(1);
  });

  it('drops a rusty Solid topic one effective level but keeps Basics', () => {
    const rusty = card(2, 30);
    expect(retrievability(withCard('a', 2, rusty), NOW)).toBeLessThan(0.75);
    expect(effectiveLevel(withCard('a', 2, rusty), NOW)).toBe(1);
    expect(effectiveLevel(withCard('a', 3, rusty), NOW)).toBe(2);
    expect(effectiveLevel(withCard('a', 1, rusty), NOW)).toBe(1);
    expect(effectiveLevel(withCard('a', 2, card(100, 1)), NOW)).toBe(2);
    expect(effectiveLevel(undefined, NOW)).toBe(0);
  });

  it('classifies fresh, rusty and faded', () => {
    expect(memoryState(withCard('a', 2, card(100, 1)), NOW)).toBe('fresh');
    expect(memoryState(withCard('a', 2, card(2, 10)), NOW)).toBe('rusty');
    expect(memoryState(withCard('a', 2, card(0.5, 400)), NOW)).toBe('faded');
  });

  it('makes a dependent unready once its prerequisite goes rusty', () => {
    const ctx = ctxFor({ a: 2, b: 2 });
    expect(isReady(ctx, 'c', 1)).toBe(true);
    ctx.state.mastery.set('b', withCard('b', 2, card(2, 30)));
    const rustyCtx = ctxFor({}, { mastery: ctx.state.mastery });
    expect(isReady(rustyCtx, 'c', 1)).toBe(false);
  });
});

describe('goals', () => {
  it('collects every unmet requirement behind a goal', () => {
    const g = goal('g', { e: 1 });
    const needs = goalNeeds(ctxFor({ a: 1 }), g);
    expect(Object.fromEntries([...needs].map(([id, n]) => [id, n.level]))).toEqual({
      e: 1,
      c: 1,
      d: 1,
      b: 2, // c needs b at Solid
      a: 2, // and Solid b needs Solid a
    });
    expect(needs.get('e')!.depth).toBe(0);
    expect(needs.get('b')!.depth).toBe(2);
    expect(needs.get('a')!.depth).toBe(3);
  });

  it('is empty when the goal is already met', () => {
    expect(goalNeeds(ctxFor({ e: 1 }), goal('g', { e: 1 })).size).toBe(0);
  });

  it('orders the path prerequisites-first with hours and readiness', () => {
    const path = goalPath(ctxFor({ a: 1 }), goal('g', { e: 1 }));
    const order = path.steps.map((s) => s.topicId);
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('c'));
    expect(order.indexOf('c')).toBeLessThan(order.indexOf('e'));
    expect(order.indexOf('d')).toBeLessThan(order.indexOf('e'));
    // Tutored (S-175, 0.4 of the stated hours, in quarters): e L1 (0.5) + c L1 (0.5) + d L1 (0.5) + b L1+L2 (0.5+1.25) + a L2 (1.25)
    expect(path.hoursRemaining).toBe(4.5);
    expect(path.progress).toBe(0);
    const ready = Object.fromEntries(path.steps.map((s) => [s.topicId, s.ready]));
    expect(ready).toEqual({ a: true, b: true, d: true, c: false, e: false });
  });

  it('scales hours by the domain time multiplier', () => {
    const ctx = ctxFor({ a: 1 }, {});
    ctx.state.profile.timeMultipliers = { cs: 2 };
    // cs topics: e (1), c (1), d (1) doubled; math topics: b (4), a (3) unchanged
    expect(goalPath(ctx, goal('g', { e: 1 })).hoursRemaining).toBe(6);
  });
});

describe('frontier', () => {
  it('lists only topics whose next level is ready', () => {
    const ids = frontier(ctxFor({ a: 2, b: 1, d: 1 })).map((i) => i.topicId);
    expect(ids.sort()).toEqual(['a', 'b', 'd', 'f']);
  });

  it('counts unlocks and explains itself', () => {
    const items = frontier(ctxFor({ a: 2, b: 1, d: 1 }, { goals: [goal('g', { e: 1 })] }));
    const b = items.find((i) => i.topicId === 'b')!;
    expect(b.targetLevel).toBe(2);
    expect(b.unlocks).toEqual(['c']);
    expect(b.goalId).toBe('g');
    expect(b.reasons).toEqual(['On path to Goal g', 'unlocks 1 topic', '1.5 h']);
    expect(items[0]!.topicId).toBe('b');
    expect(b.score).toBeCloseTo(
      b.parts.goal + b.parts.unlock + b.parts.interest + b.parts.bridge + b.parts.variety + b.parts.cost + b.parts.skip,
    );
  });

  it('ignores goals that are inactive', () => {
    const g = { ...goal('g', { e: 1 }), active: false };
    const b = frontier(ctxFor({ a: 2, b: 1, d: 1 }, { goals: [g] })).find((i) => i.topicId === 'b')!;
    expect(b.goalId).toBeNull();
    expect(b.parts.goal).toBe(0);
  });

  it('pulls targets harder than distant prerequisites, scaled by priority', () => {
    const ctx = ctxFor({ a: 2, b: 2, c: 1, d: 1 }, { goals: [goal('g', { e: 2 }, 0.5)] });
    const items = frontier(ctx);
    const e = items.find((i) => i.topicId === 'e')!; // depth 0
    const c = items.find((i) => i.topicId === 'c')!; // depth 1
    expect(e.parts.goal).toBeCloseTo(3 * 0.5 * 1);
    expect(c.parts.goal).toBeCloseTo(3 * 0.5 * 0.75);
  });

  it('penalises cost and recent skips, and the skip fades over a week', () => {
    const fresh = frontier(ctxFor({ a: 2, b: 1, d: 1 }, { skips: new Map([['b', NOW.toISOString()]]) }));
    const b = fresh.find((i) => i.topicId === 'b')!;
    expect(b.parts.skip).toBeCloseTo(-2.5);
    expect(b.parts.cost).toBeCloseTo(-0.12 * 1.25);
    const old = frontier(ctxFor({ a: 2, b: 1, d: 1 }, { skips: new Map([['b', daysAgo(8)]]) }));
    expect(old.find((i) => i.topicId === 'b')!.parts.skip).toBeCloseTo(0);
  });

  it('rewards bridges to domains the learner already knows well', () => {
    const f = frontier(ctxFor({ a: 2 })).find((i) => i.topicId === 'f')!;
    expect(f.parts.bridge).toBeCloseTo(0.6 * 0.5);
    expect(f.reasons).toContain('bridges to Mathematics');
    expect(frontier(ctxFor({ a: 1 })).find((i) => i.topicId === 'f')!.parts.bridge).toBe(0);
  });

  it('spreads recommendations across clusters instead of repeating one', () => {
    const g = fixtureGraph();
    g.topics = [
      topic('x1', 'c1', { interestWeight: 0.9 }),
      topic('x2', 'c1', { interestWeight: 0.9 }),
      topic('x3', 'c1', { interestWeight: 0.9 }),
      topic('y1', 'm1', { interestWeight: 0.8 }),
    ];
    g.edges = [];
    const order = frontier(ctxFor({}, {}, g)).map((i) => i.topicId);
    expect(order[0]).toBe('x1');
    expect(order[1]).toBe('y1');
  });

  it('counts recent session clusters against variety', () => {
    const g = fixtureGraph();
    g.topics = [topic('x1', 'c1', { interestWeight: 0.6 }), topic('y1', 'm1', { interestWeight: 0.5 })];
    g.edges = [];
    expect(frontier(ctxFor({}, {}, g))[0]!.topicId).toBe('x1');
    expect(frontier(ctxFor({}, { recentClusters: ['c1', 'c1'] }, g))[0]!.topicId).toBe('y1');
  });

  it('supports domain, goal and limit filters', () => {
    const ctx = ctxFor({ a: 2, b: 1, d: 1 }, { goals: [goal('g', { e: 1 })] });
    expect(frontier(ctx, { domain: 'math' }).map((i) => i.topicId).sort()).toEqual(['a', 'b']);
    expect(frontier(ctx, { goal: 'g' }).map((i) => i.topicId)).toEqual(['b']);
    expect(frontier(ctx, { limit: 2 })).toHaveLength(2);
  });

  it('leaves topics with slipped memory to the review queue', () => {
    const ctx = ctxFor({ a: 2, b: 1, d: 1 });
    ctx.state.mastery.set('a', withCard('a', 2, card(2, 30)));
    const ids = frontier(ctxFor({}, { mastery: ctx.state.mastery })).map((i) => i.topicId);
    expect(ids).not.toContain('a');
  });

  it('formats hours for humans', () => {
    expect(formatHours(0.5)).toBe('30 min');
    expect(formatHours(0.05)).toBe('5 min');
    expect(formatHours(0.2)).toBe('15 min');
    expect(formatHours(0.7)).toBe('45 min');
    expect(formatHours(0.9)).toBe('1 h');
    expect(formatHours(2.5)).toBe('2.5 h');
    expect(formatHours(1.25)).toBe('1.5 h');
    expect(formatHours(1.2)).toBe('1 h');
    expect(formatHours(3)).toBe('3 h');
    expect(formatHours(12.4)).toBe('12 h');
  });
});

describe('priors', () => {
  const g = fixtureGraph();
  g.topics[1] = topic('b', 'm1', { tier: 'advanced' });
  g.topics[3] = topic('d', 'c1', { tier: 'advanced' });

  it('spreads single levels and ranges by tier, marked as estimates', () => {
    const priors = PriorsSchema.parse({ clusters: { m1: 3, c1: [1, 2] } });
    const byId = new Map(applyPriors(g, priors).mastery.map((m) => [m.topicId, m]));
    expect(byId.get('a')).toMatchObject({ level: 3, evidence: 'estimated', confidence: 0.6 });
    expect(byId.get('b')).toMatchObject({ level: 2, confidence: 0.45 });
    expect(byId.get('c')).toMatchObject({ level: 2, confidence: 0.5 });
    expect(byId.get('d')).toMatchObject({ level: 1, confidence: 0.4 });
    expect(byId.get('e')).toMatchObject({ level: 0, confidence: 0.5 });
    expect(byId.size).toBe(g.topics.length);
  });

  it('lets a topic override beat its cluster', () => {
    const priors = PriorsSchema.parse({ clusters: { m1: 3 }, topics: { b: 0 } });
    const b = applyPriors(g, priors).mastery.find((m) => m.topicId === 'b')!;
    expect(b.level).toBe(0);
  });

  it('resolves interest from topic, then cluster, then domain, then default', () => {
    const priors = PriorsSchema.parse({
      interest: { default: 0.3, domains: { cs: 0.6 }, clusters: { c2: 0.8 }, topics: { f: 1 } },
    });
    const interest = applyPriors(g, priors).interest;
    expect(interest.get('a')).toBe(0.3);
    expect(interest.get('c')).toBe(0.6);
    expect(interest.get('e')).toBe(0.8);
    expect(interest.get('f')).toBe(1);
  });

  it('parses an empty file to safe defaults', () => {
    const priors = PriorsSchema.parse({});
    expect(applyPriors(g, priors).mastery.every((m) => m.level === 0)).toBe(true);
  });
});

describe('daily card', () => {
  it('fills empty review slots with suggestions', () => {
    const card4 = dailyCard(ctxFor({ a: 2, b: 1, d: 1 }));
    expect(card4.reviews).toEqual([]);
    expect(card4.suggestions).toHaveLength(4);
  });

  it('proposes the most-forgotten topic that still matters', () => {
    const ctx = ctxFor({ a: 2, b: 1, d: 1 }, { goals: [goal('g', { e: 1 })] });
    ctx.state.mastery.set('d', withCard('d', 1, card(3, 20))); // on the goal path, fading
    ctx.state.mastery.set('f', withCard('f', 1, card(3, 20))); // fading but irrelevant
    const today = dailyCard(ctxFor({}, { mastery: ctx.state.mastery, goals: ctx.state.goals }));
    expect(today.reviews.map((r) => r.topicId)).toEqual(['d']);
    expect(today.reviews[0]!.retrievability).toBeLessThan(0.9);
    expect(today.suggestions).toHaveLength(3);
  });

  it('respects requested sizes', () => {
    const today = dailyCard(ctxFor({ a: 2, b: 1, d: 1 }), { reviews: 0, suggestions: 1 });
    expect(today.suggestions).toHaveLength(1);
  });

  it('handles a graph with no levels defined for cost', () => {
    const g = fixtureGraph();
    g.topics[5] = topic('f', 'c2', { levels: levels([0.5, 2, 4]) });
    const f = frontier(ctxFor({}, {}, g)).find((i) => i.topicId === 'f')!;
    expect(f.hours).toBe(0.25);
    expect(f.reasons.at(-1)).toBe('15 min');
  });
});

describe('goal foundation', () => {
  it('includes prerequisites that are already met', async () => {
    const { goalFoundation } = await import('../src');
    const foundation = goalFoundation(ctxFor({ a: 3, b: 3, c: 3, d: 3 }), goal('g', { e: 1 }));
    expect(Object.fromEntries(foundation)).toEqual({ e: 1, c: 1, d: 1, b: 2, a: 2 });
  });
});

describe('session payload', () => {
  it('fills defaults and finds a payload pasted inside prose', async () => {
    const { extractSessionPayload, SessionPayloadSchema } = await import('../src');
    const minimal = SessionPayloadSchema.parse({ topicId: 'kv-cache', type: 'learn', levelAfter: 2 });
    expect(minimal).toMatchObject({ minutes: 0, misconceptions: [], prereqCalibrations: [], summary: '' });

    const pasted = 'Great session!\n```json\n{"topicId":"kv-cache","type":"learn","minutes":42,"levelAfter":2,"fsrsRating":"good"}\n```\nSee you.';
    expect(extractSessionPayload(pasted)).toMatchObject({ topicId: 'kv-cache', minutes: 42, fsrsRating: 'good' });
    expect(extractSessionPayload('result: {"topicId":"kv-cache","type":"quiz","levelAfter":1} done')?.type).toBe('quiz');
    expect(extractSessionPayload('nothing here')).toBeNull();
    expect(extractSessionPayload('{"topicId":"Bad Id","type":"learn","levelAfter":2}')).toBeNull();
  });
});
