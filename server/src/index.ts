import { tmpdir, userInfo } from 'node:os';
import { registerLearnerRoutes, type SwitchLearner } from './routes-learners';
import { existsSync, mkdirSync, watch, type FSWatcher } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveConfig, type BrainConfig, type ConfigOverrides } from './config';
import { openDb } from './db/open';
import * as schema from './db/schema';
import { eq } from 'drizzle-orm';
import { EditError, Editor, type EditResult } from './edits';
import { registerGuard } from './guard';
import { loadInputs } from './inputs';
import { brainTools, isCalendarDay, type GraphData } from '@brain/core';
import { BudgetError, ChatTutor } from './ai/chat';
import { providerRegistry } from './ai/providers';
import { ProviderError, type Provider } from './ai/types';
import { AutoTune } from './ai/tune';
import { registerAppRoutes } from './routes-app';
import { type FeedbackStub, registerHelpRoutes } from './routes-help';
import { planWish } from './ai/plan';
import { registerLearnExtraRoutes } from './routes-learn-extra';
import { readSessionResult, ReadError } from './ai/paste';
import { Steps } from './steps';
import { registerAiRoutes } from './routes-ai';
import { registerMapRoutes, type MapEvent } from './routes-map';
import { registerFileRoutes } from './routes-files';
import { TopicFiles } from './topic-files';
import { MapEditor } from './mapedit';
import { examReading, findExams } from './ai/exams';
import { canvasExamsIn } from './sources/canvas';
import { Courses } from './courses';
import { registerTutorRoutes, type TutorEvent } from './routes-tutor';
import { Snapshots } from './snapshot';
import { endOpenSessions, Tutor } from './tutor';
import { sampleViews } from './sample';
import { readSeed, Store } from './store';
import { frontierView, graphView, todayView, topicView } from './views';

export { resolveConfig, type BrainConfig } from './config';
export { Store, readSeed } from './store';
export { loadInputs } from './inputs';
export { openDb } from './db/open';
export { planLaunch, slashCommand, claudeLine, cleanEnv, sessionVars } from './launch';

/** Events pushed to connected browsers so the UI updates without polling. */
export type ServerEvent = { type: 'hello'; demo: boolean } | TutorEvent | MapEvent;

export interface BrainServer {
  app: FastifyInstance;
  store: Store;
  tutor: Tutor;
  chat: ChatTutor;
  config: BrainConfig;
  broadcast(event: ServerEvent): void;
  close(): Promise<void>;
}

const LayoutBody = z.object({
  entries: z
    .array(
      z.object({
        topicId: z.string(),
        x: z.number().finite(),
        y: z.number().finite(),
        pinned: z.boolean().default(false),
      }),
    )
    .max(5000)
    .default([]),
  /** Cluster positions chosen by dragging. */
  regions: z.array(z.object({ id: z.string(), x: z.number().finite(), y: z.number().finite() })).max(1000).default([]),
});

const MasteryBody = z.object({
  level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  evidence: z.enum(['self', 'verified', 'inferred']).default('self'),
});
const RenameBody = z.object({ title: z.string() });
const PrereqBody = z.object({ from: z.string(), requiredLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() });
const NewTopicBody = z.object({ title: z.string(), clusterId: z.string(), prereqs: z.array(z.string()).max(20).default([]) });
const SplitBody = z.object({ titles: z.array(z.string()).min(2).max(8) });

const FrontierQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(20),
  domain: z.string().optional(),
  goal: z.string().optional(),
});

export interface BuildOptions extends ConfigOverrides {
  /** Re-read priors, goals and profile from the input files on startup. */
  reapplyInputs?: boolean;
  logger?: boolean;
  /** Replaces the AI provider registry (tests). */
  providers?: Provider[];
  /** Start a new database on the generic seed or on an empty map of the learner's own (default: see `mapOrigin`). */
  map?: 'seed' | 'own';
  /** S-77: restarts Brain on another learner (given by the launcher; without it, switching is off). */
  onSwitch?: SwitchLearner;
  /** S-106: stops Brain, updates it and starts it again (given by the launcher). */
  onUpdate?: () => void;
  /** Only the learner's launcher (scripts/brain.ts) sets this: a real learner's Brain, the one run Send feedback may reach the form from (ADR 0028). */
  learnerRun?: boolean;
  /** Tests only: a stand-in for the feedback form (its link, the function that posts to it, the environment the guard reads). */
  feedback?: FeedbackStub;
}

/** Builds the server (database opened, seed synced, routes registered) without listening. */
/** Today's picks in its order: what is on the card to learn, then what else is ready (the reviews wait behind their own button). */
export const todayPicks = (today: { items: { kind: string; topicId: string }[]; more: { topicId: string }[] }): string[] => [...new Set([...today.items.filter((x) => x.kind !== 'review').map((x) => x.topicId), ...today.more.map((x) => x.topicId)])].slice(0, 10);

/** S-210: the brief for an exam's one-page cheat sheet. */
const CHEATSHEET_SYSTEM = `You write a cheat sheet for an exam, from the learner's own notes on its topics.
- Markdown only. One "## topic" heading per topic, in the order given; under it the densest useful lines: definitions, formulas (KaTeX between $ signs), rules, steps of a method, the usual mistakes, a tiny worked example only where it saves words.
- Short bullet lines, no sentences that only connect. No introduction, no closing line, no advice on studying.
- Keep to the length you are given: it must print on that many pages in two columns.
- Use what the notes say; where a topic has no notes, use what it covers. Where material for the exam is given, favour what it asks for.
- The learner may add instructions of their own; follow them unless they ask for more pages than given.`;

/** S-229: how a cheat sheet was asked for (kept per exam with the learner's settings, so Rewrite asks the same). */
const SheetOptions = z.object({ instructions: z.string().trim().max(800).default(''), pages: z.number().int().min(1).max(4).default(1) });
type SheetOptions = z.infer<typeof SheetOptions>;
/** About 550 words fill one printed page in two columns. */
const sheetWords = (pages: number) => 550 * pages;

export async function buildServer(options: BuildOptions = {}): Promise<BrainServer> {
  const config = resolveConfig(options);
  const { db, close: closeDb } = openDb(config.dbPath, config.migrationsDir);
  const store = new Store(db);
  const editor = new Editor(store);
  const tutor = new Tutor(store, editor, config);
  const courses = new Courses(store);
  const snapshots = new Snapshots(store, config);

  const inputs = loadInputs(config.inputsDir);
  const origin = mapOrigin(store, config, options.map);
  // An own map is built by the learner (A16); the generic seed is then only a reference for the level definitions of
  // familiar topics, read when a map change first asks for it (not at every start), and done without when it is broken.
  let seedRead: GraphData | null | undefined;
  const seed = (): GraphData | null => {
    if (seedRead !== undefined) return seedRead;
    try {
      seedRead = readSeed(config.seedDir, config.seedParsed);
    } catch (error) {
      if (origin === 'seed') throw error;
      seedRead = null;
    }
    return seedRead;
  };
  const sync = origin === 'seed' ? store.syncSeed(seed()!, inputs) : store.startOwnMap(inputs);
  store.backfillMemory();
  // S-331: a session open when Brain stopped (shut down, restarted for an update) is closed with the time it counted;
  // it stayed open, missing from Today and the streak, until another session started. Its chat takes it up again.
  endOpenSessions(store.db);
  editor.prune();
  if (options.reapplyInputs) store.reapplyInputs(inputs);

  const app = Fastify({ logger: options.logger ?? false });
  // Before anything else: only Brain's own page on this computer is answered (guard.ts).
  registerGuard(app, config.host);
  await app.register(fastifyWebsocket);

  const sockets = new Set<{ send(data: string): void; readyState: number }>();
  const broadcast = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const socket of sockets) {
      if (socket.readyState === 1) socket.send(data);
    }
  };

  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.send(JSON.stringify({ type: 'hello', demo: config.demo } satisfies ServerEvent));
    socket.on('close', () => sockets.delete(socket));
  });

  app.get('/api/health', async () => ({
    ok: true,
    demo: config.demo,
    topics: store.graph().topics.length,
    seedChanged: sync.changed,
    map: origin,
    learner: config.learner,
    /** Which database this server owns: `node brain.mjs` tells this copy from another one on the same port. */
    db: config.dbPath,
    /** A demo server with test routes (browser tests, scripts): the app's test hooks answer (ADR 0029). */
    testing: config.demo && process.env.BRAIN_TEST_ROUTES === '1',
  }));

  // Today gains what only the session log knows: time, streak, inbox, and a session in progress.
  const withSessions = (xpGoal: number) => {
    const stats = tutor.timeStats();
    return {
      time: { todayMinutes: stats.todayMinutes, weekMinutes: stats.weekMinutes, days: stats.days, history: stats.history },
      streak: stats.streak,
      xp: { today: stats.todayMinutes, goal: xpGoal },
      inboxCount: tutor.inbox().length,
      session: tutor.openSession(),
      reviewCount: tutor.reviews().length,
      foundations: tutor.foundations(3),
      tune: tutor.tuneStatus(),
    };
  };

  const steps = new Steps(store);
  // S-211: `picks` are Today's suggestions in its order, so the Map's Next lights the very same topics.
  app.get('/api/graph', async () => ({ ...graphView(store), gaps: Object.fromEntries(tutor.foundations(10).map((g) => [g.topicId, g.holdsBack])), courses: courses.list(), steps: steps.progressOfStarted(), picks: todayPicks(todayView(store)) }));

  // S-205: the sample map a newcomer's tour and "Build your map" show before their own exists.
  app.get('/api/sample/graph', async () => sampleViews(config.repoRoot, config.migrationsDir).graph);
  app.get('/api/sample/today', async () => sampleViews(config.repoRoot, config.migrationsDir).today);

  // A25: courses and their materials, read back in excerpts (the tutor's get_course_materials).
  app.get('/api/courses', async () => courses.list());
  app.get<{ Params: { id: string }; Querystring: { query?: string } }>('/api/courses/:id/materials', async (request, reply) => {
    const out = courses.read({ courseId: request.params.id, query: request.query.query?.slice(0, 400) });
    return out.courses.length ? out : reply.code(404).send({ error: 'No such course.' });
  });
  app.get<{ Params: { id: string }; Querystring: { query?: string } }>('/api/topics/:id/course-materials', async (request) => courses.read({ topicId: request.params.id, query: request.query.query?.slice(0, 400) }));

  // S-79, S-139: exams inside a course (which of its topics an exam covers); S-141: more material anytime.
  const ExamBody = z.object({
    title: z.string().trim().min(1).max(120),
    date: z.string().refine(isCalendarDay, 'That date is not on the calendar.').nullable().optional(),
    scope: z.string().trim().max(240).optional(),
    topicIds: z.array(z.string()).max(400).optional(),
    /** S-213: how it went, once sat (the learner's words or the grade); empty clears it. */
    result: z.string().trim().max(120).nullable().optional(),
  });
  const coursesChanged = () => {
    broadcast({ type: 'state-changed' });
    snapshots.touch();
  };
  app.post<{ Params: { id: string } }>('/api/courses/:id/exams', async (request, reply) => {
    const body = ExamBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'An exam needs a name.' });
    const exam = courses.addExam(request.params.id, body.data);
    if (!exam) return reply.code(404).send({ error: 'No such course.' });
    coursesChanged();
    return { ok: true, exam };
  });
  app.patch<{ Params: { id: string } }>('/api/exams/:id', async (request, reply) => {
    const body = ExamBody.partial().safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That request was not understood.' });
    if (!courses.updateExam(request.params.id, body.data)) return reply.code(404).send({ error: 'No such exam.' });
    coursesChanged();
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/exams/:id', async (request, reply) => {
    if (!courses.removeExam(request.params.id)) return reply.code(404).send({ error: 'No such exam.' });
    coursesChanged();
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/courses/:id/materials', async (request, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(200), text: z.string().trim().min(1).max(400_000), examId: z.string().max(40).nullable().optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Material needs a name and some text.' });
    const added = courses.addMaterial(request.params.id, body.data.name, body.data.text, body.data.examId ?? null);
    if (!added) return reply.code(404).send({ error: 'No such course.' });
    // S-183: a syllabus or a schedule names exams; with a model connected they join the course.
    // S-226: the exams Canvas itself dates come in first, without a model; the model may add their topics.
    const fromCanvas = canvasExamsIn(body.data.text).map((e) => ({ ...e, scope: '', topicIds: [] }));
    let exams = fromCanvas.length ? courses.mergeExams(request.params.id, fromCanvas) : { added: [] as string[], updated: [] as string[] };
    const course = courses.list().find((c) => c.id === request.params.id);
    const reading = course ? examReading(body.data.text) : null;
    if (course && reading) {
      try {
        const titles = new Map(store.graph().topics.map((x) => [x.id, x.title]));
        const found = await findExams(chat, reading, course.topicIds.map((id) => ({ id, title: titles.get(id) ?? id })), AbortSignal.timeout(90_000));
        const more = courses.mergeExams(course.id, found);
        const added = [...exams.added, ...more.added];
        exams = { added, updated: [...new Set([...exams.updated, ...more.updated])].filter((x) => !added.includes(x)) };
      } catch {
        // Finding exams is a bonus: the material is kept either way.
      }
    }
    coursesChanged();
    return { ok: true, material: added, exams };
  });

  // S-213: a document taken out of its course.
  app.delete<{ Params: { id: string } }>('/api/materials/:id', async (request, reply) => {
    if (!/^\d+$/.test(request.params.id) || !courses.removeMaterial(Number(request.params.id))) return reply.code(404).send({ error: 'No such document.' });
    coursesChanged();
    return { ok: true };
  });

  // S-210: an exam's notes in one piece (its topics' notes in learning order), and a one-page cheat sheet written from them.
  const examNotes = (id: string) => {
    const found = courses.exam(id);
    if (!found) return null;
    const byId = new Map(store.graph().topics.map((x) => [x.id, x]));
    const ctx = store.ctx();
    const topics = found.exam.topicIds.flatMap((topicId) => {
      const topic = byId.get(topicId);
      return topic ? [{ id: topicId, title: topic.title, level: ctx.level(topicId), note: tutor.readNote(topicId)?.body || null, objectives: topic.levels[1]?.objectives ?? topic.levels[0]?.objectives ?? [], summary: topic.summary }] : [];
    });
    const title = `${found.course.title}: ${found.exam.title}`;
    const markdown = [`# ${title}`, found.exam.date ? `Exam date: ${found.exam.date}` : '', ...topics.map((x) => `## ${x.title}\n\n${x.note ?? '_No notes yet._'}`)].filter(Boolean).join('\n\n');
    return { ...found, title, topics, markdown };
  };
  const sheetOptionsOf = (examId: string): SheetOptions => {
    const all = (tutor.appSetting('cheatsheets') ?? {}) as Record<string, unknown>;
    const parsed = SheetOptions.safeParse(all[examId] ?? {});
    return parsed.success ? parsed.data : SheetOptions.parse({});
  };
  app.get<{ Params: { id: string } }>('/api/exams/:id/notes', async (request, reply) => {
    const notes = examNotes(request.params.id);
    if (!notes) return reply.code(404).send({ error: 'No such exam.' });
    return { title: notes.title, date: notes.exam.date, topics: notes.topics.map(({ id, title, level, note }) => ({ id, title, level, hasNote: Boolean(note) })), markdown: notes.markdown, cheatsheet: courses.cheatsheet(notes.exam.id), sheetOptions: sheetOptionsOf(notes.exam.id) };
  });
  app.post<{ Params: { id: string } }>('/api/exams/:id/cheatsheet', async (request, reply) => {
    const notes = examNotes(request.params.id);
    if (!notes) return reply.code(404).send({ error: 'No such exam.' });
    if (notes.topics.length === 0) return reply.code(422).send({ error: 'This exam has no topics yet.' });
    const about = notes.topics
      .map((x) => `## ${x.title}\n${x.note ? `Notes:\n${x.note.slice(0, 2600)}` : `No notes yet. What it covers: ${x.summary} ${x.objectives.join('; ')}`}`)
      .join('\n\n');
    const practice = courses.examMaterials(notes.exam.id, 5000);
    // S-229: instructions and a page count, kept with the exam so Rewrite asks the same; without them, the kept ones.
    const asked = z.object({ instructions: z.string().max(800).optional(), pages: z.number().int().min(1).max(4).optional() }).safeParse(request.body ?? {});
    if (!asked.success) return reply.code(400).send({ error: 'Instructions of at most 800 characters and 1 to 4 pages.' });
    const options = SheetOptions.parse({ ...sheetOptionsOf(notes.exam.id), ...Object.fromEntries(Object.entries(asked.data).filter(([, v]) => v !== undefined)) });
    const length = `Length: at most about ${sheetWords(options.pages)} words, to print on ${options.pages === 1 ? 'one page' : `${options.pages} pages`} in two columns.`;
    try {
      const out = await chat.complete({
        system: CHEATSHEET_SYSTEM,
        user: [
          `Exam: ${notes.title}${notes.exam.scope ? ` (${notes.exam.scope})` : ''}`,
          length,
          options.instructions ? `The learner asks: ${options.instructions}` : '',
          about,
          practice ? `Material for this exam (practice, study guide):\n${practice}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        tier: 'strong',
        purpose: 'cheatsheet',
        signal: AbortSignal.timeout(180_000),
        confirm: (request.body as { confirm?: boolean } | null)?.confirm === true,
      });
      const markdown = out.text.replace(/^```(?:markdown|md)?\n([\s\S]*?)\n```\s*$/, '$1').trim();
      if (markdown.length < 40) return reply.code(422).send({ error: 'Your AI did not write a cheat sheet. Try again.' });
      courses.setCheatsheet(notes.exam.id, markdown);
      tutor.setAppSetting('cheatsheets', { ...((tutor.appSetting('cheatsheets') ?? {}) as Record<string, unknown>), [notes.exam.id]: options });
      coursesChanged();
      return { ok: true, title: notes.title, markdown, options };
    } catch (error) {
      if (error instanceof BudgetError) return reply.code(429).send({ error: "Today's token budget is used up. Raise it in Settings." });
      if (error instanceof ProviderError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  // S-143: "I want to learn X for Y": the topics to walk for a wish in the learner's words.
  app.post('/api/learn/plan', async (request, reply) => {
    const body = z.object({ text: z.string().trim().min(2).max(600) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Say what you want to learn.' });
    const abort = new AbortController();
    request.raw.on('close', () => !reply.raw.writableEnded && abort.abort());
    return planWish(chat, store, body.data.text, abort.signal);
  });

  // S-196: a session result from any AI, as text, pages or screenshots, read into a record to preview (applied through /api/sessions/paste).
  app.post('/api/sessions/read', { bodyLimit: 24 * 1024 * 1024 }, async (request, reply) => {
    const image = z.object({ mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string().min(1) });
    const body = z
      .object({ text: z.string().max(200_000).default(''), documents: z.array(z.object({ name: z.string().max(300), text: z.string().max(400_000) })).max(6).default([]), images: z.array(image).max(4).default([]) })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Paste the result, a link to the chat or a screenshot.' });
    const abort = new AbortController();
    request.raw.on('close', () => !reply.raw.writableEnded && abort.abort());
    try {
      return { ok: true, applied: false, ...(await readSessionResult(chat, store, body.data, abort.signal)) };
    } catch (error) {
      if (error instanceof ReadError) return reply.code(422).send({ error: error.message });
      if (error instanceof BudgetError) return reply.code(429).send({ error: "Today's token budget is used up. Raise it in Settings, or paste Brain's own result block." });
      if (error instanceof ProviderError) return reply.code(422).send({ error: `${error.message} Brain's own result block needs no AI.` });
      throw error;
    }
  });

  app.get('/api/today', async () => {
    const base = todayView(store);
    return { ...base, ...withSessions(base.xp.goal) };
  });

  app.get('/api/frontier', async (request, reply) => {
    const query = FrontierQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'bad query' });
    return frontierView(store, query.data);
  });

  app.get<{ Params: { id: string } }>('/api/topics/:id', async (request, reply) => {
    const view = topicView(store, request.params.id);
    if (!view) return reply.code(404).send({ error: 'unknown topic' });
    return { ...view, timeSpentMin: tutor.timeSpentMin(request.params.id) };
  });

  app.put('/api/layout', async (request, reply) => {
    const body = LayoutBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'bad layout' });
    store.saveLayout(body.data.entries, body.data.regions);
    return { saved: body.data.entries.length + body.data.regions.length };
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/skip', async (request, reply) => {
    if (!store.recordSkip(request.params.id)) return reply.code(404).send({ error: 'unknown topic' });
    broadcast({ type: 'state-changed', topicIds: [request.params.id] });
    return { ok: true };
  });

  // --- edits: every one answers with an undo id, and tells open windows to refresh ---
  type Reply = { code(status: number): { send(body: unknown): unknown } };
  const edit = (reply: Reply, action: () => EditResult) => {
    try {
      const result = action();
      broadcast({ type: 'state-changed', topicIds: result.topicIds });
      snapshots.touch();
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof EditError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  };
  const bad = (reply: Reply) => reply.code(400).send({ error: 'That request was not understood.' });

  app.post<{ Params: { id: string } }>('/api/topics/:id/mastery', async (request, reply) => {
    const body = MasteryBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    return edit(reply, () => editor.setMastery(request.params.id, body.data.level, body.data.evidence));
  });

  app.patch<{ Params: { id: string } }>('/api/topics/:id', async (request, reply) => {
    const body = RenameBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    return edit(reply, () => editor.rename(request.params.id, body.data.title));
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/prereqs', async (request, reply) => {
    const body = PrereqBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    return edit(reply, () => editor.addPrereq(request.params.id, body.data.from, body.data.requiredLevel));
  });

  app.delete<{ Params: { id: string; from: string } }>('/api/topics/:id/prereqs/:from', async (request, reply) =>
    edit(reply, () => editor.removePrereq(request.params.id, request.params.from)),
  );

  app.post('/api/topics', async (request, reply) => {
    const body = NewTopicBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    return edit(reply, () => editor.addTopic(body.data));
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/split', async (request, reply) => {
    const body = SplitBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    return edit(reply, () => editor.split(request.params.id, body.data.titles));
  });

  app.post<{ Params: { id: string } }>('/api/undo/:id', async (request, reply) => {
    try {
      const result = editor.undo(Number(request.params.id));
      broadcast({ type: 'state-changed', topicIds: result.topicIds });
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof EditError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  // The in-app tutor exists only further down; a stop that lands before it does needs no chat line.
  let stoppedInChat: (sessions: Array<{ id: string; topicId: string }>) => void = () => {};
  registerTutorRoutes(app, { store, tutor, editor, config, snapshots, broadcast, onStopped: (sessions) => stoppedInChat(sessions) });

  // The in-app tutor calls the same routes as the MCP server, in-process.
  const inject = async (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => {
    const res = await app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
    let data: unknown = null;
    try {
      data = res.json();
    } catch {
      data = res.body;
    }
    return { status: res.statusCode, data };
  };
  const brainUrl = () => `http://${config.host}:${(app.server.address() as AddressInfo | null)?.port ?? config.port}`;
  const providers =
    options.providers ??
    providerRegistry({
      claudeCode: { workDir: join(tmpdir(), `brain-tutor-${userInfo().username.replace(/[^a-z0-9_-]/gi, '')}`), repoRoot: config.repoRoot, brainUrl, toolNames: brainTools().filter((d) => d.inApp).map((d) => d.name), bin: process.env.BRAIN_CLAUDE_BIN },
      testing: config.demo && process.env.BRAIN_TEST_ROUTES === '1',
    });
  const chat = new ChatTutor(store, tutor, config, providers, inject);
  stoppedInChat = (sessions) => chat.markStopped(sessions.map((s) => s.topicId));
  // Browser tests run on the scripted model, chosen as a learner would choose theirs.
  if (config.demo && process.env.BRAIN_TEST_ROUTES === '1' && !chat.settings().provider) chat.updateSettings({ provider: 'scripted' });
  const autoTune = new AutoTune(tutor, chat);
  registerAiRoutes(app, chat, autoTune);
  // S-230, S-231. Browser tests never reach the open web: their links are checked against a fixed list.
  registerLearnExtraRoutes(app, store, chat, config.demo && process.env.BRAIN_TEST_ROUTES === '1' ? { verify: async (url) => /^https:\/\/example\.(org|com)\//.test(url) && !/invented/.test(url) } : {});
  // After a recorded session the tutor may tune itself; it runs in the background and never fails the request.
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'POST' && request.url === '/api/sessions/record' && reply.statusCode === 200) void autoTune.maybeRun();
  });
  const mapEditor = new MapEditor(store, editor, seed);
  registerLearnerRoutes(app, config, options.onSwitch, () => tutor.closeSession());
  const upkeep = registerAppRoutes(app, { tutor, config, onSwitch: options.onSwitch, onUpdate: options.onUpdate });
  registerHelpRoutes(app, { store, chat, config, origin: () => origin, learnerRun: options.learnerRun, feedback: options.feedback });
  registerMapRoutes(app, { store, map: mapEditor, chat, seed, origin: () => origin, snapshots, broadcast });
  registerFileRoutes(app, { store, files: new TopicFiles(tutor, join(dirname(config.dbPath), 'attachments', 'files')), chat, broadcast });

  // Browser tests need memory that has aged. Only on demo data, and only when asked for.
  if (config.demo && process.env.BRAIN_TEST_ROUTES === '1') {
    app.post('/api/test/age', async (request, reply) => {
      const body = z.object({ topicId: z.string(), lastReview: z.string().datetime() }).safeParse(request.body);
      const row = body.success ? store.state().mastery.get(body.data.topicId) : undefined;
      if (!body.success || !row?.fsrs) return reply.code(400).send({ error: 'no card to age' });
      const fsrs = { ...row.fsrs, lastReview: body.data.lastReview, due: new Date(Date.parse(body.data.lastReview) + row.fsrs.stability * 86_400_000).toISOString() };
      store.db.update(schema.mastery).set({ fsrs }).where(eq(schema.mastery.topicId, body.data.topicId)).run();
      store.invalidate('state');
      broadcast({ type: 'state-changed', topicIds: [body.data.topicId] });
      return { ok: true };
    });
  }
  snapshots.touch();

  // Notes edited outside the app (in Obsidian, say) show up in the open panel.
  let vaultWatcher: FSWatcher | undefined;
  let vaultTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const notesDir = join(config.vaultDir, 'topics');
    mkdirSync(notesDir, { recursive: true });
    vaultWatcher = watch(notesDir, (_event, file) => {
      if (!file || !String(file).endsWith('.md')) return;
      clearTimeout(vaultTimer);
      vaultTimer = setTimeout(() => {
        broadcast({ type: 'state-changed', topicIds: [basename(String(file), '.md')] });
        snapshots.touch();
      }, 400);
    });
    vaultWatcher.on('error', () => {});
  } catch {
    // Without a watcher, notes still load whenever a topic is opened.
  }

  if (existsSync(config.appDist)) {
    // Files are looked up on each request, so a rebuilt app is served without a restart.
    await app.register(fastifyStatic, { root: config.appDist });
    // Client-side routes fall back to the app shell; unknown API paths stay 404.
    app.setNotFoundHandler((request, reply) => {
      if (request.method !== 'GET' || /^\/(api|ws|assets)(\/|$)/.test(request.url)) {
        return reply.code(404).send({ error: 'not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  return {
    app,
    store,
    tutor,
    chat,
    config,
    broadcast,
    async close() {
      snapshots.flush();
      upkeep.stop();
      chat.stop();
      clearTimeout(vaultTimer);
      vaultWatcher?.close();
      await app.close();
      closeDb();
    },
  };
}

/**
 * Whether this database follows the generic seed or holds a map the learner
 * builds. Decided once, when the database is new, and kept: an existing
 * database (the owner's) stays on the seed; demo data uses the seed; a new
 * private folder without priors starts empty, for "Build my map".
 * `BRAIN_MAP=own|seed` (or the option) chooses for a new database.
 */
function mapOrigin(store: Store, config: BrainConfig, wanted?: 'seed' | 'own'): 'seed' | 'own' {
  const stored = store.getMeta('map_origin');
  if (stored === 'seed' || stored === 'own') return stored;
  const env = process.env.BRAIN_MAP;
  const choice: 'seed' | 'own' =
    wanted ?? (env === 'own' || env === 'seed' ? env : store.getMeta('seed_hash') || config.demo || existsSync(join(config.inputsDir, 'priors.yaml')) ? 'seed' : 'own');
  store.setMeta('map_origin', choice);
  return choice;
}

/** Builds the server and starts listening. */
export async function startServer(options: BuildOptions = {}): Promise<BrainServer> {
  const server = await buildServer(options);
  await server.app.listen({ port: server.config.port, host: server.config.host });
  return server;
}
