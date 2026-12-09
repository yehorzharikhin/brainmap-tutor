import { z } from 'zod';
import { EvidenceSchema, LevelSchema, MasteryLevelSchema, Slug } from './schema';

export const FsrsRatingSchema = z.enum(['again', 'hard', 'good', 'easy']);
export type FsrsRating = z.infer<typeof FsrsRatingSchema>;

export const SessionTypeSchema = z.enum([
  'learn',
  'review',
  'quiz',
  'calibrate',
  'know',
  'teach-back',
  'mock',
  'project',
  'capture',
]);

/**
 * What the tutor reports at the end of a session. Everything except the topic,
 * the type and the resulting level is optional, so a short session stays short.
 */
export const SessionPayloadSchema = z.object({
  topicId: Slug,
  type: SessionTypeSchema,
  minutes: z.number().min(0).max(720).default(0),
  targetLevel: LevelSchema.optional(),
  levelAfter: MasteryLevelSchema,
  untested: z
    .boolean()
    .optional()
    .describe('True when the session showed too little to judge a level (it ended before the learner answered enough): the level, how it is known and its memory card stay as they were, and levelAfter is ignored.'),
  /** How recall went, judged by the tutor from performance. */
  fsrsRating: FsrsRatingSchema.optional(),
  objectivesMet: z.array(z.string()).default([]),
  struggles: z.array(z.string()).default([]),
  misconceptions: z.array(z.string()).default([]),
  /** Earlier misconceptions (by their text) that this session cleared up. */
  resolvedMisconceptions: z.array(z.string()).default([]),
  prereqCalibrations: z
    .array(z.object({ topicId: Slug, level: MasteryLevelSchema, evidence: EvidenceSchema.default('verified') }))
    .default([]),
  newTopics: z
    .array(
      z.object({
        title: z.string().min(2),
        cluster: z.string(),
        prereqs: z.array(z.object({ id: Slug, requiredLevel: LevelSchema.optional() })).default([]),
      }),
    )
    .default([]),
  inbox: z.array(z.string()).default([]),
  /** Observations about how the learner learns, kept for every later session. */
  styleNotes: z.array(z.string()).default([]),
  /** Kinds of explanation used before the mastery gate (worked-example, analogy, visual, ...). */
  styleTags: z.array(z.string()).default([]),
  /** The learner's own one-line answer to "what worked, what didn't?". */
  rating: z.string().optional(),
  summary: z.string().default(''),
  nextSteps: z.array(z.string()).default([]),
  vizIds: z.array(z.string()).default([]),
});
export type SessionPayload = z.infer<typeof SessionPayloadSchema>;

/**
 * Finds a session payload in free text: a fenced json block or a bare object
 * that names a topic. Used when a result is pasted back from another chat.
 */
export function extractSessionPayload(text: string): SessionPayload | null {
  const candidates: string[] = [];
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(match[1]!);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = SessionPayloadSchema.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // Not JSON; try the next candidate.
    }
  }
  return null;
}

/**
 * Evidence of real work reported from outside Brain (a merged pull request, a
 * finished project). Version 1 of the contract documented in docs/integrations.md.
 */
export const EvidenceEventSchema = z.object({
  source: z.string().min(1),
  kind: z.enum(['commit', 'pr', 'review', 'issue', 'project']),
  url: z.string().url(),
  title: z.string().min(1),
  summary: z.string().default(''),
  repo: z.string().default(''),
  mergedAt: z.string().nullable().default(null),
  /** Rough size of the work, 0..1. */
  impact: z.number().min(0).max(1).optional(),
  /** Topics the work exercised, when the sender knows them. */
  topics: z.array(Slug).default([]),
  levelsSuggested: z.array(z.object({ topicId: Slug, level: LevelSchema })).default([]),
});
export type EvidenceEvent = z.infer<typeof EvidenceEventSchema>;
