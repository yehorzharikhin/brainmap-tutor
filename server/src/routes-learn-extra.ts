import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BudgetError, type ChatTutor } from './ai/chat';
import { ProviderError } from './ai/types';
import { Materials, VERDICTS, type Verify } from './materials';
import { PAGE_CSP } from './pages';
import type { Store } from './store';

/** S-230, S-231: the tutor's pages for a topic, and its materials for extra learning. */
export function registerLearnExtraRoutes(app: FastifyInstance, store: Store, chat: ChatTutor, options: { verify?: Verify } = {}): Materials {
  const materials = new Materials(store, chat, options.verify);
  const topicOf = (id: string) => store.graph().topics.some((x) => x.id === id);

  app.get<{ Params: { id: string } }>('/api/topics/:id/pages', async (request, reply) => {
    if (!topicOf(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    return { pages: chat.pages.list(request.params.id) };
  });

  // The page itself, sandboxed by its own headers: opened in Brain's frame or on its own in a tab, it gets an
  // opaque origin and no network, so it cannot read or change anything of the learner's.
  app.get<{ Params: { id: string } }>('/api/pages/:id/raw', async (request, reply) => {
    const html = chat.pages.html(request.params.id);
    if (html === null) return reply.code(404).type('text/plain').send('No such page.');
    return reply
      .header('content-security-policy', PAGE_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .header('cross-origin-opener-policy', 'same-origin')
      .header('cache-control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(html);
  });

  app.delete<{ Params: { id: string } }>('/api/pages/:id', async (request, reply) => {
    return chat.pages.remove(request.params.id) ? { ok: true } : reply.code(404).send({ error: 'No such page.' });
  });

  app.get<{ Params: { id: string } }>('/api/topics/:id/materials', async (request, reply) => {
    if (!topicOf(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    return materials.view(request.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/materials/refresh', async (request, reply) => {
    if (!topicOf(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    const abort = new AbortController();
    request.raw.on('close', () => !reply.raw.writableEnded && abort.abort());
    try {
      return await materials.refresh(request.params.id, abort.signal);
    } catch (error) {
      if (error instanceof BudgetError) return reply.code(402).send({ error: "Today's token budget is used up." });
      if (error instanceof ProviderError) return reply.code(409).send({ error: error.message });
      throw error;
    }
  });

  app.put<{ Params: { id: string } }>('/api/extra-materials/:id', async (request, reply) => {
    const body = z.object({ verdict: z.enum(VERDICTS).nullable() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Say done, useful or not useful.' });
    const item = materials.mark(request.params.id, body.data.verdict);
    return item ? { item } : reply.code(404).send({ error: 'No such material.' });
  });

  app.delete<{ Params: { id: string } }>('/api/extra-materials/:id', async (request, reply) => {
    return materials.remove(request.params.id) ? { ok: true } : reply.code(404).send({ error: 'No such material.' });
  });

  return materials;
}
