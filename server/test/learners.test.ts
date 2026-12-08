import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { resolveConfig } from '../src/config';

let dir: string;
const saved: Record<string, string | undefined> = {};
const ENV: Record<string, string | undefined> = { BRAIN_MAP: 'own', BRAIN_NO_SNAPSHOT: '1', BRAIN_NO_GIT: '1', BRAIN_DEMO: undefined, BRAIN_LEARNER: undefined, BRAIN_DEV: '1' };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'brain-learners-'));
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

async function addOwnTopic(server: BrainServer, name: string): Promise<void> {
  const change = { domains: [{ name }], clusters: [{ name: `${name} basics`, domain: name }], topics: [{ title: `${name} one`, cluster: `${name} basics` }] };
  const proposal = (await server.app.inject({ method: 'POST', url: '/api/map/proposals', payload: { origin: 'add', change } })).json();
  expect((await server.app.inject({ method: 'POST', url: `/api/map/proposals/${proposal.id}/apply`, payload: {} })).statusCode).toBe(200);
}

describe('learners on one install (S-77)', () => {
  it('a guest learns in a folder of their own; the main learner is untouched; the guest can start over', async () => {
    const switches: { learner: string; prepare?: () => void }[] = [];
    const onSwitch = (learner: string, prepare?: () => void) => switches.push({ learner, prepare });
    const main = await buildServer({ onSwitch });
    expect(main.config.learner).toBe('main');
    await addOwnTopic(main, 'Music');
    expect((await main.app.inject({ url: '/api/learners' })).json()).toMatchObject({ enabled: true, current: 'main', canSwitch: true, dev: true, learners: [{ id: 'main', kind: 'main' }] });

    const res = (await main.app.inject({ method: 'POST', url: '/api/learners/switch', payload: { id: 'guest' } })).json();
    expect(res).toEqual({ ok: true, restarting: true });
    await waitFor(() => switches.length > 0);
    await main.close();
    switches[0]!.prepare?.();
    expect(JSON.parse(readFileSync(join(dir, 'private', 'learners.json'), 'utf8')).current).toBe('guest');

    // The launcher starts the next server; the config now points at the guest's folder.
    const guest = await buildServer({ onSwitch });
    expect(guest.config.learner).toBe('guest');
    expect(guest.config.dbPath).toBe(join(dir, 'private', 'learners', 'guest', 'data', 'brain.db'));
    expect(guest.store.graph().topics).toEqual([]);
    expect((await guest.app.inject({ url: '/api/health' })).json().learner).toBe('guest');
    await addOwnTopic(guest, 'Engineering');
    await guest.app.inject({ method: 'POST', url: '/api/profile/preferences', payload: { text: 'Skip projections, knows graphics.' } });

    // Start over: the guest's folder goes once the server has closed.
    await guest.app.inject({ method: 'POST', url: '/api/learners/switch', payload: { id: 'guest', fresh: true } });
    await waitFor(() => switches.length > 1);
    await guest.close();
    switches[1]!.prepare?.();
    expect(existsSync(join(dir, 'private', 'learners', 'guest'))).toBe(false);

    // Back to the main learner: their map and profile never saw the guest.
    await (await buildServer({ onSwitch })).close();
    const back = await buildServer({ onSwitch, learner: 'main' });
    expect(back.store.graph().topics.map((t) => t.title)).toEqual(['Music one']);
    const profile = (await back.app.inject({ url: '/api/profile' })).json();
    expect(JSON.stringify(profile)).not.toContain('projections');
    await back.close();
  }, 20_000);

  it('a switch ends the session in progress, and the next learner starts with none open (Phase 9)', async () => {
    const switches: { learner: string; prepare?: () => void }[] = [];
    const onSwitch = (learner: string, prepare?: () => void) => switches.push({ learner, prepare });
    const open = async (server: BrainServer) => (await server.app.inject({ url: '/api/sessions/open' })).json().session;
    const start = async (server: BrainServer) => {
      const topicId = server.store.graph().topics[0]!.id;
      expect((await server.app.inject({ method: 'POST', url: '/api/sessions/start', payload: { topicId, type: 'learn' } })).statusCode).toBe(200);
    };
    const switchTo = async (server: BrainServer, id: string) => {
      const n = switches.length;
      await server.app.inject({ method: 'POST', url: '/api/learners/switch', payload: { id } });
      await waitFor(() => switches.length > n);
      await server.close();
      switches[n]!.prepare?.();
    };

    const main = await buildServer({ onSwitch, learner: 'main' });
    if (main.store.graph().topics.length === 0) await addOwnTopic(main, 'Music');
    await start(main);
    expect(await open(main)).not.toBeNull();
    await switchTo(main, 'guest');

    const guest = await buildServer({ onSwitch });
    expect(guest.config.learner).toBe('guest');
    expect(await open(guest)).toBeNull();
    await addOwnTopic(guest, 'Engineering');
    await start(guest);
    // The guest's session is left open (an older Brain, a crash): coming back to the guest ends it before their server starts.
    await guest.close();
    const back = await buildServer({ onSwitch, learner: 'main' });
    expect(await open(back)).toBeNull();
    await switchTo(back, 'guest');
    const again = await buildServer({ onSwitch });
    expect(again.config.learner).toBe('guest');
    expect(await open(again)).toBeNull();
    await again.close();
  }, 20_000);

  it('keys stay shared at the private root; demo data has no learners', () => {
    // The main learner's own seed never reaches another learner: it would steer their map.
    mkdirSync(join(dir, 'private', 'seed'), { recursive: true });
    expect(resolveConfig({ learner: 'main' }).seedDir).toBe(join(dir, 'private', 'seed'));
    expect(resolveConfig({ learner: 'guest' }).seedDir).toBe(join(resolveConfig({ learner: 'guest' }).repoRoot, 'seed'));
    rmSync(join(dir, 'private', 'seed'), { recursive: true });
    const guestConfig = resolveConfig({ learner: 'guest' });
    expect(guestConfig.privateDir).toBe(join(dir, 'private'));
    expect(guestConfig.inputsDir).toBe(join(dir, 'private', 'learners', 'guest'));
    expect(resolveConfig({ demo: true }).learner).toBe('main');
  });
});
