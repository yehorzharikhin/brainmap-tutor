import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasErrors, normalizeSeed, validateGraph } from '../src';
import { loadSeedDir } from '../src/node';

// The shipped seed must always be complete and structurally sound.
describe('seed graph', () => {
  const loaded = loadSeedDir(resolve(import.meta.dirname, '../../seed'));
  const normalized = normalizeSeed(loaded.domains, loaded.clusters);
  const { graph } = normalized;

  it('loads every file', () => {
    expect(loaded.errors).toEqual([]);
    expect(graph.domains).toHaveLength(9);
  });

  it('has 600 to 900 topics, deepest in mathematics and computer science', () => {
    expect(graph.topics.length).toBeGreaterThanOrEqual(600);
    expect(graph.topics.length).toBeLessThanOrEqual(900);
    const clusterDomain = new Map(graph.clusters.map((c) => [c.id, c.domainId]));
    const count = (domain: string) => graph.topics.filter((t) => clusterDomain.get(t.clusterId) === domain).length;
    for (const other of ['ai', 'engineering', 'economics', 'science', 'business', 'human', 'life']) {
      expect(count('math')).toBeGreaterThan(count(other));
      expect(count('cs')).toBeGreaterThan(count(other));
    }
  });

  it('passes validation: no cycles, no orphans, three complete levels, plausible hours', () => {
    const issues = [...normalized.issues, ...validateGraph(graph, { roots: normalized.roots })];
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(hasErrors(issues)).toBe(false);
    expect(normalized.stubs.size).toBe(0);
  });

  it('connects domains generously', () => {
    const bridges = graph.edges.filter((e) => e.type === 'bridge').length;
    expect(bridges).toBeGreaterThan(graph.topics.length / 4);
  });
});
