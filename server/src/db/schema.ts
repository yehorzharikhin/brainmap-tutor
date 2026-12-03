import type {
  CreatedBy,
  EdgeType,
  Evidence,
  FsrsState,
  Goal,
  LevelDef,
  Profile,
  ProjectMeta,
  TopicKind,
  TopicTier,
} from '@brain/core';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const domains = sqliteTable('domains', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  hue: real('hue').notNull(),
  description: text('description').notNull().default(''),
  sort: integer('sort').notNull().default(0),
  /** Set once the learner renames it, so a seed update keeps the new name. */
  edited: integer('edited', { mode: 'boolean' }).notNull().default(false),
});

export const clusters = sqliteTable('clusters', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  sort: integer('sort').notNull().default(0),
  /** Set once the learner renames it or moves it to another domain, so a seed update keeps that. */
  edited: integer('edited', { mode: 'boolean' }).notNull().default(false),
});

export const topics = sqliteTable(
  'topics',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    clusterId: text('cluster_id').notNull(),
    summary: text('summary').notNull(),
    kind: text('kind').$type<TopicKind>().notNull(),
    tier: text('tier').$type<TopicTier>().notNull(),
    levels: text('levels', { mode: 'json' }).$type<LevelDef[]>().notNull(),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    interestWeight: real('interest_weight').notNull().default(0.5),
    createdBy: text('created_by').$type<CreatedBy>().notNull(),
    sort: integer('sort').notNull().default(0),
    createdAt: text('created_at').notNull(),
    /** Project details, for topics of kind `project`. */
    project: text('project', { mode: 'json' }).$type<ProjectMeta | null>(),
    /** Set once the learner renames a seed topic, so a seed update leaves the title alone. */
    edited: integer('edited', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('topics_cluster_idx').on(t.clusterId)],
);

export const edges = sqliteTable(
  'edges',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fromId: text('from_id').notNull(),
    toId: text('to_id').notNull(),
    type: text('type').$type<EdgeType>().notNull(),
    requiredLevel: integer('required_level'),
    /** 0 for non-prereq edges so the unique index can cover every type. */
    targetLevel: integer('target_level').notNull().default(0),
    createdBy: text('created_by').$type<CreatedBy>().notNull(),
  },
  (t) => [
    uniqueIndex('edges_unique_idx').on(t.fromId, t.toId, t.type, t.targetLevel),
    index('edges_to_idx').on(t.toId),
  ],
);

export const mastery = sqliteTable('mastery', {
  topicId: text('topic_id').primaryKey(),
  level: integer('level').notNull(),
  evidence: text('evidence').$type<Evidence>().notNull(),
  confidence: real('confidence').notNull(),
  fsrs: text('fsrs', { mode: 'json' }).$type<FsrsState | null>(),
  updatedAt: text('updated_at').notNull(),
});

export const goals = sqliteTable('goals', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  targetTopics: text('target_topics', { mode: 'json' }).$type<Goal['targetTopics']>().notNull(),
  deadline: text('deadline'),
  priority: real('priority').notNull().default(0.5),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  sort: integer('sort').notNull().default(0),
});

/** Single row (id = 1). */
export const profile = sqliteTable('profile', {
  id: integer('id').primaryKey(),
  data: text('data', { mode: 'json' }).$type<Profile>().notNull(),
});

/** Where each node sits on the map, so the graph looks the same every time. */
export const layout = sqliteTable('layout', {
  topicId: text('topic_id').primaryKey(),
  x: real('x').notNull(),
  y: real('y').notNull(),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
});

/** Where the learner has dragged a whole cluster to; overrides its computed place on the map. */
export const regions = sqliteTable('regions', {
  id: text('id').primaryKey(),
  x: real('x').notNull(),
  y: real('y').notNull(),
});

/**
 * Seed topics and edges the learner removed. A later seed update must not
 * bring them back. `key` is a topic id, or `from|to|type` for an edge.
 */
export const seedRemoved = sqliteTable(
  'seed_removed',
  {
    kind: text('kind').$type<'topic' | 'edge'>().notNull(),
    key: text('key').notNull(),
  },
  (t) => [uniqueIndex('seed_removed_idx').on(t.kind, t.key)],
);

/** One entry per edit, holding what is needed to put things back. */
export const undoLog = sqliteTable('undo_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
  undoneAt: text('undone_at'),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
});

export const skips = sqliteTable('skips', {
  topicId: text('topic_id').primaryKey(),
  at: text('at').notNull(),
});

export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

// --- Written by later phases; defined now so the data model is complete. ---

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    type: text('type').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    minutes: real('minutes'),
    /** Time the learner was actually there (S-66): visible tab, recent input or the tutor answering. */
    activeMs: integer('active_ms').notNull().default(0),
    levelBefore: integer('level_before'),
    levelAfter: integer('level_after'),
    result: text('result'),
    summary: text('summary'),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [index('sessions_topic_idx').on(t.topicId)],
);

export const misconceptions = sqliteTable(
  'misconceptions',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    text: text('text').notNull(),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (t) => [index('misconceptions_topic_idx').on(t.topicId)],
);

export const resources = sqliteTable(
  'resources',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    level: integer('level'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    author: text('author'),
    minutes: real('minutes'),
    verifiedAt: text('verified_at'),
  },
  (t) => [index('resources_topic_idx').on(t.topicId)],
);

export const visuals = sqliteTable(
  'visuals',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    type: text('type').notNull(),
    spec: text('spec', { mode: 'json' }).$type<Record<string, unknown>>(),
    file: text('file'),
    title: text('title').notNull(),
    createdAt: text('created_at').notNull(),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('visuals_topic_idx').on(t.topicId)],
);

export const inboxItems = sqliteTable('inbox_items', {
  id: text('id').primaryKey(),
  text: text('text').notNull(),
  source: text('source').notNull(),
  topicGuess: text('topic_guess'),
  createdAt: text('created_at').notNull(),
  status: text('status').notNull().default('open'),
});

/** In-app tutor: one conversation per topic (A18). */
export const threads = sqliteTable(
  'threads',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    /** The mode of the latest session in this thread: learn, review, quiz, practice, relearn. */
    mode: text('mode').notNull(),
    targetLevel: integer('target_level'),
    providerId: text('provider_id').notNull(),
    /** A provider's own conversation id (Claude Code session id for --resume). */
    externalId: text('external_id'),
    /** The compact context the thread was started with (topic, prerequisites, profile, recent learning). */
    context: text('context'),
    /** Summary of messages up to `summarizedUpTo`, so long threads stay cheap. */
    summary: text('summary'),
    summarizedUpTo: integer('summarized_up_to').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('threads_topic_idx').on(t.topicId)],
);

export const threadMessages = sqliteTable(
  'thread_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    threadId: text('thread_id').notNull(),
    /** user, assistant, or event (a session started or ended; shown as a divider). */
    role: text('role').notNull(),
    content: text('content').notNull(),
    meta: text('meta', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('thread_messages_thread_idx').on(t.threadId)],
);

/** Tokens per model call, for the usage meter and the daily budget. */
export const aiUsage = sqliteTable(
  'ai_usage',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    day: text('day').notNull(),
    providerId: text('provider_id').notNull(),
    model: text('model').notNull(),
    threadId: text('thread_id'),
    purpose: text('purpose').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    costUsd: real('cost_usd'),
    /** S-280: the learner's learning mode (efficient, balanced, max) when the call ran. */
    learningMode: text('learning_mode'),
    /** S-280: the thread's session mode (learn, review, quiz, practice, relearn) for a tutor turn. */
    sessionMode: text('session_mode'),
    /** S-280: how long the call took, in milliseconds. */
    ms: integer('ms'),
  },
  (t) => [index('ai_usage_day_idx').on(t.day)],
);

/**
 * Proposed map changes (A16, A17, ADR 0013): drafted by the learner's model
 * from their words or documents, or sent by the tutor. Shown as a preview on
 * the map until applied (one undoable edit) or dropped.
 */
export const mapProposals = sqliteTable('map_proposals', {
  id: text('id').primaryKey(),
  /** build (a first map), add (the composer), grow (next topics for a cluster), tutor. */
  origin: text('origin').notNull(),
  /** What the learner asked for, in their words. */
  request: text('request').notNull().default(''),
  /** Documents it was drafted from: names and sizes only. */
  sources: text('sources', { mode: 'json' }).$type<Array<{ name: string; chars: number }>>().notNull(),
  change: text('change', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  plan: text('plan', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  /** S-64: the refinements that led here, oldest first: what the learner asked and what the draft was before. */
  rounds: text('rounds', { mode: 'json' }).$type<Array<{ feedback: string; before: string }>>().notNull().default([]),
  /** A25: a course draft keeps its materials' text until it is applied (or dropped). */
  materials: text('materials', { mode: 'json' }).$type<Array<{ name: string; text: string }>>(),
  /** open, applied, dropped. */
  status: text('status').notNull().default('open'),
  undoId: integer('undo_id'),
  createdAt: text('created_at').notNull(),
  closedAt: text('closed_at'),
});

/**
 * A3: the learner's verdict on one visual (helped, unhelpful, complex, simple).
 * `key` names the visual (thread message and position) so a changed mind
 * replaces the earlier verdict.
 */
export const visualFeedback = sqliteTable(
  'visual_feedback',
  {
    key: text('key').primaryKey(),
    kind: text('kind').notNull(),
    verdict: text('verdict').notNull(),
    topicId: text('topic_id'),
    domainId: text('domain_id'),
    threadId: text('thread_id'),
    at: text('at').notNull(),
  },
  (t) => [index('visual_feedback_domain_idx').on(t.domainId)],
);

/**
 * A23: what a visual's use said without a rating, one row per visual (its
 * key as in `visual_feedback`), added up as the learner works with it.
 */
export const visualSignals = sqliteTable(
  'visual_signals',
  {
    key: text('key').primaryKey(),
    kind: text('kind').notNull(),
    topicId: text('topic_id'),
    domainId: text('domain_id'),
    threadId: text('thread_id'),
    /** The thread message the visual is in. */
    messageId: integer('message_id'),
    /** Sliders moved, steps taken, layouts switched, the camera turned. */
    interactions: integer('interactions').notNull().default(0),
    /** Time the visual was on screen while the page was visible. */
    viewMs: integer('view_ms').notNull().default(0),
    /** The learner's next message asked a question. */
    followup: integer('followup', { mode: 'boolean' }).notNull().default(false),
    /** How the next answer went, read from the tutor's feedback: right, wrong or unknown (null). */
    nextAnswer: text('next_answer'),
    /** The learner moved on with little time on it and no interaction. */
    skipped: integer('skipped', { mode: 'boolean' }).notNull().default(false),
    at: text('at').notNull(),
  },
  (t) => [index('visual_signals_domain_idx').on(t.domainId), index('visual_signals_message_idx').on(t.messageId)],
);

/** A25: a course the learner takes, made from its syllabus and worksheets. */
export const courses = sqliteTable('courses', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  /** The proposal it was applied from. */
  proposalId: text('proposal_id'),
  createdAt: text('created_at').notNull(),
});

/** Which topics belong to a course. */
export const courseTopics = sqliteTable(
  'course_topics',
  {
    courseId: text('course_id').notNull(),
    topicId: text('topic_id').notNull(),
  },
  (t) => [uniqueIndex('course_topics_pk').on(t.courseId, t.topicId), index('course_topics_topic_idx').on(t.topicId)],
);

/** A course's materials as text (syllabus, worksheets), for the tutor to read back. */
export const courseMaterials = sqliteTable(
  'course_materials',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    courseId: text('course_id').notNull(),
    name: text('name').notNull(),
    text: text('text').notNull(),
    /** S-213: material for one exam of the course (practice for the midterm); null = the whole course. */
    examId: text('exam_id'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('course_materials_course_idx').on(t.courseId)],
);

/**
 * S-79: an exam inside a course (a midterm, a final) and what it covers, so
 * exam prep (S-52) can plan for one exam. The scope is the course topics it
 * covers and, when the syllabus says so, its weeks or units as written there.
 */
export const courseExams = sqliteTable(
  'course_exams',
  {
    id: text('id').primaryKey(),
    courseId: text('course_id').notNull(),
    title: text('title').notNull(),
    /** ISO date, when known. */
    date: text('date'),
    /** Course topics the exam covers. */
    topicIds: text('topic_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** The scope in the syllabus's own words ("weeks 1-6", "units 1-3"), when it gives one. */
    scope: text('scope').notNull().default(''),
    /** S-213: how it went, once it has been sat: the learner's own words or the grade. */
    result: text('result'),
    /** S-210: the one-page cheat sheet last written for this exam (Markdown). */
    cheatsheet: text('cheatsheet'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('course_exams_course_idx').on(t.courseId)],
);

/**
 * S-126: the steps a level of a topic is walked in, about half an hour each.
 * Rows exist once a level has been planned (by the tutor) or a step was
 * marked; until then the steps are derived from the level's objectives.
 */
export const topicSteps = sqliteTable(
  'topic_steps',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    topicId: text('topic_id').notNull(),
    level: integer('level').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    minutes: integer('minutes').notNull().default(30),
    /** derived: from the objectives · tutor: planned by the tutor in a session. */
    origin: text('origin').notNull().default('derived'),
    /** When the learner showed it (in a session) or ticked it; null while open. */
    doneAt: text('done_at'),
  },
  (t) => [index('topic_steps_topic_idx').on(t.topicId, t.level, t.position)],
);

/** S-230: pages the tutor made for a topic (an interactive explainer, a visual, a practice sheet), shown sandboxed. */
export const topicPages = sqliteTable(
  'topic_pages',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    title: text('title').notNull(),
    html: text('html').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('topic_pages_topic_idx').on(t.topicId)],
);

/**
 * S-231: materials for extra learning the tutor found on the web for a topic. Every `url` was fetched by Brain
 * before it was kept; `verdict` is the learner's word on it, which steers the next recommendations.
 */
export const topicMaterials = sqliteTable(
  'topic_materials',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    /** Where it comes from: "MIT OpenCourseWare", "YouTube · 3Blue1Brown". */
    source: text('source').notNull(),
    /** video, playlist, course, lecture notes, book chapter, worksheet, problem set, article. */
    kind: text('kind').notNull(),
    /** Rough length in the source's terms: "18 min", "12 lectures", "40 pages". */
    length: text('length').notNull().default(''),
    /** One line on why it fits the learner's level. */
    why: text('why').notNull().default(''),
    paid: integer('paid', { mode: 'boolean' }).notNull().default(false),
    /** done | useful | not-useful, or null until the learner says. */
    verdict: text('verdict'),
    /** Refreshes replace what was never rated; rated ones stay as history. */
    current: integer('current', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('topic_materials_topic_idx').on(t.topicId)],
);
