import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import * as t from '../src/db/schema';
import { exportState, FORMAT_VERSION, restoreState } from '../src/state-format';

const LEVELS = `
    levels:
      - { estHours: 1, objectives: ["Explain it", "Spot it", "Follow an example"], checkQuestions: ["Why?", "Where?"] }
      - { estHours: 3, objectives: ["Solve with it", "Implement it", "Avoid the traps"], checkQuestions: ["Compute this", "Debug that"] }
      - { estHours: 6, objectives: ["Transfer it", "Weigh trade-offs", "Teach it"], checkQuestions: ["Design one", "When does it fail?"] }
`;
const topicYaml = (id: string, extra: string) =>
  `  - id: ${id}\n    title: "${id.toUpperCase()}"\n    summary: "About ${id}."\n${extra}${LEVELS}`;

function writeSeed(dir: string): void {
  mkdirSync(join(dir, 'math'), { recursive: true });
  mkdirSync(join(dir, 'cs'), { recursive: true });
  writeFileSync(join(dir, 'math', '_domain.yaml'), 'id: math\nname: "Mathematics"\nhue: 280\norder: 1\n');
  writeFileSync(join(dir, 'cs', '_domain.yaml'), 'id: cs\nname: "Computer Science"\nhue: 240\norder: 2\n');
  writeFileSync(
    join(dir, 'math', 'm1.yaml'),
    `cluster: m1\nname: "M1"\ndomain: math\ntopics:\n` +
      topicYaml('a', '    root: true\n') +
      topicYaml('b', '    tier: advanced\n    prereqs: ["a"]\n'),
  );
  writeFileSync(
    join(dir, 'cs', 'c1.yaml'),
    `cluster: c1\nname: "C1"\ndomain: cs\ntopics:\n` +
      topicYaml('c', '    prereqs: ["b@2"]\n    bridges: ["a"]\n') +
      topicYaml('d', '    prereqs: ["a"]\n'),
  );
}

function writeInputs(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'priors.yaml'), 'clusters:\n  m1: 2\n  c1: [0, 1]\n');
  writeFileSync(join(dir, 'goals.yaml'), 'goals:\n  - id: reach-c\n    title: "Reach C"\n    priority: 1\n    targets:\n      c: 2\n');
  writeFileSync(join(dir, 'profile.yaml'), 'learningStyle: ["examples first"]\ndailyXpGoal: 30\n');
}

let dir: string;
const servers: BrainServer[] = [];

async function start(name: string, map?: 'seed' | 'own'): Promise<BrainServer> {
  const s = await buildServer({
    map,
    dbPath: join(dir, name, 'brain.db'),
    seedDir: join(dir, 'seed'),
    inputsDir: join(dir, 'inputs'),
    vaultDir: join(dir, name, 'vault'),
    demo: true,
  });
  servers.push(s);
  return s;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brain-state-'));
  writeSeed(join(dir, 'seed'));
  writeInputs(join(dir, 'inputs'));
});

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  rmSync(dir, { recursive: true, force: true });
});

const LEVEL_DEFS = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'snapshot-v1.json'), 'utf8')).ownTopics[0].levels;

describe('state format', () => {
  it('round-trips learner state through export and restore', async () => {
    const a = await start('a');
    const db = a.store.db;
    const fsrs = { stability: 9.5, difficulty: 5, lastReview: '2026-02-01T00:00:00.000Z', due: '2026-02-10T00:00:00.000Z', reps: 2, lapses: 1 };
    db.update(t.mastery).set({ level: 3, evidence: 'verified', confidence: 0.9, fsrs, updatedAt: '2026-02-01T00:00:00.000Z' }).where(eq(t.mastery.topicId, 'a')).run();
    db.insert(t.mastery).values({ topicId: 'own-y', level: 1, evidence: 'self', confidence: 0.5, fsrs: null, updatedAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.topics).values({
      id: 'own-y', title: 'Own Y', clusterId: 'c1', summary: 's', kind: 'concept', tier: 'core', levels: LEVEL_DEFS,
      tags: ['x'], interestWeight: 0.5, createdBy: 'user', sort: 0, createdAt: '2026-02-01T00:00:00.000Z', project: null, edited: false,
    }).run();
    db.insert(t.edges).values({ fromId: 'b', toId: 'own-y', type: 'prereq', requiredLevel: null, targetLevel: 1, createdBy: 'user' }).run();
    db.insert(t.sessions).values({ id: 's1', topicId: 'a', type: 'learn', startedAt: '2026-02-01T00:00:00.000Z', endedAt: null, minutes: 20, levelBefore: 2, levelAfter: 3, result: 'ok', summary: 'sum', payload: { k: 1 } }).run();
    db.insert(t.misconceptions).values({ id: 'm1', topicId: 'b', text: 'Wrong idea', createdAt: '2026-02-01T00:00:00.000Z', resolvedAt: null }).run();
    db.insert(t.inboxItems).values({ id: 'i1', text: 'Later', source: 'capture', topicGuess: null, createdAt: '2026-02-01T00:00:00.000Z', status: 'open' }).run();
    db.insert(t.visuals).values({ id: 'v1', topicId: 'a', type: 'chart', spec: { n: 1 }, file: null, title: 'V', createdAt: '2026-02-01T00:00:00.000Z', pinned: true }).run();
    db.insert(t.threads).values({ id: 'th1', topicId: 'a', mode: 'learn', targetLevel: 2, providerId: 'anthropic', externalId: null, context: 'ctx', summary: null, summarizedUpTo: 0, createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.threadMessages).values({ threadId: 'th1', role: 'assistant', content: 'Hello $x$', meta: { tokens: 3 }, createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.aiUsage).values({ at: '2026-02-01T00:00:00.000Z', day: '2026-02-01', providerId: 'anthropic', model: 'm', threadId: 'th1', purpose: 'teach', inputTokens: 5, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001 }).run();
    db.delete(t.layout).run();
    db.insert(t.layout).values([{ topicId: 'a', x: 1, y: 2, pinned: true }, { topicId: 'b', x: 3, y: 4, pinned: false }]).run();
    db.update(t.goals).set({ priority: 0.3 }).run();
    // A page the tutor wrote, a material it found and a topic set aside: a move to another computer by export lost them.
    db.insert(t.topicPages).values({ id: 'pg1', topicId: 'a', title: 'A page', html: '<h1>A</h1>', createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.topicMaterials).values({ id: 'mt1', topicId: 'b', title: 'A lecture', url: 'https://example.org/lecture', source: 'Example', kind: 'video', length: '18 min', why: 'Fits', paid: false, verdict: 'useful', current: true, createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.skips).values({ topicId: 'b', at: '2026-02-01T00:00:00.000Z' }).run();

    const snap = JSON.parse(JSON.stringify(exportState(a.store)));
    expect(snap).toMatchObject({ format: 'brain-state', version: FORMAT_VERSION });
    expect(snap.schemaMigrations).toBeGreaterThan(0);

    const b = await start('b');
    const result = restoreState(b.store, snap);
    expect(result.skipped).toEqual({});

    const out = JSON.parse(JSON.stringify(exportState(b.store)));
    const byTopic = (rows: { topicId: string }[]) => [...rows].sort((x, y) => x.topicId.localeCompare(y.topicId));
    expect(byTopic(out.mastery)).toEqual(byTopic(snap.mastery));
    for (const key of ['sessions', 'misconceptions', 'goals', 'inbox', 'visuals', 'ownTopics', 'profile', 'threads', 'threadMessages', 'aiUsage', 'topicPages', 'topicMaterials', 'skips'] as const) {
      expect(out[key], key).toEqual(snap[key]);
    }
    expect(out.topicPages).toHaveLength(1);
    expect(result.restored).toMatchObject({ topicPages: 1, topicMaterials: 1, skips: 1 });
    expect(byTopic(out.layout)).toEqual(byTopic(snap.layout));
    expect(out.ownEdges.map(({ id: _i, ...e }: { id: number }) => e)).toEqual(snap.ownEdges.map(({ id: _i, ...e }: { id: number }) => e));
    expect(b.store.state().mastery.get('a')!.fsrs).toEqual(fsrs);
    expect(b.store.graph().topics.map((x) => x.id)).toContain('own-y');
  });

  it('restores a v1 snapshot, skipping rows for topics that no longer exist', async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'snapshot-v1.json'), 'utf8'));
    const s = await start('v1');
    const result = restoreState(s.store, fixture);
    expect(result.restored).toMatchObject({ mastery: 2, sessions: 1, misconceptions: 1, goals: 1, inbox: 1, ownTopics: 1, ownEdges: 1, editedTopics: 1, layout: 1, regions: 1, profile: 1 });
    expect(result.skipped).toEqual({ mastery: 1, ownEdges: 1 });
    const st = s.store.state();
    expect(st.mastery.get('a')).toMatchObject({ level: 2, evidence: 'verified' });
    expect(st.mastery.get('a')!.fsrs!.reps).toBe(3);
    expect(st.mastery.has('gone-topic')).toBe(false);
    const topics = s.store.graph().topics;
    expect(topics.find((x) => x.id === 'd')).toMatchObject({ title: 'D renamed', interestWeight: 0.9 });
    expect(topics.some((x) => x.id === 'own-x')).toBe(true);
    expect(exportState(s.store).version).toBe(FORMAT_VERSION);
  });

  it('rejects unknown or newer versions and non-snapshots', async () => {
    const s = await start('bad');
    expect(() => restoreState(s.store, { version: 99 })).toThrow(/version 99/);
    expect(() => restoreState(s.store, { version: 0 })).toThrow(/version/);
    expect(() => restoreState(s.store, 'nope')).toThrow(/Brain state/);
    expect(s.store.db.select().from(t.sessions).all()).toEqual([]);
  });

  it('skips and counts rows that point at a missing topic', async () => {
    const s = await start('skip');
    const snap = exportState(s.store);
    snap.sessions = [{ id: 'x', topicId: 'nope', type: 'learn', startedAt: 'z', endedAt: null, minutes: null, activeMs: 0, levelBefore: null, levelAfter: null, result: null, summary: null, payload: null }];
    snap.misconceptions = [{ id: 'm', topicId: 'nope', text: 't', createdAt: 'z', resolvedAt: null }];
    const result = restoreState(s.store, snap);
    expect(result.skipped).toMatchObject({ sessions: 1, misconceptions: 1 });
    expect(result.restored.sessions).toBeUndefined();
  });

  it("round-trips a map of the learner's own: domains, clusters and topics come back", async () => {
    const a = await start('own-a', 'own');
    const db = a.store.db;
    db.insert(t.domains).values({ id: 'music', name: 'Music', hue: 30, description: '', sort: 0, edited: false }).run();
    db.insert(t.clusters).values({ id: 'harmony', domainId: 'music', name: 'Harmony', description: '', sort: 0, edited: false }).run();
    db.insert(t.topics).values({
      id: 'chords', title: 'Chords', clusterId: 'harmony', summary: 's', kind: 'concept', tier: 'core', levels: LEVEL_DEFS,
      tags: [], interestWeight: 0.5, createdBy: 'expand', sort: 0, createdAt: '2026-02-01T00:00:00.000Z', project: null, edited: false,
    }).run();
    db.insert(t.mastery).values({ topicId: 'chords', level: 2, evidence: 'verified', confidence: 0.8, fsrs: null, updatedAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.sessions).values({ id: 's1', topicId: 'chords', type: 'learn', startedAt: '2026-02-01T00:00:00.000Z', endedAt: null, minutes: 20, levelBefore: 1, levelAfter: 2, result: 'ok', summary: 'sum', payload: null }).run();
    a.store.invalidate();
    db.insert(t.courses).values({ id: 'harmony-course', title: 'Harmony 101', summary: '', proposalId: null, createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.courseTopics).values({ courseId: 'harmony-course', topicId: 'chords' }).run();
    db.insert(t.courseExams).values({ id: 'mid', courseId: 'harmony-course', title: 'Midterm', date: '2026-03-01', topicIds: ['chords', 'gone'], scope: 'weeks 1-6', createdAt: '2026-02-01T00:00:00.000Z' }).run();
    const snap = JSON.parse(JSON.stringify(exportState(a.store)));
    expect(snap.meta.map_origin).toBe('own');

    const b = await start('own-b', 'own');
    expect(b.store.graph().topics).toEqual([]);
    const result = restoreState(b.store, snap);
    expect(result.skipped).toEqual({});
    expect(result.restored).toMatchObject({ domains: 1, clusters: 1, ownTopics: 1, mastery: 1, sessions: 1 });
    expect(b.store.graph().topics.map((x) => x.id)).toEqual(['chords']);
    expect(b.store.state().mastery.get('chords')).toMatchObject({ level: 2, evidence: 'verified' });
    expect(b.store.getMeta('map_origin')).toBe('own');
    // S-79: an exam and its scope come back; topics that are gone drop out of it.
    expect(b.store.db.select().from(t.courseExams).all()).toEqual([expect.objectContaining({ id: 'mid', title: 'Midterm', topicIds: ['chords'], scope: 'weeks 1-6' })]);
  });

  it('keeps a renamed or moved seed cluster through a restore', async () => {
    const a = await start('ren-a');
    a.store.db.update(t.clusters).set({ name: 'Basics', domainId: 'cs', edited: true }).where(eq(t.clusters.id, 'm1')).run();
    const snap = JSON.parse(JSON.stringify(exportState(a.store)));
    const b = await start('ren-b');
    restoreState(b.store, snap);
    expect(b.store.db.select().from(t.clusters).where(eq(t.clusters.id, 'm1')).get()).toMatchObject({ name: 'Basics', domainId: 'cs', edited: true });
  });
});

describe('an update with schema changes (A21)', () => {
  it('migrates a database made before migrations 0006 to 0012 and keeps every learner row', async () => {
    const dbPath = join(dir, 'old', 'brain.db');
    const a = await start('old');
    const db = a.store.db;
    const fsrs = { stability: 9.5, difficulty: 5, lastReview: '2026-02-01T00:00:00.000Z', due: '2026-02-10T00:00:00.000Z', reps: 2, lapses: 1 };
    db.update(t.mastery).set({ level: 3, evidence: 'verified', confidence: 0.9, fsrs, updatedAt: '2026-02-01T00:00:00.000Z' }).where(eq(t.mastery.topicId, 'a')).run();
    db.insert(t.sessions).values({ id: 's1', topicId: 'a', type: 'learn', startedAt: '2026-02-01T00:00:00.000Z', endedAt: '2026-02-01T00:20:00.000Z', minutes: 20, levelBefore: 2, levelAfter: 3, result: 'ok', summary: 'sum', payload: { k: 1 } }).run();
    db.insert(t.misconceptions).values({ id: 'm1', topicId: 'b', text: 'Wrong idea', createdAt: '2026-02-01T00:00:00.000Z', resolvedAt: null }).run();
    db.insert(t.threads).values({ id: 'th1', topicId: 'a', mode: 'learn', targetLevel: 2, providerId: 'anthropic', externalId: null, context: 'ctx', summary: null, summarizedUpTo: 0, createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.threadMessages).values({ threadId: 'th1', role: 'assistant', content: 'Hello', meta: null, createdAt: '2026-02-01T00:00:00.000Z' }).run();
    db.insert(t.mapProposals).values({ id: 'p1', origin: 'add', request: 'add sales', sources: [], change: {}, plan: {}, status: 'applied', createdAt: '2026-02-01T00:00:00.000Z' }).run();
    a.store.invalidate();
    const before = JSON.parse(JSON.stringify(exportState(a.store)));
    await servers.pop()!.close();

    // Turn it into a database of the version before 0006: drop what 0006 to 0012 added and forget them.
    const raw = new Database(dbPath);
    const applied = (raw.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number }).n;
    for (const table of ['course_materials', 'course_topics', 'courses', 'visual_signals', 'course_exams', 'topic_steps', 'topic_pages', 'topic_materials']) raw.exec(`drop table ${table}`);
    raw.exec('alter table map_proposals drop column materials');
    raw.exec('alter table map_proposals drop column rounds');
    for (const column of ['learning_mode', 'session_mode', 'ms']) raw.exec(`alter table ai_usage drop column ${column}`);
    raw.exec('delete from __drizzle_migrations where created_at >= (select created_at from __drizzle_migrations order by created_at desc limit 1 offset 6)');
    raw.close();

    const b = await start('old');
    const after = JSON.parse(JSON.stringify(exportState(b.store)));
    expect(after.schemaMigrations).toBe(applied);
    for (const key of ['mastery', 'sessions', 'misconceptions', 'threads', 'threadMessages', 'goals', 'profile', 'layout'] as const) {
      expect(after[key], key).toEqual(before[key]);
    }
    expect(after.courses).toEqual([]);
    const proposal = b.store.db.select().from(t.mapProposals).where(eq(t.mapProposals.id, 'p1')).get();
    expect(proposal).toMatchObject({ request: 'add sales', rounds: [], materials: null });
  });
});
