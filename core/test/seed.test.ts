import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

describe('the parsed seed kept between reads', () => {
  const domain = 'id: math\nname: "Mathematics"\nhue: 280\norder: 1\n';
  const cluster = (name: string) => `cluster: m1\nname: "${name}"\ndomain: math\ntopics: []\n`;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const fixture = () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-seed-'));
    mkdirSync(join(dir, 'seed', 'math'), { recursive: true });
    writeFileSync(join(dir, 'seed', 'math', '_domain.yaml'), domain);
    writeFileSync(join(dir, 'seed', 'math', 'm1.yaml'), cluster('First'));
    return { dir, seed: join(dir, 'seed'), kept: join(dir, 'kept', 'parsed.json') };
  };
  const names = (loaded: ReturnType<typeof loadSeedDir>) => loaded.clusters.map((c) => c.name);
  const docs = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { docs: Record<string, { name?: string }> }).docs;

  it('is written at the first read, used at the next, and a changed file is parsed again', () => {
    const { dir, seed, kept } = fixture();
    try {
      expect(names(loadSeedDir(seed, kept))).toEqual(['First']);
      expect(Object.keys(docs(kept)).sort()).toEqual([hash(domain), hash(cluster('First'))].sort());
      // Proof that the next read takes what was kept: a name changed there, not in the seed, is the one read.
      const file = JSON.parse(readFileSync(kept, 'utf8')) as { by: string; docs: Record<string, { name: string }> };
      file.docs[hash(cluster('First'))]!.name = 'Kept';
      writeFileSync(kept, JSON.stringify(file));
      expect(names(loadSeedDir(seed, kept))).toEqual(['Kept']);
      // Without the file's path nothing is kept or used.
      expect(names(loadSeedDir(seed))).toEqual(['First']);
      // Another text is another hash: parsed, and the old parse is dropped.
      writeFileSync(join(seed, 'math', 'm1.yaml'), cluster('Second'));
      expect(names(loadSeedDir(seed, kept))).toEqual(['Second']);
      expect(Object.keys(docs(kept)).sort()).toEqual([hash(domain), hash(cluster('Second'))].sort());
      // A file that is gone leaves the kept ones too.
      rmSync(join(seed, 'math', 'm1.yaml'));
      expect(names(loadSeedDir(seed, kept))).toEqual([]);
      expect(Object.keys(docs(kept))).toEqual([hash(domain)]);
      expect(readdirSync(join(dir, 'kept'))).toEqual(['parsed.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is done without when it cannot be read, was made by another parser, or would not read back the same', () => {
    const { dir, seed, kept } = fixture();
    try {
      mkdirSync(join(dir, 'kept'));
      writeFileSync(kept, '{ not json');
      expect(names(loadSeedDir(seed, kept))).toEqual(['First']);
      const file = JSON.parse(readFileSync(kept, 'utf8')) as { by: string; docs: Record<string, { name: string }> };
      expect(file.by).toMatch(/^yaml@\d/);
      file.by = 'yaml@0';
      file.docs[hash(cluster('First'))]!.name = 'Kept';
      writeFileSync(kept, JSON.stringify(file));
      expect(names(loadSeedDir(seed, kept))).toEqual(['First']);
      expect(docs(kept)[hash(cluster('First'))]!.name).toBe('First');
      // A broken file is reported as before and never kept.
      writeFileSync(join(seed, 'math', 'm1.yaml'), 'cluster: [unclosed');
      const broken = loadSeedDir(seed, kept);
      expect(broken.errors.map((e) => e.message.slice(0, 11))).toEqual(['YAML syntax']);
      expect(Object.keys(docs(kept))).toEqual([hash(domain)]);
      // Infinity has no place in the kept file's format: nothing is written then, and each read parses.
      rmSync(kept);
      writeFileSync(join(seed, 'math', 'm1.yaml'), 'cluster: m1\nname: "First"\ndomain: math\nweight: .inf\ntopics: []\n');
      expect(names(loadSeedDir(seed, kept))).toEqual(['First']);
      expect(existsSync(kept)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
