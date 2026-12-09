import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { estimateCost } from '../src/ai/pricing';
import { anthropicProvider } from '../src/ai/providers/anthropic';
import { claudeCodeArgs, claudeCodeProvider } from '../src/ai/providers/claude-code';
import { THREAD_FRAME } from '../src/ai/providers/cli';
import { GEMINI_BASE_URL, geminiProvider, rankGeminiModels } from '../src/ai/providers/gemini';
import { openaiProvider, rankChatModels } from '../src/ai/providers/openai';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { tutorSystemPrompt, VISUAL_COUNT } from '../src/ai/prompt';
import type { ChatRequest, Delta } from '../src/ai/types';
import { answerOutcome } from '../src/ai/chat';
import { parseVisual } from '@brain/core';

let dir: string;
let server: BrainServer;
let topics: string[];

const repoRoot = join(import.meta.dirname, '..', '..');

async function turn(threadId: string, body: object): Promise<{ type: string; [k: string]: unknown }[]> {
  const res = await server.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload: body });
  expect(res.statusCode).toBe(200);
  return res.body.trim().split('\n').map((line) => JSON.parse(line));
}

const textOf = (events: { type: string; text?: unknown }[]) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-ai-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  const graph = server.store.graph();
  topics = graph.topics.slice(0, 2).map((t) => t.id);
  await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('in-app tutor', () => {
  it('runs a whole session in a thread: tools, visual, write-back with one Undo, usage', async () => {
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[0] } })).json();
    const kickoff = await turn(id, { mode: 'learn', target: 1 });
    expect(kickoff[0]).toMatchObject({ type: 'start', provider: 'scripted', model: 'scripted-strong' });
    // S-73: the app opens the session itself; the model gets no tools in a normal turn.
    expect(kickoff.some((e) => e.type === 'tool')).toBe(false);
    expect(textOf(kickoff)).toContain('```visual');
    expect(kickoff.at(-1)).toMatchObject({ type: 'done' });
    expect((await server.app.inject({ url: '/api/sessions/open' })).json()).toBeTruthy();

    const reply = await turn(id, { text: 'D is last' });
    expect(textOf(reply)).toContain('D is last');

    const end = await turn(id, { end: true });
    // The session and the note ride in the reply's blocks and are recorded through the same tools.
    expect(end).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: true });
    expect(end).toContainEqual({ type: 'tool', name: 'save_note', phase: 'end', ok: true });
    expect((await server.app.inject({ url: `/api/topics/${topics[0]}/note` })).json().note.body).toContain('Key ideas');
    const topic = (await server.app.inject({ url: `/api/topics/${topics[0]}` })).json();
    expect(topic.mastery.level).toBeGreaterThanOrEqual(1);

    const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json();
    // The kickoff and the end are hidden; the learner sees the divider, the replies and their own message.
    expect(thread.messages.map((m: { role: string }) => m.role)).toEqual(['event', 'assistant', 'user', 'assistant', 'assistant']);
    const ai = (await server.app.inject({ url: '/api/ai' })).json();
    expect(ai.usage.today.calls).toBe(3);
    expect(ai.usage.today.tokens).toBeGreaterThan(0);
    // S-280: each call is logged with the learning mode, the session mode and how long it took.
    const rows = server.store.db.all<{ purpose: string; learning_mode: string; session_mode: string; ms: number }>(sql`select purpose, learning_mode, session_mode, ms from ai_usage where thread_id = ${id}`);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.learning_mode === 'balanced' && r.session_mode === 'learn' && r.ms >= 0)).toBe(true);
  });

  it('attachments (S-63): a document and an image reach the model, the thread shows them again, later turns only name the image', async () => {
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[0] } })).json();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const reply = await turn(id, {
      text: 'what is in these?',
      attachments: [
        { kind: 'text', name: 'notes.pdf', text: 'Breadth-first search visits nodes level by level.' },
        { kind: 'image', name: 'board.png', mime: 'image/png', data: png.toString('base64') },
      ],
    });
    expect(textOf(reply)).toBe('I read notes.pdf ("Breadth-first search visits nodes level ") and I see 1 image.');
    const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json();
    const mine = thread.messages.filter((m: { role: string }) => m.role === 'user').at(-1);
    expect(mine.meta.text).toBe('what is in these?');
    expect(mine.meta.attachments).toMatchObject([{ kind: 'text', name: 'notes.pdf', chars: 49 }, { kind: 'image', name: 'board.png' }]);
    const image = await server.app.inject({ url: `/api/attachments/${mine.meta.attachments[1].file}` });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.rawPayload.equals(png)).toBe(true);
    expect((await server.app.inject({ url: '/api/attachments/..%2Fbrain.db' })).statusCode).toBe(404);
    // Attachments alone are a message too; a bad image type is refused.
    expect(textOf(await turn(id, { attachments: [{ kind: 'text', name: 'b.md', text: 'more' }] }))).toContain('b.md');
    const bad = await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { attachments: [{ kind: 'image', name: 'x.svg', mime: 'image/svg+xml', data: 'AAAA' }] } });
    expect(bad.statusCode).toBe(400);
  });

  it('topics from chat (S-72): a reply naming an off-map topic keeps it for the chip; on-map names are dropped; a draft links them', async () => {
    const graph = server.store.graph();
    const anchor = graph.topics.find((t) => t.id === 'graph-traversal') ?? graph.topics[5]!;
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: anchor.id } })).json();
    await turn(id, { text: 'what is a bloom filter?' });
    await turn(id, { text: 'which topics are these on?' });
    const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json();
    const replies = thread.messages.filter((m: { role: string }) => m.role === 'assistant');
    expect(replies.at(-2).meta.offMap).toEqual(['Bloom filters']);
    expect(replies.at(-1).meta.offMap).toBeUndefined();

    const res = await server.app.inject({ method: 'POST', url: '/api/map/draft', payload: { kind: 'add', request: 'Add to my map: Bloom filters.', topicId: anchor.id } });
    const last = res.body.trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    expect(last.type).toBe('proposal');
    expect(last.proposal.plan.topics.map((t: { title: string }) => t.title)).toEqual(['Bloom filters']);
    expect(last.proposal.plan.edges).toContainEqual({ from: anchor.id, to: 'bloom-filters' });
    expect(server.store.graph().topics.some((t) => t.id === 'bloom-filters')).toBe(false);
    await server.app.inject({ method: 'POST', url: `/api/map/proposals/${last.proposal.id}/drop`, payload: {} });
  });

  it('the prompt asks for visuals only where they help, and for the offmap block (S-69, S-72)', () => {
    const prompt = tutorSystemPrompt(repoRoot, null);
    expect(prompt).toContain('Use a visual only where it genuinely helps');
    expect(prompt).toContain('most replies need none');
    expect(prompt).toContain('the language `offmap`');
    expect(prompt).toContain('write a visual (see Visuals)');
  });

  it('every learning mode has the visual format, with its own count (S-299: Token-efficient may draw when a picture saves many words)', () => {
    for (const mode of ['efficient', 'balanced', 'max'] as const) {
      const prompt = tutorSystemPrompt(repoRoot, null, mode);
      expect(prompt).toContain('Use a visual only where it genuinely helps');
      expect(prompt).toContain(VISUAL_COUNT[mode]);
    }
    // The teaching order (owner, 2026-12-01): big picture, then the general case, then problems.
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'learn')).toMatch(/big picture first[\s\S]*general case[\s\S]*Then apply it/i);
  });

  it('a thread keeps the app notes with each message, so the next turn reads it back as sent (S-282)', async () => {
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'efficient' } });
    try {
      const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[1] } })).json();
      await turn(id, { mode: 'learn' });
      await turn(id, { text: 'Can you draw a picture of this?' });
      await turn(id, { text: 'Thanks, go on.' });
      const rows = server.store.db.all<{ content: string; meta: string }>(sql`select content, meta from thread_messages where thread_id = ${id} and role = 'user' order by id`);
      const notes = rows.map((r) => (JSON.parse(r.meta) as { notes?: string }).notes ?? '');
      expect(notes.every((n) => n.includes('token-efficient'))).toBe(true);
    } finally {
      await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'balanced' } });
    }
  });

  it('shares memory: a second topic’s thread is told what the first one taught', async () => {
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[1] } })).json();
    await turn(id, { mode: 'review' });
    const row = server.store.db.get<{ context: string; mode: string }>(sql`select context, mode from threads where id = ${id}`);
    expect(row.mode).toBe('review');
    expect(row.context).toContain('Scripted session: expected value');
    expect(row.context).toContain(topics[0]);
  });

  it('stops at the daily budget unless confirmed', async () => {
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { dailyBudget: 10 } });
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[0] } })).json();
    const blocked = await turn(id, { text: 'hello' });
    expect(blocked).toEqual([expect.objectContaining({ type: 'budget', budget: 10 })]);
    const allowed = await turn(id, { text: 'hello', confirm: true });
    expect(allowed.at(-1)).toMatchObject({ type: 'done' });
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { dailyBudget: 0 } });
  });

  it('folds a long thread into a summary and keeps the recent messages verbatim', async () => {
    const id = server.chat.openThread(topics[1]!);
    const db = server.store.db;
    for (let i = 0; i < 14; i++) db.run(sql`insert into thread_messages (thread_id, role, content, meta, created_at) values (${id}, ${i % 2 ? 'assistant' : 'user'}, ${`message ${i} ` + 'x'.repeat(4000)}, '{}', ${new Date().toISOString()})`);
    const provider = server.chat.providers.find((p) => p.id === 'scripted')!;
    expect(await server.chat.maybeSummarize(id, provider)).toBe(true);
    const row = db.get<{ summary: string; up: number }>(sql`select summary, summarized_up_to as up from threads where id = ${id}`)!;
    expect(row.summary.length).toBeGreaterThan(10);
    const after = db.get<{ n: number }>(sql`select count(*) as n from thread_messages where thread_id = ${id} and id > ${row.up}`)!;
    expect(after.n).toBe(6);
    expect(await server.chat.maybeSummarize(id, provider)).toBe(false);
    // A fold has to take something out: two short messages before six long ones are left alone (it ran on every turn).
    const other = server.chat.openThread(topics[0]!);
    const say = (n: number, chars: number) => {
      for (let i = 0; i < n; i++) db.run(sql`insert into thread_messages (thread_id, role, content, meta, created_at) values (${other}, ${i % 2 ? 'assistant' : 'user'}, ${'y'.repeat(chars)}, '{}', ${new Date().toISOString()})`);
    };
    say(2, 20);
    say(6, 6000);
    expect(await server.chat.maybeSummarize(other, provider)).toBe(false);
    say(2, 6000);
    expect(await server.chat.maybeSummarize(other, provider)).toBe(true);
    server.chat.removeThread(other);
  });

  it('an attached document stays with its session: whole in the history, after the context once a summary folds its message, and not in the next session', async () => {
    const sheet = Array.from({ length: 40 }, (_, i) => `Problem ${i + 1}. ${'Compute the expected value of the game and say which rule you used. '.repeat(16)}`).join('\n');
    expect(sheet.length).toBeGreaterThan(40_000);
    const provider = server.chat.providers.find((p) => p.id === 'scripted')!;
    const real = provider.chat;
    const sent: ChatRequest[] = [];
    provider.chat = (request, settings) => (sent.push(request), real.call(provider, request, settings));
    try {
      const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[0] } })).json();
      await server.app.inject({ method: 'POST', url: `/api/threads/${id}/fresh` });
      await turn(id, { mode: 'learn' });
      await turn(id, { text: 'Here is my problem sheet.', attachments: [{ kind: 'text', name: 'sheet.md', text: sheet }] });
      await server.chat.summarizing.get(id);
      await turn(id, { text: 'Start with problem 1.' });
      await server.chat.summarizing.get(id);
      // The sheet is read back whole, and a document alone brings no summary.
      expect(sent.filter((r) => r.thread).at(-1)!.history.some((m) => m.role === 'user' && m.content.includes('Problem 40.') && m.content.includes('[End of sheet.md]'))).toBe(true);
      const db = server.store.db;
      const upTo = () => db.get<{ up: number }>(sql`select summarized_up_to as up from threads where id = ${id}`)!.up;
      const before = upTo();
      expect(sent.some((r) => r.system.startsWith('You compress tutoring transcripts'))).toBe(false);
      // An hour of conversation later the summary folds the message; the sheet itself is not sent to be summarised.
      for (let i = 0; i < 14; i++) db.run(sql`insert into thread_messages (thread_id, role, content, meta, created_at) values (${id}, ${i % 2 ? 'assistant' : 'user'}, ${`step ${i} ` + 'x'.repeat(4000)}, '{}', ${new Date().toISOString()})`);
      expect(await server.chat.maybeSummarize(id, provider)).toBe(true);
      expect(upTo()).toBeGreaterThan(before);
      const summarised = sent.find((r) => r.system.startsWith('You compress tutoring transcripts'))!;
      expect(summarised.user).toContain('[Attached document: sheet.md]');
      expect(summarised.user).not.toContain('Problem 7.');
      await turn(id, { text: 'Now problem 39.' });
      const now = sent.filter((r) => r.thread).at(-1)!;
      expect(now.history.some((m) => m.content.includes('Problem 40.'))).toBe(false);
      expect(now.context).toContain('Documents the learner attached earlier in this session:\n\n[Attached document: sheet.md]\nProblem 1.');
      expect(now.context.endsWith('[End of sheet.md]')).toBe(true);
      // The next turn sends the same context: the sheet is read from the cache, not written again.
      await turn(id, { text: 'And problem 40.' });
      expect(sent.filter((r) => r.thread).at(-1)!.context).toBe(now.context);
      // A new session starts without it.
      await turn(id, { end: true });
      await turn(id, { mode: 'review' });
      expect(sent.filter((r) => r.thread).at(-1)!.context).not.toContain('Documents the learner attached');
    } finally {
      provider.chat = real;
    }
  });

  it('a document is read whole only in its own session, and a chat never carries more than the limit of them', async () => {
    const provider = server.chat.providers.find((p) => p.id === 'scripted')!;
    const real = provider.chat;
    const sent: ChatRequest[] = [];
    provider.chat = (request, settings) => (sent.push(request), real.call(provider, request, settings));
    const all = (r: ChatRequest) => `${r.context}\n${r.history.map((m) => m.content).join('\n')}\n${r.user}`;
    // The mark stands at the document's end (the scripted tutor quotes a document's first words in its reply).
    const doc = (name: string, mark: string, chars: number) => ({ kind: 'text' as const, name, text: `${'lorem ipsum dolor sit amet '.repeat(Math.ceil(chars / 27)).slice(0, chars - mark.length)}${mark}` });
    try {
      const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topics[1] } })).json();
      await server.app.inject({ method: 'POST', url: `/api/threads/${id}/fresh` });
      await turn(id, { mode: 'learn' });
      await turn(id, { text: 'My notes.', attachments: [doc('notes.md', 'NOTES-MARK', 5000)] });
      await turn(id, { text: 'Go on.' });
      expect(all(sent.at(-1)!)).toContain('NOTES-MARK');
      // The next session of the same chat reads a line naming it, not the document (its message is not folded yet).
      await turn(id, { end: true });
      await turn(id, { mode: 'review' });
      const next = sent.at(-1)!;
      expect(all(next)).not.toContain('NOTES-MARK');
      // The line says why the text is gone, so the tutor asks for the document instead of guessing at it.
      expect(next.history.some((m) => m.content.includes('My notes.\n\n[Attached document: notes.md; its text is not sent again, ask the learner to attach it again if it is needed]'))).toBe(true);
      // Within a session the newest stay while they fit together; an older one that no longer fits is named.
      await turn(id, { text: 'Sheet one.', attachments: [doc('one.md', 'ONE-MARK', 50_000)] });
      await turn(id, { text: 'Sheet two.', attachments: [doc('two.md', 'TWO-MARK', 50_000)] });
      await turn(id, { text: 'Which sheet first?' });
      const both = all(sent.at(-1)!);
      expect(both).toContain('TWO-MARK');
      expect(both).not.toContain('ONE-MARK');
      // Pushed out within its own session, it is named with why: asking for it again would push out the other.
      expect(both).toContain('[Attached document: one.md; its text is no longer sent: the documents attached after it fill what is sent each turn, so ask the learner which one to work from');
      expect(both.length).toBeLessThan(75_000);
      // Sent again, the older copy is named as attached again, not as one to ask for (that stood above its whole text).
      await turn(id, { text: 'Sheet one again.', attachments: [doc('one.md', 'ONE-MARK', 50_000)] });
      await turn(id, { text: 'Now?' });
      const again = all(sent.at(-1)!);
      expect(again).toContain('Sheet one.\n\n[Attached document: one.md; attached again later in this chat]');
      expect(again).toContain('ONE-MARK');
      // One of the same name with other text is an older version, not the same one sent again: the tutor asks for it.
      await turn(id, { text: 'Sheet two, edited.', attachments: [doc('two.md', 'TWO-EDITED', 5000)] });
      await turn(id, { text: 'And now?' });
      const edited = all(sent.at(-1)!);
      expect(edited).toContain('TWO-EDITED');
      expect(edited).not.toContain('Sheet two.\n\n[Attached document: two.md; attached again later in this chat]');
      expect(edited).toContain('Sheet two.\n\n[Attached document: two.md; its text is no longer sent');
      // Text the learner typed that only looks like a document is theirs, read back as they wrote it.
      await turn(id, { text: '[Attached document: chat.md]\nTYPED-MARK\n[End of chat.md]' });
      await turn(id, { text: 'And?' });
      expect(all(sent.at(-1)!)).toContain('[Attached document: chat.md]\nTYPED-MARK\n[End of chat.md]');
      await server.chat.summarizing.get(id);
      // Two documents that fill the limit together in one message both stay: the text alone counts, as when it was sent.
      const full = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: server.store.graph().topics[7]!.id } })).json().id as string;
      await turn(full, { mode: 'learn' });
      await turn(full, { text: 'Both halves.', attachments: [doc('a.md', 'A-MARK', 45_000), doc('b.md', 'B-MARK', 45_000)] });
      await turn(full, { text: 'Go on.' });
      expect(all(sent.at(-1)!)).toContain('A-MARK');
      expect(all(sent.at(-1)!)).toContain('B-MARK');
      await server.chat.summarizing.get(full);
    } finally {
      provider.chat = real;
    }
  });

  it('stores keys locally and never returns them', async () => {
    const put = await server.app.inject({ method: 'PUT', url: '/api/ai/keys/anthropic', payload: { key: 'sk-ant-test-0123456789' } });
    expect(put.json()).toEqual({ ok: true, keySource: 'file' });
    const view = (await server.app.inject({ url: '/api/ai' })).body;
    expect(view).not.toContain('sk-ant-test');
    expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('ANTHROPIC_API_KEY=sk-ant-test-0123456789');
    await server.app.inject({ method: 'PUT', url: '/api/ai/keys/anthropic', payload: { key: null } });
    expect(readFileSync(join(dir, '.env'), 'utf8')).not.toContain('ANTHROPIC');
  });

  it('is connected only once a provider is chosen, and tests the connection in one round trip', async () => {
    expect((await server.app.inject({ url: '/api/ai' })).json().connected).toBe(true);
    const test = (await server.app.inject({ method: 'POST', url: '/api/ai/test', payload: {} })).json();
    expect(test).toMatchObject({ ok: true, provider: 'scripted', reply: 'Ready' });
    const missing = (await server.app.inject({ method: 'POST', url: '/api/ai/test', payload: { provider: 'nobody' } })).json();
    expect(missing.ok).toBe(false);

    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: null } });
    expect((await server.app.inject({ url: '/api/ai' })).json().connected).toBe(false);
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
  });
});

describe('a session in the app', () => {
  it('stays open while the learner answers and ends half an hour after the last turn (it ended at minute 30 from its start)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'brain-idle-'));
    // The clock is the test's from before the server starts, so the server's own look for silent sessions runs on it too.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const own = await buildServer({ demo: true, dbPath: join(home, 'brain.db'), vaultDir: join(home, 'vault'), providers: [scriptedProvider()] });
    await own.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
    const say = async (threadId: string, payload: object) => expect((await own.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload })).statusCode).toBe(200);
    const open = async () => (await own.app.inject({ url: '/api/sessions/open' })).json().session;
    // The clock runs in steps of one report (8 s), with real turns of the loop between them so each report lands.
    const pass = async (minutes: number) => {
      for (let s = 0; s < minutes * 60; s += 8) {
        await vi.advanceTimersByTimeAsync(8000);
        for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
      }
    };
    try {
      const { id } = (await own.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: own.store.graph().topics[0]!.id } })).json();
      await say(id, { mode: 'learn', target: 1 });
      expect(await open()).not.toBeNull();
      await pass(29);
      await say(id, { text: 'D is last' });
      await pass(3);
      // Minute 32 from the start, three minutes after the last answer.
      expect(await open()).not.toBeNull();
      await pass(29);
      // Over half an hour since the last turn: the session left open has ended.
      expect(await open()).toBeNull();
    } finally {
      vi.useRealTimers();
      await own.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('stopping Brain', () => {
  it('ends a reply in progress at once (a restart, a learner switch or an update waited until it had finished)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'brain-stop-'));
    // A model that has begun to answer and then says nothing more until it is stopped.
    const silent = {
      ...scriptedProvider(),
      async *chat(request: ChatRequest): AsyncGenerator<Delta> {
        yield { type: 'text', text: 'To begin with' };
        await new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    };
    const own = await buildServer({ demo: true, dbPath: join(home, 'brain.db'), vaultDir: join(home, 'vault'), providers: [silent] });
    try {
      await own.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
      const { id } = (await own.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: own.store.graph().topics[0]!.id } })).json();
      const reply = own.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { text: 'A question' } });
      await expect.poll(() => (own.chat as unknown as { replies: Set<unknown> }).replies.size).toBe(1);
      const at = Date.now();
      await own.close();
      expect(Date.now() - at).toBeLessThan(5000);
      const events = (await reply).body.trim().split('\n').map((line) => JSON.parse(line));
      expect(events.at(-1)).toMatchObject({ type: 'error', message: 'Stopped.' });
    } finally {
      await own.close().catch(() => {});
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('visuals adapt without ratings (A23)', () => {
  it('counts use from the app, a follow-up question, skips and the next answer, and ranks from use alone', async () => {
    const graph = server.store.graph();
    const topic = graph.topics.find((t) => t.id === 'virtual-memory') ?? graph.topics[20]!;
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topic.id } })).json();
    await turn(id, { text: 'show me every visual' });
    const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json();
    const reply = thread.messages.filter((m: { role: string }) => m.role === 'assistant').at(-1);
    const kinds = [...(reply.content as string).matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)].map((m) => {
      const parsed = parseVisual(m[1]!.trim());
      return parsed.ok ? parsed.spec.kind : null;
    });
    const used = `${reply.id}:0`;
    const signal = await server.app.inject({ method: 'POST', url: '/api/visuals/signals', payload: { signals: [{ key: used, kind: kinds[0], topicId: topic.id, threadId: id, interactions: 3, viewMs: 9000 }] } });
    expect(signal.statusCode).toBe(200);
    // Reports add up.
    await server.app.inject({ method: 'POST', url: '/api/visuals/signals', payload: { signals: [{ key: used, kind: kinds[0], topicId: topic.id, threadId: id, interactions: 1, viewMs: 3000 }] } });
    expect((await server.app.inject({ method: 'POST', url: '/api/visuals/signals', payload: { signals: [{ key: 'x', kind: 'nope' }] } })).statusCode).toBe(400);

    // The learner answers with a question; the scripted tutor opens with "Right".
    await turn(id, { text: 'is D last?' });
    const rows = server.store.db.all<{ key: string; interactions: number; view_ms: number; followup: number; skipped: number; next_answer: string | null }>(sql`select * from visual_signals where thread_id = ${id} order by key`);
    const first = rows.find((r) => r.key === used)!;
    expect(first).toMatchObject({ interactions: 4, view_ms: 12000, followup: 1, skipped: 0, next_answer: 'right' });
    // The visuals never looked at were skipped.
    expect(rows.filter((r) => r.key !== used).every((r) => r.skipped === 1)).toBe(true);
    expect(rows).toHaveLength(kinds.filter(Boolean).length);

    const domain = server.store.index().domainOf.get(topic.id)!;
    const prefs = (await server.app.inject({ url: `/api/visuals/preferences?domain=${domain}` })).json();
    const kind = prefs.ranking.kinds.find((k: { kind: string }) => k.kind === kinds[0]);
    expect(kind).toMatchObject({ source: 'use', used: 1, inDomain: 0 });
    expect(prefs.ranking.kinds[0].kind).toBe(kinds[0]);
    expect(prefs.domains.some((d: { id: string }) => d.id === domain)).toBe(true);
  });

  it('reads how an answer went from the first words of the feedback', () => {
    expect(answerOutcome('Right: D is last.')).toBe('right');
    expect(answerOutcome('**Not quite.** B comes before D.')).toBe('wrong');
    expect(answerOutcome('Close, but the padding is 3 bytes.')).toBe('wrong');
    expect(answerOutcome('Let us look at the next step.')).toBeNull();
    expect(answerOutcome('Nothing is due today.')).toBeNull();
  });
});

describe('visual ratings (A3)', () => {
  it('records verdicts per visual, ranks kinds per domain, honours overrides and steers the tutor', async () => {
    const topic = topics[0]!;
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topic } })).json();
    for (let i = 0; i < 6; i++) {
      const res = await server.app.inject({ method: 'POST', url: '/api/visuals/feedback', payload: { kind: 'stepper', verdict: 'helped', key: `m${i}:0`, topicId: topic, threadId: id } });
      expect(res.json()).toMatchObject({ ok: true, key: `m${i}:0` });
    }
    // A changed mind replaces the verdict for that visual.
    await server.app.inject({ method: 'POST', url: '/api/visuals/feedback', payload: { kind: 'stepper', verdict: 'simple', key: 'm5:0', topicId: topic, threadId: id } });
    for (let i = 0; i < 4; i++) await server.app.inject({ method: 'POST', url: '/api/visuals/feedback', payload: { kind: 'explorable', verdict: 'unhelpful', key: `e${i}:0`, topicId: topic, threadId: id } });
    expect((await server.app.inject({ url: `/api/visuals/feedback?threadId=${id}` })).json().verdicts).toMatchObject({ 'm5:0': 'simple', 'e0:0': 'unhelpful' });

    const domain = server.store.index().domainOf.get(topic)!;
    const prefs = (await server.app.inject({ url: `/api/visuals/preferences?domain=${domain}` })).json();
    expect(prefs.ranking.kinds[0].kind).toBe('stepper');
    expect(prefs.domains[0]).toMatchObject({ id: domain, rated: 10 });
    expect(await server.chat.buildContext(topic)).toContain('Worked well');

    await server.app.inject({ method: 'PUT', url: '/api/visuals/overrides', payload: { kind: 'graph', override: 'prefer' } });
    const after = (await server.app.inject({ url: `/api/visuals/preferences?domain=${domain}` })).json();
    expect(after.ranking.kinds[0].kind).toBe('graph');
    expect(after.overrides).toEqual({ graph: 'prefer' });

    // The next turn carries the new guidance, and about one turn in five a less-tried kind.
    const notes = (server.chat as unknown as { turnNotes(t: string, topic: string, fresh: boolean): string }).turnNotes.bind(server.chat);
    server.chat.random = () => 0.1;
    const first = notes(id, topic, false);
    expect(first).toContain('asked for these kinds when they fit: graph');
    expect(first).toMatch(/try the kind [a-z-]+/);
    server.chat.random = () => 0.9;
    expect(notes(id, topic, false)).toBe('');
    // A visual that does not parse is reported once on the next turn.
    (server.chat as unknown as { checkVisuals(t: string, text: string): void }).checkVisuals(id, 'See:\n```visual\n{"kind":"pie"}\n```');
    expect(notes(id, topic, false)).toContain('could not be drawn');
    expect(notes(id, topic, false)).toBe('');
    server.chat.random = Math.random;
    await server.app.inject({ method: 'PUT', url: '/api/visuals/overrides', payload: { kind: 'graph', override: null } });
    expect((await server.app.inject({ method: 'POST', url: '/api/visuals/feedback', payload: { kind: 'pie', verdict: 'helped' } })).statusCode).toBe(400);
  });
});

describe('tutor prompt', () => {
  it('keeps the skill’s pedagogy and swaps the terminal parts', () => {
    const prompt = tutorSystemPrompt(repoRoot, null);
    expect(prompt).toContain('## A learning session');
    expect(prompt).toContain('Mastery gate');
    expect(prompt).toContain('## Visuals');
    expect(prompt).toContain('never one that gives the answer away');
    expect(prompt).toContain('$$…$$');
    expect(prompt).not.toContain('The terminal shows');
    expect(prompt).not.toContain('## Calibration');
    expect(prompt).not.toContain('PREFERENCES.md');
  });
});

// ----- providers against recorded responses -----

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: 'S',
  context: 'C',
  thread: true,
  history: [{ role: 'assistant', content: 'earlier' }],
  user: 'hi',
  model: 'm',
  effort: 'low',
  tools: [{ name: 'search_topics', description: 'find', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }],
  runTool: async (name, args) => ({ ok: true, text: JSON.stringify({ name, args }) }),
  signal: new AbortController().signal,
  ...over,
});

async function collect(iter: AsyncIterable<Delta>): Promise<Delta[]> {
  const out: Delta[] = [];
  for await (const d of iter) out.push(d);
  return out;
}

describe('providers', () => {
  it('prices a cache read at each model\'s own rate (a tenth of input unless the model reads for less, or for half)', () => {
    const read = (model: string) => estimateCost(model, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, costUsd: null });
    expect([read('claude-opus-5-5'), read('claude-sonnet-5-5'), read('claude-fable-5-2'), read('claude-sonnet-5'), read('claude-haiku-5-5'), read('gpt-5.2'), read('gpt-4o'), read('a-local-model')]).toEqual([0.2, 0.1, 0.2, 0.2, 0.01, 0.125, 1.25, null]);
    // A write kept for an hour costs twice the input, a five-minute one a quarter more.
    expect(estimateCost('claude-opus-5-5', { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 2_000_000, cacheWrite1hTokens: 1_000_000, costUsd: null })).toBe(13);
  });

  it('anthropic: streams text, runs a tool round and caches the prompt', async () => {
    const sent: Record<string, unknown>[] = [];
    const rounds = [
      { events: [], final: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'search_topics', input: { query: 'bfs' } }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 900 } } },
      { events: [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Found it.' } }], final: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Found it.' }], usage: { input_tokens: 20, output_tokens: 8, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } } },
    ];
    const fake = {
      beta: {
        messages: {
          stream: (params: Record<string, unknown>) => {
            sent.push(structuredClone(params));
            const round = rounds.shift()!;
            return { async *[Symbol.asyncIterator]() { yield* round.events; }, finalMessage: async () => round.final };
          },
        },
      },
    };
    const provider = anthropicProvider({ client: () => fake as never });
    const out = await collect(provider.chat(request({ model: 'claude-opus-5-5' }), { apiKey: 'k' }));
    expect(out).toContainEqual({ type: 'tool', name: 'search_topics', phase: 'end', ok: true });
    expect(out).toContainEqual({ type: 'text', text: 'Found it.' });
    const usage = out.find((d) => d.type === 'usage') as Extract<Delta, { type: 'usage' }>;
    expect(usage.usage).toMatchObject({ inputTokens: 30, outputTokens: 13, cacheReadTokens: 900, cacheWriteTokens: 900 });
    expect(usage.usage.costUsd).toBeGreaterThan(0);
    expect(sent[0]).toMatchObject({ cache_control: { type: 'ephemeral', ttl: '1h' }, output_config: { effort: 'low' }, fallbacks: 'default' });
    expect((sent[0]!.system as { cache_control?: unknown }[])[0]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    // The second round carries the tool result.
    expect(JSON.stringify(sent[1]!.messages)).toContain('"tool_use_id":"t1"');
    await expect(collect(provider.chat(request(), {}))).rejects.toThrow(/API key/);
  });

  it('anthropic: a one-off call (a plan, a summary, the connection test) sends no empty block and writes no cache; a web call keeps the short one', async () => {
    const sent: Record<string, unknown>[] = [];
    const fake = { beta: { messages: { stream: (params: Record<string, unknown>) => (sent.push(structuredClone(params)), { async *[Symbol.asyncIterator]() {}, finalMessage: async () => ({ stop_reason: 'end_turn', content: [], usage: { input_tokens: 1, output_tokens: 1 } }) }) } } };
    const provider = anthropicProvider({ client: () => fake as never });
    await collect(provider.chat(request({ context: '', thread: false, history: [], tools: [] }), { apiKey: 'k' }));
    expect(sent[0]!.system).toEqual([{ type: 'text', text: 'S' }]);
    expect(JSON.stringify(sent[0])).not.toContain('cache_control');
    await collect(provider.chat(request({ thread: false, history: [], tools: [], web: true }), { apiKey: 'k' }));
    expect(sent[1]!.system).toEqual([{ type: 'text', text: 'S' }, { type: 'text', text: 'C' }]);
    expect(sent[1]!.cache_control).toEqual({ type: 'ephemeral' });
    // A page the model opens is read up to a limit, not whole.
    expect(sent[1]!.tools).toContainEqual({ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 4, max_content_tokens: 8000 });
    // A thread keeps its hour, on both blocks and on the conversation.
    await collect(provider.chat(request({ summary: 'earlier' }), { apiKey: 'k' }));
    expect(sent[2]).toMatchObject({ cache_control: { type: 'ephemeral', ttl: '1h' }, system: [{ text: 'S', cache_control: { ttl: '1h' } }, { text: 'C', cache_control: { ttl: '1h' } }, { text: 'Earlier in this thread (summary):\nearlier' }] });
  });

  it('images go to each provider in its own format (S-63)', async () => {
    const images = [{ mime: 'image/png' as const, data: 'AAAA' }];
    const sent: Record<string, unknown>[] = [];
    const fake = { beta: { messages: { stream: (params: Record<string, unknown>) => (sent.push(structuredClone(params)), { async *[Symbol.asyncIterator]() {}, finalMessage: async () => ({ stop_reason: 'end_turn', content: [], usage: { input_tokens: 1, output_tokens: 1 } }) }) } } };
    await collect(anthropicProvider({ client: () => fake as never }).chat(request({ images }), { apiKey: 'k' }));
    expect((sent[0]!.messages as { content: unknown }[]).at(-1)!.content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'hi' }]);
    const bodies: string[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => (bodies.push(String(init.body)), new Response('data: [DONE]\n\n'))) as unknown as typeof fetch;
    await collect(openaiProvider({ fetch: fakeFetch }).chat(request({ images }), { apiKey: 'k' })).catch(() => []);
    expect(bodies[0]).toContain('"image_url":{"url":"data:image/png;base64,AAAA"}');
    const { claudeCodeInput } = await import('../src/ai/providers/claude-code');
    const options = { workDir: '/tmp/x', repoRoot, brainUrl: () => '', toolNames: [] };
    expect(claudeCodeArgs(request({ images }), options)).toContain('stream-json');
    expect(claudeCodeArgs(request({ thread: false }), options).filter((a) => a === 'stream-json')).toHaveLength(1);
    const withImages = JSON.parse(claudeCodeInput(request({ images, history: [], thread: false })));
    expect(withImages).toMatchObject({ type: 'user', message: { role: 'user', content: [{ type: 'image' }, { type: 'text', text: 'hi' }] } });
    expect(claudeCodeInput(request({ history: [], thread: false }))).toBe('hi');
    // S-73, S-282: Brain keeps the conversation; in a thread the context, each past message and the new one are blocks of their own (a cached prefix), pictures just before the new message.
    const text = (b: { text?: string; type: string }) => b.text ?? b.type;
    expect(JSON.parse(claudeCodeInput(request())).message.content.map(text)).toEqual(['C', 'You (tutor): earlier', 'Learner: hi']);
    expect(JSON.parse(claudeCodeInput(request({ images, summary: 'sum' }))).message.content.map(text)).toEqual(['C', 'Earlier in this thread (summary):\nsum', 'You (tutor): earlier', 'image', 'Learner: hi']);
    expect(claudeCodeArgs(request(), options)).toContain('--effort');
    expect(claudeCodeArgs(request(), { ...options, effort: false })).not.toContain('--effort');
  });

  it('openai-compatible: parses SSE, calls tools, works with a base URL and no key', async () => {
    const bodies: string[] = [];
    const sse = (chunks: object[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200 });
    const replies = [
      sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'search_topics', arguments: '{"query":' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"bfs"}' } }] }, finish_reason: 'tool_calls' }] }]),
      sse([{ choices: [{ delta: { content: 'Here' } }] }, { choices: [{ delta: { content: ' you go.' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 50, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 20 } } }]),
    ];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe('http://localhost:11434/v1/chat/completions');
      bodies.push(String(init.body));
      return replies.shift()!;
    }) as unknown as typeof fetch;
    const provider = openaiProvider({ fetch: fakeFetch });
    expect((await provider.status({ baseUrl: 'http://localhost:11434/v1' })).ready).toBe(true);
    const out = await collect(provider.chat(request(), { baseUrl: 'http://localhost:11434/v1' }));
    expect(out).toContainEqual({ type: 'tool', name: 'search_topics', phase: 'end', ok: true });
    expect(out.filter((d) => d.type === 'text').map((d) => (d as { text: string }).text).join('')).toBe('Here you go.');
    expect(out.at(-1)).toMatchObject({ type: 'usage', usage: { inputTokens: 30, cacheReadTokens: 20, outputTokens: 6, costUsd: null } });
    expect(bodies[1]).toContain('"role":"tool"');
    expect(bodies[1]).toContain('{\\"name\\":\\"search_topics\\",\\"args\\":{\\"query\\":\\"bfs\\"}}');
  });

  it('ChatGPT end to end (S-108): no empty tools list, and Test connection adopts the models the endpoint really has', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'text-embedding-3-large' }, { id: 'gpt-7-mini' }, { id: 'gpt-7' }, { id: 'gpt-7-2026-09-01' }, { id: 'gpt-6' }, { id: 'whisper-1' }] });
      const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.model !== 'gpt-7' && body.model !== 'gpt-7-mini') return new Response(JSON.stringify({ error: { message: `The model ${String(body.model)} does not exist` } }), { status: 404 });
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Ready' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
    }) as unknown as typeof fetch;
    expect(rankChatModels(['whisper-1', 'gpt-6', 'gpt-7-mini', 'llama3', 'gpt-7-2026-09-01', 'gpt-7'])).toEqual(['gpt-7', 'gpt-7-2026-09-01', 'gpt-7-mini', 'gpt-6', 'llama3']);
    // A turn without tools sends no `tools` key at all.
    await collect(openaiProvider({ fetch: fakeFetch }).chat(request({ model: 'gpt-7', tools: [] }), { apiKey: 'k' }));
    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[0]).toMatchObject({ model: 'gpt-7', stream: true });

    const d = mkdtempSync(join(tmpdir(), 'brain-openai-'));
    const own = await buildServer({ demo: true, dbPath: join(d, 'brain.db'), vaultDir: join(d, 'vault'), providers: [openaiProvider({ fetch: fakeFetch })] });
    try {
      await own.app.inject({ method: 'PUT', url: '/api/ai/keys/openai', payload: { key: 'sk-test-key-123' } });
      const test = (await own.app.inject({ method: 'POST', url: '/api/ai/test', payload: { provider: 'openai' } })).json();
      expect(test).toMatchObject({ ok: true, model: 'gpt-7-mini' });
      const view = (await own.app.inject({ url: '/api/ai' })).json().providers[0];
      expect(view.models).toMatchObject({ strong: 'gpt-7', light: 'gpt-7-mini' });
      expect(view.models.choices).toEqual(['gpt-7', 'gpt-7-2026-09-01', 'gpt-7-mini', 'gpt-6']);
    } finally {
      await own.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('Gemini with an API key: Google’s address and key, its effort and price, its models ranked, its errors named', async () => {
    const calls: { url: string; auth: string | null; body: Record<string, unknown> | null }[] = [];
    let answer = 'ok';
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization'), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      if (url.endsWith('/models')) return Response.json({ data: [{ id: 'models/gemini-3.6-flash' }, { id: 'models/text-embedding-004' }, { id: 'models/gemini-3.8-flash-lite' }, { id: 'models/gemini-3.8-flash' }, { id: 'models/gemini-3.1-pro-preview' }, { id: 'models/gemini-3.8-flash-preview-tts' }] });
      if (answer === 'bad key') return new Response(JSON.stringify([{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }]), { status: 400 });
      if (answer === 'quota') return new Response(JSON.stringify({ error: { message: 'Resource has been exhausted (e.g. check quota).' } }), { status: 429 });
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } })}\n\ndata: [DONE]\n\n`, { status: 200 });
    }) as unknown as typeof fetch;
    const provider = geminiProvider({ fetch: fakeFetch });
    expect((await provider.status({})).ready).toBe(false);
    expect((await provider.status({ apiKey: 'k' })).ready).toBe(true);
    // A key for Google, never an OpenAI base URL from Settings.
    const out = await collect(provider.chat(request({ model: 'gemini-3.8-flash', tools: [], effort: 'medium' }), { apiKey: 'gkey', baseUrl: 'http://localhost:11434/v1' }));
    expect(calls[0]).toMatchObject({ url: `${GEMINI_BASE_URL}/chat/completions`, auth: 'Bearer gkey', body: { model: 'gemini-3.8-flash', reasoning_effort: 'medium', stream: true } });
    expect(calls[0]!.body).not.toHaveProperty('prompt_cache_key');
    expect(out.at(-1)).toMatchObject({ type: 'usage', usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.001125 } });
    // Google lists `models/<id>`: chat models only, newest first, Flash before Pro before Lite.
    expect(await provider.listModels!({ apiKey: 'gkey' }, AbortSignal.timeout(1000))).toEqual(['gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-3.6-flash', 'gemini-3.1-pro-preview']);
    expect(rankGeminiModels(['models/gemini-4-hydrogen', 'gemini-3.8-flash'])).toEqual(['gemini-4-hydrogen', 'gemini-3.8-flash']);
    answer = 'bad key';
    await expect(collect(provider.chat(request({ model: 'gemini-3.8-flash', tools: [] }), { apiKey: 'nope' }))).rejects.toThrow(/did not accept the Gemini key/);
    answer = 'quota';
    await expect(collect(provider.chat(request({ model: 'gemini-3.8-flash', tools: [] }), { apiKey: 'gkey' }))).rejects.toThrow(/limit is reached/);
    await expect(collect(provider.chat(request({ tools: [] }), {}))).rejects.toThrow(/Add a Gemini API key/);
  });

  it('dictation (S-62): the OpenAI provider transcribes a WAV, others answer null so the browser does it locally', async () => {
    const wav = new Uint8Array(44 + 3200);
    new TextEncoder().encodeInto('RIFF', wav);
    // The scripted provider has no speech to text.
    const none = await server.app.inject({ method: 'POST', url: '/api/ai/transcribe', headers: { 'content-type': 'audio/wav' }, payload: Buffer.from(wav) });
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ text: null });
    const tooShort = await server.app.inject({ method: 'POST', url: '/api/ai/transcribe', headers: { 'content-type': 'audio/wav' }, payload: Buffer.from('RIFF') });
    expect(tooShort.statusCode).toBe(400);

    const calls: { url: string; form: FormData }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, form: init.body as FormData });
      return url.includes('11434') ? new Response('not found', { status: 404 }) : Response.json({ text: ' Ask not what your country can do for you. ' });
    }) as unknown as typeof fetch;
    const provider = openaiProvider({ fetch: fakeFetch });
    const signal = AbortSignal.timeout(1000);
    expect(await provider.transcribe!(wav, { apiKey: 'k' }, signal)).toBe('Ask not what your country can do for you.');
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((calls[0]!.form.get('file') as File).type).toBe('audio/wav');
    // A local endpoint without speech to text is a ProviderError, which the route turns into null.
    await expect(provider.transcribe!(wav, { baseUrl: 'http://localhost:11434/v1' }, signal)).rejects.toThrow(/not available/);
    await expect(provider.transcribe!(wav, {}, signal)).rejects.toThrow(/key/);
  });

  it('claude code is found on each OS (S-82): PATH, the installers\' folders, and an npm .cmd shim run through node', async () => {
    const { claudeCandidates, findClaude } = await import('../src/ai/providers/claude-code');
    const win = claudeCandidates({ Path: 'C:\\Tools', APPDATA: 'C:\\Users\\b\\AppData\\Roaming' }, 'win32', 'C:\\Users\\b');
    expect(win).toEqual(expect.arrayContaining(['C:\\Tools\\claude.exe', 'C:\\Users\\b\\.local\\bin\\claude.exe', 'C:\\Users\\b\\AppData\\Roaming\\npm\\claude.cmd']));
    const mac = claudeCandidates({ PATH: '/usr/bin' }, 'darwin', '/Users/b');
    expect(mac).toEqual(expect.arrayContaining(['/usr/bin/claude', '/Users/b/.local/bin/claude', '/opt/homebrew/bin/claude', '/Users/b/.claude/local/claude']));
    expect(mac.some((c) => c.endsWith('.cmd'))).toBe(false);
    const npm = mkdtempSync(join(tmpdir(), 'brain-npm-'));
    const shim = join(npm, 'claude.cmd');
    writeFileSync(shim, '@echo off');
    chmodSync(shim, 0o755);
    expect(findClaude(shim)).toMatchObject({ command: shim, shell: true });
    mkdirSync(join(npm, 'node_modules', '@anthropic-ai', 'claude-code'), { recursive: true });
    writeFileSync(join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'), '');
    expect(findClaude(shim)).toEqual({ command: process.execPath, prefix: [join(npm, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')], shell: false });
    expect(findClaude(join(npm, 'nope'))).toBeNull();
    rmSync(npm, { recursive: true, force: true });
  });

  // A fake `claude` written as a shebang script: POSIX only (Windows runs the real one through findClaude, tested above).
  it.skipIf(process.platform === 'win32')('claude code: each turn is stateless and lean (S-73); text, tool steps and usage come from stream-json', async () => {
    const work = mkdtempSync(join(tmpdir(), 'brain-cc-'));
    const bin = join(work, 'claude');
    const log = join(work, 'args.log');
    const lines = [
      { type: 'system', subtype: 'init', session_id: 'x' },
      { type: 'stream_event', event: { type: 'message_start' } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u1', name: 'mcp__brain__start_session' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1' }] } },
      { type: 'stream_event', event: { type: 'message_start' } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'again' } } },
      { type: 'result', is_error: false, total_cost_usd: 0.01, usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 }, modelUsage: { 'claude-opus-5-5': {} } },
    ];
    writeFileSync(bin, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nlet input='';process.stdin.on('data',d=>input+=d).on('end',()=>{for (const l of ${JSON.stringify(lines)}) console.log(JSON.stringify(l));});\n`);
    chmodSync(bin, 0o755);
    const options = { workDir: join(work, 'tutor'), repoRoot, brainUrl: () => 'http://127.0.0.1:1', toolNames: ['start_session', 'record_session'], bin };
    const provider = claudeCodeProvider(options);
    const first = await collect(provider.chat(request({ model: 'sonnet', tools: [{ name: 'get_course_materials', description: 'd', inputSchema: {} }] }), {}));
    expect(first.some((d) => d.type === 'external')).toBe(false);
    expect(first.filter((d) => d.type === 'text').map((d) => (d as { text: string }).text).join('')).toBe('Hello\n\nagain');
    expect(first).toContainEqual({ type: 'tool', name: 'start_session', phase: 'end', ok: true });
    expect(first.at(-1)).toMatchObject({ type: 'usage', model: 'claude-opus-5-5', usage: { costUsd: expect.any(Number), cacheReadTokens: 100 } });
    await collect(provider.chat(request({ model: 'sonnet', tools: [] }), {}));
    const [a1, a2] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(a1).toEqual(expect.arrayContaining(['--system-prompt-file', '--setting-sources', '', '--settings', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'dontAsk']));
    // The prompt and the settings travel as files (Windows caps command lines; no shell is ever needed).
    // S-282: in a thread the prompt is the same for every topic; the context is the message's first block.
    expect(readFileSync(a1![a1!.indexOf('--system-prompt-file') + 1]!, 'utf8')).toBe(`S\n\n${THREAD_FRAME}`);
    expect(JSON.parse(readFileSync(a1![a1!.indexOf('--settings') + 1]!, 'utf8'))).toEqual({ disableAllHooks: true, alwaysThinkingEnabled: false });
    expect(a1).not.toContain('--resume');
    expect(a1).not.toContain('--session-id');
    expect(a1![a1!.indexOf('--allowedTools') + 1]).toBe('mcp__brain__get_course_materials');
    // Brain's MCP server lists only that tool (all 25 definitions were about 5,000 tokens in front of every such turn).
    expect(JSON.parse(readFileSync(a1![a1!.indexOf('--mcp-config') + 1]!, 'utf8')).mcpServers.brain.env.BRAIN_TOOLS).toBe('get_course_materials');
    // Without lookup tools there is no MCP server at all.
    expect(a2).not.toContain('--mcp-config');
    expect(claudeCodeArgs(request(), options)).toContain('stream-json');
    rmSync(work, { recursive: true, force: true });
  });
});
