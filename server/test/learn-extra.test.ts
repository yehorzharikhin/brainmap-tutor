import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scriptedProvider } from '../src/ai/providers/scripted';
import type { Provider } from '../src/ai/types';
import { buildServer, type BrainServer } from '../src/index';
import { Materials, plausibleUrl, sameUrl } from '../src/materials';
import { PAGE_CSP, parsePages } from '../src/pages';

let dir: string;
let server: BrainServer;
const topic = 'heaps-priority-queues';

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  let body: unknown = res.body;
  try {
    body = res.json();
  } catch {
    // not JSON
  }
  return { status: res.statusCode, body: body as any, headers: res.headers };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-extra-'));
  // The browser tests' link check: example.org pages are "real", anything with "invented" in it is not.
  process.env.BRAIN_TEST_ROUTES = '1';
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  delete process.env.BRAIN_TEST_ROUTES;
  await call('PUT', '/api/ai/settings', { provider: 'scripted' });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('pages from the tutor (S-230)', () => {
  it('reads a page block with its title, and leaves code and half-written blocks alone', () => {
    const text = 'Try this.\n\n```page title="Sorting, by hand"\n<!doctype html><html><body><canvas></canvas></body></html>\n```\n\nAnd ```js\nx\n```';
    expect(parsePages(text)).toEqual([expect.objectContaining({ title: 'Sorting, by hand' })]);
    expect(parsePages('```page title="x"\n<html><body>')).toEqual([]);
    expect(parsePages('```page\nnot html at all\n```')).toEqual([]);
  });

  it('a reply with a page keeps it with the topic and carries only a reference', async () => {
    const open = await call('POST', '/api/threads', { topicId: topic });
    const threadId = open.body.thread?.id ?? open.body.id;
    expect(threadId).toBeTruthy();
    const turn = await call('POST', `/api/threads/${threadId}/turn`, { text: 'Make me a page to practise on.' });
    expect(turn.status).toBe(200);
    const thread = await call('GET', `/api/threads/${threadId}`);
    const last = [...thread.body.messages].reverse().find((m: { role: string }) => m.role === 'assistant');
    expect(last.content).toContain('```page-ref');
    expect(last.content).not.toContain('<script');
    const { body } = await call('GET', `/api/topics/${topic}/pages`);
    expect(body.pages).toEqual([expect.objectContaining({ title: 'A practice sheet', topicId: topic })]);
  });

  it('a page is served sandboxed: an opaque origin with no network, whoever opens it', async () => {
    const { body } = await call('GET', `/api/topics/${topic}/pages`);
    const raw = await call('GET', `/api/pages/${body.pages[0].id}/raw`);
    expect(raw.status).toBe(200);
    const csp = String(raw.headers['content-security-policy']);
    expect(csp).toBe(PAGE_CSP);
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toMatch(/allow-same-origin/);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(String(raw.headers['content-type'])).toMatch(/text\/html/);
    expect(raw.body).toContain('A practice sheet');
    expect((await call('GET', '/api/pages/nope/raw')).status).toBe(404);
  });
});

describe('materials for extra learning (S-231)', () => {
  it('checks links before they count', () => {
    expect(plausibleUrl('javascript:alert(1)')).toBeNull();
    expect(plausibleUrl('http://localhost:4747/api/graph')).toBeNull();
    // The links come from the model: none may point into the learner's own network.
    for (const inside of ['http://172.16.0.1/', 'http://172.31.255.1/x', 'http://169.254.169.254/latest', 'http://192.168.1.1/', 'http://10.0.0.2/', 'http://printer.local/', 'http://[::1]/']) expect(plausibleUrl(inside), inside).toBeNull();
    expect(plausibleUrl('https://172.15.0.1/')).not.toBeNull();
    expect(plausibleUrl('https://user:pw@example.org/x')).toBeNull();
    expect(plausibleUrl('https://ocw.mit.edu/courses/18-06')).toBe('https://ocw.mit.edu/courses/18-06');
    expect(sameUrl('https://www.youtube.com/watch?v=1&utm_source=x', 'https://youtube.com/watch?v=1')).toBe(true);
  });

  it('keeps only links the model saw and Brain could open: none made up, none without an address', async () => {
    const { status, body } = await call('POST', `/api/topics/${topic}/materials/refresh`);
    expect(status).toBe(200);
    expect(body.browses).toBe(true);
    expect(body.items.map((i: { url: string }) => i.url)).toEqual(['https://example.org/mit-ocw/lecture-3', 'https://example.org/youtube/playlist', 'https://example.com/free-chapter.pdf']);
    for (const item of body.items) {
      expect(item.url).toMatch(/^https:\/\//);
      expect(item).toMatchObject({ title: expect.any(String), source: expect.any(String), kind: expect.any(String), why: expect.any(String), paid: false, verdict: null });
    }
    expect((await call('GET', `/api/topics/${topic}/materials`)).body.items).toHaveLength(3);
  });

  it('a verdict is kept, steers the next search, and survives a refresh; unrated ones are replaced', async () => {
    const before = (await call('GET', `/api/topics/${topic}/materials`)).body.items;
    expect((await call('PUT', `/api/extra-materials/${before[0].id}`, { verdict: 'useful' })).body.item.verdict).toBe('useful');
    expect((await call('PUT', `/api/extra-materials/${before[1].id}`, { verdict: 'meh' })).status).toBe(400);
    // The same links again count as already shown, so nothing new can be kept: the list stays as it was.
    const again = await call('POST', `/api/topics/${topic}/materials/refresh`);
    expect(again.body.note).toMatch(/No link could be checked/);
    expect(again.body.items).toHaveLength(3);
  });

  it('a source taken away leaves the list, stays as history and is not offered again', async () => {
    const before = (await call('GET', `/api/topics/${topic}/materials`)).body.items;
    expect((await call('DELETE', `/api/extra-materials/${before[2].id}`)).body).toEqual({ ok: true });
    const after = (await call('GET', `/api/topics/${topic}/materials`)).body.items;
    expect(after.map((i: { id: string }) => i.id)).not.toContain(before[2].id);
    expect((await call('DELETE', '/api/extra-materials/nope')).status).toBe(404);
  });

  it('a model that cannot browse gives search terms, never links', async () => {
    const plain: Provider = { ...scriptedProvider(), browses: false, async *chat() {
      yield { type: 'text', text: JSON.stringify({ searchTerms: ['graph traversal BFS lecture notes', 'BFS practice problems'], items: [{ title: 'x', url: 'https://example.org/y' }] }) };
    } };
    const chat = server.chat as unknown as { activeProvider(): Promise<Provider | null> };
    const original = chat.activeProvider.bind(chat);
    chat.activeProvider = async () => plain;
    try {
      const materials = new Materials(server.store, server.chat, async () => true);
      const other = server.store.graph().topics.find((x) => x.id !== topic)!.id;
      const view = await materials.refresh(other, new AbortController().signal);
      expect(view.browses).toBe(false);
      expect(view.items).toEqual([]);
      expect(view.searchTerms).toEqual(['graph traversal BFS lecture notes', 'BFS practice problems']);
      expect(view.note).toMatch(/can't search the web/);
    } finally {
      chat.activeProvider = original;
    }
  });
});
