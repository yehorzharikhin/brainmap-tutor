import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer, type BrainServer } from '@brain/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BrainClient, createBrainMcp } from '../src';
import { registerTools, toolList } from '../src/tools';

let dir: string;
let brain: BrainServer;
let baseUrl: string;
let client: Client;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  const text = res.content[0]!.text;
  return { isError: res.isError === true, text, data: res.isError ? null : JSON.parse(text) };
};

beforeAll(async () => {
  // The demo learner on the real seed, in a throwaway database.
  dir = mkdtempSync(join(tmpdir(), 'brain-mcp-'));
  brain = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), port: 0 });
  await brain.app.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${(brain.app.server.address() as AddressInfo).port}`;

  const [a, b] = InMemoryTransport.createLinkedPair();
  await createBrainMcp(new BrainClient({ baseUrl, autostart: false })).connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
});

afterAll(async () => {
  await client.close();
  await brain.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('brain mcp server', () => {
  it('lists only the named tools when BRAIN_TOOLS says so (the in-app tutor on Codex or Cursor)', async () => {
    expect(toolList(undefined)).toBeNull();
    expect(toolList(' get_course_materials, ')).toEqual(['get_course_materials']);
    const server = new McpServer({ name: 'brain', version: '0' });
    registerTools(server, new BrainClient({ baseUrl, autostart: false }), ['get_course_materials']);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const only = new Client({ name: 'only', version: '0' });
    await only.connect(b);
    expect((await only.listTools()).tools.map((t) => t.name)).toEqual(['get_course_materials']);
    await only.close();
    // The whole server tells the terminal tutor how to write results; the in-app tutor's one lookup carries no such instructions.
    expect(client.getInstructions()).toContain('record_session');
    const [c, d] = InMemoryTransport.createLinkedPair();
    await createBrainMcp(new BrainClient({ baseUrl, autostart: false }), ['get_course_materials']).connect(c);
    const narrowed = new Client({ name: 'narrowed', version: '0' });
    await narrowed.connect(d);
    expect(narrowed.getInstructions()).toBeUndefined();
    expect((await narrowed.listTools()).tools.map((t) => t.name)).toEqual(['get_course_materials']);
    await narrowed.close();
  });

  it('lists the tutor tools with input schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['add_inbox', 'add_resources', 'add_topics', 'get_calibration_set', 'get_course_materials', 'get_foundations', 'get_frontier', 'get_goal_path', 'get_reviews', 'get_today', 'get_topic_context', 'get_tuning_data', 'ingest_evidence', 'mark_tuned', 'propose_map_change', 'rate_topics', 'rate_visual', 'record_session', 'save_feedback', 'save_note', 'search_topics', 'set_mastery', 'start_session', 'update_profile', 'update_topic']);
    const record = tools.find((t) => t.name === 'record_session')!;
    expect(record.inputSchema.required).toEqual(expect.arrayContaining(['topicId', 'type', 'levelAfter']));
    expect(Object.keys(record.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['misconceptions', 'prereqCalibrations', 'styleNotes']));
    // The terminal tutor is told how to end a session that showed too little: the field alone said nothing.
    expect((record.inputSchema.properties as Record<string, { description?: string }>).untested!.description).toContain('too little to judge a level');
    expect(record.description).toContain('untested: true');
  });

  it('runs a whole session: pick, context, start, record, note, feedback', async () => {
    const today = await call('get_today');
    expect(today.data.card.length).toBeGreaterThan(0);
    const pick = today.data.card.find((c: { action: string }) => c.action === 'learn');
    expect(pick).toMatchObject({ toLevel: expect.any(Number), why: expect.any(Array) });

    const found = await call('search_topics', { query: pick.title });
    expect(found.data[0].id).toBe(pick.topicId);

    const context = await call('get_topic_context', { topicId: pick.topicId });
    expect(context.data.topic.levels).toHaveLength(3);
    expect(context.data.learner.learningStyle.length).toBeGreaterThan(0);

    const started = await call('start_session', { topicId: pick.topicId, type: 'learn', targetLevel: pick.toLevel });
    expect(started.data.title).toBe(pick.title);
    expect((await call('get_today')).data.sessionInProgress).toMatchObject({ topicId: pick.topicId });

    await call('save_feedback', { text: 'Shorter explanations' });
    const recorded = await call('record_session', {
      topicId: pick.topicId,
      type: 'learn',
      minutes: 30,
      levelAfter: pick.toLevel,
      fsrsRating: 'good',
      misconceptions: ['mixed up two definitions'],
      styleNotes: ['worked examples first'],
      summary: 'Went well.',
    });
    expect(recorded.data.diff).toMatchObject({ levelAfter: pick.toLevel, misconceptions: 1, preferences: 1 });
    expect(recorded.data.undoId).toEqual(expect.any(Number));

    await call('save_note', { topicId: pick.topicId, markdown: '## Key ideas\n\n- One.' });
    const after = await call('get_topic_context', { topicId: pick.topicId });
    expect(after.data.mastery).toMatchObject({ level: pick.toLevel, evidence: 'verified' });
    expect(after.data.note.excerpt).toContain('Key ideas');
    expect(after.data.learner.preferences).toEqual(['Shorter explanations', 'worked examples first']);
    expect(after.data.recentSessions[0]).toMatchObject({ minutes: 30, rating: 'good' });
    expect((await call('get_today')).data).toMatchObject({ streak: 1, sessionInProgress: null });
  });

  it('calibrates a cluster: set, verified ratings, inferences', async () => {
    const set = await call('get_calibration_set', { target: 'virtual-memory' });
    expect(set.data.cluster.name).toBeTruthy();
    expect(set.data.topics[0].checkQuestions).toHaveLength(3);
    const first = set.data.topics[0].topicId;
    const rated = await call('rate_topics', { entries: [{ topicId: first, level: 1 }], evidence: 'verified', where: set.data.cluster.name });
    expect(rated.data.label).toContain('Rated 1 topic');
    expect((await call('get_topic_context', { topicId: first })).data.mastery).toMatchObject({ level: 1, evidence: 'verified' });
    expect(Array.isArray((await call('get_reviews')).data)).toBe(true);
    expect((await call('get_foundations')).data.length).toBeLessThanOrEqual(10);
    expect((await call('get_tuning_data')).data.sessions.length).toBeGreaterThan(0);
  });

  it('reports problems as tool errors the tutor can read', async () => {
    const missing = await call('get_topic_context', { topicId: 'no-such-topic' });
    expect(missing).toMatchObject({ isError: true, text: 'unknown topic' });
    const bad = await call('record_session', { topicId: 'no-such-topic', type: 'learn', levelAfter: 1 });
    expect(bad.isError).toBe(true);
    const invalid = (await client.callTool({ name: 'set_mastery', arguments: { topicId: 'x', level: 7 } })) as { isError?: boolean };
    expect(invalid.isError).toBe(true);
  });

  it('says how to start Brain when it is not running', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createBrainMcp(new BrainClient({ baseUrl: 'http://127.0.0.1:9', autostart: false })).connect(a);
    const offline = new Client({ name: 'test', version: '0' });
    await offline.connect(b);
    const res = (await offline.callTool({ name: 'get_today', arguments: {} })) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('node brain.mjs');
    await offline.close();
  });

  it('works over stdio, the way Claude Code starts it', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'mcp/src/main.ts'],
      cwd: join(import.meta.dirname, '..', '..'),
      env: { ...(process.env as Record<string, string>), BRAIN_URL: baseUrl, BRAIN_AUTOSTART: '0' },
    });
    const stdio = new Client({ name: 'stdio-test', version: '0' });
    await stdio.connect(transport);
    expect((await stdio.listTools()).tools.length).toBe(25);
    const res = (await stdio.callTool({ name: 'get_frontier', arguments: { limit: 3 } })) as { content: Array<{ text: string }> };
    expect(JSON.parse(res.content[0]!.text)).toHaveLength(3);
    await stdio.close();
  }, 30_000);
});

describe('a session whose terminal is closed', () => {
  it('is ended as soon as the tutor connection goes away', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'mcp/src/main.ts'],
      cwd: join(import.meta.dirname, '..', '..'),
      env: { ...(process.env as Record<string, string>), BRAIN_URL: baseUrl, BRAIN_AUTOSTART: '0' },
    });
    const stdio = new Client({ name: 'closing-test', version: '0' });
    await stdio.connect(transport);
    await stdio.callTool({ name: 'start_session', arguments: { topicId: 'virtual-memory', type: 'learn' } });
    const open = async () => ((await (await fetch(`${baseUrl}/api/sessions/open`)).json()) as { session: unknown }).session;
    expect(await open()).toMatchObject({ topicId: 'virtual-memory' });
    // Closing the client is what closing the terminal does to the MCP process.
    await stdio.close();
    await expect.poll(open, { timeout: 8000 }).toBeNull();
  }, 30_000);
});
