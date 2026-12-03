import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src';
import * as t from '../src/db/schema';
import { backup, checkAfterUpdate, compareStates, exportTo, readBackup, restoreFrom } from '../src/maintenance';

const LEVELS = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'snapshot-v1.json'), 'utf8')).ownTopics[0].levels;
const AT = '2026-02-01T00:00:00.000Z';
let dir: string;
const saved: Record<string, string | undefined> = {};
const ENV = { BRAIN_PRIVATE_DIR: '', BRAIN_MAP: 'own', BRAIN_NO_SNAPSHOT: '1', BRAIN_NO_GIT: '1', BRAIN_DEMO: '' };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-maint-'));
  mkdirSync(join(dir, 'private'));
  for (const [k, v] of Object.entries({ ...ENV, BRAIN_PRIVATE_DIR: join(dir, 'private') })) {
    saved[k] = process.env[k];
    if (v) process.env[k] = v;
    else delete process.env[k];
  }
  const s = await buildServer({});
  const db = s.store.db;
  db.insert(t.domains).values({ id: 'music', name: 'Music', hue: 30, description: '', sort: 0, edited: false }).run();
  db.insert(t.clusters).values({ id: 'harmony', domainId: 'music', name: 'Harmony', description: '', sort: 0, edited: false }).run();
  db.insert(t.topics).values({ id: 'chords', title: 'Chords', clusterId: 'harmony', summary: 's', kind: 'concept', tier: 'core', levels: LEVELS, tags: [], interestWeight: 0.5, createdBy: 'expand', sort: 0, createdAt: AT, project: null, edited: false }).run();
  db.insert(t.mastery).values({ topicId: 'chords', level: 2, evidence: 'verified', confidence: 0.8, fsrs: { stability: 9.5, difficulty: 5, lastReview: AT, due: AT, reps: 2, lapses: 0 }, updatedAt: AT }).run();
  db.insert(t.sessions).values({ id: 's1', topicId: 'chords', type: 'learn', startedAt: AT, endedAt: AT, minutes: 20, levelBefore: 1, levelAfter: 2, result: 'ok', summary: 'sum', payload: null }).run();
  await s.close();
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

const sessions = () => {
  const db = new Database(join(dir, 'private', 'data', 'brain.db'), { readonly: true });
  const n = (db.prepare('select count(*) as n from sessions').get() as { n: number }).n;
  db.close();
  return n;
};

// Real database copies and restarts: slow on a busy machine, so a generous timeout.
describe('backups, the after-update check and restore (A21)', { timeout: 30_000 }, () => {
  it('backs up, passes the check, and catches a lost row', async () => {
    const info = (await backup('before-update', new Date('2026-03-01T10:00:00Z'), 'abc1234'))!;
    expect(info.dir).toContain(join('private', 'backups'));
    const { state } = readBackup(info.dir);
    expect(state.ownTopics.map((x) => x.id)).toEqual(['chords']);
    expect(state.appVersion).toBe('abc1234');
    await expect(checkAfterUpdate(info.dir)).resolves.toMatchObject({ topics: 1 });

    const db = new Database(join(dir, 'private', 'data', 'brain.db'));
    db.exec("delete from sessions; update mastery set level = 1 where topic_id = 'chords'");
    db.close();
    await expect(checkAfterUpdate(info.dir)).rejects.toThrow(/sessions: 1 before the update, 0 after[\s\S]*chords changed from 2 to 1/);

    const restored = await restoreFrom(info.dir);
    expect(restored.from).toBe('backup');
    expect(restored.safety).toContain('before-restore');
    expect(sessions()).toBe(1);
  });

  it('restores an export into a fresh database of the same kind', async () => {
    const file = join(dir, 'out', 'state.json');
    await exportTo(file);
    const db = new Database(join(dir, 'private', 'data', 'brain.db'));
    db.exec('delete from sessions');
    db.close();
    const result = await restoreFrom(file);
    expect(result.from).toBe('export');
    expect(result.skipped).toEqual({});
    expect(result.restored).toMatchObject({ domains: 1, clusters: 1, ownTopics: 1, mastery: 1, sessions: 1 });
    expect(sessions()).toBe(1);
  });

  it('writes an export into the private folder when no path is given, never the Brain folder', async () => {
    const out = await exportTo(null, undefined, new Date('2026-03-04T12:00:00Z'));
    expect(out.file).toBe(join(dir, 'private', 'exports', 'brain-state-2026-03-04.json'));
    expect(JSON.parse(readFileSync(out.file, 'utf8')).format).toBe('brain-state');
  });

  it('lets an update add rows and topics, but not lose them', () => {
    const before = { mastery: [{ topicId: 'a', level: 2 }], sessions: [{}], profile: {} } as never;
    expect(compareStates(before, { mastery: [{ topicId: 'a', level: 2 }, { topicId: 'b', level: 0 }], sessions: [{}, {}], profile: {} } as never)).toEqual([]);
    expect(compareStates(before, { mastery: [{ topicId: 'a', level: 2 }], sessions: [], profile: null } as never)).toEqual([
      'sessions: 1 before the update, 0 after',
      'the profile is gone',
    ]);
  });
});
