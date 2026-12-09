import { describe, expect, it } from 'vitest';
import { courseTopicIds, describePlan, freeHue, MapChangeSchema, parseMapChange, planIsEmpty, planKey, resolveMapChange, slugify, trimPlan } from '../src/mapchange';
import { fixtureGraph, levels } from './helpers';

const change = (raw: unknown) => MapChangeSchema.parse(raw);

describe('map changes', () => {
  it('adds a domain, a cluster and topics that build on each other and on existing ones', () => {
    const plan = resolveMapChange(
      change({
        summary: 'Add sales',
        domains: [{ name: 'Business' }],
        clusters: [{ name: 'Sales', domain: 'Business' }],
        topics: [
          { title: 'Prospecting', cluster: 'Sales', prereqs: [] },
          { title: 'Closing', cluster: 'sales', prereqs: ['Prospecting', 'a'], level: 3, hours: [2, 50, 9] },
        ],
      }),
      fixtureGraph(),
    );
    expect(plan.domains).toEqual([expect.objectContaining({ id: 'business', name: 'Business' })]);
    expect(plan.clusters).toEqual([expect.objectContaining({ id: 'sales', domainId: 'business' })]);
    expect(plan.topics.map((t) => t.id)).toEqual(['prospecting', 'closing']);
    expect(plan.edges).toEqual([
      { from: 'prospecting', to: 'closing' },
      { from: 'a', to: 'closing' },
    ]);
    const closing = plan.topics[1]!;
    // Guesses never start above Solid, and hours stay inside the caps.
    expect(closing.level).toBe(2);
    expect(closing.levels.map((l) => l.estHours)).toEqual([2, 12, 9]);
    expect(closing.draft).toBe(true);
    expect(plan.issues).toEqual([]);
  });

  it('carries a guess down to the new topics it rests on, and no further (S-308)', () => {
    const plan = resolveMapChange(
      change({
        clusters: [{ name: 'Sales', domain: 'cs' }],
        topics: [
          { title: 'Prospecting', cluster: 'Sales' },
          { title: 'Qualifying', cluster: 'Sales', prereqs: ['Prospecting'], level: 1 },
          { title: 'Closing', cluster: 'Sales', prereqs: ['Qualifying', 'a'], level: 2 },
          { title: 'Key accounts', cluster: 'Sales', prereqs: ['Closing'] },
        ],
      }),
      fixtureGraph(),
    );
    // Solid in Closing: Solid in what it builds on, all the way down; what builds on it stays as guessed.
    expect(plan.topics.map((t) => [t.id, t.level])).toEqual([
      ['prospecting', 2],
      ['qualifying', 2],
      ['closing', 2],
      ['key-accounts', 0],
    ]);
    // The topic already on the map is not a part of the plan: its level is not the plan's to set.
    expect(plan.updates).toEqual([]);
  });

  it('a course (A25): new and updated topics belong to it, plus the existing ones it covers; trimming leaves them out', () => {
    const graph = fixtureGraph();
    const [first, second] = graph.topics;
    const plan = resolveMapChange(
      change({
        course: { title: 'Signals', covers: [first!.id, second!.title, 'Not on the map'] },
        topics: [{ title: 'Sampling', cluster: graph.clusters[0]!.id }, { title: first!.title, cluster: graph.clusters[0]!.id }],
        updates: [{ topic: second!.id, objectives: ['Worksheet 3'] }],
      }),
      graph,
    );
    // Listing an existing topic as new puts it in the course, quietly, not on the map twice.
    expect(plan.topics.map((t) => t.id)).toEqual(['sampling']);
    expect(plan.issues.some((i) => i.includes('not added twice'))).toBe(false);
    // The updated topic is in the course through its update, not twice.
    expect(plan.course).toEqual({ title: 'Signals', summary: '', exams: [], existing: [{ topicId: first!.id, title: first!.title }] });
    expect(plan.issues).toContain('The course mentions "Not on the map", which is not on the map or in this change.');
    expect(courseTopicIds(plan).sort()).toEqual(['sampling', first!.id, second!.id].sort());
    const trimmed = trimPlan(plan, [planKey.covers(first!.id), planKey.topic('sampling')]);
    expect(courseTopicIds(trimmed)).toEqual([second!.id]);
    // A course that only gathers existing topics is still a change.
    const gathering = resolveMapChange(change({ course: { title: 'Review', covers: [first!.id] } }), graph);
    expect(planIsEmpty(gathering)).toBe(false);
    expect(planIsEmpty(trimPlan(gathering, [planKey.covers(first!.id)]))).toBe(true);
    // A broken course object is ignored, not fatal.
    expect(MapChangeSchema.parse({ course: { covers: 'x' } }).course).toBeUndefined();
  });

  it("a course's exams are read one by one and cut as the exam finder cuts: a ninth or one odd entry no longer drops them all", () => {
    const exams = (list: unknown[]) => MapChangeSchema.parse({ course: { title: 'Statistics', exams: list } }).course!.exams;
    // Ten weekly quizzes, a midterm and a final: eight are kept, the midterm and the final among them.
    const twelve = [...Array.from({ length: 10 }, (_, i) => ({ title: `Quiz ${i + 1}` })), { title: 'Midterm', date: '2027-03-10' }, { title: 'Final exam', date: '2027-05-12' }];
    const kept = exams(twelve).map((e) => e.title);
    expect(kept).toHaveLength(8);
    expect(kept.slice(-2)).toEqual(['Midterm', 'Final exam']);
    // An entry that cannot be read goes alone; a number among the topics covered goes alone; a long title is cut.
    const odd = exams([{ title: '' }, null, 'Final', { title: 'Midterm', covers: ['limits', 3, null], scope: 'x'.repeat(300) }, { title: 'T'.repeat(130), date: '2027-02-30' }]);
    expect(odd).toEqual([
      { title: 'Midterm', covers: ['limits'], scope: 'x'.repeat(200) },
      { title: 'T'.repeat(120), covers: [] },
    ]);
  });

  it('gives a new domain a hue away from the others', () => {
    expect(freeHue([280, 240])).toBeGreaterThan(40);
    expect(freeHue([280, 240])).toBeLessThan(200);
    const plan = resolveMapChange(change({ domains: [{ name: 'Biology' }], moves: [{ cluster: 'm1', to: 'Biology' }] }), fixtureGraph());
    expect(Math.abs(plan.domains[0]!.hue - 280)).toBeGreaterThan(40);
  });

  it('splits a domain by moving clusters into a new one', () => {
    const plan = resolveMapChange(change({ domains: [{ name: 'Systems' }], moves: [{ cluster: 'C2', to: 'Systems' }, { cluster: 'nope', to: 'cs' }] }), fixtureGraph());
    expect(plan.moves).toEqual([{ kind: 'cluster', id: 'c2', name: 'C2', from: 'cs', to: 'systems', toName: 'Systems' }]);
    expect(plan.domains.map((d) => d.id)).toEqual(['systems']);
    expect(plan.issues[0]).toMatch(/nope/);
  });

  it('moves a topic, renames, and updates existing topics', () => {
    const plan = resolveMapChange(
      change({
        moves: [{ topic: 'F', to: 'c1' }],
        renames: [{ id: 'm1', name: 'Foundations' }],
        updates: [{ topic: 'b', objectives: ['Prove it twice'], level: 3, interest: true }, { topic: 'zzz', summary: 'x' }],
      }),
      fixtureGraph(),
    );
    expect(plan.moves[0]).toMatchObject({ kind: 'topic', id: 'f', from: 'c2', to: 'c1' });
    expect(plan.renames).toEqual([{ kind: 'cluster', id: 'm1', from: 'M1', to: 'Foundations' }]);
    expect(plan.updates).toEqual([{ topicId: 'b', title: 'B', objectives: ['Prove it twice'], atLevel: 2, level: 2, interest: true, why: '' }]);
    expect(plan.issues).toEqual(['Skipped a change to "zzz": no such topic.']);
  });

  it('drops lines that would make a loop, and topics that already exist', () => {
    const plan = resolveMapChange(
      change({
        topics: [{ title: 'New', cluster: 'm1', prereqs: ['e'] }, { title: 'A', cluster: 'm1' }],
        links: [{ from: 'New', to: 'a' }],
      }),
      fixtureGraph(),
    );
    // a -> ... -> e -> new -> a would be a loop: the newest line goes.
    expect(plan.edges).toEqual([{ from: 'e', to: 'new' }]);
    expect(plan.issues.some((i) => /loop/.test(i))).toBe(true);
    expect(plan.issues.some((i) => /already on the map/.test(i))).toBe(true);
  });

  it('leaves out empty clusters and unknown places, and reuses known level definitions', () => {
    const known = levels([2, 5, 9]);
    const plan = resolveMapChange(
      change({
        clusters: [{ name: 'Empty', domain: 'math' }, { name: 'Lost', domain: 'Nowhere' }],
        topics: [{ title: 'Graph theory', cluster: 'M1' }, { title: 'Floating', cluster: 'Lost' }],
      }),
      fixtureGraph(),
      { reference: (title) => (title === 'graph theory' ? { levels: known, summary: 'Vertices and edges.' } : undefined) },
    );
    expect(plan.clusters).toEqual([]);
    expect(plan.topics).toHaveLength(1);
    expect(plan.topics[0]).toMatchObject({ id: 'graph-theory', draft: false, summary: 'Vertices and edges.', levels: known });
    expect(plan.issues).toHaveLength(3);
  });

  it('trims what the learner leaves out, with everything that hangs off it', () => {
    const plan = resolveMapChange(
      change({
        domains: [{ name: 'Business' }],
        clusters: [{ name: 'Sales', domain: 'Business' }, { name: 'Extra', domain: 'math' }],
        topics: [
          { title: 'Prospecting', cluster: 'Sales' },
          { title: 'Proof', cluster: 'Extra', prereqs: ['Prospecting'] },
        ],
        updates: [{ topic: 'a', interest: true }],
      }),
      fixtureGraph(),
    );
    const trimmed = trimPlan(plan, [planKey.domain('business'), planKey.update('a')]);
    expect(trimmed.domains).toEqual([]);
    expect(trimmed.clusters.map((c) => c.id)).toEqual(['extra']);
    expect(trimmed.topics.map((t) => t.id)).toEqual(['proof']);
    expect(trimmed.edges).toEqual([]);
    expect(trimmed.updates).toEqual([]);
    expect(planIsEmpty(trimPlan(plan, [planKey.domain('business'), planKey.cluster('extra'), planKey.update('a')]))).toBe(true);
  });

  it('describes a plan in one line', () => {
    const plan = resolveMapChange(change({ topics: [{ title: 'X1', cluster: 'm1' }] }), fixtureGraph());
    expect(describePlan(plan)).toBe('Add 1 topic.');
    expect(plan.summary).toBe('Add 1 topic.');
  });

  it('finds the proposal in a model answer', () => {
    const ok = parseMapChange('Here it is:\n```json\n{"summary":"s","topics":[{"title":"T","cluster":"m1","level":"1",}]}\n```');
    expect(ok.ok && ok.change.topics[0]!.level).toBe(1);
    expect(parseMapChange('{"topics": [{"cluster": "m1"}]}').ok).toBe(false);
    expect(parseMapChange('no json here').ok).toBe(false);
  });

  it('makes slugs', () => {
    expect(slugify('C++ & Rust: Systems!')).toBe('cpp-and-rust-systems');
    expect(slugify('日本語', 'domain')).toBe('domain');
  });
});

describe('standalone new topics (S-65)', () => {
  it('finds new topics that do not reach the existing map, through new topics too', async () => {
    const { standaloneTopics, parseMapChange } = await import('../src/mapchange');
    const graph = { domains: [], clusters: [], topics: [{ id: 'linear-algebra', title: 'Linear algebra' }, { id: 'c-programming', title: 'C programming' }], edges: [] } as never;
    const parsed = parseMapChange(
      JSON.stringify({
        topics: [
          { title: 'Tensor cores', cluster: 'GPU', prereqs: ['Linear algebra'] },
          { title: 'Matrix tiling', cluster: 'GPU', prereqs: ['Tensor cores'] },
          { title: 'Warp scheduling', cluster: 'GPU' },
          { title: 'Occupancy', cluster: 'GPU', prereqs: ['Warp scheduling'] },
          { title: 'PTX', cluster: 'GPU' },
        ],
        links: [{ from: 'c-programming', to: 'PTX' }],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(standaloneTopics(parsed.change, graph)).toEqual(['Warp scheduling', 'Occupancy']);
    expect(standaloneTopics(parsed.change, { ...(graph as object), topics: [] } as never)).toEqual([]);
  });
});

describe('where a new area starts (S-74)', () => {
  it('keeps the draft\'s start topic and why, and drops it when that topic is left out', () => {
    const plan = resolveMapChange(
      change({
        domains: [{ name: 'Engineering' }],
        clusters: [{ name: 'Parametric design', domain: 'Engineering' }],
        topics: [
          { title: 'What engineering design is', cluster: 'Parametric design' },
          { title: 'Sketches and constraints', cluster: 'Parametric design', prereqs: ['What engineering design is'] },
          { title: 'Engineering drawings', cluster: 'Parametric design', prereqs: ['Sketches and constraints'] },
        ],
        start: { topic: 'What engineering design is', why: 'It frames every later idea: requirements, intent and constraints.' },
      }),
      fixtureGraph(),
    );
    expect(plan.start).toEqual({ topicId: 'what-engineering-design-is', why: 'It frames every later idea: requirements, intent and constraints.' });
    expect(trimPlan(plan, [planKey.topic('what-engineering-design-is')]).start).toBeUndefined();
    expect(trimPlan(plan, [planKey.topic('engineering-drawings')]).start?.topicId).toBe('what-engineering-design-is');
    expect(resolveMapChange(change({ start: { topic: 'nothing like it' } }), fixtureGraph()).start).toBeUndefined();
  });
});
