import { z } from 'zod';
import { MasteryLevelSchema, type GraphData, type Mastery, type MasteryLevel } from './schema';

/**
 * Starting estimates of what the learner knows, plus how interested they are.
 * This file is personal: it lives in the private directory, never in the seed.
 */
export const PriorsSchema = z.object({
  /**
   * cluster id -> level, or [low, high] when the learner knows the core of a
   * cluster better than its advanced end.
   */
  clusters: z
    .record(z.string(), z.union([MasteryLevelSchema, z.tuple([MasteryLevelSchema, MasteryLevelSchema])]))
    .default({}),
  /** topic id -> level; overrides the cluster value. */
  topics: z.record(z.string(), MasteryLevelSchema).default({}),
  interest: z
    .object({
      default: z.number().min(0).max(1).default(0.5),
      domains: z.record(z.string(), z.number().min(0).max(1)).default({}),
      clusters: z.record(z.string(), z.number().min(0).max(1)).default({}),
      topics: z.record(z.string(), z.number().min(0).max(1)).default({}),
    })
    .default({ default: 0.5, domains: {}, clusters: {}, topics: {} }),
});
export type Priors = z.infer<typeof PriorsSchema>;

export interface AppliedPriors {
  mastery: Mastery[];
  /** topic id -> interest weight */
  interest: Map<string, number>;
}

/**
 * Spreads cluster-level priors over topics. Everything produced is marked
 * `estimated`, with lower confidence for ranges and for advanced topics.
 *
 * - single level L: core topics get L, advanced topics get L - 1
 * - range [low, high]: core topics get high, advanced topics get low
 */
export function applyPriors(graph: GraphData, priors: Priors): AppliedPriors {
  const clusterDomain = new Map(graph.clusters.map((c) => [c.id, c.domainId]));
  const mastery: Mastery[] = [];
  const interest = new Map<string, number>();

  for (const topic of graph.topics) {
    const advanced = topic.tier === 'advanced';
    const clusterPrior = priors.clusters[topic.clusterId];
    const override = priors.topics[topic.id];

    let level: MasteryLevel = 0;
    let confidence = 0.5;
    if (override !== undefined) {
      level = override;
      confidence = 0.6;
    } else if (Array.isArray(clusterPrior)) {
      const low = Math.min(clusterPrior[0], clusterPrior[1]) as MasteryLevel;
      const high = Math.max(clusterPrior[0], clusterPrior[1]) as MasteryLevel;
      level = advanced ? low : high;
      confidence = advanced ? 0.4 : 0.5;
    } else if (clusterPrior !== undefined) {
      level = (advanced ? Math.max(0, clusterPrior - 1) : clusterPrior) as MasteryLevel;
      confidence = advanced ? 0.45 : 0.6;
    }
    mastery.push({ topicId: topic.id, level, evidence: 'estimated', confidence, fsrs: null });

    const domainId = clusterDomain.get(topic.clusterId);
    interest.set(
      topic.id,
      priors.interest.topics[topic.id] ??
        priors.interest.clusters[topic.clusterId] ??
        (domainId !== undefined ? priors.interest.domains[domainId] : undefined) ??
        priors.interest.default,
    );
  }
  return { mastery, interest };
}
