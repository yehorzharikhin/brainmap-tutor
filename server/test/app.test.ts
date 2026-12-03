import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { ensureDailyBackup, listBackups } from '../src/maintenance';

let dir: string;
const saved: Record<string, string | undefined> = {};
const ENV: Record<string, string | undefined> = { BRAIN_MAP: 'own', BRAIN_NO_SNAPSHOT: '1', BRAIN_NO_GIT: '1', BRAIN_DEMO: undefined, BRAIN_LEARNER: undefined, BRAIN_NO_UPDATE_CHECK: '1' };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'brain-app-'));
  mkdirSync(join(dir, 'private'));
  for (const [k, v] of Object.entries({ ...ENV, BRAIN_PRIVATE_DIR: join(dir, 'private') })) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

const waitFor = async (f: () => boolean) => {
  for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
};

async function addTopic(server: BrainServer, name: string): Promise<void> {
  const change = { domains: [{ name }], clusters: [{ name: `${name} basics`, domain: name }], topics: [{ title: `${name} one`, cluster: `${name} basics` }] };
  const proposal = (await server.app.inject({ method: 'POST', url: '/api/map/proposals', payload: { origin: 'add', change } })).json();
  expect((await server.app.inject({ method: 'POST', url: `/api/map/proposals/${proposal.id}/apply`, payload: {} })).statusCode).toBe(200);
}

// Backups and a restart through the real server: slow on a busy machine, so a generous timeout.
describe('app settings, backups and updates (6B-1)', { timeout: 30_000 }, () => {
  it('keeps the app settings with the learner, with defaults', async () => {
    const server = await buildServer({});
    const get = async () => (await server.app.inject({ url: '/api/app-settings' })).json();
    expect(await get()).toEqual({ learningMode: 'balanced', barAutoHide: false, voiceHold: false, keys: {}, seen: {}, dailyGoalMin: 45 });
    const put = await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { dailyGoalMin: 30, learningMode: 'max', barAutoHide: true, voiceHold: true, keys: { find: 'f' }, seen: { tour: 'done' } } });
    expect(put.json()).toEqual({ learningMode: 'max', barAutoHide: true, voiceHold: true, keys: { find: 'f' }, seen: { tour: 'done' }, dailyGoalMin: 30 });
    // A partial change keeps the rest; seen marks add up.
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { seen: { news: 'abc' } } });
    expect(await get()).toMatchObject({ learningMode: 'max', seen: { tour: 'done', news: 'abc' }, dailyGoalMin: 30 });
    expect((await server.app.inject({ url: '/api/today' })).json().xp.goal).toBe(30);
    expect((await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'turbo' } })).statusCode).toBe(400);
    await server.close();
  });

  it('makes one backup a day by itself, one on request, and restores one through a restart', async () => {
    const restarts: { learner: string; prepare?: () => void }[] = [];
    let server = await buildServer({ onSwitch: (learner, prepare) => restarts.push({ learner, prepare }) });
    await addTopic(server, 'Music');
    expect(listBackups(server.config)).toEqual([]);
    expect(await ensureDailyBackup(server.config)).not.toBeNull();
    expect(await ensureDailyBackup(server.config)).toBeNull();
    expect(listBackups(server.config).map((b) => b.label)).toEqual(['daily']);

    await addTopic(server, 'Chess');
    expect(server.store.graph().topics).toHaveLength(2);
    const made = (await server.app.inject({ method: 'POST', url: '/api/backups' })).json();
    expect(made).toMatchObject({ ok: true, enabled: true, canRestore: true });
    expect(made.backups.map((b: { label: string }) => b.label).sort()).toEqual(['daily', 'manual']);

    // Back to the daily backup (one topic): what is there now is kept first, then Brain restarts on the old database.
    const daily = made.backups.find((b: { label: string }) => b.label === 'daily').name;
    expect((await server.app.inject({ method: 'POST', url: '/api/backups/..%2Fx/restore' })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'POST', url: `/api/backups/${daily}/restore` })).json()).toEqual({ ok: true, restarting: true });
    await waitFor(() => restarts.length === 1);
    await server.close();
    restarts[0]!.prepare?.();
    server = await buildServer({});
    expect(server.store.graph().topics).toHaveLength(1);
    expect(readdirSync(join(dir, 'private', 'backups')).some((d) => d.endsWith('-before-restore'))).toBe(true);
    await server.close();
  });

  it('offers no update without the launcher, and says so', async () => {
    const server = await buildServer({});
    expect((await server.app.inject({ url: '/api/update' })).json()).toMatchObject({ behind: 0, canUpdate: false, last: null });
    expect((await server.app.inject({ method: 'POST', url: '/api/update' })).statusCode).toBe(409);
    await server.close();
  });
});
