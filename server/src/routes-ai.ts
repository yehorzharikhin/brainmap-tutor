import { VISUAL_KINDS, VISUAL_VERDICTS } from '@brain/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AiSettingsPatch, AttachmentSchema, MAX_ATTACHMENTS, type ChatTutor, type TurnEvent } from './ai/chat';
import { KEY_NAMES, type KeyProvider } from './ai/keys';
import type { AutoTune } from './ai/tune';
import { ProviderError } from './ai/types';

const TurnBody = z
  .object({
    text: z.string().max(20_000).optional(),
    mode: z.string().max(20).optional(),
    target: z.number().int().min(1).max(3).optional(),
    end: z.boolean().optional(),
    confirm: z.boolean().optional(),
    attachments: z.array(AttachmentSchema).max(MAX_ATTACHMENTS).optional(),
  })
  .refine((b) => Boolean(b.text?.trim()) || Boolean(b.mode) || b.end === true || Boolean(b.attachments?.length), 'Nothing to send.')
  .refine((b) => !(b.mode && b.end), 'A session cannot start and end in one turn.');

/** Routes of the in-app tutor (A18). A turn streams newline-delimited JSON events. */
export function registerAiRoutes(app: FastifyInstance, chat: ChatTutor, autoTune: AutoTune): void {
  app.addContentTypeParser('audio/wav', { parseAs: 'buffer', bodyLimit: 12 * 1024 * 1024 }, (_request, body, done) => done(null, body));

  // The tutor tunes itself (ADR 0022): the log, the switch, a run on request, revert, and the answer to a big change.
  app.get('/api/tune/log', async () => autoTune.view());
  app.put('/api/tune/auto', async (request, reply) => {
    const body = z.object({ auto: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That request was not understood.' });
    autoTune.setAuto(body.data.auto);
    return autoTune.view();
  });
  app.post('/api/tune/run', async (_request, reply) => {
    try {
      const { applied, pending } = await autoTune.run();
      return { ok: true, applied: applied.length, pending: pending.length, ...autoTune.view() };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : 'Tuning failed.' });
    }
  });
  app.post<{ Params: { id: string } }>('/api/tune/log/:id/revert', async (request, reply) => (autoTune.revert(request.params.id) ? autoTune.view() : reply.code(404).send({ error: 'Nothing to revert there.' })));
  app.post<{ Params: { id: string } }>('/api/tune/log/:id/decide', async (request, reply) => {
    const body = z.object({ accept: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That request was not understood.' });
    return autoTune.decide(request.params.id, body.data.accept) ? autoTune.view() : reply.code(404).send({ error: 'That change is no longer waiting.' });
  });

  app.get('/api/ai', async () => ({ ...(await chat.providersView()), usage: chat.usage() }));

  app.put('/api/ai/settings', async (request, reply) => {
    const body = AiSettingsPatch.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Those settings were not understood.' });
    if (body.data.provider && !chat.providers.some((p) => p.id === body.data.provider)) return reply.code(400).send({ error: 'Unknown provider.' });
    return { ok: true, settings: chat.updateSettings(body.data) };
  });

  // Keys are written to the local keys file and never sent back, only whether one is set.
  app.put<{ Params: { provider: string } }>('/api/ai/keys/:provider', async (request, reply) => {
    const provider = request.params.provider as KeyProvider;
    if (!(provider in KEY_NAMES)) return reply.code(404).send({ error: 'No such provider key.' });
    const body = z.object({ key: z.string().trim().min(8).max(400).regex(/^[\x21-\x7e]+$/).nullable() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That does not look like an API key.' });
    chat.keys.set(provider, body.data.key);
    return { ok: true, keySource: chat.keys.source(provider) };
  });

  app.get('/api/ai/usage', async () => chat.usage());

  // "Test connection": a one-word round trip to the chosen (or given) provider.
  app.post('/api/ai/test', async (request, reply) => {
    const body = z.object({ provider: z.string().max(40).optional() }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Unknown provider.' });
    return chat.testConnection(body.data.provider);
  });

  // Dictation in browsers without their own (S-62): a 16 kHz mono WAV in, text out,
  // through the connected provider when it can; `text: null` tells the browser to transcribe locally.
  app.post('/api/ai/transcribe', { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    const body = request.body;
    if (!Buffer.isBuffer(body) || body.length < 44) return reply.code(400).send({ error: 'Send the recording as audio/wav.' });
    const text = await chat.transcribe(new Uint8Array(body));
    // null: the connected model has no speech to text, so the browser transcribes locally.
    return { text };
  });

  // ----- A3: verdicts on visuals, and what has been learned from them -----

  app.post('/api/visuals/feedback', async (request, reply) => {
    const body = z
      .object({
        kind: z.enum(VISUAL_KINDS),
        verdict: z.enum(VISUAL_VERDICTS).nullable(),
        key: z.string().min(1).max(120).optional(),
        topicId: z.string().max(120).optional(),
        threadId: z.string().max(60).optional(),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That rating was not understood.' });
    const saved = chat.visuals.record(body.data);
    if (body.data.threadId) chat.visualNews.add(body.data.threadId);
    return { ok: true, ...saved };
  });

  // A23: how a visual was used (added up), reported by the Learn screen.
  app.post('/api/visuals/signals', async (request, reply) => {
    const body = z
      .object({
        signals: z
          .array(
            z.object({
              key: z.string().min(1).max(120),
              kind: z.enum(VISUAL_KINDS),
              topicId: z.string().max(120).optional(),
              threadId: z.string().max(60).optional(),
              interactions: z.number().int().min(0).max(10_000).default(0),
              viewMs: z.number().int().min(0).max(3_600_000).default(0),
            }),
          )
          .max(50),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Those signals were not understood.' });
    for (const s of body.data.signals) chat.visuals.signal(s);
    return { ok: true };
  });

  app.get<{ Querystring: { threadId?: string } }>('/api/visuals/feedback', async (request) => ({ verdicts: request.query.threadId ? chat.visuals.forThread(request.query.threadId) : {} }));

  app.get<{ Querystring: { domain?: string } }>('/api/visuals/preferences', async (request) => {
    const domain = request.query.domain || null;
    return { ranking: chat.visuals.ranking(domain), overall: chat.visuals.ranking(null), domains: chat.visuals.domains(), overrides: chat.visuals.overrides() };
  });

  app.put('/api/visuals/overrides', async (request, reply) => {
    const body = z.object({ kind: z.enum(VISUAL_KINDS), override: z.enum(['prefer', 'avoid']).nullable() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That choice was not understood.' });
    return { ok: true, overrides: chat.visuals.setOverride(body.data.kind, body.data.override) };
  });

  app.get<{ Querystring: { q?: string } }>('/api/threads', async (request) => chat.threads(request.query.q?.slice(0, 200)));

  app.post('/api/threads', async (request, reply) => {
    const body = z.object({ topicId: z.string().regex(/^[a-z0-9-]+$/) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'A topic is needed.' });
    try {
      return { id: chat.openThread(body.data.topicId) };
    } catch (error) {
      return reply.code(error instanceof ProviderError ? 404 : 500).send({ error: (error as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>('/api/threads/:id', async (request, reply) => chat.thread(request.params.id) ?? reply.code(404).send({ error: 'No such thread.' }));

  // S-295: delete a chat (its messages only), and put it back from the toast's Undo.
  app.delete<{ Params: { id: string } }>('/api/threads/:id', async (request, reply) => {
    const result = chat.removeThread(request.params.id);
    if (result === 'missing') return reply.code(404).send({ error: 'No such thread.' });
    if (result === 'running') return reply.code(409).send({ error: 'The tutor is still answering in this chat.' });
    return { ok: true };
  });

  // The composer's Stop. An End runs on to its record when the page goes; this ends it, and any other reply, at once.
  app.post<{ Params: { id: string } }>('/api/threads/:id/stop', async (request) => ({ ok: true, stopped: chat.stopReply(request.params.id) }));

  // S-320: start the chat afresh; the earlier conversation stays, folded, and the tutor no longer sees it.
  app.post<{ Params: { id: string } }>('/api/threads/:id/fresh', async (request, reply) => {
    const result = chat.freshStart(request.params.id);
    if (result === 'missing') return reply.code(404).send({ error: 'No such thread.' });
    if (result === 'running') return reply.code(409).send({ error: 'The tutor is still answering in this chat.' });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/threads/:id/restore', async (request, reply) => {
    const result = chat.restoreThread(request.params.id);
    if (result === 'gone') return reply.code(404).send({ error: 'That chat can no longer be brought back.' });
    if (result === 'taken') return reply.code(409).send({ error: 'This topic has a new chat now.' });
    return { ok: true, thread: chat.threads().find((x) => x.id === request.params.id) ?? null };
  });

  // Images attached in Learn (S-63), kept next to the database.
  app.get<{ Params: { file: string } }>('/api/attachments/:file', async (request, reply) => {
    const found = chat.attachment(request.params.file);
    if (!found) return reply.code(404).send({ error: 'No such attachment.' });
    return reply.header('content-type', found.mime).header('cache-control', 'private, max-age=31536000, immutable').send(found.data);
  });

  app.post<{ Params: { id: string } }>('/api/threads/:id/turn', { bodyLimit: 24 * 1024 * 1024 }, async (request, reply) => {
    const body = TurnBody.safeParse(request.body);
    if (!body.success) {
      // Says what was wrong: "Nothing to send." named another fault for a message too long or a seventh file.
      const issue = body.error.issues[0];
      const at = String(issue?.path[0] ?? '');
      const error =
        at === 'text'
          ? 'That message is too long to send: attach it as a document instead.'
          : at === 'attachments'
            ? issue?.code === 'too_big' && issue.path.length === 1
              ? `One message takes at most ${MAX_ATTACHMENTS} files.`
              : 'An attached file could not be read.'
            : issue?.code === 'custom'
              ? issue.message
              : 'That request was not understood.';
      return reply.code(400).send({ error });
    }
    if (!chat.thread(request.params.id)) return reply.code(404).send({ error: 'No such thread.' });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const controller = new AbortController();
    // The learner closed the page: stop the model too (an End runs on to its record; only POST /stop ends it).
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const emit = (event: TurnEvent) => {
      if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await chat.turn(request.params.id, body.data, emit, controller.signal);
    } catch (error) {
      emit({ type: 'error', message: (error as Error).message });
    }
    res.end();
  });
}
