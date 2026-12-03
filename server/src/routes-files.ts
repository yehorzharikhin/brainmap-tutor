import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ChatTutor } from './ai/chat';
import { markdownToDocx } from './docx';
import { readLink } from './routes-map';
import { SourceError } from './sources';
import type { Store } from './store';
import { MAX_FILE_BYTES, type TopicFiles } from './topic-files';

interface Deps {
  store: Store;
  files: TopicFiles;
  chat: ChatTutor;
  broadcast(event: { type: 'state-changed'; topicIds?: string[] }): void;
}

/** A file name for a header: only what every system takes. */
const headerName = (name: string) => name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';

/**
 * S-227: a topic's files beside its notes (upload, a link, the file as it is,
 * the text read from it, delete), and S-229: a Markdown text as a Word file.
 */
export function registerFileRoutes(app: FastifyInstance, { store, files, chat, broadcast }: Deps): void {
  // The upload is the file's own bytes, so the browser can report real progress while it goes.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES + 1024 }, (_request, body, done) => done(null, body));

  const known = (topicId: string) => store.index().topicById.has(topicId);
  const changed = (topicId: string) => broadcast({ type: 'state-changed', topicIds: [topicId] });

  app.get<{ Params: { id: string } }>('/api/topics/:id/files', async (request, reply) => {
    if (!known(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    return { files: files.list(request.params.id) };
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/files', { bodyLimit: MAX_FILE_BYTES + 1024 }, async (request, reply) => {
    if (!known(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: 'Send the file itself (application/octet-stream).' });
    const header = request.headers['x-file-name'];
    let name = 'file';
    try {
      name = decodeURIComponent(String(Array.isArray(header) ? header[0] : (header ?? 'file')));
    } catch {
      // A name that was not encoded: keep the default.
    }
    const type = String(request.headers['x-file-type'] ?? '');
    try {
      const file = await files.add(request.params.id, { name, type, bytes: request.body });
      changed(request.params.id);
      return { file };
    } catch (error) {
      if (error instanceof SourceError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>('/api/topics/:id/files/link', async (request, reply) => {
    if (!known(request.params.id)) return reply.code(404).send({ error: 'No such topic.' });
    const body = z.object({ url: z.string().trim().min(4).max(2000) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Give a web address.' });
    try {
      const file = await files.addLink(request.params.id, body.data.url, (url) => readLink(chat, url));
      changed(request.params.id);
      return { file };
    } catch (error) {
      if (error instanceof SourceError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  app.get<{ Params: { id: string } }>('/api/files/:id', async (request, reply) => {
    const found = files.raw(request.params.id);
    if (!found) return reply.code(404).send({ error: 'No such file.' });
    return reply
      .header('content-type', found.file.mime)
      .header('content-disposition', `inline; filename="${headerName(found.file.name)}"`)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .send(found.data);
  });

  app.get<{ Params: { id: string } }>('/api/files/:id/text', async (request, reply) => {
    const found = files.text(request.params.id);
    if (!found) return reply.code(404).send({ error: 'No such file.' });
    return found;
  });

  app.delete<{ Params: { id: string } }>('/api/files/:id', async (request, reply) => {
    const gone = files.remove(request.params.id);
    if (!gone) return reply.code(404).send({ error: 'No such file.' });
    changed(gone.topicId);
    return { ok: true };
  });

  app.post('/api/export/docx', { bodyLimit: 4 * 1024 * 1024 }, async (request, reply) => {
    const body = z.object({ title: z.string().max(300).default(''), markdown: z.string().max(2_000_000), name: z.string().max(200).optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Send the text to write.' });
    const data = Buffer.from(markdownToDocx(body.data.title, body.data.markdown));
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .header('content-disposition', `attachment; filename="${headerName(body.data.name ?? 'document.docx')}"`)
      .send(data);
  });
}
