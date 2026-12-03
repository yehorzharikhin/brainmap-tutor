import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  findPrereqCycle,
  hasErrors,
  hopDistances,
  normalizeSeed,
  parsePrereq,
  topologicalOrder,
  validateGraph,
  type SeedClusterFile,
  type SeedDomainFile,
} from '../src';
import { fixtureGraph, levels, prereqs, topic } from './helpers';

const codes = (issues: ReturnType<typeof validateGraph>) => issues.map((i) => i.code);

describe('parsePrereq', () => {
  it('expands a bare id into Basics-to-start and Solid-to-continue', () => {
    expect(parsePrereq('caches')).toEqual([
      { id: 'caches', requiredLevel: 1, targetLevel: 1 },
      { id: 'caches', requiredLevel: 2, targetLevel: 2 },
    ]);
  });

  it('keeps explicit forms as a single requirement', () => {
    expect(parsePrereq('caches@2')).toEqual([{ id: 'caches', requiredLevel: 2, targetLevel: 1 }]);
    expect(parsePrereq('caches@1')).toEqual([{ id: 'caches', requiredLevel: 1, targetLevel: 1 }]);
    expect(parsePrereq('caches@3>2')).toEqual([{ id: 'caches', requiredLevel: 3, targetLevel: 2 }]);
  });

  it('rejects malformed shorthand', () => {
    expect(() => parsePrereq('Caches')).toThrow();
    expect(() => parsePrereq('caches@4')).toThrow();
    expect(() => parsePrereq('caches>>2')).toThrow();
  });
});

describe('normalizeSeed', () => {
  const domains: SeedDomainFile[] = [
    { id: 'cs', name: 'CS', hue: 240, description: '', order: 2, clusters: [] },
    { id: 'math', name: 'Math', hue: 280, description: '', order: 1, clusters: [] },
  ];
  const seedTopic = (id: string, extra: object = {}) => ({
    id,
    title: id,
    kind: 'concept' as const,
    tier: 'core' as const,
    root: false,
    summary: 'A summary.',
    tags: [],
    prereqs: [],
    helpful: [],
    appliesTo: [],
    bridges: [],
    levels: levels(),
    ...extra,
  });
  const clusters: SeedClusterFile[] = [
    {
      cluster: 'c1',
      name: 'C1',
      domain: 'cs',
      description: '',
      topics: [seedTopic('x', { prereqs: ['a', 'b@2'], helpful: ['b'], bridges: ['a'] })],
    },
    {
      cluster: 'm1',
      name: 'M1',
      domain: 'math',
      description: '',
      topics: [
        seedTopic('a', { root: true, bridges: ['x'] }),
        seedTopic('b', { prereqs: ['a'], summary: '', levels: [] }),
      ],
    },
  ];

  it('expands shorthand into explicit edges and orders domains', () => {
    const { graph, roots, stubs, issues } = normalizeSeed(domains, clusters);
    expect(issues).toEqual([]);
    expect(graph.domains.map((d) => d.id)).toEqual(['math', 'cs']);
    expect(graph.clusters.map((c) => c.id)).toEqual(['m1', 'c1']);
    expect([...roots]).toEqual(['a']);
    expect([...stubs]).toEqual(['b']);
    const intoX = graph.edges.filter((e) => e.to === 'x' && e.type === 'prereq');
    expect(intoX).toHaveLength(3); // a -> two edges, b@2 -> one
    expect(graph.edges.filter((e) => e.type === 'helpful')).toEqual([{ from: 'b', to: 'x', type: 'helpful' }]);
  });

  it('keeps one bridge when both sides declare it', () => {
    const { graph } = normalizeSeed(domains, clusters);
    expect(graph.edges.filter((e) => e.type === 'bridge')).toHaveLength(1);
  });

  it('reports malformed prerequisites instead of throwing', () => {
    const broken: SeedClusterFile[] = [
      { ...clusters[0]!, topics: [seedTopic('x', { prereqs: ['a@9'] })] },
      clusters[1]!,
    ];
    const { issues } = normalizeSeed(domains, broken);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.topicId).toBe('x');
  });
});

describe('graph algorithms', () => {
  it('finds no cycle in a DAG and orders prerequisites first', () => {
    const g = fixtureGraph();
    const ids = g.topics.map((t) => t.id);
    expect(findPrereqCycle(ids, g.edges)).toBeNull();
    const order = topologicalOrder(ids, g.edges);
    for (const e of g.edges.filter((x) => x.type === 'prereq')) {
      expect(order.indexOf(e.from)).toBeLessThan(order.indexOf(e.to));
    }
  });

  it('returns the cycle path when there is one', () => {
    const g = fixtureGraph();
    g.edges.push(...prereqs('a', 'e'));
    const cycle = findPrereqCycle(
      g.topics.map((t) => t.id),
      g.edges,
    );
    expect(cycle).not.toBeNull();
    expect(cycle![0]).toBe(cycle![cycle!.length - 1]);
    expect(new Set(cycle)).toContain('a');
    expect(new Set(cycle)).toContain('e');
    expect(() => topologicalOrder(g.topics.map((t) => t.id), g.edges)).toThrow(/cycle/);
  });

  it('computes undirected hop distances over every edge type', () => {
    const index = buildIndex(fixtureGraph());
    const d = hopDistances(index, ['a']);
    expect(d.get('a')).toBe(0);
    expect(d.get('b')).toBe(1);
    expect(d.get('f')).toBe(1); // via the bridge
    expect(d.get('c')).toBe(2);
    expect(d.get('e')).toBe(2); // a -> d -> e
  });
});

describe('validateGraph', () => {
  const roots = new Set(['a', 'f']);

  it('accepts the fixture graph', () => {
    expect(validateGraph(fixtureGraph(), { roots })).toEqual([]);
  });

  it('flags a prerequisite cycle', () => {
    const g = fixtureGraph();
    g.edges.push(...prereqs('a', 'e'));
    expect(codes(validateGraph(g))).toContain('cycle');
  });

  it('flags unknown references and self edges', () => {
    const g = fixtureGraph();
    g.edges.push(...prereqs('b', 'ghost'), { from: 'c', to: 'c', type: 'helpful' });
    const found = codes(validateGraph(g));
    expect(found).toContain('bad-ref');
    expect(found).toContain('self-edge');
  });

  it('flags orphans and undeclared roots', () => {
    const g = fixtureGraph();
    g.topics.push(topic('lonely', 'c2'));
    const issues = validateGraph(g, { roots });
    expect(issues.filter((i) => i.topicId === 'lonely').map((i) => i.code).sort()).toEqual(['orphan', 'root-flag']);
  });

  it('flags a root that has prerequisites', () => {
    const issues = validateGraph(fixtureGraph(), { roots: new Set(['a', 'f', 'b']) });
    expect(issues.map((i) => `${i.code}:${i.topicId}`)).toEqual(['root-flag:b']);
  });

  it('flags duplicate ids and duplicate edges', () => {
    const g = fixtureGraph();
    g.topics.push(topic('a', 'm1'));
    g.edges.push(...prereqs('d', 'a'));
    const found = codes(validateGraph(g));
    expect(found).toContain('duplicate-id');
    expect(found).toContain('duplicate-edge');
  });

  it('requires bridges to cross domains', () => {
    const g = fixtureGraph();
    g.edges.push({ from: 'c', to: 'e', type: 'bridge' });
    expect(codes(validateGraph(g))).toContain('bridge-same-domain');
  });

  it('enforces three complete levels and plausible hours', () => {
    const g = fixtureGraph();
    g.topics[0] = topic('a', 'm1', { levels: levels([4, 3, 6]) }); // L1 over 3 h
    g.topics[1] = topic('b', 'm1', { levels: levels().slice(0, 2) }); // only two levels
    g.topics[2] = topic('c', 'c1', {
      levels: levels().map((l) => ({ ...l, objectives: ['only', 'two'] })),
    });
    g.topics[3] = topic('d', 'c1', { summary: ' ' });
    const issues = validateGraph(g);
    const of = (id: string) => issues.filter((i) => i.topicId === id).map((i) => i.code);
    expect(of('a')).toEqual(['hours']);
    expect(of('b')).toEqual(['levels']);
    expect(of('c')).toEqual(['levels', 'levels', 'levels']);
    expect(of('d')).toEqual(['incomplete']);
    expect(hasErrors(issues)).toBe(true);
  });

  it('skips completeness checks for declared stubs but still checks structure', () => {
    const g = fixtureGraph();
    g.topics[1] = topic('b', 'm1', { summary: '', levels: [] });
    expect(validateGraph(g, { stubs: new Set(['b']) })).toEqual([]);
    expect(codes(validateGraph(g))).toContain('incomplete');
  });
});
