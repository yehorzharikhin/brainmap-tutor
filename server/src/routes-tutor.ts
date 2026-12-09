import { EvidenceEventSchema, LevelSchema, SessionPayloadSchema, SessionTypeSchema, extractSessionPayload } from '@brain/core';
import type { FastifyInstance } from 'fastify';
import { Steps } from './steps';
import { z } from 'zod';
import type { BrainConfig } from './config';
import { EditError, type EditResult, type Editor } from './edits';
import { LAUNCH_ACTIONS, planLaunch, runLaunch, slashCommand } from './launch';
import type { Snapshots } from './snapshot';
import type { Store } from './store';
import { NewTopicsSchema, TopicContentSchema, TUTOR_MODELS, type Tutor } from './tutor';

export type TutorEvent =
  | { type: 'state-changed'; topicIds?: string[]; toast?: { text: string; undoId?: number } }
  | { type: 'session'; session: { id?: string; topicId: string; title: string; type: string; startedAt?: string; activeMs?: number } | null };

interface Deps {
  store: Store;
  tutor: Tutor;
  editor: Editor;
  config: BrainConfig;
  snapshots: Snapshots;
  broadcast(event: TutorEvent): void;
  /** The learner stopped these sessions with the stop button: their chats say so (set once the in-app tutor exists). */
  onStopped?(sessions: Array<{ id: string; topicId: string }>): void;
}

const StartBody = z.object({ topicId: z.string(), type: SessionTypeSchema.default('learn'), targetLevel: LevelSchema.optional() });
const NoteBody = z.object({ markdown: z.string().min(1), mode: z.enum(['append', 'replace']).default('append') });
const RecordNote = z.object({ note: z.string().trim().min(1).optional().catch(undefined) });
const PreferenceBody = z.object({ text: z.string().min(2).max(400), source: z.enum(['session', 'feedback', 'rating', 'tune']).default('feedback') });
const PreferencePatch = z.object({ text: z.string().min(2).max(400).optional(), active: z.boolean().optional() });
const SettingsBody = z.object({ tutorModel: z.enum(TUTOR_MODELS).optional(), terminal: z.string().regex(/^[a-z0-9-]*$/).max(40).optional() });
const RateBody = z.object({
  entries: z.array(z.object({ topicId: z.string(), level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]) })).min(1).max(200),
  evidence: z.enum(['self', 'verified']).default('self'),
  where: z.string().max(120).optional(),
});
const InboxBody = z.object({ text: z.string().min(1).max(2000), topicGuess: z.string().optional() });
const EvidenceBody = z.object({ events: z.array(EvidenceEventSchema).min(1).max(200) });
const LaunchBody = z.object({ action: z.enum(LAUNCH_ACTIONS), topicId: z.string().optional(), level: LevelSchema.optional() });
const PasteBody = z.object({ text: z.string().min(2).max(200_000), apply: z.boolean().default(false) });
const ResourcesBody = z.object({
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
});

/** Routes used by the tutor (through the MCP server) and by the app's session features. */
export function registerTutorRoutes(app: FastifyInstance, { store, tutor, editor, config, snapshots, broadcast, onStopped }: Deps): void {
  type Reply = { code(status: number): { send(body: unknown): unknown } };
  const refuse = (reply: Reply, error: unknown) => {
    if (error instanceof EditError) return reply.code(400).send({ error: error.message });
    throw error;
  };
  const bad = (reply: Reply, detail?: string) => reply.code(400).send({ error: detail ?? 'That request was not understood.' });
  /** Announces an undoable change to every open window, with the toast it should show. */
  const announce = (result: EditResult, text = result.label) => {
    broadcast({ type: 'state-changed', topicIds: result.topicIds, toast: { text, undoId: result.undoId } });
    snapshots.touch();
  };

  app.get<{ Params: { id: string } }>('/api/topics/:id/context', async (request, reply) => {
    const context = tutor.context(request.params.id);
    return context ?? reply.code(404).send({ error: 'unknown topic' });
  });

  app.get<{ Querystring: { q?: string } }>('/api/search', async (request) => tutor.search(request.query.q ?? ''));

  app.get<{ Params: { id: string } }>('/api/goals/:id/path', async (request, reply) => {
    const path = tutor.goalPathView(request.params.id);
    return path ?? reply.code(404).send({ error: 'unknown goal' });
  });

  app.get('/api/goals', async () => store.state().goals);

  // --- sessions ---

  app.get('/api/sessions/open', async () => ({ session: tutor.openSession() }));

  app.post('/api/sessions/start', async (request, reply) => {
    const body = StartBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    try {
      const session = tutor.startSession(body.data.topicId, body.data.type, body.data.targetLevel);
      broadcast({ type: 'session', session: tutor.openSession() });
      return session;
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // The tutor's connection says its session is alive; when it stops saying so, the session is ended.
  app.post('/api/sessions/beat', async (request, reply) => {
    const body = z.object({ sessionId: z.string() }).safeParse(request.body);
    if (!body.success) return bad(reply);
    return { ok: true, open: tutor.beat(body.data.sessionId) };
  });

  // The app says whether the learner is there (S-66): only active time counts as session time.
  app.post('/api/sessions/activity', async (request, reply) => {
    const body = z.object({ sessionId: z.string(), active: z.boolean() }).safeParse(request.body);
    if (!body.success) return bad(reply);
    return { ok: true, ...tutor.activity(body.data.sessionId, body.data.active) };
  });

  /**
   * Ends a session without a result: its terminal was closed, or the learner stopped it in the app (`stopped`: the stop
   * button, which is final: the session is not taken up or saved later, and its chat says so).
   */
  app.post('/api/sessions/close', async (request, reply) => {
    const body = z.object({ sessionId: z.string().optional(), stopped: z.boolean().optional() }).safeParse(request.body ?? {});
    if (!body.success) return bad(reply);
    const closed = tutor.closeSession(body.data.sessionId, body.data.stopped === true);
    // The chat's stop line first: a page reads the chat again when it hears of the session.
    if (closed.length > 0 && body.data.stopped) onStopped?.(closed);
    if (closed.length > 0) broadcast({ type: 'session', session: tutor.openSession() });
    return { ok: true, closed: closed.length };
  });

  /**
   * The learner goes on in a chat whose session was closed without a result, or ends it there: a paused session is
   * taken up again; past that, a learner's message (`begin`, the chat's kind of session) begins a new one (S-329).
   */
  app.post('/api/sessions/resume', async (request, reply) => {
    const body = z.object({ topicId: z.string(), since: z.string(), begin: z.object({ type: SessionTypeSchema, targetLevel: LevelSchema.optional() }).optional() }).safeParse(request.body);
    if (!body.success) return bad(reply);
    try {
      const resumed = tutor.resumeSession(body.data.topicId, body.data.since, body.data.begin);
      if (resumed) broadcast({ type: 'session', session: tutor.openSession() });
      return { ok: true, resumed };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  const reaper = setInterval(() => {
    if (tutor.reapSilent() > 0) broadcast({ type: 'session', session: tutor.openSession() });
  }, 10_000);
  reaper.unref?.();
  app.addHook('onClose', async () => clearInterval(reaper));

  app.post('/api/sessions/record', async (request, reply) => {
    const body = SessionPayloadSchema.safeParse(request.body);
    if (!body.success) return bad(reply, `The session result is not valid: ${body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    // The note part the session adds, saved with the result as one edit (one toast, one Undo).
    const note = RecordNote.safeParse(request.body).data?.note;
    try {
      const result = tutor.record(body.data, note);
      const unlocked = result.diff.unlocked.length;
      announce(result, unlocked > 0 ? `${result.label}. ${unlocked} more ${unlocked === 1 ? 'topic is' : 'topics are'} ready.` : result.label);
      // Another topic's session may still be open (a result recorded for a session that was closed earlier).
      broadcast({ type: 'session', session: tutor.openSession() });
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  /** A result pasted back from another chat: found in the text, shown as a preview, applied on request. */
  app.post('/api/sessions/paste', async (request, reply) => {
    const body = PasteBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    const payload = extractSessionPayload(body.data.text);
    if (!payload) return reply.code(422).send({ error: 'No session result was found in that text.' });
    const topic = store.index().topicById.get(payload.topicId);
    if (!topic) return reply.code(422).send({ error: `The result is for "${payload.topicId}", which is not a topic here.` });
    if (!body.data.apply) {
      return { ok: true, applied: false, payload, title: topic.title, levelBefore: store.ctx().level(payload.topicId) };
    }
    try {
      const result = tutor.record(payload);
      announce(result);
      return { ok: true, applied: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { type?: string; level?: string } }>('/api/topics/:id/prompt', async (request, reply) => {
    const type = request.query.type === 'quiz' || request.query.type === 'review' ? request.query.type : 'learn';
    const level = LevelSchema.safeParse(Number(request.query.level));
    const prompt = tutor.promptFor(request.params.id, type, level.success ? level.data : undefined);
    return prompt ? { prompt } : reply.code(404).send({ error: 'unknown topic' });
  });

  // --- notes ---

  app.get<{ Params: { id: string } }>('/api/topics/:id/note', async (request) => {
    const note = tutor.readNote(request.params.id);
    return { note: note ? { body: note.body, path: note.path, public: note.front.public === true } : null };
  });

  app.put<{ Params: { id: string } }>('/api/topics/:id/note', async (request, reply) => {
    const body = NoteBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    try {
      const result = tutor.saveNote(request.params.id, body.data.markdown, body.data.mode);
      announce(result);
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // --- topics written by the tutor ---

  app.post('/api/topics/batch', async (request, reply) => {
    const body = NewTopicsSchema.safeParse(request.body);
    if (!body.success) return bad(reply, body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    try {
      const result = tutor.addTopics(body.data);
      announce(result);
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/topics/:id/content', async (request, reply) => {
    const body = TopicContentSchema.safeParse(request.body);
    if (!body.success) return bad(reply, body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    try {
      const result = tutor.updateTopicContent(request.params.id, body.data);
      announce(result);
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/resources', async (request, reply) => {
    const body = ResourcesBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    if (!store.index().topicById.has(request.params.id)) return reply.code(404).send({ error: 'unknown topic' });
    const { resources } = await import('./db/schema');
    const now = new Date().toISOString();
    for (const r of body.data.resources) {
      store.db
        .insert(resources)
        .values({ id: `res_${Math.random().toString(36).slice(2, 12)}`, topicId: request.params.id, level: r.level ?? null, kind: r.kind, title: r.title, url: r.url, author: r.author ?? null, minutes: r.minutes ?? null, verifiedAt: now })
        .run();
    }
    broadcast({ type: 'state-changed', topicIds: [request.params.id] });
    return { ok: true, added: body.data.resources.length };
  });

  // --- steps of about half an hour (S-126) ---

  const steps = new Steps(store);
  const StepLevel = z.coerce.number().int().min(1).max(3);
  const StepDraftSchema = z.object({ title: z.string().trim().min(1).max(120), note: z.string().trim().max(240).default(''), minutes: z.number().int().min(5).max(120).default(30) });

  app.get<{ Params: { id: string } }>('/api/topics/:id/steps', async (request, reply) => {
    const levels = steps.list(request.params.id);
    return levels ? { levels, progress: steps.progress(request.params.id) } : reply.code(404).send({ error: 'unknown topic' });
  });

  /** The learner ticks a step, or opens it again. */
  app.post<{ Params: { id: string; level: string; position: string } }>('/api/topics/:id/steps/:level/:position', async (request, reply) => {
    const level = StepLevel.safeParse(request.params.level);
    const body = z.object({ done: z.boolean() }).safeParse(request.body);
    if (!level.success || !body.success) return bad(reply);
    if (!steps.setDone(request.params.id, level.data as 1 | 2 | 3, Number(request.params.position), body.data.done)) return reply.code(404).send({ error: 'No such step.' });
    broadcast({ type: 'state-changed', topicIds: [request.params.id] });
    snapshots.touch();
    return { ok: true, progress: steps.progress(request.params.id) };
  });

  /** The tutor: the learner has shown this step of the level being learned (it and the ones before it are done). */
  app.post<{ Params: { id: string } }>('/api/topics/:id/steps/reached', async (request, reply) => {
    const body = z.object({ position: z.number().int().min(1).max(40) }).safeParse(request.body);
    if (!body.success) return bad(reply);
    const progress = steps.reached(request.params.id, body.data.position);
    if (!progress) return reply.code(404).send({ error: 'No steps to mark there.' });
    broadcast({ type: 'state-changed', topicIds: [request.params.id] });
    snapshots.touch();
    return { ok: true, progress };
  });

  /** The tutor's own plan for a level replaces the steps derived from the objectives (once). */
  app.put<{ Params: { id: string; level: string } }>('/api/topics/:id/steps/:level', async (request, reply) => {
    const level = StepLevel.safeParse(request.params.level);
    const body = z.object({ steps: z.array(StepDraftSchema).min(1).max(12) }).safeParse(request.body);
    if (!level.success || !body.success) return bad(reply);
    const planned = steps.plan(request.params.id, level.data as 1 | 2 | 3, body.data.steps);
    if (planned) broadcast({ type: 'state-changed', topicIds: [request.params.id] });
    return { ok: true, planned };
  });

  // --- profile, preferences, inbox ---

  app.get('/api/profile', async () => tutor.profile());

  app.post('/api/profile/preferences', async (request, reply) => {
    const body = PreferenceBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    const preference = tutor.addPreference(body.data.text, body.data.source);
    broadcast({ type: 'state-changed', toast: { text: preference ? 'Preference saved for future sessions' : 'That preference was already saved' } });
    snapshots.touch();
    return { ok: true, preference };
  });

  app.patch<{ Params: { id: string } }>('/api/profile/preferences/:id', async (request, reply) => {
    const body = PreferencePatch.safeParse(request.body);
    if (!body.success) return bad(reply);
    if (!tutor.updatePreference(request.params.id, body.data)) return reply.code(404).send({ error: 'unknown preference' });
    snapshots.touch();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/profile/preferences/:id', async (request, reply) => {
    if (!tutor.removePreference(request.params.id)) return reply.code(404).send({ error: 'unknown preference' });
    snapshots.touch();
    return { ok: true };
  });

  app.put('/api/profile/settings', async (request, reply) => {
    const body = SettingsBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    tutor.updateSettings(body.data);
    return { ok: true, settings: tutor.settings() };
  });

  app.get('/api/settings', async () => ({ ...tutor.settings(), demo: config.demo, vaultDir: config.demo ? null : config.vaultDir }));

  app.get('/api/inbox', async () => tutor.inbox());

  app.post('/api/inbox', async (request, reply) => {
    const body = InboxBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    const id = tutor.addInbox(body.data.text, body.data.topicGuess);
    broadcast({ type: 'state-changed', toast: { text: 'Added to your inbox' } });
    snapshots.touch();
    return { ok: true, id };
  });

  // --- memory and calibration (Phase 3) ---

  app.get<{ Querystring: { limit?: string } }>('/api/reviews', async (request) => tutor.reviews(Number(request.query.limit) || 50));

  app.get<{ Params: { id: string }; Querystring: { questions?: string } }>('/api/calibration/:id', async (request, reply) => {
    const set = tutor.calibration(request.params.id, request.query.questions === '1');
    return set ?? reply.code(404).send({ error: 'unknown cluster or topic' });
  });

  /** Many levels at once: the self-rating sheet (self) or a finished calibration probe (verified). */
  app.post('/api/calibration', async (request, reply) => {
    const body = RateBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    try {
      const result = editor.setMasteryBatch(body.data.entries, body.data.evidence, body.data.where);
      announce(result);
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get<{ Querystring: { limit?: string } }>('/api/foundations', async (request) => tutor.foundations(Math.min(10, Number(request.query.limit) || 10)));

  app.get('/api/tune', async () => tutor.tuningData());
  app.post('/api/tune/done', async () => {
    tutor.markTuned();
    return { ok: true, ...tutor.tuneStatus() };
  });

  // --- evidence from other tools (A6) ---

  app.post('/api/evidence', async (request, reply) => {
    const body = EvidenceBody.safeParse(request.body);
    if (!body.success) return bad(reply, body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const result = tutor.ingestEvidence(body.data.events);
    announce(result);
    return { ok: true, ...result };
  });

  // --- launching a session in the learner's terminal ---

  app.post('/api/launch', async (request, reply) => {
    const body = LaunchBody.safeParse(request.body);
    if (!body.success) return bad(reply);
    if (body.data.topicId && !store.index().topicById.has(body.data.topicId)) return reply.code(404).send({ error: 'unknown topic' });
    let command: string;
    try {
      command = slashCommand(body.data.action, body.data.topicId, body.data.level);
    } catch (error) {
      return bad(reply, (error as Error).message);
    }
    const preferences = tutor.settings();
    const plan = planLaunch({
      cwd: config.repoRoot,
      command,
      model: preferences.tutorModel,
      terminal: preferences.terminal || undefined,
      title: `Brain ${command}`,
      // A server on another port (the demo, for one) tells the session where to find it.
      env: config.port === 4747 ? {} : { BRAIN_URL: `http://127.0.0.1:${config.port}` },
    });
    // Tests and headless machines can ask for the plan without opening a window.
    const launched = process.env.BRAIN_LAUNCH === 'off' ? false : await runLaunch(plan);
    return { ok: true, launched, terminal: plan.terminal, command: plan.fallback };
  });
}
