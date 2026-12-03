import { z } from 'zod';

/** Lowercase kebab-case identifier used for every domain, cluster, topic and goal. */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const Slug = z.string().regex(SLUG_RE, 'must be a lowercase kebab-case slug');

/** A level a topic can be learned to. 1 = Basics, 2 = Solid, 3 = Mastered. */
export const LevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type Level = z.infer<typeof LevelSchema>;

/** Mastery of a topic: 0 = not learned yet. */
export const MasteryLevelSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type MasteryLevel = z.infer<typeof MasteryLevelSchema>;

export const LEVEL_NAMES = ['New', 'Basics', 'Solid', 'Mastered'] as const;

export const TopicKindSchema = z.enum(['concept', 'skill', 'project', 'goal']);
export type TopicKind = z.infer<typeof TopicKindSchema>;

/** `advanced` topics sit at the hard end of their cluster; used when spreading ranged priors. */
export const TopicTierSchema = z.enum(['core', 'advanced']);
export type TopicTier = z.infer<typeof TopicTierSchema>;

export const CreatedBySchema = z.enum(['seed', 'expand', 'user', 'tutor']);
export type CreatedBy = z.infer<typeof CreatedBySchema>;

export const EdgeTypeSchema = z.enum(['prereq', 'helpful', 'appliesTo', 'bridge']);
export type EdgeType = z.infer<typeof EdgeTypeSchema>;

export const EvidenceSchema = z.enum(['estimated', 'self', 'inferred', 'verified']);
export type Evidence = z.infer<typeof EvidenceSchema>;

export const DomainSchema = z.object({
  id: Slug,
  name: z.string().min(1),
  /** OKLCH hue angle in degrees; the UI derives per-theme colors from it. */
  hue: z.number().min(0).max(360),
  description: z.string().default(''),
});
export type Domain = z.infer<typeof DomainSchema>;

export const ClusterSchema = z.object({
  id: Slug,
  domainId: Slug,
  name: z.string().min(1),
  description: z.string().default(''),
});
export type Cluster = z.infer<typeof ClusterSchema>;

export const LevelDefSchema = z.object({
  objectives: z.array(z.string().min(1)).min(3).max(5),
  checkQuestions: z.array(z.string().min(1)).min(2).max(4),
  /** Hours to get from the previous level to this one, for a typical learner. */
  estHours: z.number().positive(),
});
export type LevelDef = z.infer<typeof LevelDefSchema>;

/** What makes a topic of kind `project` a project. */
export const ProjectMetaSchema = z.object({
  type: z.enum(['mini-project', 'research', 'open-source', 'competition']),
  brief: z.string(),
  why: z.string().default(''),
  deliverables: z.array(z.string()).default([]),
  estHours: z.number().positive().optional(),
  /** Topics the project exercises, with the level it takes them to. */
  exercises: z.array(z.object({ topicId: Slug, level: LevelSchema })).default([]),
  demonstrates: z.string().default(''),
  status: z.enum(['open', 'active', 'done']).default('open'),
  repoUrl: z.string().url().optional(),
});
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

export const TopicSchema = z.object({
  id: Slug,
  title: z.string().min(1),
  clusterId: Slug,
  summary: z.string().min(1),
  kind: TopicKindSchema,
  tier: TopicTierSchema,
  /** Exactly three entries: L1, L2, L3. */
  levels: z.array(LevelDefSchema).length(3),
  tags: z.array(z.string()),
  interestWeight: z.number().min(0).max(1),
  createdBy: CreatedBySchema,
  project: ProjectMetaSchema.nullable().optional(),
});
export type Topic = z.infer<typeof TopicSchema>;

export const EdgeSchema = z.object({
  from: Slug,
  to: Slug,
  type: EdgeTypeSchema,
  /** prereq only: level of `from` needed... */
  requiredLevel: LevelSchema.optional(),
  /** ...before starting this level of `to` (default 1). */
  targetLevel: LevelSchema.optional(),
});
export type Edge = z.infer<typeof EdgeSchema>;

export const FsrsStateSchema = z.object({
  stability: z.number(),
  difficulty: z.number(),
  lastReview: z.string().nullable(),
  due: z.string().nullable(),
  reps: z.number().int(),
  lapses: z.number().int(),
});
export type FsrsState = z.infer<typeof FsrsStateSchema>;

export const MasterySchema = z.object({
  topicId: Slug,
  level: MasteryLevelSchema,
  evidence: EvidenceSchema,
  confidence: z.number().min(0).max(1),
  fsrs: FsrsStateSchema.nullable().default(null),
});
export type Mastery = z.infer<typeof MasterySchema>;

export const GoalSchema = z.object({
  id: Slug,
  title: z.string().min(1),
  targetTopics: z.array(z.object({ topicId: Slug, level: LevelSchema })).min(1),
  deadline: z.string().nullable().default(null),
  /** 0..1; scales how strongly the goal pulls topics up the ranking. */
  priority: z.number().min(0).max(1).default(0.5),
  active: z.boolean().default(true),
});
export type Goal = z.infer<typeof GoalSchema>;

export const RankingWeightsSchema = z.object({
  goal: z.number().min(0),
  unlock: z.number().min(0),
  interest: z.number().min(0),
  bridge: z.number().min(0),
  variety: z.number().min(0),
  /** Per estimated hour. */
  cost: z.number().min(0),
  skip: z.number().min(0),
});
export type RankingWeights = z.infer<typeof RankingWeightsSchema>;

export const DEFAULT_WEIGHTS: RankingWeights = {
  goal: 3,
  unlock: 1,
  interest: 1.5,
  bridge: 0.6,
  variety: 1,
  cost: 0.12,
  skip: 2.5,
};

/** Something learned about how the learner learns, from a session or said outright. */
export const StylePreferenceSchema = z.object({
  id: z.string(),
  text: z.string().min(1),
  source: z.enum(['seed', 'session', 'feedback', 'rating', 'tune']),
  createdAt: z.string(),
  active: z.boolean().default(true),
});
export type StylePreference = z.infer<typeof StylePreferenceSchema>;

export const ProfileSchema = z.object({
  /** Who the learner is, what they know and what they want, in their own words (the onboarding interview). */
  about: z.string().max(4000).default(''),
  learningStyle: z.array(z.string()).default([]),
  learnedPreferences: z.array(StylePreferenceSchema).default([]),
  preferences: z.record(z.string(), z.unknown()).default({}),
  weights: RankingWeightsSchema.default(DEFAULT_WEIGHTS),
  /** Per-domain multiplier applied to estimated hours (1 = typical learner). */
  timeMultipliers: z.record(z.string(), z.number().positive()).default({}),
  dailyXpGoal: z.number().positive().default(45),
});
export type Profile = z.infer<typeof ProfileSchema>;

export interface GraphData {
  domains: Domain[];
  clusters: Cluster[];
  topics: Topic[];
  edges: Edge[];
}
