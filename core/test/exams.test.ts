import { describe, expect, it } from 'vitest';
import { effectiveLevel, examReadiness, isCalendarDay, keepExams, weakestFirst, type Mastery } from '../src';
import { NOW } from './helpers';

describe('exam readiness (S-226)', () => {
  it('is the share of the work up to Solid that is done, weighted by hours', () => {
    // Two levels of one hour each per topic: Basics is half the way to Solid.
    const flat = [1, 1, 1];
    expect(examReadiness([{ id: 'a', eff: 2, hours: flat }, { id: 'b', eff: 0, hours: flat }]).percent).toBe(50);
    expect(examReadiness([{ id: 'a', eff: 1, hours: flat }]).percent).toBe(50);
    expect(examReadiness([{ id: 'a', eff: 3, hours: flat }]).percent).toBe(100);
    // A long topic left at New weighs more than a short one at Solid.
    const r = examReadiness([
      { id: 'short', eff: 2, hours: [1, 1, 1] },
      { id: 'long', eff: 0, hours: [3, 6, 9] },
    ]);
    expect(r.percent).toBe(18);
    expect(r.ready).toBe(1);
    expect(r.total).toBe(2);
    expect(r.topics.map((t) => t.credit)).toEqual([1, 0]);
  });

  it('asks for the level the exam names, Solid otherwise', () => {
    const topics = [{ id: 'a', eff: 1, hours: [2, 2, 2] }];
    expect(examReadiness(topics, 1).percent).toBe(100);
    expect(examReadiness(topics).percent).toBe(50);
    expect(examReadiness(topics, 3).percent).toBe(33);
    expect(examReadiness([], 2)).toEqual({ percent: 0, ready: 0, total: 0, topics: [] });
    // Levels without hours count as one each.
    expect(examReadiness([{ id: 'a', eff: 1 }]).percent).toBe(50);
  });

  it('counts a faded Solid topic as Basics through its effective level', () => {
    const fresh: Mastery = { topicId: 'a', level: 2, evidence: 'verified', confidence: 1, fsrs: { stability: 30, difficulty: 5, lastReview: NOW.toISOString(), reps: 1, lapses: 0, due: NOW.toISOString() } };
    const old = new Date(NOW.getTime() - 400 * 86_400_000).toISOString();
    const faded: Mastery = { ...fresh, fsrs: { ...fresh.fsrs!, lastReview: old } };
    expect(examReadiness([{ id: 'a', eff: effectiveLevel(fresh, NOW) }]).percent).toBe(100);
    expect(examReadiness([{ id: 'a', eff: effectiveLevel(faded, NOW) }]).percent).toBe(50);
  });

  it('orders the topics weakest first: least done, then lowest recall, then as given', () => {
    const order = weakestFirst([
      { id: 'solid', eff: 2, r: 0.95 },
      { id: 'solid-fading', eff: 2, r: 0.8 },
      { id: 'basics', eff: 1, r: 1 },
      { id: 'new-1', eff: 0 },
      { id: 'new-2', eff: 0 },
    ]);
    expect(order).toEqual(['new-1', 'new-2', 'basics', 'solid-fading', 'solid']);
  });
});

describe('the exams a material or a course adds', () => {
  it('keeps at most eight, those that count most, in the order given', () => {
    const titles = ['Quiz 1', 'Quiz 2', 'Quiz 3', 'Midterm', 'Quiz 4', 'Quiz 5', 'Lab test', 'Quiz 6', 'Quiz 7', 'Unit test 2', 'Quiz 8', 'Final exam'];
    const kept = keepExams(titles.map((title) => ({ title }))).map((e) => e.title);
    expect(kept).toHaveLength(8);
    expect(kept).toEqual(['Quiz 1', 'Quiz 2', 'Quiz 3', 'Midterm', 'Quiz 4', 'Lab test', 'Unit test 2', 'Final exam']);
    expect(keepExams([{ title: 'Quiz' }, { title: 'Final' }])).toEqual([{ title: 'Quiz' }, { title: 'Final' }]);
  });
});

describe('a day on the calendar', () => {
  it('has the shape and is a real day', () => {
    expect(['2027-02-28', '2028-02-29', '2027-12-31'].map(isCalendarDay)).toEqual([true, true, true]);
    expect(['2027-02-29', '2027-02-30', '2027-13-45', '2027-00-10', '2027-5-10', '10.05.2027', ''].map(isCalendarDay)).toEqual(Array(7).fill(false));
  });
});
