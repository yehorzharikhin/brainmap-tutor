import { describe, expect, it } from 'vitest';
import { cleanSessionPayload, parseReplyActions, parseSessionBlocks, resolveTopicRef, stripReplyBlocks, suitedKinds, visualShapes, VISUAL_PROMPT, VISUAL_PROMPT_LEAN, VISUAL_SHAPES, VISUAL_KINDS } from '../src';

const graph = { topics: [{ id: 'orthographic-projection', title: 'Orthographic projection' }, { id: 'sketching', title: 'Sketching and constraints' }] } as never;

describe('reply blocks (S-73)', () => {
  it('reads the brain block: known topics, a preference, the next topic', () => {
    const text = 'Skipping that.\n\n```brain\n{"known":[{"topic":"orthographic-projection","level":"2"}],"remember":"Did graphics programming.","next":"Sketching and constraints"}\n```';
    expect(parseReplyActions(text)).toEqual({ known: [{ topic: 'orthographic-projection', level: 2 }], remember: 'Did graphics programming.', next: 'Sketching and constraints' });
    expect(resolveTopicRef('Sketching and constraints', graph)).toBe('sketching');
    expect(resolveTopicRef('orthographic projections', graph)).toBe('orthographic-projection');
    expect(resolveTopicRef('nothing like it', graph)).toBeNull();
    expect(parseReplyActions('no block here')).toBeNull();
    expect(parseReplyActions('```brain\nnot json\n```')).toBeNull();
    expect(stripReplyBlocks(text)).toBe('Skipping that.');
  });

  it('reads the session and note blocks and mends what models get wrong', () => {
    const text = 'Done.\n\n```session\n{"type":"learn","levelAfter":1,"fsrsRating":"good","misconceptions":"one","prereqCalibrations":[{"topic":"Orthographic projection","level":2,"evidence":"Instant answer"},{"topic":"gone","level":1}]}\n```\n\n```note\n## Basics\n- a\n```';
    const { session, note } = parseSessionBlocks(text);
    expect(note).toBe('## Basics\n- a');
    expect(cleanSessionPayload(session, (r) => resolveTopicRef(r, graph))).toEqual({
      type: 'learn',
      levelAfter: 1,
      fsrsRating: 'good',
      misconceptions: ['one'],
      prereqCalibrations: [{ topicId: 'orthographic-projection', level: 2, evidence: 'verified' }],
    });
    expect(stripReplyBlocks(text)).toBe('Done.');
  });
});

describe('lean visuals prompt (S-73)', () => {
  it('keeps every shape, out of the prompt, and picks the ones that suit a topic', () => {
    for (const k of VISUAL_KINDS) expect(VISUAL_SHAPES[k], k).toContain(`"kind":"${k}"`);
    expect(VISUAL_PROMPT_LEAN.length).toBeLessThan(VISUAL_PROMPT.length * 0.45);
    expect(VISUAL_PROMPT_LEAN).not.toContain('"kind":"scene-3d"');
    expect(suitedKinds('CPU pipelines, hazards and scheduling')[0]).toBe('timeline');
    expect(suitedKinds('anything', ['graph'])[0]).toBe('graph');
    expect(visualShapes(['array'])).toContain('"kind":"array"');
  });
});
