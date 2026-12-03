import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { HOLD_MS } from '../src/ai/chat';
import { scriptedProvider } from '../src/ai/providers/scripted';
import * as t from '../src/db/schema';

let dir: string;
let server: BrainServer;
let topic: string;

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, ...(payload ? { payload } : {}) });
  // A turn answers NDJSON; only its status matters here.
  return { status: res.statusCode, body: String(res.headers['content-type']).startsWith('application/json') ? res.json() : null };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-thread-delete-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  topic = server.store.graph().topics[0]!.id;
  await call('PUT', '/api/ai/settings', { provider: 'scripted' });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('deleting a chat (S-295)', () => {
  it('removes only the messages; Undo puts them back in order; a running chat is refused; exams stay', async () => {
    const db = server.store.db;
    const { id } = (await call('POST', '/api/threads', { topicId: topic })).body;
    for (const body of [{ mode: 'learn', target: 1 }, { text: 'D is last' }, { end: true }]) expect((await call('POST', `/api/threads/${id}/turn`, body)).status).toBe(200);
    db.insert(t.courses).values({ id: 'c1', title: 'Course', summary: '', proposalId: null, createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.courseExams).values({ id: 'e1', courseId: 'c1', title: 'Midterm', date: '2026-12-01', topicIds: [topic], scope: '', createdAt: '2026-02-01T00:00:00.000Z' }).run();

    const before = {
      messages: db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all(),
      sessions: db.select().from(t.sessions).where(eq(t.sessions.topicId, topic)).all(),
      mastery: db.select().from(t.mastery).where(eq(t.mastery.topicId, topic)).all(),
      exams: db.select().from(t.courseExams).all(),
      note: (await call('GET', `/api/topics/${topic}/note`)).body.note.body as string,
      shown: (await call('GET', `/api/threads/${id}`)).body.messages,
    };
    expect(before.messages.length).toBeGreaterThan(3);
    expect(before.sessions.length).toBeGreaterThan(0);
    expect(before.note).toContain('Key ideas');

    // A chat the tutor is still answering in is not deleted.
    const running = (server.chat as unknown as { running: Set<string> }).running;
    running.add(id);
    expect((await call('DELETE', `/api/threads/${id}`)).status).toBe(409);
    running.delete(id);

    expect((await call('DELETE', `/api/threads/${id}`)).body).toEqual({ ok: true });
    expect((await call('GET', `/api/threads/${id}`)).status).toBe(404);
    expect((await call('GET', '/api/threads')).body.some((x: { id: string }) => x.id === id)).toBe(false);
    expect(db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all()).toEqual([]);
    expect(db.select().from(t.sessions).where(eq(t.sessions.topicId, topic)).all()).toEqual(before.sessions);
    expect(db.select().from(t.mastery).where(eq(t.mastery.topicId, topic)).all()).toEqual(before.mastery);
    expect(db.select().from(t.courseExams).all()).toEqual(before.exams);
    expect((await call('GET', `/api/topics/${topic}/note`)).body.note.body).toBe(before.note);
    expect((await call('DELETE', `/api/threads/${id}`)).status).toBe(404);

    // Undo: the same thread, every message in its order, back in the list.
    const restored = await call('POST', `/api/threads/${id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.thread).toMatchObject({ id, topicId: topic });
    expect(db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all()).toEqual(before.messages);
    expect((await call('GET', `/api/threads/${id}`)).body.messages).toEqual(before.shown);
    expect((await call('POST', `/api/threads/${id}/restore`)).status).toBe(404);

    // Deleted again, the topic opens a fresh, empty chat; an empty new chat gives way to Undo.
    await call('DELETE', `/api/threads/${id}`);
    const fresh = (await call('POST', '/api/threads', { topicId: topic })).body.id as string;
    expect(fresh).not.toBe(id);
    expect((await call('GET', `/api/threads/${fresh}`)).body.messages).toEqual([]);
    expect((await call('POST', `/api/threads/${id}/restore`)).status).toBe(200);
    expect((await call('GET', `/api/threads/${fresh}`)).status).toBe(404);
    expect((await call('POST', '/api/threads', { topicId: topic })).body.id).toBe(id);

    // Once the new chat has messages, the old one is not brought back over it; and Undo does not last forever.
    await call('DELETE', `/api/threads/${id}`);
    const next = (await call('POST', '/api/threads', { topicId: topic })).body.id as string;
    await call('POST', `/api/threads/${next}/turn`, { text: 'hello again' });
    expect((await call('POST', `/api/threads/${id}/restore`)).status).toBe(409);
    expect((await call('DELETE', `/api/threads/${next}`)).status).toBe(200);
    expect(server.chat.restoreThread(next, Date.now() + HOLD_MS + 1)).toBe('gone');
  });
});
