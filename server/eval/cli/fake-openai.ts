/**
 * A fake OpenAI Responses endpoint for measuring what Codex sends (S-290).
 * Codex's built-in provider is pointed here (`openai_base_url`); it speaks
 * the Responses API over a WebSocket first and over HTTPS (SSE) as the
 * fallback, and both are answered. Every request body is kept; each gets a
 * short canned reply and a plausible usage: input counted with o200k_base,
 * cached = the prefix it shares with the longest-matching earlier request
 * (OpenAI's rule: 1,024 tokens or more, in steps of 128).
 */
import Fastify from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import { cacheable, commonPrefix, countTokens, encode, rendered, type ResponsesBody } from './tokens';

export interface FakeRequest {
  n: number;
  at: number;
  transport: 'http' | 'ws';
  /** A WebSocket `response.create` with `generate: false` only warms the cache. */
  warmup: boolean;
  body: ResponsesBody;
  inputTokens: number;
  /** Tokens shared with the best earlier request (the stable prefix). */
  prefixTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export interface FakeOpenAI {
  url: string;
  requests: FakeRequest[];
  close(): Promise<void>;
}

/** A plausible tutor reply: a short explanation and one question (about 90 tokens). */
export const CANNED_REPLY =
  'Good start. A gradient points uphill, so a step against it lowers the loss; the learning rate says how far each step goes. Too large a rate overshoots the minimum and can diverge; too small a rate crawls. Picture a ball rolling into a valley.\n\nWhat happens to the loss after one step if the learning rate is far too large?';

export async function startFakeOpenAI(options: { port?: number; reply?: (body: ResponsesBody) => string } = {}): Promise<FakeOpenAI> {
  const app = Fastify({ bodyLimit: 64 * 1024 * 1024 });
  await app.register(fastifyWebsocket);
  const requests: FakeRequest[] = [];
  const seen: number[][] = [];

  function record(body: ResponsesBody, transport: FakeRequest['transport']): { req: FakeRequest; events: object[] } {
    const tokens = encode(rendered(body));
    const prefix = seen.reduce((best, s) => Math.max(best, commonPrefix(s, tokens)), 0);
    seen.push(tokens);
    const warmup = body.generate === false;
    const text = warmup ? '' : (options.reply ?? (() => CANNED_REPLY))(body);
    const n = requests.length + 1;
    const req: FakeRequest = { n, at: Date.now(), transport, warmup, body, inputTokens: tokens.length, prefixTokens: prefix, cachedTokens: cacheable(prefix), outputTokens: countTokens(text) };
    requests.push(req);
    const id = `resp_fake_${n}`;
    const usage = { input_tokens: req.inputTokens, input_tokens_details: { cached_tokens: req.cachedTokens }, output_tokens: req.outputTokens, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: req.inputTokens + req.outputTokens };
    const item = { type: 'message', role: 'assistant', id: `msg_fake_${n}`, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    const events: object[] = [{ type: 'response.created', response: { id, status: 'in_progress', output: [] } }];
    if (!warmup) {
      events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
      events.push({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: text });
      events.push({ type: 'response.output_item.done', output_index: 0, item });
    }
    events.push({ type: 'response.completed', response: { id, status: 'completed', output: warmup ? [] : [item], usage } });
    return { req, events };
  }

  app.post('/v1/responses', async (request, reply) => {
    const { events } = record(request.body as ResponsesBody, 'http');
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const e of events) reply.raw.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify({ sequence_number: 0, ...e })}\n\n`);
    reply.raw.end();
    return reply;
  });

  app.get('/v1/responses', { websocket: true }, (socket) => {
    let seq = 0;
    socket.on('message', (raw: Buffer) => {
      let msg: ResponsesBody & { type?: string };
      try {
        msg = JSON.parse(String(raw)) as ResponsesBody & { type?: string };
      } catch {
        return;
      }
      if (msg.type !== 'response.create') return;
      const { type: _, ...body } = msg;
      const { events } = record(body, 'ws');
      for (const e of events) socket.send(JSON.stringify({ ...e, sequence_number: seq++ }));
    });
  });

  app.get('/v1/models', async () => ({ object: 'list', data: [] }));
  app.setNotFoundHandler(async (request, reply) => reply.code(404).send({ error: { message: `fake: no ${request.method} ${request.url}` } }));

  const address = await app.listen({ port: options.port ?? 0, host: '127.0.0.1' });
  return { url: `${address}/v1`, requests, close: () => app.close() };
}
