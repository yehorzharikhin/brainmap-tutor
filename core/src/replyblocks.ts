import { z } from 'zod';
import { MasteryLevelSchema } from './schema';
import { normalizeTitle } from './offmap';
import type { GraphData } from './schema';

/**
 * What the in-app tutor writes back through its reply instead of tool calls
 * (S-73): every tool call is another full model request, so a normal turn is
 * one request and the writes ride along in small fenced blocks the server
 * applies through the same tool definitions (validation, Undo, live updates).
 *
 * - ```brain {"known":[{"topic":"…","level":2}],"remember":"…","next":"…"}```
 *   the learner says they know something (self-reported levels), a lasting
 *   preference about how they learn, the topic to go to next;
 * - ```brain {"step": 2}``` when the learner has shown the current step (S-126), and a ```steps plan
 *   for a level the first time it is taught (`steps.ts`);
 * - ```session {…SessionPayload…}``` and ```note …markdown…``` when a session ends.
 *
 * The learner never sees these blocks (`stripReplyBlocks`).
 */

const TopicRef = z.string().trim().min(1).max(120);

export const ReplyActionsSchema = z.object({
  known: z
    .array(z.object({ topic: TopicRef, level: z.coerce.number().pipe(MasteryLevelSchema) }))
    .max(40)
    .default([]),
  remember: z.string().trim().min(2).max(400).optional().catch(undefined),
  next: TopicRef.optional().catch(undefined),
  /** S-126: the step (1-based, of the level being learned) the learner has just shown they can do. */
  step: z.coerce.number().int().min(1).max(40).optional().catch(undefined),
});
export type ReplyActions = z.infer<typeof ReplyActionsSchema>;

function lastBlock(text: string, lang: string): string | null {
  const blocks = [...text.matchAll(new RegExp('```' + lang + '[ \\t]*\\n([\\s\\S]*?)(?:```|$)', 'g'))];
  const body = blocks.at(-1)?.[1];
  return body === undefined ? null : body.trim();
}

function json(body: string | null): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

/** The ```brain block's actions, or null when there is none or it does not parse. */
export function parseReplyActions(text: string): ReplyActions | null {
  const raw = json(lastBlock(text, 'brain'));
  if (!raw) return null;
  const parsed = ReplyActionsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const a = parsed.data;
  return a.known.length || a.remember || a.next || a.step ? a : null;
}

/** The raw ```session object (validated by the caller against SessionPayloadSchema) and the ```note text. */
export function parseSessionBlocks(text: string): { session: unknown; note: string | null } {
  const note = lastBlock(text, 'note');
  return { session: json(lastBlock(text, 'session')), note: note && note.length > 1 ? note : null };
}

/** A topic reference (id, title or slug-like words) resolved against the map, or null. */
export function resolveTopicRef(ref: string, graph: Pick<GraphData, 'topics'>): string | null {
  const byId = graph.topics.find((t) => t.id === ref);
  if (byId) return byId.id;
  const key = normalizeTitle(ref.replace(/-/g, ' '));
  const hit = graph.topics.find((t) => normalizeTitle(t.title) === key || normalizeTitle(t.id.replace(/-/g, ' ')) === key);
  return hit?.id ?? null;
}

const MACHINE = /\n*```(?:brain|session|note|offmap|steps)[^\n]*\n[\s\S]*?(?:```|$)/g;

/** A reply as the learner reads it: without the blocks meant for the app. */
export function stripReplyBlocks(text: string): string {
  return text.replace(MACHINE, '').trimEnd();
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : typeof v === 'string' && v.trim() ? [v] : undefined);
const levelOf = (v: unknown): 0 | 1 | 2 | 3 | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return n === 0 || n === 1 || n === 2 || n === 3 ? n : undefined;
};

/**
 * A ```session object made to fit SessionPayloadSchema: models write
 * `topic` for `topicId`, free text for an evidence kind, a string for a list.
 * Anything that cannot be mended is left out rather than failing the record.
 */
export function cleanSessionPayload(raw: unknown, resolve: (ref: string) => string | null): Record<string, unknown> {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  if (typeof s.type === 'string' && ['learn', 'review', 'quiz', 'calibrate', 'know'].includes(s.type)) out.type = s.type;
  const minutes = Number(s.minutes);
  if (Number.isFinite(minutes) && minutes >= 0) out.minutes = Math.min(720, minutes);
  const after = levelOf(s.levelAfter);
  if (after !== undefined) out.levelAfter = after;
  const target = levelOf(s.targetLevel);
  if (target) out.targetLevel = target;
  if (typeof s.fsrsRating === 'string' && ['again', 'hard', 'good', 'easy'].includes(s.fsrsRating)) out.fsrsRating = s.fsrsRating;
  for (const key of ['objectivesMet', 'struggles', 'misconceptions', 'resolvedMisconceptions', 'inbox', 'styleNotes', 'styleTags', 'nextSteps']) {
    const list = strings(s[key]);
    if (list?.length) out[key] = list;
  }
  if (typeof s.summary === 'string') out.summary = s.summary;
  if (typeof s.rating === 'string') out.rating = s.rating;
  if (Array.isArray(s.prereqCalibrations)) {
    const calibrations = s.prereqCalibrations.flatMap((c) => {
      const item = c && typeof c === 'object' ? (c as Record<string, unknown>) : {};
      const ref = typeof item.topicId === 'string' ? item.topicId : typeof item.topic === 'string' ? item.topic : null;
      const topicId = ref ? resolve(ref) : null;
      const level = levelOf(item.level);
      if (!topicId || level === undefined) return [];
      const evidence = item.evidence === 'self' || item.evidence === 'inferred' ? item.evidence : 'verified';
      return [{ topicId, level, evidence }];
    });
    if (calibrations.length) out.prereqCalibrations = calibrations;
  }
  return out;
}
