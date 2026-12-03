import { describe, expect, it } from 'vitest';
import { foundationLayers, type LayerEdge } from '../src/foundations';

/** A bare prerequisite, as the seed stores it: Basics before Basics, Working before Working. */
const bare = (from: string, to: string): LayerEdge[] => [
  { from, to, requiredLevel: 1, targetLevel: 1 },
  { from, to, requiredLevel: 2, targetLevel: 2 },
];

const run = (edges: LayerEdge[], levels: Record<string, number>, extra: { roots?: string[]; fading?: string[]; maxDepth?: number; perTopic?: number; limit?: number } = {}) =>
  foundationLayers({
    roots: extra.roots ?? ['root'],
    edges,
    level: (id) => levels[id] ?? 0,
    fading: (id) => (extra.fading ?? []).includes(id),
    maxDepth: extra.maxDepth,
    perTopic: extra.perTopic,
    limit: extra.limit,
  });

describe('foundation layers (S-225)', () => {
  it('walks prerequisites of prerequisites through weak topics, each tied to the one it supports', () => {
    const edges = [...bare('a', 'root'), ...bare('b', 'a'), ...bare('c', 'b'), ...bare('d', 'c')];
    expect(run(edges, {})).toMatchObject([
      { topicId: 'a', depth: 1, supports: 'root', needLevel: 1 },
      { topicId: 'b', depth: 2, supports: 'a', needLevel: 1 },
      { topicId: 'c', depth: 3, supports: 'b', needLevel: 1 },
    ]);
  });

  it('stops at a prerequisite that is already held well enough', () => {
    const edges = [...bare('a', 'root'), ...bare('b', 'a'), ...bare('c', 'root')];
    const layers = run(edges, { a: 1, c: 0 });
    expect(layers.map((l) => l.topicId)).toEqual(['c']);
  });

  it('asks for the level the topic above needs next', () => {
    // root holds Basics and needs Working next, so its prerequisite must hold Working too.
    const edges = [...bare('a', 'root'), ...bare('b', 'a')];
    const layers = run(edges, { root: 1, a: 1, b: 1 });
    expect(layers).toMatchObject([
      { topicId: 'a', depth: 1, supports: 'root', needLevel: 2 },
      { topicId: 'b', depth: 2, supports: 'a', needLevel: 2 },
    ]);
  });

  it('ignores lines for a level the topic above does not need yet', () => {
    const edges: LayerEdge[] = [{ from: 'a', to: 'root', requiredLevel: 2, targetLevel: 3 }];
    expect(run(edges, { a: 0 })).toEqual([]);
  });

  it('follows a fading prerequisite even when its level is enough', () => {
    const edges = [...bare('a', 'root'), ...bare('b', 'root')];
    const layers = run(edges, { a: 2, b: 2 }, { fading: ['b'] });
    expect(layers).toMatchObject([{ topicId: 'b', depth: 1, supports: 'root', needLevel: 2 }]);
  });

  it('never repeats a root or a topic already placed, and keeps the shallowest place', () => {
    const edges = [...bare('a', 'root'), ...bare('b', 'root'), ...bare('b', 'a'), ...bare('root2', 'a')];
    const layers = run(edges, {}, { roots: ['root', 'root2'] });
    expect(layers.map((l) => [l.topicId, l.depth])).toEqual([
      ['a', 1],
      ['b', 1],
    ]);
  });

  it('takes the weakest few per topic and caps the whole set', () => {
    const edges = ['p1', 'p2', 'p3', 'p4'].flatMap((p) => bare(p, 'root'));
    const levels = { root: 1, p1: 1, p2: 0, p3: 1, p4: 0 };
    expect(run(edges, levels, { perTopic: 2 }).map((l) => l.topicId)).toEqual(['p2', 'p4']);
    expect(run(edges, levels, { limit: 1 }).map((l) => l.topicId)).toEqual(['p2']);
  });

  it('survives a loop', () => {
    const edges = [...bare('a', 'root'), ...bare('b', 'a'), ...bare('a', 'b')];
    expect(run(edges, {}).map((l) => l.topicId)).toEqual(['a', 'b']);
  });

  it('with weakOnly false it also walks firm prerequisites, the weak first, and says which is which', () => {
    const edges = [
      { from: 'firm', to: 'root', requiredLevel: 1, targetLevel: 1 },
      { from: 'weak', to: 'root', requiredLevel: 2, targetLevel: 1 },
    ];
    const layers = foundationLayers({ roots: ['root'], edges, level: (id) => ({ root: 0, firm: 3, weak: 0 })[id] ?? 0, fading: () => false, weakOnly: false });
    expect(layers.map((l) => [l.topicId, l.weak])).toEqual([
      ['weak', true],
      ['firm', false],
    ]);
    expect(foundationLayers({ roots: ['root'], edges, level: (id) => ({ root: 0, firm: 3, weak: 0 })[id] ?? 0, fading: () => false }).map((l) => l.topicId)).toEqual(['weak']);
  });
});
