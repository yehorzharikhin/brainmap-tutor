import { describe, expect, it } from 'vitest';
import { cleanSessionPayload, parseReplyActions, parseSessionBlocks, parseStepsBlock, resolveTopicRef, stripReplyBlocks, suitedKinds, visualShapes, VISUAL_PROMPT, VISUAL_PROMPT_LEAN, VISUAL_SHAPES, VISUAL_KINDS } from '../src';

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

describe('reply blocks as models write them (S-334, S-337)', () => {
  const SESSION = '```session\n{"levelAfter": 1, "summary": "Loops."}\n```';
  const SHEET = '## Loops\n- A for loop walks a list.\n\n### Worked example\n```python\nfor x in [1, 2]:\n    print(x)\n```\n\n### Common mistakes\n- Changing the list inside the loop.';
  const NOTE = '```note\n' + SHEET + '\n```';

  it('a block left open just before the next one loses neither: the session and the note are read, and none of it shows', () => {
    // The session's closing fence forgotten, its next line the note's opener: the note was lost and shown raw.
    const open = 'Good work.\n\n```session\n{"levelAfter": 2, "summary": "Queues."}\n```note\n## Solid\n- FIFO\n```';
    expect(parseSessionBlocks(open)).toEqual({ session: { levelAfter: 2, summary: 'Queues.' }, note: '## Solid\n- FIFO' });
    expect(stripReplyBlocks(open)).toBe('Good work.');
    // A brain block left open before the session: the session was lost, so End saved nothing.
    const brain = 'Done.\n\n```brain\n{"remember": "Short answers."}\n```session\n{"levelAfter": 1, "summary": "Stacks."}\n```';
    expect(parseSessionBlocks(brain).session).toEqual({ levelAfter: 1, summary: 'Stacks.' });
    expect(stripReplyBlocks(brain)).toBe('Done.');
  });

  it('a cheat sheet keeps its code blocks, before or after the session block, and none of it shows', () => {
    // The note ended at its first inner fence: the code and what followed were lost, and printed under the reply.
    for (const reply of [`Well done.\n\n${SESSION}\n\n${NOTE}`, `Well done.\n\n${NOTE}\n\n${SESSION}`]) {
      expect(parseSessionBlocks(reply)).toEqual({ session: { levelAfter: 1, summary: 'Loops.' }, note: SHEET });
      expect(stripReplyBlocks(reply)).toBe('Well done.');
    }
    // Inner blocks with no language pair up; the odd fence left over ends the note.
    const bare = 'Done.\n\n```note\n## Output\n```\n$ ls\na.txt\n```\n- ls lists files.\n```';
    expect(parseSessionBlocks(bare).note).toBe('## Output\n```\n$ ls\na.txt\n```\n- ls lists files.');
    expect(stripReplyBlocks(bare)).toBe('Done.');
    // Words after the note stay the learner's, also after a fence written at the end of the last line.
    expect(stripReplyBlocks('Done.\n\n```note\n- a\n```\n\nSee you tomorrow.')).toBe('Done.\n\nSee you tomorrow.');
    expect(parseSessionBlocks('Done.\n\n```note\n- a\n- b```\n\nSee you.').note).toBe('- a\n- b');
    expect(stripReplyBlocks('Done.\n\n```note\n- a\n- b```\n\nSee you.')).toBe('Done.\n\nSee you.');
    // While it streams, a note that is not closed yet is hidden whole, its finished code block too.
    expect(stripReplyBlocks('Done.\n\n```note\n## S\n```python\nx = 1\n```\n- tip')).toBe('Done.');
    // A block of the learner's that only starts with a block's name is theirs.
    expect(stripReplyBlocks('Try:\n\n```notebook\ncell 1\n```')).toBe('Try:\n\n```notebook\ncell 1\n```');
  });

  it('reads a result with Windows line ends, a word after the language, a trailing comma or a raw line break', () => {
    const crlf = 'Done.\r\n\r\n```session json\r\n{"levelAfter": 2,}\r\n```\r\n\r\n```note\r\n## S\r\n```js\r\nf()\r\n```\r\n- tip\r\n```';
    expect(parseSessionBlocks(crlf)).toEqual({ session: { levelAfter: 2 }, note: '## S\n```js\nf()\n```\n- tip' });
    expect(stripReplyBlocks(crlf)).toBe('Done.');
    const read = (body: string) => parseSessionBlocks('```session\n' + body + '\n```').session;
    expect(read('{"misconceptions": ["a", "b",], "levelAfter": 1}')).toEqual({ misconceptions: ['a', 'b'], levelAfter: 1 });
    expect(read('{"summary": "First.\nSecond.\tThird.", "levelAfter": 1}')).toEqual({ summary: 'First.\nSecond.\tThird.', levelAfter: 1 });
    // A comma inside a string is the learner's text; words around the object are passed over.
    expect(read('Here it is: {"summary": "Lists like [1, 2,] are fine.",} as asked')).toEqual({ summary: 'Lists like [1, 2,] are fine.' });
    // A second block cut off no longer hides a whole first one.
    expect(parseSessionBlocks(`${SESSION}\n\n\`\`\`session\n{"levelAfter": 3, "summ`).session).toEqual({ levelAfter: 1, summary: 'Loops.' });
    expect(parseStepsBlock('```steps text\r\n1. Arrays - read one\r\n2. Loops - write one\r\n```')).toEqual([
      { title: 'Arrays', note: 'read one', minutes: 30 },
      { title: 'Loops', note: 'write one', minutes: 30 },
    ]);
  });

  it('reads LaTeX with one backslash inside inline maths, and the common commands outside it', () => {
    const said = (text: string) => (parseSessionBlocks('```session\n{"summary": "' + text + '"}\n```').session as { summary?: string } | null)?.summary;
    // Inside $…$ a backslash before n, r or t and a letter is LaTeX.
    for (const maths of [String.raw`$a \ne b$`, String.raw`$\neg p$`, String.raw`$x \ni y$`, String.raw`$A^\top A$`, String.raw`$\textrm{rank}$`, String.raw`$\rvert x \rvert$`, String.raw`$a \nleq b$`, String.raw`$\therefore x$`, String.raw`$\tbinom{n}{k}$`, String.raw`$\nexists x$`, String.raw`$3 \nsim x$`]) {
      expect(said(maths), maths).toBe(maths);
    }
    // A quote before the maths; an escaped backslash before a string's end; two prices around a formula.
    expect(said(String.raw`Says \"$\ni$\" is fine`)).toBe(String.raw`Says "$\ni$" is fine`);
    expect(parseSessionBlocks('```session\n' + String.raw`{"misconceptions": ["Path C:\\", "Reads $a \ni b$ wrong"]}` + '\n```').session).toEqual({ misconceptions: ['Path C:\\', String.raw`Reads $a \ni b$ wrong`] });
    expect(said(String.raw`Pays $5 for $\ni$ and $6 more`)).toBe(String.raw`Pays $5 for $\ni$ and $6 more`);
    expect(said(String.raw`Costs $5, so $\ni$`)).toBe(String.raw`Costs $5, so $\ni$`);
    // Prices are no maths: a line break after them stays one.
    expect(said(String.raw`Costs $5.\nThen it rises.`)).toBe('Costs $5.\nThen it rises.');
    expect(said(String.raw`Paid $5\nthen $6`)).toBe('Paid $5\nthen $6');
    expect(said(String.raw`From $5–$10\nthen more`)).toBe('From $5–$10\nthen more');
    // Display maths keeps its line breaks (a \ne in it is left to the list).
    expect(said(String.raw`$$\nx = 1\n$$`)).toBe('$$\nx = 1\n$$');
    // Outside maths, the list: a carriage return is never before a letter; "\ne.g." is a line break; "\nu-" reads as \nu.
    for (const tex of [String.raw`a \ne b`, String.raw`A^\top`, String.raw`\rVert x \rVert`, String.raw`\texttt{x}`, String.raw`\nabla f`, String.raw`\left( x \right)`, String.raw`\text{if } x`, String.raw`\nu-substitution`]) {
      expect(said(tex), tex).toBe(tex);
    }
    expect(said(String.raw`One.\ne.g. two`)).toBe('One.\ne.g. two');
    expect(said(String.raw`caf\u00e9 and it\'s`)).toBe("café and it's");
  });

  it('a level is a number, a digit or a level name; a blank or anything else is none', () => {
    const level = (v: unknown) => cleanSessionPayload({ levelAfter: v }, () => null).levelAfter;
    expect([0, 1, '1', 'Solid', 'solid', ' MASTERED ', '3 (Mastered)', 'New'].map(level)).toEqual([0, 1, 1, 2, 2, 3, 3, 0]);
    // As the session's opening writes levels, and the other usual ways.
    expect(['Solid (2)', 'Mastered (3)', 'basics ( 1 )', 'Level 2', 'L2', '2.0'].map(level)).toEqual([2, 3, 1, 2, 2, 2]);
    expect(['', ' ', '2.5', 2.5, 4, '12', null, false, 'great', 'Solid (3)', 'level 12', 'Basics → Solid', '2.05', 'Great (2)'].map(level)).toEqual(Array(14).fill(undefined));
    // In a brain block an entry with a level that cannot be read is dropped alone; it used to be read as New.
    const known = '```brain\n{"known": [{"topic": "a", "level": ""}, {"topic": "b", "level": null}, {"topic": "c", "level": false}, {"topic": "d", "level": []}, {"topic": "e", "level": "Solid"}, {"topic": "f", "level": "3"}], "step": true}\n```';
    expect(parseReplyActions(known)).toEqual({ known: [{ topic: 'e', level: 2 }, { topic: 'f', level: 3 }] });
  });

  it('of two brain blocks the furthest step counts, a topic is rated once and both preferences are kept', () => {
    const two = '```brain\n{"step": 3, "remember": "Likes code first.", "known": [{"topic": "a", "level": 1}]}\n```\n\nAlso:\n\n```brain\n{"step": 1, "remember": "Short answers.", "known": [{"topic": "A", "level": 2}]}\n```';
    expect(parseReplyActions(two)).toEqual({ known: [{ topic: 'A', level: 2 }], remember: 'Likes code first. Short answers.', step: 3 });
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
    // A word with another field's meaning is a cue only in a phrase (S-337): Python's functions, memory's heap, the
    // Spring framework, testing's regression, a string's interpolation, chemistry's compounds call for nothing.
    const top = (title: string) => (suitedKinds(title).join() === fill.join() ? null : suitedKinds(title)[0]);
    const elsewhere: [string, string][] = [
      ['Nested loops', 'zoom-stack'],
      ['Functions and scope in Python', 'plot-lab'],
      ['Heap memory and the stack', 'graph'],
      ['Random access memory', 'distribution-lab'],
      ['The coin change problem', 'distribution-lab'],
      ['Spring Boot services', 'sim-sandbox'],
      ['Particle physics and the standard model', 'sim-sandbox'],
      ['Buffer solutions and pH', 'memory-layout'],
      ['Attack vectors and threat models', 'mini-lab'],
      ['Kinematics in one dimension', 'scene-3d'],
      ['Social determinants of health', 'transform'],
      ['Regression testing', 'plot-lab'],
      ['String interpolation', 'plot-lab'],
      ['Parametric polymorphism', 'plot-lab'],
      ['Padding and margins in CSS', 'memory-layout'],
      ['Gibbs free energy', 'distribution-lab'],
      ['Chemical compounds', 'explorable'],
    ];
    for (const [title, kind] of elsewhere) expect(top(title), title).not.toBe(kind);
    const phrases: [string, string][] = [
      ['Polynomial interpolation', 'plot-lab'],
      ['Graphs of functions', 'plot-lab'],
      ['Binary heaps', 'graph'],
      ['Gibbs sampling', 'distribution-lab'],
      ['Coin flips and dice', 'distribution-lab'],
      ['Inverse kinematics', 'scene-3d'],
      ['Spring-mass systems', 'sim-sandbox'],
      ['Finite automata', 'state-machine'],
    ];
    for (const [title, kind] of phrases) expect(suitedKinds(title)[0], title).toBe(kind);
    // On a tie a cue in the title wins over one only in the cluster's name.
    expect(suitedKinds({ title: 'Sorting', cluster: 'Algorithms' })[0]).toBe('array');
    // The three kinds the context adds on its own are never picked here; the two large ones neither.
    for (const [title] of first) for (const k of suitedKinds(title, [], 6)) expect(['concept-map', 'contrast', 'derivation', 'composite', 'explorer'], title).not.toContain(k);
  });
});
