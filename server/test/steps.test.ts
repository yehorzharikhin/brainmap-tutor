import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { buildServer, type BrainServer } from '../src/index';
import { exportState, restoreState } from '../src/state-format';

let dir: string;
let server: BrainServer;
let topic: string;

const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};
const turn = async (threadId: string, body: object) => {
  const res = await server.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload: body });
  return res.body.trim().split('\n').map((line) => JSON.parse(line) as { type: string; name?: string; text?: string });
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-steps-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  // A topic the demo learner has not started.
  const state = server.store.state();
  topic = server.store.graph().topics.find((t) => (state.mastery.get(t.id)?.level ?? 0) === 0)!.id;
  await call('PUT', '/api/ai/settings', { provider: 'scripted' });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('steps of about half an hour (S-126)', () => {
  it('a topic shows its steps for every level before anything is planned, from its objectives', async () => {
    const { body } = await call('GET', `/api/topics/${topic}/steps`);
    expect(body.levels.map((l: { name: string }) => l.name)).toEqual(['Basics', 'Solid', 'Mastered']);
    expect(body.levels[0]).toMatchObject({ origin: 'derived', done: 0 });
    expect(body.levels[0].steps.length).toBeGreaterThan(0);
    expect(body.progress).toMatchObject({ level: 1, done: 0, next: { position: 1 } });
    expect(body.progress.minutesLeft).toBeGreaterThan(0);
    expect((await call('GET', '/api/topics/nope/steps')).status).toBe(404);
  });

  it('the learner ticks a step and opens it again', async () => {
    expect((await call('POST', `/api/topics/${topic}/steps/1/1`, { done: true })).body.progress).toMatchObject({ done: 1, next: { position: 2 } });
    expect((await call('GET', '/api/graph')).body.steps[topic]).toMatchObject({ level: 1, done: 1 });
    expect((await call('POST', `/api/topics/${topic}/steps/1/1`, { done: false })).body.progress.done).toBe(0);
    expect((await call('POST', `/api/topics/${topic}/steps/1/99`, { done: true })).status).toBe(404);
  });

  it('a learning session: the tutor plans the level once, then marks the step the learner showed', async () => {
    const { id } = (await call('POST', '/api/threads', { topicId: topic })).body;
    const first = await turn(id, { mode: 'learn', target: 1 });
    // The plan is stored, not shown as text.
    const planned = (await call('GET', `/api/topics/${topic}/steps`)).body.levels[0];
    expect(planned).toMatchObject({ origin: 'tutor', done: 0 });
    expect(planned.steps.map((s: { title: string }) => s.title)).toEqual(['Expected value by hand', 'Breadth-first order', 'Putting both to work']);
    expect(planned.steps[0].note).toBe('compute E[X] for a small table');
    expect(first.some((e) => e.type === 'error')).toBe(false);

    const second = await turn(id, { text: 'D' });
    expect(second).toContainEqual({ type: 'tool', name: 'step_done', phase: 'end', ok: true });
    expect((await call('GET', `/api/topics/${topic}/steps`)).body.progress).toMatchObject({ level: 1, done: 1, total: 3, next: { position: 2, title: 'Breadth-first order' } });
    // A second plan does not overwrite the first.
    expect((await call('PUT', `/api/topics/${topic}/steps/1`, { steps: [{ title: 'Other' }] })).body).toEqual({ ok: true, planned: false });
  });

  it('reaching the level makes all its steps done; the next level is what is worked toward', async () => {
    await call('POST', `/api/topics/${topic}/mastery`, { level: 1 });
    const { body } = await call('GET', `/api/topics/${topic}/steps`);
    expect(body.levels[0].done).toBe(3);
    expect(body.progress.level).toBe(2);
  });

  it('steps travel with an export and come back on restore', async () => {
    const snapshot = exportState(server.store);
    expect(snapshot.topicSteps.length).toBe(3);
    server.store.db.run('delete from topic_steps');
    restoreState(server.store, snapshot);
    expect((await call('GET', `/api/topics/${topic}/steps`)).body.levels[0].origin).toBe('tutor');
  });
});
