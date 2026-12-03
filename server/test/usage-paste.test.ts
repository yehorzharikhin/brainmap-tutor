import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSessionResult, resultCandidates } from '../src/ai/paste';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { periodStarts, usagePeriods, type UsageRow } from '../src/ai/usage';
import { buildServer, type BrainServer } from '../src/index';

const row = (day: string, providerId: string, model: string, input: number, output: number, costUsd: number | null, cacheRead = 0): UsageRow => ({ day, providerId, model, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: 0, costUsd });

describe('usage so far (S-195)', () => {
  // Wednesday 2026-11-18: the week starts on Monday the 16th, the month on the 1st.
  const now = new Date(2026, 10, 18, 15);
  const plan = (id: string) => id === 'claude-code';

  it('starts the week on Monday and the month on the first', () => {
    expect(periodStarts(now)).toEqual({ today: '2026-11-18', week: '2026-11-16', month: '2026-11-01' });
    expect(periodStarts(new Date(2026, 10, 16, 9)).week).toBe('2026-11-16');
    expect(periodStarts(new Date(2026, 10, 22, 9)).week).toBe('2026-11-16');
  });

  it('sums tokens in and out per period, cached reads as input', () => {
    const rows = [row('2026-11-18', 'anthropic', 'claude-sonnet-5', 1000, 200, 0.004, 3000), row('2026-11-17', 'anthropic', 'claude-sonnet-5', 500, 100, 0.002), row('2026-11-03', 'openai', 'gpt-5', 2000, 400, 0.01), row('2026-10-30', 'openai', 'gpt-5', 9999, 9999, 1)];
    const p = usagePeriods(rows, now, plan);
    expect(p.today).toMatchObject({ inputTokens: 4000, outputTokens: 200, cachedTokens: 3000, calls: 1, costUsd: 0.004, plan: false });
    expect(p.week).toMatchObject({ inputTokens: 4500, outputTokens: 300, calls: 2, costUsd: 0.006 });
    expect(p.month).toMatchObject({ inputTokens: 6500, outputTokens: 700, calls: 3, costUsd: 0.016 });
    expect(p.month.models.map((m) => m.model)).toEqual(['claude-sonnet-5', 'gpt-5']);
  });

  it('keeps a plan apart: its dollars are only an API-price equivalent', () => {
    const p = usagePeriods([row('2026-11-18', 'claude-code', 'claude-sonnet-5', 1000, 100, 0.5), row('2026-11-18', 'anthropic', 'claude-sonnet-5', 100, 10, 0.01)], now, plan);
    expect(p.today.costUsd).toBe(0.01);
    expect(p.today.planUsd).toBe(0.5);
    expect(p.today.plan).toBe(true);
    expect(p.today.models.find((m) => m.providerId === 'claude-code')?.plan).toBe(true);
  });

  it('shows no cost for an unpriced model, and says the sum is partial', () => {
    const only = usagePeriods([row('2026-11-18', 'openai', 'my-local-llama', 100, 10, null)], now, plan);
    expect(only.today.costUsd).toBeNull();
    expect(only.today.costPartial).toBe(true);
    const mixed = usagePeriods([row('2026-11-18', 'openai', 'my-local-llama', 100, 10, null), row('2026-11-18', 'openai', 'gpt-5', 100, 10, 0.02)], now, plan);
    expect(mixed.today).toMatchObject({ costUsd: 0.02, costPartial: true });
    expect(usagePeriods([], now, plan).month).toMatchObject({ inputTokens: 0, costUsd: null, costPartial: false, plan: false });
  });
});

let dir: string;
let server: BrainServer;
const signal = new AbortController().signal;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-paste-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('a session result from any AI (S-196)', () => {
  it("takes Brain's own result block without asking the model", async () => {
    const never = { complete: async () => Promise.reject(new Error('must not be called')) } as never;
    const out = await readSessionResult(never, server.store, { text: 'Done!\n```json\n{"topicId":"graph-traversal","type":"learn","levelAfter":2}\n```' }, signal);
    expect(out).toMatchObject({ by: 'block', title: expect.stringMatching(/Graph traversal/), payload: { topicId: 'graph-traversal', levelAfter: 2 } });
  });

  it('reads free text from another chat into a record on a topic of the map', async () => {
    expect(resultCandidates(server.store, 'We practised graph traversal: BFS and DFS on small graphs.')[0]?.id).toBe('graph-traversal');
    const out = await readSessionResult(server.chat, server.store, { text: 'ChatGPT: Today we practised graph traversal. You ran BFS and DFS by hand on three small graphs and only mixed up the queue once.' }, signal);
    expect(out.by).toBe('model');
    expect(out.payload).toMatchObject({ topicId: 'graph-traversal', type: 'learn', minutes: 25, levelAfter: out.levelBefore + 1 });
    expect(out.payload.struggles).toHaveLength(1);
  });

  it('reads a screenshot alone, and the route answers the same', async () => {
    const res = await server.app.inject({ method: 'POST', url: '/api/sessions/read', payload: { text: '', images: [{ mime: 'image/png', data: 'iVBORw0KGgo=' }] } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, by: 'model', payload: { topicId: 'graph-traversal' } });
  });

  it('refuses what is too short to read, and what names no topic', async () => {
    const short = await server.app.inject({ method: 'POST', url: '/api/sessions/read', payload: { text: 'hi' } });
    expect(short.statusCode).toBe(422);
    const none = await server.app.inject({ method: 'POST', url: '/api/sessions/read', payload: { text: 'A recipe for lemon cake with sugar, flour and three eggs, baked for forty minutes.' } });
    expect(none.statusCode).toBe(422);
    expect(none.json().error).toMatch(/study session/);
  });

  it('a read record applies through the paste route with Undo', async () => {
    const read = await readSessionResult(server.chat, server.store, { text: 'Claude: we went through graph traversal, BFS then DFS, and you explained both back to me.' }, signal);
    const res = await server.app.inject({ method: 'POST', url: '/api/sessions/paste', payload: { text: JSON.stringify(read.payload), apply: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, applied: true, undoId: expect.any(Number) });
  });

  it('the usage view carries the periods', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/api/ai/usage' });
    expect(res.json().periods.month.calls).toBeGreaterThan(0);
  });
});
