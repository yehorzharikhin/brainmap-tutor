import { describe, expect, it } from 'vitest';
import { deriveSteps, parseReplyActions, parseStepsBlock, stepCountFor, stripReplyBlocks } from '../src';
import { topic } from './helpers';

describe('steps of about half an hour (S-126)', () => {
  it('counts half-hour steps for a level, within one and twelve', () => {
    expect([0.25, 1.5, 3, 4, 12, 20].map(stepCountFor)).toEqual([1, 3, 6, 8, 12, 12]);
  });

  it('derives steps from the objectives: each first as an idea, then practice sittings when the level is long', () => {
    const t = topic('binary-search', 'c');
    // estHours are self-study hours; the tutored time is 0.4 of them (S-175).
    t.levels[0] = { estHours: 3.75, objectives: ['Explain the halving idea.', 'Trace a search by hand', 'State the precondition'], checkQuestions: ['Why sorted?'] };
    t.levels[1] = { estHours: 7.5, objectives: ['Implement it', 'Handle the edges'], checkQuestions: ['Off by one?'] };
    const first = deriveSteps(t, 1);
    expect(first.map((s) => s.title)).toEqual(['Explain the halving idea', 'Trace a search by hand', 'State the precondition']);
    expect(first.every((s) => s.minutes === 30)).toBe(true);
    const second = deriveSteps(t, 2);
    expect(second).toHaveLength(6);
    expect(second.map((s) => s.title)).toEqual(['Implement it', 'Practice', 'Practice', 'Handle the edges', 'Practice', 'Practice']);
    expect(second[1]!.note).toBe('Implement it');
    // More objectives than half hours: every objective still gets a step.
    t.levels[2] = { estHours: 2.5, objectives: ['a', 'b', 'c', 'd'], checkQuestions: ['q'] };
    expect(deriveSteps(t, 3).map((s) => [s.title, s.minutes])).toEqual([['a', 15], ['b', 15], ['c', 15], ['d', 15]]);
  });

  it("reads the tutor's plan from a steps block, as lines or JSON, and hides it from the learner", () => {
    const reply = 'Here is the plan.\n\n```steps\n1. Halving the range — say why each probe removes half\n2) Loop invariants: keep lo and hi honest\n- Edge cases\n```\n\nFirst question: …';
    expect(parseStepsBlock(reply)).toEqual([
      { title: 'Halving the range', note: 'say why each probe removes half', minutes: 30 },
      { title: 'Loop invariants', note: 'keep lo and hi honest', minutes: 30 },
      { title: 'Edge cases', note: '', minutes: 30 },
    ]);
    expect(parseStepsBlock('```steps\n[{"title":"A","note":"n","minutes":20},"B"]\n```')).toEqual([{ title: 'A', note: 'n', minutes: 20 }, { title: 'B', note: '', minutes: 30 }]);
    expect(parseStepsBlock('no plan here')).toBeNull();
    expect(stripReplyBlocks(reply)).toBe('Here is the plan.\n\nFirst question: …');
    expect(stripReplyBlocks(reply)).not.toContain('Halving');
  });

  it('takes "this step is done" from the brain block', () => {
    expect(parseReplyActions('Right.\n\n```brain\n{"step": 2}\n```')).toMatchObject({ step: 2 });
    expect(parseReplyActions('```brain\n{"step": "x"}\n```')).toBeNull();
  });
});
