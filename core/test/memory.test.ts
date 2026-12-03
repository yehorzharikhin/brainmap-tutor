import { describe, expect, it } from 'vitest';
import {
  calibrationOrder,
  cardAfterSession,
  doubtDependents,
  dueReviews,
  effectiveLevel,
  foundationGaps,
  inferFromVerified,
  knownCard,
  memoryState,
  retrievability,
  reviewCard,
  type Mastery,
} from '../src';
import { ctxFor, fixtureGraph, goal, mastery, NOW, prereqs, topic } from './helpers';

const DAY = 86_400_000;
const later = (days: number) => new Date(NOW.getTime() + days * DAY);
const withCard = (level: 0 | 1 | 2 | 3, fsrs: Mastery['fsrs'], evidence: Mastery['evidence'] = 'verified'): Mastery => ({
  topicId: 'a',
  level,
  evidence,
  confidence: 0.9,
  fsrs,
});

describe('memory cards', () => {
  it('starts something just learned with a stability set by the rating', () => {
    const stabilities = (['again', 'hard', 'good', 'easy'] as const).map((r) => reviewCard(null, r, NOW).stability);
    expect(stabilities[0]).toBeLessThan(0.5);
    expect(stabilities[2]).toBeGreaterThan(2);
    expect(stabilities[2]).toBeLessThan(3);
    expect(stabilities).toEqual([...stabilities].sort((a, b) => a - b));
    const card = reviewCard(null, 'good', NOW);
    expect(card).toMatchObject({ reps: 1, lapses: 0, lastReview: NOW.toISOString() });
    // Due exactly when recall is expected to be 90%.
    expect(retrievability(withCard(2, card), new Date(card.due!))).toBeCloseTo(0.9, 3);
  });

  it('grows stability with each good review and shrinks it on a lapse', () => {
    let card = reviewCard(null, 'good', NOW);
    const first = card.stability;
    let at = new Date(card.due!);
    card = reviewCard(card, 'good', at);
    expect(card.stability).toBeGreaterThan(first * 4);
    expect(card.reps).toBe(2);
    at = new Date(card.due!);
    const kept = reviewCard(card, 'easy', at);
    const lapsed = reviewCard(card, 'again', at);
    expect(kept.stability).toBeGreaterThan(card.stability * 2);
    expect(lapsed.stability).toBeLessThan(card.stability);
    expect(lapsed.lapses).toBe(1);
  });

  it('fades through rusty to faded as days pass without review', () => {
    const m = withCard(2, reviewCard(null, 'good', NOW));
    const s = m.fsrs!.stability;
    expect(memoryState(m, later(s))).toBe('fresh');
    expect(effectiveLevel(m, later(s))).toBe(2);
    expect(memoryState(m, later(s * 4))).toBe('rusty');
    expect(effectiveLevel(m, later(s * 4))).toBe(1);
    expect(memoryState(m, later(s * 30))).toBe('faded');
    expect(effectiveLevel(m, later(s * 30))).toBe(1);
  });

  it('treats knowledge the learner already had as durable, and guesses as unknown', () => {
    expect(knownCard(2, 'self', NOW)!.stability).toBe(90);
    expect(knownCard(3, 'verified', NOW)!.stability).toBe(365);
    expect(knownCard(2, 'verified', NOW)!.stability).toBeGreaterThan(reviewCard(null, 'easy', NOW).stability * 10);
    expect(knownCard(0, 'self', NOW)).toBeNull();
    expect(knownCard(2, 'estimated', NOW)).toBeNull();
    expect(knownCard(2, 'inferred', NOW)).toBeNull();
    expect(retrievability(withCard(2, null), later(900))).toBe(1);
  });

  it('restarts memory on a new level, reviews on the same one, lapses on a lower one', () => {
    const durable = knownCard(1, 'self', NOW)!;
    const up = cardAfterSession({ levelBefore: 1, levelAfter: 2, card: durable, rating: 'good' }, NOW)!;
    expect(up.stability).toBeLessThan(3);
    const same = cardAfterSession({ levelBefore: 1, levelAfter: 1, card: durable, rating: 'good' }, later(45))!;
    expect(same.stability).toBeGreaterThan(durable.stability);
    const down = cardAfterSession({ levelBefore: 2, levelAfter: 1, card: durable }, later(45))!;
    expect(down.stability).toBeLessThan(durable.stability);
    expect(down.lapses).toBe(1);
    expect(cardAfterSession({ levelBefore: 1, levelAfter: 0, card: durable }, NOW)).toBeNull();
    expect(cardAfterSession({ levelBefore: 0, levelAfter: 1, card: null }, NOW)!.reps).toBe(1);
  });

  it('lists due reviews, most forgotten first', () => {
    const old = reviewCard(null, 'good', later(-40));
    const recent = reviewCard(null, 'good', later(-4));
    const fresh = reviewCard(null, 'good', later(-1));
    const state = mastery({ a: 2, b: 2, c: 1, d: 0 });
    state.set('a', { ...state.get('a')!, fsrs: recent });
    state.set('b', { ...state.get('b')!, fsrs: old });
    state.set('c', { ...state.get('c')!, fsrs: fresh });
    const due = dueReviews(ctxFor({}, { mastery: state }));
    expect(due.map((d) => d.topicId)).toEqual(['b', 'a']);
    expect(due[0]!.retrievability).toBeLessThan(due[1]!.retrievability);
    expect(due[0]!.overdueDays).toBeGreaterThan(30);
  });
});

describe('propagation', () => {
  it('infers prerequisites from a topic verified at Solid, transitively, without touching rated ones', () => {
    // a -> b ; b@2 -> c ; c and d -> e (need 1 to start, 2 to pass Basics)
    const ctx = ctxFor({ a: 0, b: 0, c: 0, d: 0, e: 0 });
    const changes = inferFromVerified(ctx, [{ topicId: 'e', level: 2 }]);
    const byId = Object.fromEntries(changes.map((c) => [c.topicId, c]));
    expect(byId.c).toMatchObject({ level: 2, evidence: 'inferred', confidence: 0.7 });
    expect(byId.d).toMatchObject({ level: 2, evidence: 'inferred' });
    expect(byId.b).toMatchObject({ level: 2 }); // c at Solid needs b at Solid
    expect(byId.a).toMatchObject({ level: 2 }); // b at Solid needs a at Solid
    expect(byId.e).toBeUndefined();

    const state = mastery({ a: 0, b: 0, c: 1, d: 0, e: 0 });
    state.set('c', { ...state.get('c')!, evidence: 'self' });
    const guarded = inferFromVerified(ctxFor({}, { mastery: state }), [{ topicId: 'e', level: 2 }]);
    // c was rated by the learner: left alone, and nothing is inferred through it (b stays). a follows from d.
    expect(guarded.map((c) => c.topicId).sort()).toEqual(['a', 'd']);
  });

  it('infers nothing from Basics, and never lowers a level', () => {
    expect(inferFromVerified(ctxFor({ a: 0, b: 0 }), [{ topicId: 'b', level: 1 }])).toEqual([]);
    expect(inferFromVerified(ctxFor({ a: 3, b: 0 }), [{ topicId: 'b', level: 2 }])).toEqual([]);
  });

  it('lowers confidence in guesses that rest on a failed prerequisite', () => {
    const ctx = ctxFor({ a: 2, b: 2, c: 1, d: 1, e: 1, f: 2 });
    const doubts = doubtDependents(ctx, [{ topicId: 'a', level: 0 }]);
    const byId = Object.fromEntries(doubts.map((d) => [d.topicId, d.confidence]));
    expect(byId.b).toBe(0.3); // 0.5 * 0.6
    expect(byId.d).toBe(0.3);
    expect(byId.c).toBe(0.4); // two steps away: 0.5 * 0.8
    expect(byId.f).toBeUndefined(); // only a bridge
    // A prerequisite that still meets the requirement casts no doubt.
    expect(doubtDependents(ctx, [{ topicId: 'a', level: 2 }])).toEqual([]);
  });

  it('orders a cluster for calibration with foundations first', () => {
    const graph = fixtureGraph();
    graph.topics.push(topic('g', 'c1'));
    graph.edges.push(...prereqs('c', 'g'));
    const rows = calibrationOrder(ctxFor({ c: 1 }, {}, graph), 'c1');
    expect(rows.map((r) => r.topicId)).toEqual(['d', 'g', 'c']);
    expect(rows[2]).toMatchObject({ level: 1, evidence: 'estimated' });
  });
});

describe('load-bearing gaps', () => {
  it('ranks the gap that holds back the most, weighted towards goals', () => {
    const ctx = ctxFor({ a: 1, b: 1, c: 0, d: 1, e: 0, f: 0 }, { goals: [goal('g', { e: 1 })] });
    const gaps = foundationGaps(ctx);
    // b at Basics blocks c (needs Solid); c blocks e, a goal target.
    const b = gaps.find((g) => g.topicId === 'b')!;
    expect(b).toMatchObject({ neededLevel: 2, haveLevel: 1, kind: 'missing' });
    expect(b.holdsBack.sort()).toEqual(['c', 'e']);
    expect(b.goalTopics).toBe(2);
    // a is deeper still: at Basics it holds back b and d, and through them everything else.
    expect(gaps[0]).toMatchObject({ topicId: 'a', neededLevel: 2 });
    expect(gaps[0]!.holdsBack.sort()).toEqual(['b', 'c', 'd', 'e']);
    expect(gaps.length).toBeLessThanOrEqual(10);
  });

  it('flags a fading foundation and drops it once it is repaired', () => {
    const state = mastery({ a: 2, b: 2, c: 0, d: 0, e: 0, f: 0 });
    state.set('b', { ...state.get('b')!, evidence: 'verified', fsrs: reviewCard(null, 'good', later(-30)) });
    const fading = foundationGaps(ctxFor({}, { mastery: state }));
    expect(fading.find((g) => g.topicId === 'b')).toMatchObject({ kind: 'fading', haveLevel: 1, neededLevel: 2 });
    state.set('b', { ...state.get('b')!, fsrs: reviewCard(state.get('b')!.fsrs, 'good', NOW) });
    expect(foundationGaps(ctxFor({}, { mastery: state })).find((g) => g.topicId === 'b')).toBeUndefined();
  });

  it('is empty when nothing is held back', () => {
    expect(foundationGaps(ctxFor({ a: 3, b: 3, c: 3, d: 3, e: 3, f: 3 }))).toEqual([]);
  });
});
