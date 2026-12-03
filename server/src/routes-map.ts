import { describePlan, type GraphData } from '@brain/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BudgetError, type ChatTutor } from './ai/chat';
import { DraftError, draftMapChange } from './ai/mapper';
import { ProviderError } from './ai/types';
import { EditError } from './edits';
import { MapEditor, NothingToAdd, proposalBrief, type ProposalView } from './mapedit';
import type { Snapshots } from './snapshot';
import { extractSource, SourceError } from './sources';
import { canvasByProbe, canvasCourse, canvasHome, canvasTokenName, CanvasTokenNeeded, fetchCanvasCourse } from './sources/canvas';
import { fetchPage, type PageSource } from './sources/web';
import { chatShare, fetchChatShare } from './sources/chatshare';
import { fetchYoutube, youtubeTarget } from './sources/youtube';
import type { Store } from './store';

/** What the browser receives while a draft is written, one JSON object per line. */
export type DraftEvent =
  | { type: 'start'; provider: string; model: string }
  | { type: 'progress'; topics: number }
  | { type: 'proposal'; proposal: ProposalView }
  | { type: 'budget'; used: number; budget: number }
  | { type: 'error'; message: string; nothing?: boolean };

export type MapEvent = { type: 'proposal'; id: string | null };

interface Deps {
  store: Store;
  map: MapEditor;
  chat: ChatTutor;
  seed: () => GraphData | null;
  origin: () => 'seed' | 'own';
  snapshots: Snapshots;
  broadcast(event: { type: 'state-changed'; topicIds?: string[]; toast?: { text: string; undoId?: number } } | MapEvent): void;
}

const SourceBody = z.object({
  name: z.string().min(1).max(200),
  type: z.string().max(120).optional(),
  /** File contents, base64. */
  data: z.string().max(30_000_000).optional(),
  text: z.string().max(400_000).optional(),
});

const DraftBody = z.object({
  kind: z.enum(['build', 'add', 'grow', 'course']).default('add'),
  /** A25: the course's name, when drafting a course. */
  courseTitle: z.string().max(200).optional(),
  request: z.string().max(20_000).default(''),
  sources: z.array(z.object({ name: z.string().max(200), text: z.string().max(200_000) })).max(8).default([]),
  /** S-116: pasted or attached pictures (a screenshot of a syllabus, a photo of notes) the model reads with the rest. */
  images: z.array(z.object({ mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string().max(7_500_000) })).max(4).default([]),
  clusterId: z.string().max(120).optional(),
  /** S-72: drafting topics that came up in a Learn conversation about this topic. */
  topicId: z.string().max(120).optional(),
  /** Refine the open proposal with these words instead of starting over. */
  // S-64: `marked` says in words what the learner marked on the preview (knows, new to, left out).
  refine: z.object({ proposalId: z.string(), feedback: z.string().min(2).max(4000), marked: z.string().max(4000).optional() }).optional(),
  confirm: z.boolean().optional(),
});

/**
 * One web address read as a source: a Canvas course through its API with the learner's token (S-182), a shared
 * chat (S-214), a YouTube video or playlist (S-212), else one public page (S-111). Used by `/api/sources/fetch`
 * and by a link kept in a topic's files (S-227).
 */
export async function readLink(chat: ChatTutor, url: string, token?: string): Promise<PageSource> {
  const home = canvasHome(url);
  if (home) throw new SourceError(`That is your Canvas home, not a course. Open the course in Canvas and copy its address: it has /courses/ and a number in it.`);
  const canvas = canvasCourse(url) ?? (youtubeTarget(url) ? null : await canvasByProbe(url));
  if (canvas) {
    const name = canvasTokenName(canvas.host);
    const out = await fetchCanvasCourse(url, token ?? chat.keys.getNamed(name));
    if (token) chat.keys.setNamed(name, token);
    return out;
  }
  if (chatShare(url)) return fetchChatShare(url);
  if (youtubeTarget(url)) return fetchYoutube(url);
  return fetchPage(url);
}

/** Map editing and onboarding (A16, A17): sources, drafts by the learner's model, proposals, apply with Undo. */
export function registerMapRoutes(app: FastifyInstance, { store, map, chat, seed, origin, snapshots, broadcast }: Deps): void {
  type Reply = { code(status: number): { send(body: unknown): unknown } };
  const refuse = (reply: Reply, error: unknown) => {
    if (error instanceof EditError || error instanceof SourceError) return reply.code(400).send({ error: error.message });
    throw error;
  };

  app.get('/api/map/state', async () => ({
    origin: origin(),
    empty: store.graph().topics.length === 0,
    proposal: map.openProposal(),
    domains: store.graph().domains.map((d) => ({ id: d.id, name: d.name })),
  }));

  app.post('/api/sources/extract', { bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    const body = SourceBody.safeParse(request.body);
    if (!body.success || (!body.data.data && body.data.text === undefined)) return reply.code(400).send({ error: 'Send a file or some text.' });
    try {
      const out = await extractSource({ name: body.data.name, type: body.data.type, text: body.data.text, bytes: body.data.data ? Buffer.from(body.data.data, 'base64') : undefined });
      return { ...out, chars: out.text.length };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // S-212: a picture (a screenshot, a photographed handout) written out as text by the learner's AI, so it can be
  // kept as course material like any document.
  app.post('/api/sources/read-image', { bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    const body = z.object({ name: z.string().max(300).default('picture'), mime: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string().min(16) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Send a PNG, JPEG, GIF or WebP picture.' });
    try {
      const out = await chat.complete({
        system: 'You write out what a picture says, for a student\'s course notes. Give all of its text as plain Markdown, in reading order: headings, lists and tables kept, formulas in LaTeX between $ signs. A diagram or photo gets one line saying what it shows. Nothing else: no comment, no summary.',
        user: 'Write out this picture.',
        images: [{ mime: body.data.mime, data: body.data.data }],
        tier: 'light',
        purpose: 'read-image',
        signal: AbortSignal.timeout(90_000),
      });
      const text = out.text.trim();
      if (text.length < 3) return reply.code(422).send({ error: 'Nothing could be read from that picture.' });
      return { name: body.data.name, kind: 'image', text: text.slice(0, 60_000), chars: Math.min(text.length, 60_000), truncated: text.length > 60_000 };
    } catch (error) {
      if (error instanceof BudgetError) return reply.code(429).send({ error: "Today's token budget is used up. Raise it in Settings." });
      if (error instanceof ProviderError) return reply.code(422).send({ error: `A picture is read by your AI. ${error.message}` });
      return refuse(reply, error);
    }
  });

  // S-111: one public web page as a source (no crawling, no signed-in pages).
  app.post('/api/sources/fetch', async (request, reply) => {
    const body = z.object({ url: z.string().trim().min(4).max(2000), token: z.string().trim().min(8).max(400).optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Give a web address.' });
    try {
      const out = await readLink(chat, body.data.url, body.data.token);
      return { ...out, chars: out.text.length };
    } catch (error) {
      // S-212: what to do, in two steps, with the page where the token is made one click away.
      if (error instanceof CanvasTokenNeeded) return reply.code(400).send({ error: error.message, needs: 'canvas-token', host: error.host, tokenUrl: `https://${error.host}/profile/settings` });
      return refuse(reply, error);
    }
  });

  app.post('/api/map/draft', { bodyLimit: 34 * 1024 * 1024 }, async (request, reply) => {
    const body = DraftBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'That request was not understood.' });
    const input = body.data;
    if (input.kind === 'add' && !input.request.trim() && input.sources.length + input.images.length === 0 && !input.refine) return reply.code(400).send({ error: 'Say what to add, or attach a file or a link.' });
    if (input.kind === 'course' && input.sources.length + input.images.length === 0 && !input.refine) return reply.code(400).send({ error: 'A course needs its syllabus or worksheets: a file, a link or a screenshot.' });
    if (input.kind === 'grow' && !input.clusterId) return reply.code(400).send({ error: 'Which cluster?' });
    const previous = input.refine ? map.proposal(input.refine.proposalId) : null;
    if (input.refine && !previous) return reply.code(404).send({ error: 'That proposal is gone.' });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const emit = (event: DraftEvent) => {
      if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`);
    };
    // A refinement keeps what the first draft was made from.
    const kind = previous ? (previous.origin === 'tutor' ? 'add' : previous.origin) : input.kind;
    const asked = previous ? previous.request : input.request;
    const sources = input.sources;
    try {
      const change = await draftMapChange(
        chat,
        store,
        seed(),
        {
          kind,
          request: asked,
          sources,
          images: input.images,
          clusterId: input.clusterId,
          topicId: input.topicId,
          courseTitle: input.courseTitle,
          previous: previous && input.refine ? { change: map.changeOf(previous.id)!, feedback: input.refine.feedback, earlier: previous.rounds.map((r) => r.feedback), marked: input.refine.marked } : undefined,
        },
        {
          signal: controller.signal,
          confirm: input.confirm,
          onStart: (info) => emit({ type: 'start', ...info }),
          onProgress: (p) => emit({ type: 'progress', topics: p.topics }),
        },
      );
      const proposal = map.propose({
        change,
        origin: kind,
        request: asked,
        sources: sources.length ? sources.map((s) => ({ name: s.name, chars: s.text.length })) : (previous?.sources ?? []),
        about: kind === 'build' ? asked : undefined,
        // A course keeps its materials' text until it is applied; a redraft carries them on.
        materials: kind === 'course' ? (sources.length ? sources : (previous ? map.materialsOf(previous.id) : [])) : undefined,
        rounds: previous && input.refine ? [...previous.rounds, { feedback: input.refine.feedback.trim(), before: previous.origin === 'build' ? `${previous.plan.topics.length} topics in ${previous.plan.clusters.length} clusters` : describePlan(previous.plan) }] : [],
      });
      emit({ type: 'proposal', proposal });
      broadcast({ type: 'proposal', id: proposal.id });
    } catch (error) {
      if (error instanceof BudgetError) emit({ type: 'budget', used: error.used, budget: error.budget });
      else if (controller.signal.aborted) emit({ type: 'error', message: 'Stopped.' });
      else if (error instanceof NothingToAdd) emit({ type: 'error', message: error.message, nothing: true });
      else if (error instanceof ProviderError || error instanceof DraftError || error instanceof EditError) emit({ type: 'error', message: error.message });
      else emit({ type: 'error', message: `Drafting stopped: ${(error as Error).message}` });
    }
    res.end();
  });

  // The tutor's propose_map_change: no model call here, the change arrives ready.
  app.post('/api/map/proposals', async (request, reply) => {
    const body = z.object({ change: z.unknown(), origin: z.enum(['tutor', 'add']).default('tutor'), request: z.string().max(4000).optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Send a change.' });
    try {
      const proposal = map.propose({ change: body.data.change, origin: body.data.origin, request: body.data.request });
      broadcast({ type: 'proposal', id: proposal.id });
      return proposalBrief(proposal);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/map/proposals/:id', async (request, reply) => map.proposal(request.params.id) ?? reply.code(404).send({ error: 'No such proposal.' }));

  app.post<{ Params: { id: string } }>('/api/map/proposals/:id/apply', async (request, reply) => {
    const body = z.object({ leaveOut: z.array(z.string().max(200)).max(500).default([]), marks: z.record(z.string().max(200), z.enum(['know', 'new'])).default({}) }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'That request was not understood.' });
    try {
      const result = map.apply(request.params.id, body.data.leaveOut, body.data.marks);
      broadcast({ type: 'state-changed', topicIds: result.topicIds });
      broadcast({ type: 'proposal', id: null });
      snapshots.touch();
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/map/proposals/:id/drop', async (request, reply) => {
    try {
      map.drop(request.params.id);
      broadcast({ type: 'proposal', id: null });
      return { ok: true };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get<{ Querystring: { topics?: string } }>('/api/map/start', async (request) => ({ start: map.startHere((request.query.topics ?? '').split(',').filter(Boolean)) }));

  app.post<{ Params: { id: string } }>('/api/clusters/:id/move', async (request, reply) => {
    const body = z.object({ domainId: z.string().min(1).max(120) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Choose a domain.' });
    try {
      const result = map.moveCluster(request.params.id, body.data.domainId);
      broadcast({ type: 'state-changed', topicIds: result.topicIds });
      snapshots.touch();
      return { ok: true, ...result };
    } catch (error) {
      return refuse(reply, error);
    }
  });
}
