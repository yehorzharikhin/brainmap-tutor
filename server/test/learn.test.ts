import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEARNING_MODES, modeEffect } from '../src/ai/learning-mode';
import { planWish, teachingOrder, wishWords } from '../src/ai/plan';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { buildServer, type BrainServer } from '../src/index';

let dir: string;
let server: BrainServer;

const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-learn-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('"I want to learn X for Y" (S-143)', () => {
  it('keeps the words that can name a topic', () => {
    expect(wishWords('I want to learn Fourier analysis for my signals exam')).toEqual(['fourier', 'analysis', 'signals']);
  });

  it('without a model, the best matches by words are walked, prerequisites first', async () => {
    const none = { complete: async () => Promise.reject(new Error('no model')) } as never;
    const body = await planWish(none, server.store, 'I want to learn graph traversal for interviews', new AbortController().signal);
    expect(body.byModel).toBe(false);
    expect(body.topics.length).toBeGreaterThan(0);
    expect(body.topics.map((t) => t.title).join(' ')).toMatch(/[Gg]raph/);
    const ids = body.topics.map((t) => t.topicId);
    expect(teachingOrder(server.store, ids)).toEqual(ids);
    expect((await call('POST', '/api/learn/plan', { text: '' })).status).toBe(400);
  });

  it('with a model, it chooses among the candidates and names what the map lacks', async () => {
    await call('PUT', '/api/ai/settings', { provider: 'scripted' });
    const { body } = await call('POST', '/api/learn/plan', { text: 'probability for quantum computing' });
    expect(body).toMatchObject({ byModel: true, title: 'Your walk', missing: ['Quantum error correction'] });
    expect(body.topics.length).toBeGreaterThan(0);
    expect(body.topics.length).toBeLessThanOrEqual(3);
    for (const t of body.topics) expect(server.store.index().topicById.has(t.topicId)).toBe(true);
  });

  it('a wish the map has nothing for says so', async () => {
    const { body } = await call('POST', '/api/learn/plan', { text: 'zzqx blorptang' });
    expect(body.topics).toEqual([]);
    expect(body.missing).toEqual(['zzqx blorptang']);
  });
});

describe('Today counts the week by day (S-144)', () => {
  it('seven days, oldest first, ending today', async () => {
    const { body } = await call('GET', '/api/today');
    expect(body.time.days).toHaveLength(7);
    expect(body.time.days[6].date).toBe(new Date().toLocaleDateString('en-CA'));
    expect(body.time.days.reduce((n: number, d: { minutes: number }) => n + d.minutes, 0)).toBe(body.time.weekMinutes);
  });
});

describe('learning mode (S-157)', () => {
  const startOf = async (threadId: string, body: object) => {
    const res = await server.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload: body });
    return res.body.trim().split('\n').map((l) => JSON.parse(l) as { type: string; model?: string }).find((e) => e.type === 'start')!;
  };

  it('Balanced changes nothing; the others say how rich to be', () => {
    expect(modeEffect('balanced').note).toBe('');
    expect(modeEffect(undefined)).toBe(LEARNING_MODES.balanced);
    expect(modeEffect('efficient').note).toMatch(/under about 120 words/);
    expect(modeEffect('max').note).toMatch(/mini-lab/);
    expect(modeEffect('max').shapes).toBeGreaterThan(modeEffect('efficient').shapes);
  });

  it('Token-efficient teaches on the lighter model; Max learning reviews on the stronger one', async () => {
    await call('PUT', '/api/ai/settings', { provider: 'scripted' });
    const state = server.store.state();
    const fresh = server.store.graph().topics.filter((t) => (state.mastery.get(t.id)?.level ?? 0) === 0);
    const a = (await call('POST', '/api/threads', { topicId: fresh[0]!.id })).body.id as string;
    expect((await startOf(a, { mode: 'learn', target: 1 })).model).toBe('scripted-strong');

    await call('PUT', '/api/app-settings', { learningMode: 'efficient' });
    const b = (await call('POST', '/api/threads', { topicId: fresh[1]!.id })).body.id as string;
    expect((await startOf(b, { mode: 'learn', target: 1 })).model).toBe('scripted-light');

    await call('PUT', '/api/app-settings', { learningMode: 'max' });
    const c = (await call('POST', '/api/threads', { topicId: fresh[2]!.id })).body.id as string;
    expect((await startOf(c, { mode: 'quiz' })).model).toBe('scripted-strong');
    await call('PUT', '/api/app-settings', { learningMode: 'balanced' });
    await call('POST', '/api/sessions/close', {});
  });
});
