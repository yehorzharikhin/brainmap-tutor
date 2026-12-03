import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src/index';
import { scriptedProvider } from '../src/ai/providers/scripted';

let dir: string;
let server: BrainServer;
let topic: string;

const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};
const preferences = async () => (await call('GET', '/api/profile')).body.learnedPreferences as { id: string; text: string; source: string; active: boolean }[];
const session = (rating?: string) => call('POST', '/api/sessions/record', { topicId: topic, type: 'review', levelAfter: 2, fsrsRating: 'good', rating });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-tune-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  topic = server.store.graph().topics[0]!.id;
  await call('PUT', '/api/ai/settings', { provider: 'scripted' });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the tutor tunes itself', () => {
  it('applies a small change after five sessions with feedback, logs it, and keeps a big one waiting', async () => {
    expect((await call('GET', '/api/tune/log')).body).toMatchObject({ auto: true, log: [], suggested: false });
    for (let i = 0; i < 5; i++) await session(`more examples please ${i}`);
    // The run starts by itself after the fifth session, in the background.
    await expect.poll(async () => (await call('GET', '/api/tune/log')).body.log.length, { timeout: 5000 }).toBe(2);
    const { log, suggested } = (await call('GET', '/api/tune/log')).body;
    expect(suggested).toBe(false);
    expect(log.map((e: { state: string }) => e.state).sort()).toEqual(['applied', 'pending']);
    const tuned = (await preferences()).filter((p) => p.source === 'tune');
    expect(tuned.map((p) => p.text)).toEqual(['Give a worked example before the definition.']);
  });

  it('reverts an applied change and takes the answer to a big one', async () => {
    const { log } = (await call('GET', '/api/tune/log')).body;
    const applied = log.find((e: { state: string }) => e.state === 'applied');
    const pending = log.find((e: { state: string }) => e.state === 'pending');
    expect((await call('POST', `/api/tune/log/${applied.id}/revert`)).status).toBe(200);
    expect((await preferences()).some((p) => p.source === 'tune')).toBe(false);
    expect((await call('POST', `/api/tune/log/${applied.id}/revert`)).status).toBe(404);
    const after = (await call('POST', `/api/tune/log/${pending.id}/decide`, { accept: true })).body;
    expect(after.log.find((e: { id: string }) => e.id === pending.id).state).toBe('applied');
    expect((await preferences()).filter((p) => p.source === 'tune').map((p) => p.text)).toEqual(['Skip the check questions on review days.']);
  });

  it('stays quiet when switched off, and never rewrites the learner\'s own words without a yes', async () => {
    expect((await call('PUT', '/api/tune/auto', { auto: false })).body.auto).toBe(false);
    for (let i = 0; i < 5; i++) await session(`shorter please ${i}`);
    await new Promise((r) => setTimeout(r, 300));
    const view = (await call('GET', '/api/tune/log')).body;
    expect(view.suggested).toBe(true);
    expect(view.log).toHaveLength(2);
  });
});
