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

  it('reads a result whose text holds LaTeX with one backslash: it used to fail whole, or turn into control characters', () => {
    const read = (body: string) => parseSessionBlocks(`Done.\n\n\`\`\`session\n${body}\n\`\`\``).session as { misconceptions?: string[]; summary?: string; levelAfter?: number } | null;
    // A lone backslash before a letter JSON does not know failed the parse, and the session's result with it.
    expect(read(String.raw`{"levelAfter": 2, "misconceptions": ["Reads $\sigma$ as the variance"]}`)).toEqual({ levelAfter: 2, misconceptions: [String.raw`Reads $\sigma$ as the variance`] });
    // An escaped backslash stays whole beside a lone one; "\u" is LaTeX unless four hex digits follow.
    expect(read(String.raw`{"misconceptions": ["Mixes $\\sigma$ and $\mu$", "Forgets \underline{x}", "café"]}`)!.misconceptions).toEqual([String.raw`Mixes $\sigma$ and $\mu$`, String.raw`Forgets \underline{x}`, 'café']);
    // Before b, f, n, r and t the parse went through, silently, with a form feed for "\f" and a tab for "\t".
    expect(read(String.raw`{"misconceptions": ["Writes $\frac{a}{b}$ as $\beta$", "Takes $\theta$ for $\tau$, $\nu$ for $\rho$", "$a \times b \neq b \to a$"]}`)!.misconceptions).toEqual([
      String.raw`Writes $\frac{a}{b}$ as $\beta$`,
      String.raw`Takes $\theta$ for $\tau$, $\nu$ for $\rho$`,
      String.raw`$a \times b \neq b \to a$`,
    ]);
    // Real escapes are left alone: a new line, a tab, a quote.
    expect(read(String.raw`{"summary": "First line.\nNext line, e.g. this.\tThen \"quoted\"."}`)!.summary).toBe('First line.\nNext line, e.g. this.\tThen "quoted".');
    // A block that is cut off still cannot be read.
    expect(read('{"levelAfter": 2, "summary": "It stops he')).toBeNull();
  });

  it('reads every brain block of a reply as one set of actions: a step mark and a skip in two blocks both count', () => {
    const step = '```brain\n{"step": 2}\n```';
    const skip = '```brain\n{"known": [{"topic": "sketching", "level": 2}], "remember": "Has done CAD."}\n```';
    const both = { known: [{ topic: 'sketching', level: 2 }], remember: 'Has done CAD.', next: undefined, step: 2 };
    expect(parseReplyActions(`Right.\n\n${step}\n\nSkipping that.\n\n${skip}`)).toEqual(both);
    expect(parseReplyActions(`Skipping that.\n\n${skip}\n\nRight.\n\n${step}`)).toEqual(both);
    // The last word wins where two blocks say the same thing; a block that does not parse is passed over.
    expect(parseReplyActions('```brain\n{"step": 1}\n```\n\n```brain\nnot json\n```\n\n```brain\n{"step": 3}\n```')!.step).toBe(3);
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

  it('picks kinds by what a topic is about, not by the words every sentence has', () => {
    const first: [string, string][] = [
      ['Binary search and its variants', 'array'],
      ['Graph traversal: BFS and DFS', 'graph'],
      ['TCP connection setup and teardown', 'state-machine'],
      ['Page tables and the TLB', 'memory-layout'],
      ['Layering, packets and encapsulation', 'zoom-stack'],
      ['Backpropagation and the chain rule', 'computation-graph'],
      ['Eigenvalues and eigenvectors', 'transform'],
      ['The central limit theorem', 'distribution-lab'],
      ['Self-attention', 'matrix-view'],
      ['Fourier series', 'phasor'],
      ['Derivatives and differentiation rules', 'plot-lab'],
      ['Dynamic programming fundamentals', 'stepper'],
      ['Max-flow algorithms', 'system-flow'],
      ['Rotations and quaternions', 'scene-3d'],
      ['Brownian motion', 'sim-sandbox'],
      ['Compound interest', 'explorable'],
      ['Dot product and projection', 'mini-lab'],
      ['Locks, deadlocks and scheduling', 'timeline'],
    ];
    for (const [title, kind] of first) expect(suitedKinds(title)[0], title).toBe(kind);
    // A phrase says more than a word: the automatic kind of differentiation is a graph, not a curve.
    expect(suitedKinds('Automatic differentiation')[0]).toBe('computation-graph');
    // Plurals and -ing forms are the same word.
    expect(suitedKinds('Sorting')[0]).toBe('array');
    expect(suitedKinds('Matrices')[0]).toBe('transform');
    // The cluster's name counts like the title; one stray word of the summary calls for nothing.
    const fill = suitedKinds('Naming things well');
    expect(suitedKinds({ title: 'Sample spaces and events', cluster: 'Probability' })[0]).toBe('distribution-lab');
    expect(suitedKinds({ title: 'Naming things well', summary: 'How often a name is read matters more than its frequency of change.' })).toEqual(fill);
    expect(suitedKinds({ title: 'Naming things well', summary: 'Seen through a binary search for the right word.' })[0]).toBe('array');
    // Words every sentence has pick nothing: these used to decide ("with" alone was in six kinds' descriptions).
    expect(suitedKinds('Working with that from them')).toEqual(fill);
    expect(fill).toEqual(['explorable', 'plot-lab', 'stepper']);
    // A plural in -es is its singular; "logistics" is not "logistic".
    expect(suitedKinds('Logistics')[0]).toBe('system-flow');
    expect(suitedKinds('Logistic regression')).not.toContain('system-flow');
    expect(suitedKinds('Mutexes')[0]).toBe('timeline');
    expect(suitedKinds('Thin lenses')[0]).toBe('mini-lab');
    expect(suitedKinds('Ideal gases')[0]).toBe('explorable');
    // One word that means something else elsewhere picks nothing by itself: a Hamiltonian is no graph, a neuron no network.
    expect(suitedKinds('Lagrangian and Hamiltonian mechanics')[0]).not.toBe('graph');
    expect(suitedKinds('Hamiltonian paths and cycles')[0]).toBe('graph');
    expect(suitedKinds('Neurons and action potentials')[0]).not.toBe('computation-graph');
    expect(suitedKinds('Stochastic gradient methods')[0]).toBe('plot-lab');
    expect(suitedKinds('Vanishing and exploding gradients')[0]).toBe('computation-graph');
    expect(suitedKinds('Kepler orbits')[0]).toBe('scene-3d');
    expect(suitedKinds('Time value of money and compounding')[0]).toBe('explorable');
    // The three kinds the context adds on its own are never picked here; the two large ones neither.
    for (const [title] of first) for (const k of suitedKinds(title, [], 6)) expect(['concept-map', 'contrast', 'derivation', 'composite', 'explorer'], title).not.toContain(k);
  });
});
