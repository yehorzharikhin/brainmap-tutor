import { z } from 'zod';
import {
  Slug,
  TopicKindSchema,
  TopicTierSchema,
  type Edge,
  type GraphData,
  type Level,
  type LevelDef,
  type Topic,
} from './schema';
import type { Issue } from './validate';

/**
 * Seed file format (YAML). One `_domain.yaml` per domain directory and one file
 * per cluster. Parsing is deliberately lenient so unfinished files still load;
 * `validateGraph` is what enforces completeness.
 */
export const SeedDomainFileSchema = z.object({
  id: Slug,
  name: z.string().min(1),
  hue: z.number().min(0).max(360),
  description: z.string().default(''),
  order: z.number().default(0),
  /** Cluster ids in display order; clusters not listed follow alphabetically. */
  clusters: z.array(z.string()).default([]),
});
export type SeedDomainFile = z.infer<typeof SeedDomainFileSchema>;

const LooseLevelSchema = z.object({
  objectives: z.array(z.string()).default([]),
  checkQuestions: z.array(z.string()).default([]),
  estHours: z.number().default(0),
});

export const SeedTopicSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  kind: TopicKindSchema.default('concept'),
  tier: TopicTierSchema.default('core'),
  /** True when the topic has no prerequisites on purpose. */
  root: z.boolean().default(false),
  summary: z.string().nullable().default(''),
  tags: z.array(z.string()).nullable().default([]),
  /** Shorthand strings, see `parsePrereq`. */
  prereqs: z.array(z.string()).nullable().default([]),
  /** Topics that help with this one but never block it. */
  helpful: z.array(z.string()).nullable().default([]),
  /** Topics this one is applied in. */
  appliesTo: z.array(z.string()).nullable().default([]),
  /** Cross-domain connections. */
  bridges: z.array(z.string()).nullable().default([]),
  levels: z.array(LooseLevelSchema).nullable().default([]),
});

export const SeedClusterFileSchema = z.object({
  cluster: Slug,
  name: z.string().min(1),
  domain: Slug,
  description: z.string().nullable().default(''),
  topics: z.array(SeedTopicSchema),
});
export type SeedClusterFile = z.infer<typeof SeedClusterFileSchema>;

export interface PrereqRequirement {
  id: string;
  requiredLevel: Level;
  targetLevel: Level;
}

const PREREQ_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:@([123]))?(?:>([123]))?$/;

/**
 * Prerequisite shorthand:
 * - `id`      Basics (1) before starting, Solid (2) before going past Basics.
 * - `id@R`    level R before starting.
 * - `id@R>T`  level R before starting level T of this topic.
 */
export function parsePrereq(spec: string): PrereqRequirement[] {
  const m = PREREQ_RE.exec(spec.trim());
  if (!m) throw new Error(`bad prerequisite "${spec}" (expected id, id@R or id@R>T)`);
  const id = m[1]!;
  if (m[2] === undefined && m[3] === undefined) {
    return [
      { id, requiredLevel: 1, targetLevel: 1 },
      { id, requiredLevel: 2, targetLevel: 2 },
    ];
  }
  const requiredLevel = Number(m[2] ?? 1) as Level;
  const targetLevel = Number(m[3] ?? 1) as Level;
  return [{ id, requiredLevel, targetLevel }];
}

export interface NormalizedSeed {
  graph: GraphData;
  /** Topics flagged `root: true`. */
  roots: Set<string>;
  /** Topics with no summary or no level definitions yet. */
  stubs: Set<string>;
  /** Problems found while normalizing (bad shorthand and the like). */
  issues: Issue[];
}

/** Turns parsed seed files into a flat graph with explicit edges. */
export function normalizeSeed(domains: SeedDomainFile[], clusters: SeedClusterFile[]): NormalizedSeed {
  const issues: Issue[] = [];
  const roots = new Set<string>();
  const stubs = new Set<string>();
  const topics: Topic[] = [];
  const edges: Edge[] = [];
  const bridgeKeys = new Set<string>();

  const sortedDomains = [...domains].sort((a, b) => a.order - b.order);
  const domainOrder = new Map(sortedDomains.map((d, i) => [d.id, i]));
  const clusterOrder = new Map<string, number>();
  for (const d of sortedDomains) d.clusters.forEach((id, i) => clusterOrder.set(id, i));
  const sortedClusters = [...clusters].sort(
    (a, b) =>
      (domainOrder.get(a.domain) ?? Infinity) - (domainOrder.get(b.domain) ?? Infinity) ||
      (clusterOrder.get(a.cluster) ?? Infinity) - (clusterOrder.get(b.cluster) ?? Infinity) ||
      a.cluster.localeCompare(b.cluster),
  );

  for (const file of sortedClusters) {
    for (const t of file.topics) {
      const levels = (t.levels ?? []) as LevelDef[];
      const summary = t.summary ?? '';
      if (levels.length === 0 || !summary.trim()) stubs.add(t.id);
      if (t.root) roots.add(t.id);
      topics.push({
        id: t.id,
        title: t.title,
        clusterId: file.cluster,
        summary,
        kind: t.kind,
        tier: t.tier,
        levels,
        tags: t.tags ?? [],
        interestWeight: 0.5,
        createdBy: 'seed',
      });

      for (const spec of t.prereqs ?? []) {
        try {
          for (const req of parsePrereq(spec)) {
            edges.push({
              from: req.id,
              to: t.id,
              type: 'prereq',
              requiredLevel: req.requiredLevel,
              targetLevel: req.targetLevel,
            });
          }
        } catch (e) {
          issues.push({
            severity: 'error',
            code: 'bad-ref',
            message: `topic "${t.id}": ${(e as Error).message}`,
            topicId: t.id,
            clusterId: file.cluster,
          });
        }
      }
      for (const from of t.helpful ?? []) edges.push({ from, to: t.id, type: 'helpful' });
      for (const to of t.appliesTo ?? []) edges.push({ from: t.id, to, type: 'appliesTo' });
      for (const other of t.bridges ?? []) {
        // Bridges are undirected: keep one edge per pair even if both sides list it.
        const key = [t.id, other].sort().join('|');
        if (bridgeKeys.has(key)) continue;
        bridgeKeys.add(key);
        edges.push({ from: t.id, to: other, type: 'bridge' });
      }
    }
  }

  return {
    graph: {
      domains: sortedDomains.map(({ order: _order, clusters: _clusters, ...d }) => d),
      clusters: sortedClusters.map((c) => ({
        id: c.cluster,
        domainId: c.domain,
        name: c.name,
        description: c.description ?? '',
      })),
      topics,
      edges,
    },
    roots,
    stubs,
    issues,
  };
}
