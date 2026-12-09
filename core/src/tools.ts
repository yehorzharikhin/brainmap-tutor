import { z } from 'zod';
import { MapChangeSchema } from './mapchange';
import { VISUAL_KINDS, VISUAL_VERDICTS } from './visuals';
import { EvidenceEventSchema, LevelDefSchema, LevelSchema, MasteryLevelSchema, ProjectMetaSchema, SessionPayloadSchema, SessionTypeSchema } from './index';

/**
 * The tutor's tool contract (ADR 0003, 0008): one list of tools, used by the
 * MCP server (Claude Code) and by the in-app tutor's function calling. Each
 * tool is a thin call to the local Brain server through a `BrainPort`, so both
 * paths share validation, Undo and the live push to the app.
 */
export interface BrainPort {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  put<T = unknown>(path: string, body: unknown): Promise<T>;
  /** Keeps a session alive while the tutor runs (heartbeat). */
  watch?(sessionId: string): void;
  unwatch?(): void;
}

export interface ToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  readOnly: boolean;
  /** Offered to the in-app tutor. Maintenance tools (tuning, evidence import) stay MCP-only to keep prompts small. */
  inApp: boolean;
  run(args: Record<string, unknown>, brain: BrainPort): Promise<unknown>;
}

const LEVELS = '0 New, 1 Basics, 2 Solid, 3 Mastered';
const enc = encodeURIComponent;
const MCP_ONLY = new Set(['get_tuning_data', 'mark_tuned', 'ingest_evidence', 'get_goal_path', 'add_resources']);

interface Ranked {
  topicId: string;
  title: string;
  clusterName: string;
  domainName: string;
  targetLevel: number;
  hours: number;
  reasons: string[];
  unlocks?: string[];
  kind?: string;
}

const brief = (item: Ranked) => ({
  topicId: item.topicId,
  title: item.title,
  where: `${item.domainName} / ${item.clusterName}`,
  ...(item.kind === 'review' ? { action: 'review' } : { action: 'learn', toLevel: item.targetLevel }),
  hours: Number(item.hours.toFixed(1)),
  why: item.reasons,
});

/** Every tool the tutor uses, in a stable order. */
export function brainTools(): ToolDef[] {
  const list: ToolDef[] = [];
  const tool = <Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: Shape,
    run: (args: z.infer<z.ZodObject<Shape>>, brain: BrainPort) => Promise<unknown>,
    readOnly = false,
  ) => {
    list.push({
      name,
      description,
      shape,
      readOnly,
      inApp: !MCP_ONLY.has(name),
      run: (args, port) => run(args as z.infer<z.ZodObject<Shape>>, port),
    });
  };

  // ----- reading -----

  tool(
    'get_today',
    "The learner's daily card: reviews that are due, suggested topics with reasons, streak, focused minutes, inbox count, and a session in progress if there is one.",
    {},
    async (_, brain) => {
      const today = await brain.get<{
        date: string;
        items: Ranked[];
        more: Ranked[];
        readyCount: number;
        streak: number;
        time: unknown;
        inboxCount: number;
        session: unknown;
        goals: unknown;
      }>('/api/today');
      return {
        date: today.date,
        card: today.items.map(brief),
        alsoReady: today.more.slice(0, 6).map(brief),
        readyCount: today.readyCount,
        streak: today.streak,
        time: today.time,
        inboxCount: today.inboxCount,
        sessionInProgress: today.session,
        goals: today.goals,
      };
    },
    true,
  );

  tool(
    'get_frontier',
    'Topics that are ready to learn now, ranked, each with the reasons it is recommended. Optionally limited to one domain or one goal.',
    { limit: z.number().int().min(1).max(50).default(10), domain: z.string().optional(), goal: z.string().optional() },
    async ({ limit, domain, goal }, brain) => {
      const query = new URLSearchParams({ limit: String(limit), ...(domain ? { domain } : {}), ...(goal ? { goal } : {}) });
      return (await brain.get<Ranked[]>(`/api/frontier?${query}`)).map(brief);
    },
    true,
  );

  tool(
    'search_topics',
    'Finds topics by title, id, tag, cluster or summary. Use it to turn what the learner said into a topic id.',
    { query: z.string().min(1) },
    ({ query }, brain) => brain.get(`/api/search?q=${enc(query)}`),
    true,
  );

  tool(
    'get_topic_context',
    `Everything needed to teach or test one topic: its three level definitions (objectives, check questions), the learner's level and evidence, prerequisites with the learner's levels, which prerequisite levels are only estimates, past misconceptions, recent sessions and the minutes spent in all, a notes excerpt, resources, and how this learner learns (style and saved preferences). Call it before any session. Levels: ${LEVELS}.`,
    { topicId: z.string() },
    ({ topicId }, brain) => brain.get(`/api/topics/${enc(topicId)}/context`),
    true,
  );

  tool(
    'get_goal_path',
    'The ordered list of what is still needed for one goal, with hours remaining.',
    { goalId: z.string() },
    ({ goalId }, brain) => brain.get(`/api/goals/${enc(goalId)}/path`),
    true,
  );

  // ----- sessions -----

  tool(
    'start_session',
    'Opens a session on a topic: the timer starts and the app shows that a session is in progress. Call it once, right after get_topic_context.',
    { topicId: z.string(), type: SessionTypeSchema.default('learn'), targetLevel: LevelSchema.optional() },
    async (args, brain) => {
      const session = await brain.post<{ sessionId: string }>('/api/sessions/start', args);
      brain.watch?.(session.sessionId);
      return session;
    },
  );

  tool(
    'record_session',
    `Writes the result of a session and applies it at once: the level reached, calibrated prerequisites, misconceptions, inbox items, suggested topics and observations about how the learner learns. The app shows a toast with Undo. Returns what changed and which topics it unlocked. levelAfter is the level the learner actually demonstrated (${LEVELS}), never a courtesy; when the session ended before the learner showed enough to tell, pass untested: true with their current level, and nothing about the level changes. fsrsRating reflects recall quality: instant and correct is easy, correct is good, effortful or partial is hard, missed is again.`,
    {
      ...SessionPayloadSchema.shape,
      note: z
        .string()
        .optional()
        .describe("The session's part of the topic's note (the cheat sheet), appended in the same step: one Undo then takes back the result and the note. Leave out when the session adds nothing to the note."),
    },
    async (payload, brain) => {
      const result = await brain.post('/api/sessions/record', payload);
      brain.unwatch?.();
      return result;
    },
  );

  tool(
    'set_mastery',
    `Sets a topic's level directly (${LEVELS}). Use "verified" only after the learner answered check questions correctly, "self" when they simply say they know it, "inferred" when it follows from other evidence.`,
    { topicId: z.string(), level: MasteryLevelSchema, evidence: z.enum(['self', 'verified', 'inferred']).default('self') },
    ({ topicId, level, evidence }, brain) => brain.post(`/api/topics/${enc(topicId)}/mastery`, { level, evidence }),
  );

  // ----- writing things down -----

  tool(
    'save_note',
    "Writes the topic's note in the learner's vault (Markdown). Follow the lecture-notes template: Key ideas, Formulas, Worked example, Common mistakes. Append by default; replace only when rewriting the whole note.",
    { topicId: z.string(), markdown: z.string().min(1), mode: z.enum(['append', 'replace']).default('append') },
    ({ topicId, markdown, mode }, brain) => brain.put(`/api/topics/${enc(topicId)}/note`, { markdown, mode }),
  );

  tool(
    'add_inbox',
    'Parks a question or curiosity for later, so the session can stay on track.',
    { text: z.string().min(1), topicGuess: z.string().optional() },
    (args, brain) => brain.post('/api/inbox', args),
  );

  tool(
    'save_feedback',
    'Saves a preference about how the learner wants to be taught ("shorter explanations", "more concrete examples", "slow down"). Every later session starts with it. Call it whenever the learner comments on the teaching.',
    { text: z.string().min(2), scope: z.enum(['feedback', 'rating']).default('feedback') },
    ({ text, scope }, brain) => brain.post('/api/profile/preferences', { text, source: scope }),
  );

  tool(
    'rate_visual',
    "Records the learner's verdict on a visual you showed (helped, didn't help, too much, too simple), when they say it in words. The app's rating line under each visual records it too; later visuals follow these ratings.",
    {
      kind: z.enum(VISUAL_KINDS),
      verdict: z.enum(VISUAL_VERDICTS),
      topicId: z.string().optional(),
    },
    ({ kind, verdict, topicId }, brain) => brain.post('/api/visuals/feedback', { kind, verdict, topicId }),
  );

  tool(
    'update_profile',
    'Saves observations about how the learner learns best, noticed during a session (not said by them outright).',
    { learningStyleNotes: z.array(z.string().min(2)).min(1).max(8) },
    async ({ learningStyleNotes }, brain) => {
      let saved = 0;
      for (const text of learningStyleNotes) {
        const res = await brain.post<{ preference: unknown }>('/api/profile/preferences', { text, source: 'session' });
        if (res.preference) saved++;
      }
      return { ok: true, saved };
    },
  );

  tool(
    'add_resources',
    'Attaches learning resources to a topic. Only add links that were opened and checked in this session.',
    {
      topicId: z.string(),
      resources: z
        .array(
          z.object({
            level: LevelSchema.optional(),
            kind: z.enum(['video', 'text', 'book-chapter', 'course', 'problems', 'paper', 'tool']),
            title: z.string().min(1),
            url: z.string().url(),
            author: z.string().optional(),
            minutes: z.number().positive().optional(),
          }),
        )
        .min(1)
        .max(12),
    },
    ({ topicId, resources }, brain) => brain.post(`/api/topics/${enc(topicId)}/resources`, { resources }),
  );

  // ----- memory and calibration -----

  tool(
    'get_reviews',
    'Topics whose memory has slipped (recall below 90%), most forgotten first, with recall, days overdue and state (due, rusty, faded).',
    { limit: z.number().int().min(1).max(50).default(10) },
    ({ limit }, brain) => brain.get(`/api/reviews?limit=${limit}`),
    true,
  );

  tool(
    'get_calibration_set',
    "A cluster's topics in the order to check them (foundations first), with the learner's current level, evidence and the check questions for each level. Pass a cluster id, or a topic id to get its cluster.",
    { target: z.string() },
    ({ target }, brain) => brain.get(`/api/calibration/${enc(target)}?questions=1`),
    true,
  );

  tool(
    'rate_topics',
    `Sets several levels in one undoable step (${LEVELS}). Use "verified" for levels shown in a calibration probe, "self" for what the learner says. Verified levels at Solid or above also raise the prerequisites they imply (as inferred); a lower level makes guesses that rest on it less certain.`,
    {
      entries: z.array(z.object({ topicId: z.string(), level: MasteryLevelSchema })).min(1).max(200),
      evidence: z.enum(['self', 'verified']).default('verified'),
      where: z.string().optional().describe('Cluster name, for the undo label.'),
    },
    (args, brain) => brain.post('/api/calibration', args),
  );

  tool(
    'get_foundations',
    'Load-bearing gaps: weak or fading topics that hold back the most others, weighted towards goals. At most ten.',
    {},
    (_, brain) => brain.get('/api/foundations'),
    true,
  );

  tool(
    'get_tuning_data',
    'What /tune works from: the learner\'s saved preferences, and recent sessions with ratings, struggles, observations and what the learner said about them.',
    {},
    (_, brain) => brain.get('/api/tune'),
    true,
  );

  tool('mark_tuned', 'Records that the skills were just tuned, which resets the "time to tune" nudge.', {}, (_, brain) => brain.post('/api/tune/done'));

  // ----- changing the graph -----

  const levels = z.array(LevelDefSchema).length(3).describe('Exactly three levels (Basics, Solid, Mastered), each with 3 to 5 objectives, 2 to 4 check questions and estHours.');

  tool(
    'add_topics',
    'Adds new topics to the graph, with prerequisites (existing topic ids, or titles of other topics in the same call). Refused when it would create a cycle. A topic of kind "project" may carry project details; it stays locked until its prerequisites are met.',
    {
      topics: z
        .array(
          z.object({
            title: z.string().min(2).max(120),
            clusterId: z.string(),
            summary: z.string().optional(),
            kind: z.enum(['concept', 'skill', 'project']).default('concept'),
            tags: z.array(z.string()).default([]),
            levels: levels.optional(),
            prereqs: z.array(z.object({ id: z.string(), requiredLevel: LevelSchema.optional() })).default([]),
            project: ProjectMetaSchema.optional(),
          }),
        )
        .min(1)
        .max(40),
    },
    (args, brain) => brain.post('/api/topics/batch', args),
  );

  tool(
    'get_course_materials',
    "Reads a course's own materials (syllabus, worksheets) that the learner added: the excerpts that best fit `query` (or the topic), about 6000 characters, never the whole text. Give a topicId of a course topic (the context says when a topic is in a course) or a courseId. Use it when the course's framing, notation or exercises matter.",
    { topicId: z.string().optional(), courseId: z.string().optional(), query: z.string().max(400).optional() },
    async ({ topicId, courseId, query }, brain) => {
      if (!topicId && !courseId) throw new Error('Give a topicId or a courseId.');
      const q = query ? `?query=${enc(query)}` : '';
      return courseId ? brain.get(`/api/courses/${enc(courseId)}/materials${q}`) : brain.get(`/api/topics/${enc(topicId!)}/course-materials${q}`);
    },
    true,
  );

  tool(
    'propose_map_change',
    'Proposes a change to the shape of the map: new domains, clusters and topics (with prerequisites), additions to existing topics (summary, objectives, a starting level, interest), moving a cluster to another domain or a topic to another cluster, renames and prerequisite links. Refer to existing items by id or name, to new ones by their name. Nothing changes yet: the learner sees it as a preview on the map and applies or drops it, with Undo. Prefer it over add_topics for more than a couple of topics, and for any move or rename. Starting levels are guesses: only when the learner said so, never above 2.',
    MapChangeSchema.shape,
    (args, brain) => brain.post('/api/map/proposals', { change: args, origin: 'tutor' }),
  );

  tool(
    'update_topic',
    "Replaces a topic's summary and its three level definitions. Use it before teaching a topic marked as a draft (isDraft), so the session has real objectives and check questions.",
    { topicId: z.string(), summary: z.string().min(1).optional(), levels: levels.optional(), tags: z.array(z.string()).optional() },
    ({ topicId, ...content }, brain) => brain.put(`/api/topics/${enc(topicId)}/content`, content),
  );

  tool(
    'ingest_evidence',
    'Takes evidence of real work from outside Brain (merged pull requests, finished projects). Events that name topics and levels raise those topics as verified, never lower them; the rest wait in the inbox. Returns the changes, which can be undone in the app.',
    { events: z.array(EvidenceEventSchema).min(1).max(200) },
    (args, brain) => brain.post('/api/evidence', args),
  );
  return list;
}

/** Validates arguments against a tool's schema, then runs it. Throws a readable error on bad input. */
export async function runTool(def: ToolDef, args: unknown, brain: BrainPort): Promise<unknown> {
  const parsed = z.object(def.shape).safeParse(args ?? {});
  if (!parsed.success) throw new Error(`Bad arguments for ${def.name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`);
  return def.run(parsed.data as Record<string, unknown>, brain);
}
