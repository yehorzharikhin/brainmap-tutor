import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer, loadInputs, readSeed, type BrainServer } from '../src';
import * as schema from '../src/db/schema';
import { Editor } from '../src/edits';

const LEVELS = `
    levels:
      - { estHours: 1, objectives: ["Explain it", "Spot it", "Follow an example"], checkQuestions: ["Why?", "Where?"] }
      - { estHours: 3, objectives: ["Solve with it", "Implement it", "Avoid the traps"], checkQuestions: ["Compute this", "Debug that"] }
      - { estHours: 6, objectives: ["Transfer it", "Weigh trade-offs", "Teach it"], checkQuestions: ["Design one", "When does it fail?"] }
`;

const topicYaml = (id: string, extra: string) =>
  `  - id: ${id}\n    title: "${id.toUpperCase()}"\n    summary: "About ${id}."\n${extra}${LEVELS}`;

function writeSeed(dir: string, options: { withExtraTopic?: boolean; dropTopic?: boolean } = {}): void {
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
      (options.dropTopic ? '' : topicYaml('d', '    prereqs: ["a"]\n')) +
      (options.withExtraTopic ? topicYaml('e', '    prereqs: ["c"]\n') : ''),
  );
}

function writeInputs(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'priors.yaml'), 'clusters:\n  m1: 2\n  c1: [0, 1]\ninterest:\n  clusters:\n    c1: 0.9\n');
  writeFileSync(
    join(dir, 'goals.yaml'),
    'goals:\n  - id: reach-c\n    title: "Reach C"\n    priority: 1\n    targets:\n      c: 2\n',
  );
  writeFileSync(join(dir, 'profile.yaml'), 'learningStyle: ["examples first"]\ndailyXpGoal: 30\n');
}

let dir: string;
let server: BrainServer;

const start = () =>
  buildServer({
    dbPath: join(dir, 'data', 'brain.db'),
    seedDir: join(dir, 'seed'),
    inputsDir: join(dir, 'inputs'),
    vaultDir: join(dir, 'vault'),
    demo: true,
  });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-test-'));
  writeSeed(join(dir, 'seed'));
  writeInputs(join(dir, 'inputs'));
  server = await start();
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = async (url: string) => {
  const res = await server.app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json() };
};

describe('seed import', () => {
  it('imports the graph and seeds mastery, interest, goals and profile', async () => {
    const { body } = await get('/api/graph');
    expect(body.domains.map((d: { id: string }) => d.id)).toEqual(['math', 'cs']);
    expect(body.topics.map((t: { id: string }) => t.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(body.mastery.a).toMatchObject({ level: 2, evidence: 'estimated', confidence: 0.6, eff: 2 });
    expect(body.mastery.b).toMatchObject({ level: 1, confidence: 0.45 }); // advanced tier: one below
    expect(body.mastery.c).toMatchObject({ level: 1, confidence: 0.5 });
    expect(body.topics.find((t: { id: string }) => t.id === 'c').interestWeight).toBe(0.9);
    expect(body.goals).toHaveLength(1);
    expect(body.goals[0].path).toContain('b');
    expect(body.edges.filter((e: { type: string }) => e.type === 'bridge')).toHaveLength(1);
    expect(body.domainStats.math).toEqual({ total: 2, known: 2, working: 1, verified: 0 });
  });

  it('is idempotent and keeps learner state when the seed changes', async () => {
    await server.app.inject({
      method: 'PUT',
      url: '/api/layout',
      payload: { entries: [{ topicId: 'a', x: 10, y: -5, pinned: true }] },
    });
    await server.close();

    writeSeed(join(dir, 'seed'), { withExtraTopic: true, dropTopic: true });
    server = await start();
    const { body } = await get('/api/graph');
    expect(body.topics.map((t: { id: string }) => t.id)).toEqual(['a', 'b', 'c', 'e']);
    expect(body.mastery.d).toBeUndefined();
    expect(body.mastery.e).toMatchObject({ level: 1, evidence: 'estimated' });
    expect(body.layout.a).toEqual({ x: 10, y: -5, pinned: true });
    expect((await get('/api/health')).body.seedChanged).toBe(true);

    await server.close();
    server = await start();
    expect((await get('/api/health')).body.seedChanged).toBe(false);
  });

  it('refuses a broken seed with a readable message', () => {
    writeFileSync(
      join(dir, 'seed', 'cs', 'c1.yaml'),
      `cluster: c1\nname: "C1"\ndomain: cs\ntopics:\n${topicYaml('c', '    prereqs: ["ghost"]\n')}`,
    );
    expect(() => readSeed(join(dir, 'seed'))).toThrow(/unknown topic "ghost"/);
  });

  it('reads goal targets written as a topic-to-level map', () => {
    const inputs = loadInputs(join(dir, 'inputs'));
    expect(inputs.goals[0]!.targetTopics).toEqual([{ topicId: 'c', level: 2 }]);
    expect(inputs.profile.dailyXpGoal).toBe(30);
    expect(loadInputs(join(dir, 'nowhere')).goals).toEqual([]);
  });
});

describe('api', () => {
  it('reports health', async () => {
    expect((await get('/api/health')).body).toMatchObject({ ok: true, demo: true, topics: 4 });
  });

  it('ranks the frontier and explains each item', async () => {
    const { body } = await get('/api/frontier?limit=10');
    const ids = body.map((i: { topicId: string }) => i.topicId);
    // b can go to Solid (a is Solid); c stays blocked until then.
    expect(ids).toContain('b');
    expect(ids).not.toContain('c');
    const b = body.find((i: { topicId: string }) => i.topicId === 'b');
    expect(b).toMatchObject({ targetLevel: 2, title: 'B', command: '/learn b L2', goalId: 'reach-c' });
    expect(b.reasons[0]).toBe('On path to Reach C');
    expect((await get('/api/frontier?domain=cs')).body.every((i: { domainId: string }) => i.domainId === 'cs')).toBe(true);
    expect((await get('/api/frontier?limit=0')).status).toBe(400);
  });

  it('builds the daily card', async () => {
    const { body } = await get('/api/today');
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items[0]).toMatchObject({ kind: 'learn', topicId: 'b' });
    expect(body.xp).toEqual({ today: 0, goal: 30 });
    expect(body.territory).toEqual({ known: 4, verified: 0, total: 4 });
  });

  it('returns full topic detail with prerequisite status', async () => {
    const { body } = await get('/api/topics/c');
    expect(body.topic.levels).toHaveLength(3);
    expect(body.domain.id).toBe('cs');
    expect(body.nextLevel).toBe(2);
    expect(body.ready).toBe(false);
    expect(body.missing).toEqual([{ topicId: 'b', title: 'B', domainId: 'math', level: 1, requiredLevel: 2, haveLevel: 1 }]);
    expect(body.prereqs[0]).toMatchObject({ topicId: 'b', have: 1, needed: 2, met: false });
    expect(body.bridges.map((b: { topicId: string }) => b.topicId)).toEqual(['a']);
    expect(body.goals).toEqual([{ id: 'reach-c', title: 'Reach C', level: 2, isTarget: true }]);
    expect((await get('/api/topics/nope')).status).toBe(404);
  });

  it('lists what a topic unlocks', async () => {
    const { body } = await get('/api/topics/a');
    expect(body.unlocks.map((u: { topicId: string }) => u.topicId).sort()).toEqual(['b', 'd']);
    expect(body.ready).toBe(true);
  });

  it('saves layout and ignores unknown topics', async () => {
    const res = await server.app.inject({
      method: 'PUT',
      url: '/api/layout',
      payload: { entries: [{ topicId: 'b', x: 1.5, y: 2.5 }, { topicId: 'ghost', x: 0, y: 0 }] },
    });
    expect(res.statusCode).toBe(200);
    const { body } = await get('/api/graph');
    expect(body.layout).toEqual({ b: { x: 1.5, y: 2.5, pinned: false } });
    // A second save moves what is there and adds the rest; the last of two places for one topic is the one kept.
    await server.app.inject({ method: 'PUT', url: '/api/layout', payload: { entries: [{ topicId: 'b', x: 9, y: 9 }, { topicId: 'a', x: -3, y: 4, pinned: true }, { topicId: 'b', x: 7, y: 8, pinned: true }] } });
    expect((await get('/api/graph')).body.layout).toEqual({ a: { x: -3, y: 4, pinned: true }, b: { x: 7, y: 8, pinned: true } });
    const bad = await server.app.inject({ method: 'PUT', url: '/api/layout', payload: { entries: [{ topicId: 'b' }] } });
    expect(bad.statusCode).toBe(400);
  });

  it('pushes a skipped topic down the ranking', async () => {
    const before = (await get('/api/frontier')).body.find((i: { topicId: string }) => i.topicId === 'b');
    expect((await server.app.inject({ method: 'POST', url: '/api/topics/b/skip' })).statusCode).toBe(200);
    const after = (await get('/api/frontier')).body.find((i: { topicId: string }) => i.topicId === 'b');
    expect(after.score).toBeLessThan(before.score - 2);
    expect((await server.app.inject({ method: 'POST', url: '/api/topics/nope/skip' })).statusCode).toBe(404);
  });
});

describe('edits', () => {
  const post = async (url: string, payload?: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST') => {
    const res = await server.app.inject({ method, url, payload: payload as object });
    return { status: res.statusCode, body: res.json() };
  };

  it('sets a level in one step and takes it back', async () => {
    const res = await post('/api/topics/c/mastery', { level: 3 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, label: 'C set to Mastered' });
    expect((await get('/api/graph')).body.mastery.c).toMatchObject({ level: 3, evidence: 'self' });
    const undone = await post(`/api/undo/${res.body.undoId}`);
    expect(undone.body.label).toBe('Undone: C set to Mastered');
    expect((await get('/api/graph')).body.mastery.c).toMatchObject({ level: 1, evidence: 'estimated' });
    expect((await post(`/api/undo/${res.body.undoId}`)).status).toBe(400);
    expect((await post('/api/topics/c/mastery', { level: 7 })).status).toBe(400);
    expect((await post('/api/topics/nope/mastery', { level: 1 })).status).toBe(400);
  });

  it('renames a topic and keeps the name through a seed update', async () => {
    expect((await post('/api/topics/a', { title: '  Alpha   basics ' }, 'PATCH')).status).toBe(200);
    expect((await get('/api/topics/a')).body.topic.title).toBe('Alpha basics');
    await server.close();
    writeSeed(join(dir, 'seed'), { withExtraTopic: true });
    server = await start();
    expect((await get('/api/topics/a')).body.topic.title).toBe('Alpha basics');
    expect((await post('/api/topics/a', { title: 'x' }, 'PATCH')).status).toBe(400);
  });

  it('adds and removes prerequisites, refusing loops', async () => {
    const added = await post('/api/topics/d/prereqs', { from: 'b' });
    expect(added.status).toBe(200);
    expect((await get('/api/topics/d')).body.prereqs.map((p: { topicId: string }) => p.topicId).sort()).toEqual(['a', 'b']);
    expect((await post('/api/topics/d/prereqs', { from: 'b' })).status).toBe(400); // already there

    const loop = await post('/api/topics/a/prereqs', { from: 'c' });
    expect(loop.status).toBe(400);
    expect(loop.body.error).toMatch(/loop/);
    expect((await get('/api/topics/a')).body.prereqs).toEqual([]); // rolled back

    const removed = await post('/api/topics/c/prereqs/b', undefined, 'DELETE');
    expect(removed.status).toBe(200);
    expect((await get('/api/topics/c')).body.prereqs).toEqual([]);
    // A removed seed link stays removed when the seed changes.
    await server.close();
    writeSeed(join(dir, 'seed'), { withExtraTopic: true });
    server = await start();
    expect((await get('/api/topics/c')).body.prereqs).toEqual([]);
    expect((await get('/api/topics/d')).body.prereqs.map((p: { topicId: string }) => p.topicId).sort()).toEqual(['a', 'b']);
  });

  it('an undo entry nobody can ask for any more goes: older than a month, and no map change points to it', async () => {
    const db = server.store.db;
    const edit = async () => (await post('/api/topics/c/mastery', { level: 2 })).body.undoId as number;
    const [old, kept, recent] = [await edit(), await edit(), await edit()];
    const longAgo = new Date(Date.now() - 40 * 86_400_000).toISOString();
    db.update(schema.undoLog).set({ createdAt: longAgo }).where(inArray(schema.undoLog.id, [old, kept])).run();
    db.insert(schema.mapProposals).values({ id: 'p1', origin: 'add', sources: [], change: {}, plan: {}, status: 'applied', undoId: kept, createdAt: longAgo }).run();
    expect(new Editor(server.store).prune()).toBe(1);
    expect(db.select({ id: schema.undoLog.id }).from(schema.undoLog).all().map((r) => r.id)).toEqual(expect.arrayContaining([kept, recent]));
    expect((await post(`/api/undo/${old}`)).status).toBe(400);
    expect((await post(`/api/undo/${recent}`)).status).toBe(200);
    // A number is never given twice, so an old page's Undo cannot take back a newer change.
    expect(await edit()).toBeGreaterThan(recent);
  });

  it('undoing a removal brings the link back for good', async () => {
    const removed = await post('/api/topics/c/prereqs/b', undefined, 'DELETE');
    await post(`/api/undo/${removed.body.undoId}`);
    expect((await get('/api/topics/c')).body.prereqs.map((p: { topicId: string }) => p.topicId)).toEqual(['b']);
    await server.close();
    writeSeed(join(dir, 'seed'), { withExtraTopic: true });
    server = await start();
    expect((await get('/api/topics/c')).body.prereqs.map((p: { topicId: string }) => p.topicId)).toEqual(['b']);
  });

  it('adds a topic with draft levels', async () => {
    const res = await post('/api/topics', { title: 'Warp shuffle intrinsics', clusterId: 'c1', prereqs: ['c'] });
    expect(res.status).toBe(200);
    expect(res.body.topicIds).toEqual(['warp-shuffle-intrinsics']);
    const view = (await get('/api/topics/warp-shuffle-intrinsics')).body;
    expect(view.topic).toMatchObject({ createdBy: 'user', clusterId: 'c1' });
    expect(view.topic.levels).toHaveLength(3);
    expect(view.isDraft).toBe(true);
    expect(view.prereqs.map((p: { topicId: string }) => p.topicId)).toEqual(['c']);
    // A second topic with the same title gets its own id.
    expect((await post('/api/topics', { title: 'Warp shuffle intrinsics', clusterId: 'c1' })).body.topicIds).toEqual(['warp-shuffle-intrinsics-2']);
    expect((await post('/api/topics', { title: 'X', clusterId: 'nope' })).status).toBe(400);
    await post(`/api/undo/${res.body.undoId}`);
    expect((await get('/api/topics/warp-shuffle-intrinsics')).status).toBe(404);
  });

  it('splits a topic, rewiring links, level and goals, and undoes it cleanly', async () => {
    const before = (await get('/api/graph')).body;
    const res = await post('/api/topics/c/split', { titles: ['C part one', 'C part two', ' '] });
    expect(res.status).toBe(200);
    expect(res.body.topicIds).toEqual(['c-part-one', 'c-part-two']);

    const after = (await get('/api/graph')).body;
    expect(after.topics.map((t: { id: string }) => t.id)).not.toContain('c');
    expect(after.mastery['c-part-one']).toMatchObject({ level: 1, evidence: 'estimated' });
    expect((await get('/api/topics/c-part-two')).body.prereqs.map((p: { topicId: string }) => p.topicId)).toEqual(['b']);
    expect(after.goals[0].targets.map((t: { topicId: string }) => t.topicId).sort()).toEqual(['c-part-one', 'c-part-two']);

    // The original does not come back with a seed update.
    await server.close();
    writeSeed(join(dir, 'seed'), { withExtraTopic: true });
    server = await start();
    expect((await get('/api/topics/c')).status).toBe(404);

    await post(`/api/undo/${res.body.undoId}`);
    const restored = (await get('/api/graph')).body;
    expect(restored.topics.map((t: { id: string }) => t.id)).toContain('c');
    expect(restored.topics.map((t: { id: string }) => t.id)).not.toContain('c-part-one');
    expect(restored.mastery.c).toEqual(before.mastery.c);
    expect(restored.goals[0].targets).toEqual(before.goals[0].targets);
    expect((await get('/api/topics/c')).body.prereqs.map((p: { topicId: string }) => p.topicId)).toEqual(['b']);
    expect((await post('/api/topics/a/split', { titles: ['only one'] })).status).toBe(400);
  });

  it('remembers where a cluster was dragged', async () => {
    const res = await server.app.inject({ method: 'PUT', url: '/api/layout', payload: { regions: [{ id: 'c1', x: 120, y: -40 }, { id: 'ghost', x: 0, y: 0 }] } });
    expect(res.statusCode).toBe(200);
    expect((await get('/api/graph')).body.regions).toEqual({ c1: { x: 120, y: -40 } });
  });

  it('lists more ready topics and progress by domain for Today', async () => {
    const { body } = await get('/api/today');
    expect(Array.isArray(body.more)).toBe(true);
    const onCard = new Set(body.items.map((i: { topicId: string }) => i.topicId));
    expect(body.more.every((i: { topicId: string }) => !onCard.has(i.topicId))).toBe(true);
    expect(body.domains.find((d: { id: string }) => d.id === 'math')).toEqual({ id: 'math', name: 'Mathematics', total: 2, verified: 0, levels: [0, 1, 1, 0], verifiedLevels: [0, 0, 0, 0] });
    expect(body.time).toMatchObject({ todayMinutes: 0, weekMinutes: 0 });
    expect(body.time.days).toHaveLength(7);
  });

  it('counts a level as verified only once it is more than a guess', async () => {
    const math = async () => (await get('/api/today')).body.domains.find((d: { id: string }) => d.id === 'math');
    const before = await math();
    const set = await post('/api/topics/a/mastery', { level: 2 });
    expect(set.status).toBe(200);
    expect((await math()).verified).toBe(before.verified + 1);
    expect((await math()).verifiedLevels[2]).toBe(before.verifiedLevels[2] + 1);
    expect((await get('/api/graph')).body.domainStats.math.verified).toBe(before.verified + 1);
    await post(`/api/undo/${set.body.undoId}`);
    expect((await math()).verified).toBe(before.verified);
  });
});

describe('tutor loop', () => {
  const call = async (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => {
    const res = await server.app.inject({ method, url, payload: payload as object });
    return { status: res.statusCode, body: res.json() };
  };
  const session = {
    topicId: 'b',
    type: 'learn',
    minutes: 40,
    targetLevel: 2,
    levelAfter: 2,
    fsrsRating: 'good',
    struggles: ['bank conflicts'],
    misconceptions: ['thought a sync was needed after every load'],
    prereqCalibrations: [{ topicId: 'a', level: 3, evidence: 'verified' }],
    newTopics: [{ title: 'Warp shuffles', cluster: 'c1', prereqs: [{ id: 'c', requiredLevel: 2 }] }, { title: 'Lost idea', cluster: 'nowhere' }],
    inbox: ['How does the newer hardware change this?'],
    styleNotes: ['learned faster from the visual than from text'],
    rating: 'shorter explanations, please',
    summary: 'Got tiling working.',
    nextSteps: ['try c'],
  };

  it('records a session as one change and reports what it unlocked', async () => {
    const started = await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn', targetLevel: 2 });
    expect(started.body).toMatchObject({ topicId: 'b', title: 'B', levelBefore: 1 });
    expect((await get('/api/sessions/open')).body.session).toMatchObject({ topicId: 'b' });

    const res = await call('POST', '/api/sessions/record', session);
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('B: Basics to Solid');
    expect(res.body.diff).toMatchObject({ levelBefore: 1, levelAfter: 2, misconceptions: 1, preferences: 2, newTopics: ['Warp shuffles'] });
    expect(res.body.diff.calibrated).toEqual([{ topicId: 'a', title: 'A', level: 3 }]);
    expect(res.body.diff.unlocked.map((u: { topicId: string }) => u.topicId)).toContain('c'); // c needed b at Solid

    const graph = (await get('/api/graph')).body;
    expect(graph.mastery.b).toMatchObject({ level: 2, evidence: 'verified' });
    expect(graph.mastery.a).toMatchObject({ level: 3, evidence: 'verified' });
    expect(graph.topics.map((t: { id: string }) => t.id)).toContain('warp-shuffles');
    expect((await get('/api/sessions/open')).body.session).toBeNull();

    const context = (await get('/api/topics/b/context')).body;
    expect(context.misconceptions).toEqual([expect.objectContaining({ text: session.misconceptions[0], resolved: false })]);
    expect(context.recentSessions[0]).toMatchObject({ type: 'learn', minutes: 40, levelAfter: 2, rating: 'good' });
    expect(context.learner.preferences).toEqual(['learned faster from the visual than from text', 'shorter explanations, please']);
    expect((await get('/api/inbox')).body.map((i: { text: string }) => i.text).sort()).toEqual([
      'How does the newer hardware change this?',
      'Suggested topic: Lost idea (in nowhere)',
    ]);

    const today = (await get('/api/today')).body;
    expect(today.time.todayMinutes).toBe(40);
    expect(today.streak).toBe(1);
    expect(today.xp.today).toBe(40);
    expect(today.inboxCount).toBe(2);
  });

  it('undoes a whole session: levels, new topics, inbox, misconceptions, preferences', async () => {
    const res = await call('POST', '/api/sessions/record', session);
    // A setting changed after the session is not the session's to take back (the Undo wrote the whole profile back).
    expect((await call('PUT', '/api/ai/settings', { dailyBudget: 123_456 })).body.settings.dailyBudget).toBe(123_456);
    await call('POST', `/api/undo/${res.body.undoId}`);
    expect((await call('PUT', '/api/ai/settings', {})).body.settings.dailyBudget).toBe(123_456);
    await call('PUT', '/api/ai/settings', { dailyBudget: 0 });
    const graph = (await get('/api/graph')).body;
    expect(graph.mastery.b).toMatchObject({ level: 1, evidence: 'estimated' });
    expect(graph.mastery.a).toMatchObject({ level: 2, evidence: 'estimated' });
    expect(graph.topics.map((t: { id: string }) => t.id)).not.toContain('warp-shuffles');
    expect((await get('/api/inbox')).body).toEqual([]);
    const context = (await get('/api/topics/b/context')).body;
    expect(context.misconceptions).toEqual([]);
    expect(context.recentSessions).toEqual([]);
    expect(context.learner.preferences).toEqual([]);
    expect((await get('/api/today')).body.time.todayMinutes).toBe(0);
  });

  it('ends a session whose terminal is gone: by hand, or when it stops reporting in', async () => {
    const started = await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn' });
    expect((await call('POST', '/api/sessions/beat', { sessionId: started.body.sessionId })).body.open).toBe(true);
    // The learner clears it in the app.
    expect((await call('POST', '/api/sessions/close', {})).body.closed).toBe(1);
    expect((await get('/api/sessions/open')).body.session).toBeNull();
    expect((await call('POST', '/api/sessions/beat', { sessionId: started.body.sessionId })).body.open).toBe(false);
    expect((await get('/api/today')).body.time.todayMinutes).toBe(0); // nothing is counted for it

    // A session that was reporting in and went silent is ended by the server.
    const second = await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn' });
    await call('POST', '/api/sessions/beat', { sessionId: second.body.sessionId });
    expect(server.tutor.reapSilent(60_000)).toBe(0);
    expect((await get('/api/sessions/open')).body.session).toMatchObject({ topicId: 'b' });
    expect(server.tutor.reapSilent(-1)).toBe(1);
    expect((await get('/api/sessions/open')).body.session).toBeNull();
    // A session that never reported in (started some other way) is left alone.
    await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn' });
    expect(server.tutor.reapSilent(-1)).toBe(0);
    expect((await get('/api/sessions/open')).body.session).not.toBeNull();
  });

  it('ends nobody on waking: a session silent only because the computer slept gets its time again', async () => {
    const started = await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn' });
    await call('POST', '/api/sessions/beat', { sessionId: started.body.sessionId });
    const at = Date.now();
    expect(server.tutor.reapSilent(40_000, at)).toBe(0);
    // Ten minutes with no look in between: the computer slept, and the session could not report in either.
    expect(server.tutor.reapSilent(40_000, at + 600_000)).toBe(0);
    expect((await get('/api/sessions/open')).body.session).not.toBeNull();
    // Awake and still silent for over forty seconds: its terminal is gone.
    for (const s of [10, 20, 30, 40]) expect(server.tutor.reapSilent(40_000, at + 600_000 + s * 1000)).toBe(0);
    expect(server.tutor.reapSilent(40_000, at + 650_000)).toBe(1);
    expect((await get('/api/sessions/open')).body.session).toBeNull();
  });

  it('counts only active time: a pause, an idle tab or a gap adds nothing (S-66)', async () => {
    await call('POST', '/api/sessions/close', {});
    const { sessionId } = (await call('POST', '/api/sessions/start', { topicId: 'b', type: 'learn' })).body;
    const t0 = Date.now();
    const at = (s: number) => t0 + s * 1000;
    server.tutor.activity(sessionId, true, at(0));
    server.tutor.activity(sessionId, true, at(15));
    expect(server.tutor.activity(sessionId, true, at(30)).activeMs).toBe(30_000);
    // Tab hidden or no input: idle reports count nothing, and the next active one starts afresh.
    server.tutor.activity(sessionId, false, at(45));
    server.tutor.activity(sessionId, true, at(300));
    expect(server.tutor.activity(sessionId, true, at(315)).activeMs).toBe(45_000);
    // A long silence (the laptop slept) is not counted either.
    expect(server.tutor.activity(sessionId, true, at(900)).activeMs).toBe(45_000);
    expect((await call('POST', '/api/sessions/activity', { sessionId, active: false })).body).toMatchObject({ open: true, activeMs: 45_000 });
    expect((await get('/api/sessions/open')).body.session.activeMs).toBe(45_000);
    // Ended without a result, the active minutes still count for the day.
    await call('POST', '/api/sessions/close', {});
    expect((await call('POST', '/api/sessions/activity', { sessionId, active: true })).body.open).toBe(false);
    const row = server.store.db.select().from(schema.sessions).all().find((r) => r.id === sessionId)!;
    expect(row.minutes).toBe(0.8);
  });

  it('sums the time spent on a topic, an open session\'s active time included (S-323)', async () => {
    expect((await get('/api/topics/c')).body.timeSpentMin).toBe(0);
    const done = { topicId: 'c', type: 'learn', startedAt: '2026-01-05T10:00:00.000Z', endedAt: '2026-01-05T11:00:00.000Z' };
    server.store.db
      .insert(schema.sessions)
      .values([
        { ...done, id: 'ses-one', minutes: 40 },
        { ...done, id: 'ses-two', minutes: 12.5 },
        // Left open with nothing recorded: no minutes, nothing counted.
        { ...done, id: 'ses-three', minutes: null },
        { ...done, id: 'ses-other', topicId: 'b', minutes: 30 },
      ])
      .run();
    expect((await get('/api/topics/c')).body.timeSpentMin).toBe(52.5);
    // The open session counts its active time so far.
    const { sessionId } = (await call('POST', '/api/sessions/start', { topicId: 'c', type: 'learn' })).body;
    const t0 = Date.now();
    for (const s of [0, 30, 60, 90]) server.tutor.activity(sessionId, true, t0 + s * 1000);
    expect((await get('/api/topics/c')).body.timeSpentMin).toBe(54);
    expect((await get('/api/topics/c/context')).body.timeSpentMin).toBe(54);
  });

  it('resolves earlier misconceptions and rejects a malformed result', async () => {
    await call('POST', '/api/sessions/record', session);
    await call('POST', '/api/sessions/record', { topicId: 'b', type: 'review', levelAfter: 2, resolvedMisconceptions: [session.misconceptions[0]] });
    const context = (await get('/api/topics/b/context')).body;
    expect(context.misconceptions[0].resolved).toBe(true);
    const bad = await call('POST', '/api/sessions/record', { topicId: 'b', type: 'learn', levelAfter: 9 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/levelAfter/);
    expect((await call('POST', '/api/sessions/record', { topicId: 'ghost', type: 'learn', levelAfter: 1 })).status).toBe(400);
  });

  it('gives the tutor context: unchecked prerequisites and how the learner learns', async () => {
    const context = (await get('/api/topics/c/context')).body;
    expect(context.estimatedPrereqs).toEqual(['b']);
    expect(context.learner.learningStyle).toEqual(['examples first']);
    expect(context.topic.levels[1].checkQuestions).toHaveLength(2);
    expect(context.note).toBeNull();
    expect((await get('/api/topics/ghost/context')).status).toBe(404);
  });

  it('writes notes to the vault with frontmatter, appends, and undoes', async () => {
    const first = await call('PUT', '/api/topics/b/note', { markdown: '## Key ideas\n\nTiles of 32.', mode: 'replace' });
    expect(first.status).toBe(200);
    const { readFileSync } = await import('node:fs');
    const file = readFileSync(join(dir, 'vault', 'topics', 'b.md'), 'utf8');
    expect(file).toMatch(/^---\nid: b\ntitle: B\n/);
    expect(file).toContain('public: false');
    expect(file).toContain('cluster: M1');
    const second = await call('PUT', '/api/topics/b/note', { markdown: '## Mistakes\n\nStride 32.' });
    expect((await get('/api/topics/b/note')).body.note.body).toBe('## Key ideas\n\nTiles of 32.\n\n## Mistakes\n\nStride 32.');
    expect((await get('/api/topics/b/context')).body.note.excerpt).toContain('Tiles of 32');
    await call('POST', `/api/undo/${second.body.undoId}`);
    expect((await get('/api/topics/b/note')).body.note.body).toBe('## Key ideas\n\nTiles of 32.');
    await call('POST', `/api/undo/${first.body.undoId}`);
    expect((await get('/api/topics/b/note')).body.note).toBeNull();
  });

  it('reads a note only from the notes folder: an address that leads out of it finds nothing', async () => {
    writeFileSync(join(dir, 'vault', 'outside.md'), 'Not a note.');
    writeFileSync(join(dir, 'outside.md'), 'Not a note either.');
    for (const id of ['..%2Foutside', '..%2F..%2Foutside', '%2E%2E%2Foutside']) expect((await get(`/api/topics/${id}/note`)).body, id).toEqual({ note: null });
  });

  it('keeps learned preferences that can be edited, switched off and deleted', async () => {
    const added = await call('POST', '/api/profile/preferences', { text: 'More concrete examples' });
    const id = added.body.preference.id;
    expect(added.body.preference).toMatchObject({ source: 'feedback', active: true });
    expect((await call('POST', '/api/profile/preferences', { text: 'more concrete examples' })).body.preference).toBeNull();
    await call('PATCH', `/api/profile/preferences/${id}`, { text: 'More concrete, code-level examples' });
    expect((await get('/api/topics/a/context')).body.learner.preferences).toEqual(['More concrete, code-level examples']);
    await call('PATCH', `/api/profile/preferences/${id}`, { active: false });
    expect((await get('/api/topics/a/context')).body.learner.preferences).toEqual([]);
    expect((await get('/api/profile')).body.learnedPreferences).toHaveLength(1);
    expect((await call('DELETE', `/api/profile/preferences/${id}`)).status).toBe(200);
    expect((await call('DELETE', `/api/profile/preferences/${id}`)).status).toBe(404);
  });

  it('previews and applies a result pasted from another chat', async () => {
    const text = 'Done!\n```json\n{"topicId":"d","type":"learn","minutes":25,"levelAfter":2,"fsrsRating":"good"}\n```';
    const preview = await call('POST', '/api/sessions/paste', { text });
    expect(preview.body).toMatchObject({ applied: false, title: 'D', levelBefore: 1 });
    expect((await get('/api/graph')).body.mastery.d.level).toBe(1);
    const applied = await call('POST', '/api/sessions/paste', { text, apply: true });
    expect(applied.body).toMatchObject({ applied: true, label: 'D: Basics to Solid' });
    expect((await call('POST', '/api/sessions/paste', { text: 'just chatting' })).status).toBe(422);
    expect((await call('POST', '/api/sessions/paste', { text: '{"topicId":"nope","type":"learn","levelAfter":1}' })).status).toBe(422);
    // A result marked too little to tell changes no level, however it is written.
    const before = (await get('/api/graph')).body.mastery.d;
    const early = 'We stopped early.\n```json\n{"topicId":"d","type":"learn","minutes":5,"levelAfter":3,"untested":true,"fsrsRating":"easy","summary":"Only the warm-up."}\n```';
    expect((await call('POST', '/api/sessions/paste', { text: early, apply: true })).body).toMatchObject({ applied: true });
    expect((await get('/api/graph')).body.mastery.d).toMatchObject({ level: before.level, evidence: before.evidence });
  });

  it('builds a self-contained prompt for use elsewhere', async () => {
    const { body } = await get('/api/topics/c/prompt?type=learn&level=2');
    expect(body.prompt).toContain('Teach me "C" up to the Solid level');
    expect(body.prompt).toContain('- B: Basics (needs Solid)');
    expect(body.prompt).toContain('examples first');
    expect(body.prompt).toContain('"topicId": "c"');
    // The other chat can say "too little to tell", as the app and the terminal can.
    expect(body.prompt).toContain('add `"untested": true` and write my current level as `levelAfter`');
  });

  it('applies evidence that names topics and parks the rest', async () => {
    const event = { source: 'github-tracker', kind: 'pr', url: 'https://example.com/pr/1', title: 'Add tiling', repo: 'org/repo' };
    const res = await call('POST', '/api/evidence', {
      events: [
        { ...event, levelsSuggested: [{ topicId: 'c', level: 3 }, { topicId: 'a', level: 1 }] },
        { ...event, url: 'https://example.com/pr/2', title: 'Unmapped work' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([{ topicId: 'c', title: 'C', from: 1, to: 3, url: 'https://example.com/pr/1' }]); // a is already higher
    expect(res.body.parked).toBe(1);
    expect((await get('/api/graph')).body.mastery.c).toMatchObject({ level: 3, evidence: 'verified' });
    expect((await get('/api/inbox')).body[0].text).toContain('Unmapped work');
    await call('POST', `/api/undo/${res.body.undoId}`);
    expect((await get('/api/graph')).body.mastery.c.level).toBe(1);
    expect((await get('/api/inbox')).body).toEqual([]);
    expect((await call('POST', '/api/evidence', { events: [{ kind: 'pr' }] })).status).toBe(400);
  });

  it('lets the tutor add topics, including projects, and flesh out drafts', async () => {
    const levels = [1, 3, 6].map((estHours) => ({ estHours, objectives: ['a', 'b', 'c'], checkQuestions: ['q1', 'q2'] }));
    const res = await call('POST', '/api/topics/batch', {
      topics: [
        { title: 'Tiled matmul', clusterId: 'c1', prereqs: [{ id: 'c' }], levels, summary: 'Blocking for cache.' },
        { title: 'Build a tiny tiled kernel', clusterId: 'c1', prereqs: [{ id: 'Tiled matmul', requiredLevel: 2 }], project: { type: 'mini-project', brief: 'Write and benchmark it.' } },
      ],
    });
    expect(res.body.topicIds).toEqual(['tiled-matmul', 'build-a-tiny-tiled-kernel']);
    const project = (await get('/api/topics/build-a-tiny-tiled-kernel')).body;
    expect(project.topic.kind).toBe('project');
    expect(project.project).toMatchObject({ type: 'mini-project', status: 'open' });
    expect(project.ready).toBe(false); // locked until its prerequisite is at Solid
    expect(project.isDraft).toBe(true);
    expect((await get('/api/topics/tiled-matmul')).body.isDraft).toBe(false);

    await call('POST', '/api/topics/tiled-matmul/mastery', { level: 2 });
    expect((await get('/api/topics/build-a-tiny-tiled-kernel')).body.ready).toBe(true);
    const item = (await get('/api/frontier?limit=50')).body.find((i: { topicId: string }) => i.topicId === 'build-a-tiny-tiled-kernel');
    expect(item.reasons[0]).toBe('Project available');

    await call('PUT', '/api/topics/build-a-tiny-tiled-kernel/content', { levels, summary: 'A real one.' });
    expect((await get('/api/topics/build-a-tiny-tiled-kernel')).body.isDraft).toBe(false);
    expect((await call('POST', '/api/topics/batch', { topics: [{ title: 'X1', clusterId: 'c1', prereqs: [{ id: 'ghost' }] }] })).status).toBe(400);
  });

  it('searches topics and returns a goal path', async () => {
    expect((await get('/api/search?q=c')).body[0]).toMatchObject({ id: 'c', title: 'C' });
    expect((await get('/api/search?q=zzz')).body).toEqual([]);
    const path = (await get('/api/goals/reach-c/path')).body;
    expect(path.steps.map((s: { topicId: string }) => s.topicId)).toEqual(['b', 'c']);
    expect(path.hoursRemaining).toBe(2.5);
    expect((await get('/api/goals/nope/path')).status).toBe(404);
  });

  it('plans a terminal launch with the tutor model, from validated parts only', async () => {
    process.env.BRAIN_LAUNCH = 'off';
    const res = await call('POST', '/api/launch', { action: 'learn', topicId: 'b', level: 2 });
    expect(res.body).toMatchObject({ launched: false, command: 'claude --model opus "/learn b L2"' });
    expect((await call('POST', '/api/launch', { action: 'review' })).body.command).toBe('claude --model opus "/review"');
    expect((await call('POST', '/api/launch', { action: 'learn', topicId: 'ghost' })).status).toBe(404);
    expect((await call('POST', '/api/launch', { action: 'rm -rf', topicId: 'b' })).status).toBe(400);
    expect((await call('POST', '/api/launch', { action: 'learn' })).status).toBe(400);
    await call('PUT', '/api/profile/settings', { tutorModel: 'sonnet' });
    expect((await call('POST', '/api/launch', { action: 'quiz', topicId: 'b' })).body.command).toBe('claude --model sonnet "/quiz b"');
    expect((await call('PUT', '/api/profile/settings', { tutorModel: 'gpt' })).status).toBe(400);
    delete process.env.BRAIN_LAUNCH;
  });

  it('opens the session with a clean environment, free of another session\'s markers', async () => {
    const { planLaunch, cleanEnv, sessionVars } = await import('../src');
    const inherited = { PATH: '/usr/bin', HOME: '/home/x', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 'abc', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1' };
    expect(sessionVars(inherited)).toEqual(['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ID']);
    // The learner's own configuration is kept; only session markers go.
    expect(cleanEnv(inherited)).toEqual({ PATH: '/usr/bin', HOME: '/home/x', CLAUDE_CODE_USE_BEDROCK: '1' });
    const plan = planLaunch({ cwd: '/tmp', command: '/learn b L2', model: 'opus', inherited });
    const line = plan.argv ? plan.argv.at(-1)! : '';
    // S-82: each OS opens its own kind of window.
    if (process.platform === 'win32') {
      expect(plan.argv!.slice(0, 3)).toEqual(['cmd.exe', '/c', 'start']);
      expect(line).toContain('set "CLAUDECODE=" && ');
      expect(line.endsWith('claude --model opus "/learn b L2"')).toBe(true);
    } else if (process.platform === 'darwin') {
      expect(plan.argv![0]).toBe('osascript');
      expect(plan.argv![2]).toContain("env -u CLAUDECODE");
    } else if (plan.argv) {
      expect(line).toContain("env -u CLAUDECODE -u CLAUDE_CODE_CHILD_SESSION -u CLAUDE_CODE_MESSAGING_TOKEN -u CLAUDE_CODE_SESSION_ID claude --model 'opus' --settings '");
      // The session is opened with quiet display settings, for that session only.
      expect(line).toContain('"showThinkingSummaries":false');
      expect(line.endsWith("' '/learn b L2'")).toBe(true);
    }
    expect(plan.fallback).toBe('claude --model opus "/learn b L2"');
    const plain = planLaunch({ cwd: '/tmp', command: '/today', model: 'opus', inherited: { PATH: '/usr/bin' } });
    if (plain.argv && process.platform === 'linux') expect(plain.argv.at(-1)).toMatch(/^claude --model 'opus' --settings '\{.*\}' '\/today'$/);
    if (plain.argv && process.platform === 'linux') expect(plain.argv.at(-1)).not.toContain('env -u');
  });

  it('keeps learned preferences and app settings when the input files are re-read', async () => {
    await call('POST', '/api/profile/preferences', { text: 'More concrete examples' });
    await call('PUT', '/api/profile/settings', { tutorModel: 'haiku' });
    server.store.reapplyInputs(loadInputs(join(dir, 'inputs')));
    expect((await get('/api/profile')).body.learnedPreferences).toHaveLength(1);
    expect((await get('/api/settings')).body).toMatchObject({ tutorModel: 'haiku', demo: true });
  });

  it('leans away from the cluster of the latest sessions', async () => {
    expect(server.store.state().recentClusters).toEqual([]);
    await call('POST', '/api/sessions/record', { topicId: 'b', type: 'learn', minutes: 10, levelAfter: 1 });
    expect(server.store.state().recentClusters).toEqual(['m1']);
  });
});

describe('memory and calibration', () => {
  const call = async (method: 'POST' | 'PUT', url: string, payload?: unknown) => {
    const res = await server.app.inject({ method, url, payload: payload as object });
    return { status: res.statusCode, body: res.json() };
  };
  const masteryRow = (id: string) => server.store.state().mastery.get(id)!;

  it('gives a session a memory card from its rating, and a level the learner set a durable one', async () => {
    await call('POST', '/api/sessions/record', { topicId: 'b', type: 'learn', levelAfter: 2, fsrsRating: 'good' });
    const learned = masteryRow('b').fsrs!;
    expect(learned.stability).toBeGreaterThan(2);
    expect(learned.stability).toBeLessThan(3);
    await call('POST', '/api/topics/d/mastery', { level: 2 });
    expect(masteryRow('d').fsrs!.stability).toBe(90);
    // A review of the same level grows the card instead of restarting it.
    await call('POST', '/api/sessions/record', { topicId: 'd', type: 'review', levelAfter: 2, fsrsRating: 'good' });
    expect(masteryRow('d').fsrs!.reps).toBe(2);
  });

  it('gives levels confirmed before memory was tracked a durable card, once', async () => {
    const { mastery } = await import('../src/db/schema');
    const { eq } = await import('drizzle-orm');
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    server.store.db.update(mastery).set({ level: 2, evidence: 'self', fsrs: null, updatedAt: old }).where(eq(mastery.topicId, 'a')).run();
    expect(server.store.backfillMemory()).toBe(1);
    expect(masteryRow('a').fsrs).toMatchObject({ stability: 90, lastReview: old });
    expect(server.store.backfillMemory()).toBe(0);
    // 400 days after a self-rating with 90 days of stability: about 70% recall, rusty.
    expect((await get('/api/graph')).body.mastery.a.memory).toBe('rusty');
  });

  it('lists due reviews once memory slips, most forgotten first', async () => {
    const long = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const { mastery } = await import('../src/db/schema');
    const { eq } = await import('drizzle-orm');
    server.store.db.update(mastery).set({ level: 2, evidence: 'verified', fsrs: { stability: 10, difficulty: 5, lastReview: long, due: long, reps: 3, lapses: 0 } }).where(eq(mastery.topicId, 'a')).run();
    server.store.invalidate('state');
    const reviews = (await get('/api/reviews')).body;
    expect(reviews[0]).toMatchObject({ topicId: 'a', title: 'A', level: 2, state: 'rusty' });
    expect(reviews[0].recall).toBeLessThan(0.75);
    expect((await get('/api/today')).body.reviewCount).toBe(1);
    expect((await get('/api/graph')).body.mastery.a).toMatchObject({ memory: 'rusty', eff: 1 });
  });

  it('infers prerequisites from a verified Solid level, and undoes them together', async () => {
    const res = await call('POST', '/api/topics/c/mastery', { level: 2, evidence: 'verified' });
    expect(res.body.label).toContain('inferred');
    // c at Solid needs b at Solid (b@2), which needs a at Solid.
    expect(masteryRow('b')).toMatchObject({ level: 2, evidence: 'inferred', confidence: 0.7 });
    expect(masteryRow('a').evidence).toBe('estimated'); // a is already at Solid from the cluster prior
    await call('POST', `/api/undo/${res.body.undoId}`);
    expect(masteryRow('b')).toMatchObject({ level: 1, evidence: 'estimated' });
    // The learner's own rating is never overwritten by an inference.
    await call('POST', '/api/topics/b/mastery', { level: 1 });
    await call('POST', '/api/topics/c/mastery', { level: 2, evidence: 'verified' });
    expect(masteryRow('b')).toMatchObject({ level: 1, evidence: 'self' });
  });

  it('includes inferred prerequisites in a session diff', async () => {
    const res = await call('POST', '/api/sessions/record', { topicId: 'c', type: 'learn', levelAfter: 2, fsrsRating: 'good' });
    expect(res.body.diff.inferred).toEqual([{ topicId: 'b', title: 'B', level: 2 }]);
  });

  it('lowers confidence in guesses that rest on a topic rated lower', async () => {
    await call('POST', '/api/topics/d/mastery', { level: 1 });
    expect(masteryRow('d').confidence).toBe(0.8);
    const before = masteryRow('c').confidence;
    await call('POST', '/api/topics/b/mastery', { level: 0 });
    expect(masteryRow('c').confidence).toBeLessThan(before);
  });

  it('serves a cluster for the self-rating sheet and rates it in one undoable step', async () => {
    const set = (await get('/api/calibration/m1')).body;
    expect(set.cluster).toMatchObject({ id: 'm1', name: 'M1', domainName: 'Mathematics' });
    expect(set.topics.map((t: { topicId: string }) => t.topicId)).toEqual(['a', 'b']);
    expect(set.unchecked).toBe(2);
    expect((await get('/api/calibration/b')).body).toMatchObject({ focus: 'b', cluster: { id: 'm1' } });
    expect((await get('/api/calibration/b?questions=1')).body.topics[0].checkQuestions).toHaveLength(3);
    expect((await get('/api/calibration/nowhere')).status).toBe(404);

    const res = await call('POST', '/api/calibration', { entries: [{ topicId: 'a', level: 3 }, { topicId: 'b', level: 0 }], where: 'M1' });
    expect(res.body.label).toBe('Rated 2 topics in M1');
    expect(masteryRow('a')).toMatchObject({ level: 3, evidence: 'self' });
    expect(masteryRow('b')).toMatchObject({ level: 0, evidence: 'self' });
    expect((await get('/api/calibration/m1')).body.unchecked).toBe(0);
    await call('POST', `/api/undo/${res.body.undoId}`);
    expect(masteryRow('a')).toMatchObject({ level: 2, evidence: 'estimated' });
    expect((await call('POST', '/api/calibration', { entries: [] })).status).toBe(400);
    expect((await call('POST', '/api/calibration', { entries: [{ topicId: 'ghost', level: 1 }] })).status).toBe(400);
  });

  it('shows load-bearing gaps, and learning one changes the list', async () => {
    const gaps = (await get('/api/foundations')).body;
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.length).toBeLessThanOrEqual(10);
    const b = gaps.find((g: { topicId: string }) => g.topicId === 'b');
    expect(b).toMatchObject({ kind: 'missing', haveLevel: 1, neededLevel: 2 });
    expect(b.holdsBack).toBeGreaterThan(0);
    expect((await get('/api/graph')).body.gaps.b).toBe(b.holdsBack);
    await call('POST', '/api/sessions/record', { topicId: 'b', type: 'learn', levelAfter: 2, fsrsRating: 'good' });
    expect((await get('/api/foundations')).body.find((g: { topicId: string }) => g.topicId === 'b')).toBeUndefined();
  });

  it('collects what /tune needs and nudges after five sessions with feedback', async () => {
    expect((await get('/api/tune')).body).toMatchObject({ sessionsSince: 0, suggested: false, lastTuneAt: null });
    // Ten sessions, four with the learner's answer to "what worked?": not yet.
    for (let i = 0; i < 10; i++) {
      await call('POST', '/api/sessions/record', { topicId: 'a', type: 'review', levelAfter: 2, fsrsRating: 'good', styleNotes: [`note ${i}`], rating: i % 3 === 0 ? (i === 0 ? 'too long' : `rating ${i}`) : undefined });
    }
    expect((await get('/api/tune')).body).toMatchObject({ sessionsSince: 10, feedbackSessions: 4, suggested: false });
    await call('POST', '/api/sessions/record', { topicId: 'a', type: 'review', levelAfter: 2, fsrsRating: 'good', rating: 'more examples' });
    const data = (await get('/api/tune')).body;
    expect(data).toMatchObject({ sessionsSince: 11, feedbackSessions: 5, suggested: true });
    expect(data.sessions).toHaveLength(11);
    expect(data.preferences.some((p: { text: string }) => p.text === 'too long')).toBe(true);
    expect((await get('/api/today')).body.tune.suggested).toBe(true);
    await call('POST', '/api/tune/done');
    expect((await get('/api/tune')).body).toMatchObject({ sessionsSince: 0, suggested: false });
  });
});
