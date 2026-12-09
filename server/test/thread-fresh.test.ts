import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { scriptedProvider } from '../src/ai/providers/scripted';
import * as t from '../src/db/schema';

let dir: string;
let server: BrainServer;

const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: String(res.headers['content-type']).startsWith('application/json') ? res.json() : null };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-thread-fresh-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('chats (S-320)', () => {
  it('a fresh start keeps the conversation, folded, and the tutor no longer sees it', async () => {
    const [topic] = server.store.graph().topics;
    const { id } = (await call('POST', '/api/threads', { topicId: topic!.id })).body;
    for (const body of [{ mode: 'learn', target: 1 }, { text: 'an earlier answer' }]) expect((await call('POST', `/api/threads/${id}/turn`, body)).status).toBe(200);
    const db = server.store.db;
    db.update(t.threads).set({ externalId: 'provider-conversation', summary: 'what happened so far' }).where(eq(t.threads.id, id)).run();

    // Refused while the tutor answers.
    const running = (server.chat as unknown as { running: Set<string> }).running;
    running.add(id);
    expect((await call('POST', `/api/threads/${id}/fresh`)).status).toBe(409);
    running.delete(id);
    expect((await call('POST', '/api/threads/th-none/fresh')).status).toBe(404);

    const before = (await call('GET', `/api/threads/${id}`)).body.messages.length;
    expect((await call('POST', `/api/threads/${id}/fresh`)).body).toEqual({ ok: true });
    const shown = (await call('GET', `/api/threads/${id}`)).body.messages as { role: string; meta: { fresh?: boolean } }[];
    expect(shown.length).toBe(before + 1);
    expect(shown.at(-1)).toMatchObject({ role: 'event', meta: { fresh: true } });

    const row = db.select().from(t.threads).where(eq(t.threads.id, id)).get()!;
    const last = db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all().at(-1)!;
    expect(row).toMatchObject({ externalId: null, summary: null, summarizedUpTo: last.id });
  });

  it('finds chats by topic name and by what was said', async () => {
    const [, other] = server.store.graph().topics;
    const { id } = (await call('POST', '/api/threads', { topicId: other!.id })).body;
    expect((await call('POST', `/api/threads/${id}/turn`, { text: 'a zebra-striped question' })).status).toBe(200);

    const all = (await call('GET', '/api/threads')).body as { id: string }[];
    expect(all.length).toBe(2);
    expect(((await call('GET', '/api/threads?q=ZEBRA-striped')).body as { id: string }[]).map((x) => x.id)).toEqual([id]);
    expect(((await call('GET', `/api/threads?q=${encodeURIComponent(other!.title.slice(0, 6))}`)).body as { id: string }[]).map((x) => x.id)).toContain(id);
    expect((await call('GET', '/api/threads?q=nothing-matches-this')).body).toEqual([]);
    // The signs a search pattern would read as "anything" stand for themselves, and a capital outside a to z is found.
    const db = server.store.db;
    const iso = new Date().toISOString();
    db.insert(t.threadMessages).values({ threadId: id, role: 'user', content: 'It is 100% done, Über die Größe of a_b', meta: {}, createdAt: iso }).run();
    const found = async (q: string) => ((await call('GET', `/api/threads?q=${encodeURIComponent(q)}`)).body as { id: string }[]).map((x) => x.id);
    expect(await found('100% done')).toEqual([id]);
    expect(await found('100_ done')).toEqual([]);
    expect(await found('a_b')).toEqual([id]);
    expect(await found('axb')).toEqual([]);
    expect(await found('über die größe')).toEqual([id]);
    // The list itself: the newest first, each with the start of its last reply.
    const list = (await call('GET', '/api/threads')).body as { id: string; title: string; level: number; mode: string; preview: string }[];
    expect(list.map((x) => x.id)).toEqual(all.map((x) => x.id));
    expect(list.every((x) => x.title && x.mode && typeof x.level === 'number' && x.preview.length > 0)).toBe(true);
  });

  it('a summary that finishes after a fresh start does not bring the old conversation back', async () => {
    const topic = server.store.graph().topics[2]!;
    const { id } = (await call('POST', '/api/threads', { topicId: topic.id })).body;
    const db = server.store.db;
    const iso = new Date().toISOString();
    for (let i = 0; i < 10; i++) db.insert(t.threadMessages).values({ threadId: id, role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(5000), meta: {}, createdAt: iso }).run();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = {
      ...scriptedProvider(),
      async *chat() {
        await gate;
        yield { type: 'text' as const, text: 'What the old conversation was about.' };
      },
    };
    const pending = (server.chat as unknown as { maybeSummarize(threadId: string, provider: unknown): Promise<boolean> }).maybeSummarize(id, slow);
    expect((await call('POST', `/api/threads/${id}/fresh`)).body).toEqual({ ok: true });
    const mark = db.select().from(t.threads).where(eq(t.threads.id, id)).get()!.summarizedUpTo;
    release();
    expect(await pending).toBe(false);
    expect(db.select().from(t.threads).where(eq(t.threads.id, id)).get()).toMatchObject({ summary: null, summarizedUpTo: mark });
  });
});
