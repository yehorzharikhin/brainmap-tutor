import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import { brainTools, stripReplyBlocks } from '@brain/core';
import { renderTopicContext } from '../src/ai/context';
import { suitsDerivation } from '../src/ai/chat';
import { readSessionResult } from '../src/ai/paste';
import { endMessage, tutorSystemPrompt } from '../src/ai/prompt';
import { scriptedProvider } from '../src/ai/providers/scripted';
import type { ChatRequest, Delta } from '../src/ai/types';
import * as t from '../src/db/schema';

/**
 * What a session writes and what the tutor reads back: only the End turn records, a session that showed nothing
 * changes no level, the app decides the kind of session, a relearn has no steps, and the thread's context is read
 * again when it has gone stale.
 */

let dir: string;
let server: BrainServer;
let ids: string[];
/** Every request the tutor got, and replies a test wants instead of the scripted ones (by the start of the message). */
const sent: ChatRequest[] = [];
const replies = new Map<string, string>();
/** Something a test runs while the reply to a message is being written (by the start of the message). */
const during = new Map<string, () => void>();

const repoRoot = join(import.meta.dirname, '..', '..');
const SESSION = '```session\n{"type": "learn", "levelAfter": 3, "fsrsRating": "easy", "misconceptions": ["Thinks a queue is a stack"], "summary": "Written too early."}\n```\n\n```note\n## Too early\n\n- nothing yet\n```';

async function turn(threadId: string, body: object): Promise<{ type: string; [k: string]: unknown }[]> {
  const res = await server.app.inject({ method: 'POST', url: `/api/threads/${threadId}/turn`, payload: body });
  expect(res.statusCode).toBe(200);
  return res.body.trim().split('\n').map((line) => JSON.parse(line));
}
const open = async (topicId: string) => (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId } })).json().id as string;
const mastery = (topicId: string) => server.store.db.select().from(t.mastery).where(eq(t.mastery.topicId, topicId)).get()!;
const sessionsOf = (topicId: string) => server.store.db.select().from(t.sessions).where(eq(t.sessions.topicId, topicId)).all();
const thread = (id: string) => server.store.db.select().from(t.threads).where(eq(t.threads.id, id)).get()!;
const lastTurn = () => sent.filter((r) => r.thread).at(-1)!;
const recorded = (events: { type: string; name?: unknown }[]) => events.filter((e) => e.type === 'tool' && e.name === 'record_session').length;
const SAVED = { type: 'tool', name: 'record_session', phase: 'end', ok: true };
const openNow = async () => (await server.app.inject({ url: '/api/sessions/open' })).json().session as { id: string; topicId: string; type: string } | null;
const stepsOf = async (topicId: string) => (await server.app.inject({ url: `/api/topics/${topicId}/steps` })).json();
/** The chat and its session moved back in time, as if begun that long ago. */
const backdate = (topicId: string, threadId: string, hours: number) => {
  const at = new Date(Date.now() - hours * 3600_000).toISOString();
  server.store.db.update(t.sessions).set({ startedAt: at }).where(eq(t.sessions.topicId, topicId)).run();
  server.store.db.update(t.threadMessages).set({ createdAt: at }).where(eq(t.threadMessages.threadId, threadId)).run();
  return at;
};
/** Topics no other test uses: those not at an estimated Solid, one each. */
let spare = 0;
const another = () => server.store.graph().topics.filter((x) => !ids.includes(x.id))[spare++]!.id;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-session-end-'));
  const provider = scriptedProvider();
  const real = provider.chat;
  provider.chat = async function* (request, settings): AsyncIterable<Delta> {
    sent.push(request);
    [...during].find(([start]) => request.user.startsWith(start))?.[1]();
    const own = [...replies].find(([start]) => request.user.startsWith(start));
    if (own) yield { type: 'text', text: own[1] };
    else yield* real.call(provider, request, settings);
  };
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [provider] });
  // Topics the demo holds at an estimated Solid: a guess, as on a map that was just built.
  ids = server.store.graph().topics.filter((x) => mastery(x.id)?.level === 2 && mastery(x.id)?.evidence === 'estimated').map((x) => x.id);
  expect(ids.length).toBeGreaterThan(6);
  await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
  server.chat.random = () => 0.99;
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('what a session records', () => {
  it('only the End turn records: a session or note block in any other reply changes nothing and the session goes on', async () => {
    const topic = ids[0]!;
    const id = await open(topic);
    await turn(id, { mode: 'review' });
    replies.set('too early', `Right, that holds.\n\n${SESSION}\n\nNext: which node is visited last?`);
    const early = await turn(id, { text: 'too early' });
    expect(recorded(early)).toBe(0);
    expect(early.some((e) => e.type === 'tool' && e.name === 'save_note')).toBe(false);
    expect(mastery(topic)).toMatchObject({ level: 2, evidence: 'estimated' });
    expect(sessionsOf(topic).filter((s) => s.endedAt)).toHaveLength(0);
    expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toMatchObject({ topicId: topic });
    expect((await server.app.inject({ url: `/api/topics/${topic}/note` })).json().note).toBeNull();
    // The learner never sees the block, and the tutor does not read it back.
    await turn(id, { text: 'D is last' });
    expect(JSON.stringify(lastTurn().history)).not.toContain('Written too early');

    const end = await turn(id, { end: true });
    expect(recorded(end)).toBe(2);
    const rows = sessionsOf(topic);
    expect(rows).toHaveLength(1);
    // The app decides the kind of session: the scripted result says "learn", this was a review.
    expect(rows[0]).toMatchObject({ type: 'review', levelAfter: 1 });
    expect(mastery(topic)).toMatchObject({ level: 1, evidence: 'verified' });
  });

  it('ending before anything was answered leaves the level and how it is known as they were', async () => {
    const topic = ids[1]!;
    const before = mastery(topic);
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    // The reply claims a level, a rating, a prerequisite's level, a misconception and a note; nothing was answered, so
    // none of it can be the learner's. Only the write-up is kept.
    const prereq = server.store.graph().topics.find((x) => x.id !== topic && mastery(x.id)?.evidence === 'estimated' && !ids.includes(x.id))!.id;
    const prereqBefore = mastery(prereq);
    replies.set('End the session', `You reached Mastered.\n\n\`\`\`session\n${JSON.stringify({ levelAfter: 3, fsrsRating: 'easy', minutes: 45, prereqCalibrations: [{ topicId: prereq, level: 3 }], misconceptions: ['Invented'], summary: 'Opened and closed.' })}\n\`\`\`\n\n\`\`\`note\n## Mastered\n\n- never taught\n\`\`\``);
    // Seven minutes on the screen, as the page reports them.
    server.store.db.update(t.sessions).set({ activeMs: 7 * 60_000 }).where(eq(t.sessions.topicId, topic)).run();
    const end = await turn(id, { end: true });
    replies.delete('End the session');
    expect(end).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: true });
    expect(end.some((e) => e.type === 'tool' && e.name === 'save_note')).toBe(false);
    expect(mastery(topic)).toEqual(before);
    expect(mastery(prereq)).toEqual(prereqBefore);
    expect(server.store.db.select().from(t.misconceptions).where(eq(t.misconceptions.topicId, topic)).all()).toEqual([]);
    expect((await server.app.inject({ url: `/api/topics/${topic}/note` })).json().note).toBeNull();
    const [row] = sessionsOf(topic);
    expect(row).toMatchObject({ type: 'learn', levelBefore: 2, levelAfter: null, result: null, summary: 'Opened and closed.' });
    // The time is the app's own count, not the reply's 45.
    expect(row!.minutes).toBe(7);
    expect(row!.endedAt).toBeTruthy();
    expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toBeNull();

    // The same holds for a result that names no level: "too little to tell", as the End message puts it. A rating
    // alone moves the memory card of a level that is already verified, and never makes a guess a checked level.
    const other = ids[2]!;
    const second = await open(other);
    await turn(second, { mode: 'review' });
    await turn(second, { text: 'I am not sure' });
    replies.set('End the session', 'Nothing to change yet.\n\n```session\n{"summary": "Stopped after one unclear answer."}\n```');
    await turn(second, { end: true });
    expect(mastery(other)).toMatchObject({ level: 2, evidence: 'estimated' });
    expect(sessionsOf(other)[0]).toMatchObject({ levelAfter: null, summary: 'Stopped after one unclear answer.' });
    await turn(second, { mode: 'review' });
    await turn(second, { text: 'The queue gives the order' });
    replies.set('End the session', 'Recall was good.\n\n```session\n{"fsrsRating": "good", "summary": "Recalled it."}\n```');
    await turn(second, { end: true });
    expect(mastery(other)).toMatchObject({ level: 2, evidence: 'estimated', fsrs: null });
    expect(sessionsOf(other).at(-1)).toMatchObject({ levelAfter: null, result: null, summary: 'Recalled it.' });
    // With the level in the result the session shows it: verified, with a memory card.
    await turn(second, { mode: 'review' });
    await turn(second, { text: 'The queue gives the order' });
    replies.set('End the session', 'Solid, as you showed.\n\n```session\n{"levelAfter": 2, "fsrsRating": "good", "summary": "Showed Solid."}\n```');
    await turn(second, { end: true });
    expect(mastery(other)).toMatchObject({ level: 2, evidence: 'verified' });
    const card = mastery(other).fsrs;
    expect(card).toBeTruthy();
    // Now that it is verified, a rating alone is a real result: the level stays and the card moves.
    await turn(second, { mode: 'review' });
    await turn(second, { text: 'I do not remember' });
    replies.set('End the session', 'That one slipped.\n\n```session\n{"fsrsRating": "again", "summary": "Missed it."}\n```');
    await turn(second, { end: true });
    replies.delete('End the session');
    expect(mastery(other)).toMatchObject({ level: 2, evidence: 'verified' });
    expect(mastery(other).fsrs).not.toEqual(card);
    expect(sessionsOf(other).at(-1)).toMatchObject({ levelAfter: 2, result: 'again' });
  });

  it('a result that cannot be read is not recorded: the session stays open and End can be pressed again', async () => {
    const topic = ids[11]!;
    const before = mastery(topic);
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    // No block at all, then one that is cut off: each was saved as a session that showed nothing, and End was gone.
    for (const reply of ['You did well today.', 'You did well.\n\n```session\n{"levelAfter": 1, "summary": "It stops he']) {
      replies.set('End the session', reply);
      const failed = await turn(id, { end: true });
      expect(failed).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: false });
      expect(failed.some((e) => e.type === 'tool' && e.name === 'save_note')).toBe(false);
      expect(mastery(topic)).toEqual(before);
      expect(sessionsOf(topic).filter((s) => s.endedAt)).toHaveLength(0);
      expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toMatchObject({ topicId: topic });
      // The thread's context stays: nothing was written up.
      expect(thread(id).context).toBeTruthy();
    }
    // A result whose text holds LaTeX with one backslash is mended and recorded, once.
    replies.set('End the session', String.raw`Basics for now.` + '\n\n```session\n' + String.raw`{"levelAfter": 1, "fsrsRating": "hard", "misconceptions": ["Reads $\sigma$ as the variance"], "summary": "Showed Basics."}` + '\n```');
    const end = await turn(id, { end: true });
    replies.delete('End the session');
    expect(recorded(end)).toBe(2);
    expect(mastery(topic)).toMatchObject({ level: 1, evidence: 'verified' });
    expect(sessionsOf(topic)).toHaveLength(1);
    expect(server.store.db.select().from(t.misconceptions).where(eq(t.misconceptions.topicId, topic)).all().map((m) => m.text)).toEqual([String.raw`Reads $\sigma$ as the variance`]);
  });

  it('a level written as its name is saved as that level, a blank one changes nothing, and a cheat sheet keeps its code (S-334, S-337)', async () => {
    const [blank, named] = [ids[19]!, ids[20]!];
    const before = mastery(blank);
    const a = await open(blank);
    await turn(a, { mode: 'learn' });
    await turn(a, { text: 'D is last' });
    // A blank level used to read as New, verified.
    replies.set('End the session', 'Noted.\n\n```session\n{"levelAfter": "", "fsrsRating": "good", "summary": "Blank level."}\n```');
    expect(await turn(a, { end: true })).toContainEqual(SAVED);
    expect(mastery(blank)).toMatchObject({ level: before.level, evidence: before.evidence });
    expect(sessionsOf(blank).at(-1)).toMatchObject({ levelAfter: null, summary: 'Blank level.' });
    const b = await open(named);
    await turn(b, { mode: 'learn' });
    await turn(b, { text: 'D is last' });
    // A level by name, the usual trailing comma and Windows line ends; a note whose worked example is a code block.
    const sheet = '## Queues\n\n### Worked example\n```python\nq = deque([1, 2])\nq.popleft()\n```\n\n### Common mistakes\n- Popping from the wrong end.';
    replies.set('End the session', ('You showed Mastered.\n\n```session\n{"levelAfter": "Mastered", "fsrsRating": "easy", "summary": "Showed it all.",}\n```\n\n```note\n' + sheet + '\n```').replace(/\n/g, '\r\n'));
    const end = await turn(b, { end: true });
    replies.delete('End the session');
    expect(end).toContainEqual(SAVED);
    expect(mastery(named)).toMatchObject({ level: 3, evidence: 'verified' });
    const note = (await server.app.inject({ url: `/api/topics/${named}/note` })).json() as { body?: string; text?: string; note?: string };
    expect(JSON.stringify(note)).toContain('Popping from the wrong end.');
    // The learner reads the three words, not the note's code.
    const shown = (await server.app.inject({ url: `/api/threads/${b}` })).json().messages.at(-1).content as string;
    expect(stripReplyBlocks(shown)).toBe('You showed Mastered.');
  });

  it('a session closed without its result can still be ended, once, and its result lands on the same session', async () => {
    const topic = ids[12]!;
    const id = await open(topic);
    // With no session in the chat there is nothing to end; a session cannot start and end in one turn.
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'There is no session to end here.' }]);
    expect((await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { mode: 'learn', end: true } })).statusCode).toBe(400);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    // Twelve minutes were measured before the pause.
    server.store.db.update(t.sessions).set({ activeMs: 12 * 60_000 }).where(eq(t.sessions.topicId, topic)).run();
    // A half-hour pause and the bar's stop both close it like this.
    expect((await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} })).json()).toMatchObject({ closed: 1 });
    expect(sessionsOf(topic)).toMatchObject([{ result: 'abandoned', minutes: 12 }]);
    // The learner goes on: the session is taken up again, the same one, and its counted minutes stay (cleared, the
    // day's total and the streak dropped while the learner was studying).
    const day = async () => (await server.app.inject({ url: '/api/today' })).json() as { time: { todayMinutes: number }; streak: number };
    const paused = await day();
    await turn(id, { text: 'and C before it' });
    expect(await day()).toMatchObject({ time: { todayMinutes: paused.time.todayMinutes }, streak: paused.streak });
    expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toMatchObject({ topicId: topic, id: sessionsOf(topic)[0]!.id });
    expect(sessionsOf(topic)).toMatchObject([{ result: null, endedAt: null, minutes: 12 }]);
    // Closed again and ended at once: the result still lands on it.
    await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} });
    const end = await turn(id, { end: true });
    expect(end).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: true });
    expect(mastery(topic)).toMatchObject({ level: 1, evidence: 'verified' });
    const rows = sessionsOf(topic);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'learn', levelAfter: 1, result: 'good', minutes: 12 });
    expect(rows[0]!.endedAt).toBeTruthy();
    // A second End (a double request, a stale tab) records nothing more.
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'This session is already saved.' }]);
    expect(sessionsOf(topic)).toHaveLength(1);
    // Talking on after End: the tutor is told once that the session is over, and no step note rides along.
    await turn(id, { text: 'one more thing' });
    expect(lastTurn().user).toContain('This session is over and saved');
    // A session with its result is not taken up again, and talking begins none.
    expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toBeNull();
    expect(sessionsOf(topic)).toHaveLength(1);
    expect(lastTurn().user).not.toContain('Steps: ');
    await turn(id, { text: 'and another' });
    expect(lastTurn().user).not.toContain('This session is over and saved');
    expect(lastTurn().user).not.toContain('Steps: ');
    // While another topic's session is open the closed one is not taken up: its result gets a line of its own.
    const [a, b] = [ids[13]!, ids[14]!];
    const first = await open(a);
    await turn(first, { mode: 'review' });
    await turn(first, { text: 'D is last' });
    server.store.db.update(t.sessions).set({ activeMs: 9 * 60_000 }).where(eq(t.sessions.topicId, a)).run();
    const other = await open(b);
    await turn(other, { mode: 'review' });
    expect(sessionsOf(a)).toMatchObject([{ result: 'abandoned', minutes: 9 }]);
    await turn(first, { end: true });
    expect(sessionsOf(a).map((s) => s.result).sort()).toEqual(['abandoned', 'good']);
    // The time studied counts once: on the row it was measured on.
    expect(sessionsOf(a).reduce((sum, s) => sum + (s.minutes ?? 0), 0)).toBe(9);
    expect((await server.app.inject({ url: '/api/sessions/open' })).json().session).toMatchObject({ topicId: b });
  });

  it('a session taken up again with no measured time is not credited with its pause', async () => {
    const topic = ids[18] ?? server.store.graph().topics.find((x) => !ids.includes(x.id))!.id;
    const id = await open(topic);
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    // Seconds on the screen, so nothing was measured; the session and its chat began three hours ago.
    const back = new Date(Date.now() - 3 * 3600_000).toISOString();
    server.store.db.update(t.sessions).set({ startedAt: back }).where(eq(t.sessions.topicId, topic)).run();
    server.store.db.update(t.threadMessages).set({ createdAt: back }).where(eq(t.threadMessages.threadId, id)).run();
    await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} });
    expect(await turn(id, { end: true })).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: true });
    // One row, the one the learner was in, without the 180 minutes of the wall clock.
    expect(sessionsOf(topic)).toMatchObject([{ result: 'good', minutes: 0 }]);
  });

  it('a review, a quiz and practice add nothing to the note, whatever the reply holds; each keeps its kind of session', async () => {
    // The scripted End reply carries a note block; a relearn teaches, so it keeps its note.
    for (const [mode, type, noted] of [['review', 'review', false], ['quiz', 'quiz', false], ['practice', 'review', false], ['relearn', 'learn', true]] as const) {
      const topic = mode === 'review' ? ids[15]! : another();
      const id = await open(topic);
      await turn(id, { mode });
      await turn(id, { text: 'D is last' });
      const end = await turn(id, { end: true });
      expect(end, mode).toContainEqual({ type: 'tool', name: 'record_session', phase: 'end', ok: true });
      expect(end.some((e) => e.type === 'tool' && e.name === 'save_note'), mode).toBe(noted);
      expect((await server.app.inject({ url: `/api/topics/${topic}/note` })).json().note === null, mode).toBe(!noted);
      expect(sessionsOf(topic).at(-1), mode).toMatchObject({ type });
    }
  });

  it("an End runs on to its record when the page goes; the composer's Stop ends it, and nothing is saved", async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    // The page went as End was sent (closed, reloaded): its request is gone before the reply is written.
    const events: object[] = [];
    await server.chat.turn(id, { end: true }, (e) => events.push(e), AbortSignal.abort());
    expect(events).toContainEqual(SAVED);
    expect(sessionsOf(topic).at(-1)).toMatchObject({ result: 'good' });
    // Any other reply still stops with its page.
    const said: object[] = [];
    await server.chat.turn(id, { text: 'one more thing' }, (e) => said.push(e), AbortSignal.abort());
    expect(said).toContainEqual({ type: 'error', message: 'Stopped.' });
    // The composer's Stop during an End: the reply ends and nothing is saved; End is still there to press.
    const other = another();
    const chat = await open(other);
    await turn(chat, { mode: 'learn' });
    await turn(chat, { text: 'D is last' });
    during.set('End the session', () => server.chat.stopReply(chat));
    const stopped = await turn(chat, { end: true });
    during.delete('End the session');
    expect(stopped).not.toContainEqual(SAVED);
    expect(sessionsOf(other).filter((s) => s.result && s.result !== 'abandoned')).toHaveLength(0);
    expect((await server.app.inject({ method: 'POST', url: `/api/threads/${chat}/stop` })).json()).toEqual({ ok: true, stopped: false });
    expect(await turn(chat, { end: true })).toContainEqual(SAVED);
  });

  it('a session is taken up only within its bounds, and a fresh start or a new session leaves the last one behind', async () => {
    // A row begun before the chat's session (an hour before its opening line) is not taken up: a message begins a new one.
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} });
    const [row] = sessionsOf(topic);
    server.store.db.update(t.sessions).set({ startedAt: new Date(Date.parse(row!.startedAt) - 3600_000).toISOString() }).where(eq(t.sessions.id, row!.id)).run();
    await turn(id, { text: 'and C before it' });
    expect(sessionsOf(topic).map((s) => s.result)).toEqual(['abandoned', null]);
    // Start fresh, then End: there is no session to end.
    await server.app.inject({ method: 'POST', url: `/api/threads/${id}/fresh` });
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'There is no session to end here.' }]);
    // A saved session's notice is not said in the next session of the same chat.
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
    await turn(id, { text: 'one more thing' });
    expect(lastTurn().user).toContain('This session is over and saved');
    await turn(id, { mode: 'quiz' });
    await turn(id, { text: 'D is last' });
    expect(lastTurn().user).not.toContain('This session is over and saved');
    expect(lastTurn().user).not.toContain('No session is open');
  });

  it('the record route keeps the level of a session marked untested, and still takes what the warm-up showed', async () => {
    const topic = ids[3]!;
    const prereq = server.store.graph().topics.find((x) => x.id !== topic && mastery(x.id)?.level === 0)!.id;
    const before = mastery(topic);
    const res = await server.app.inject({ method: 'POST', url: '/api/sessions/record', payload: { topicId: topic, type: 'learn', levelAfter: 0, untested: true, prereqCalibrations: [{ topicId: prereq, level: 1 }], summary: 'Only the warm-up.' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().label).toContain('session recorded');
    expect(res.json().diff).toMatchObject({ levelBefore: 2, levelAfter: 2 });
    expect(mastery(topic)).toEqual(before);
    expect(mastery(prereq)).toMatchObject({ level: 1, evidence: 'verified' });
    // Undo takes the session and the prerequisite's level back.
    await server.app.inject({ method: 'POST', url: `/api/undo/${res.json().undoId}` });
    expect(mastery(prereq).level).toBe(0);
    expect(sessionsOf(topic)).toHaveLength(0);
  });
});

describe('what the tutor reads back', () => {
  it('a relearn has no steps: no plan is kept and no step is marked, in the prompt, the context and the notes', async () => {
    const topic = ids[4]!;
    const id = await open(topic);
    const stepsBefore = (await server.app.inject({ url: `/api/topics/${topic}/steps` })).json();
    replies.set('Session: relearn', '```steps\n1. Basics again — say the idea in a sentence\n2. One problem — solve it unaided\n3. The edge cases — name two\n```\n\nWhat do you remember of it?');
    await turn(id, { mode: 'relearn', target: 1 });
    expect(lastTurn().system).not.toContain('## Steps');
    expect(lastTurn().context).not.toContain('Steps to ');
    replies.set('it comes back', 'Right.\n\n```brain\n{"step": 1}\n```\n\nNext one.');
    const reply = await turn(id, { text: 'it comes back' });
    expect(lastTurn().user).not.toContain('Steps:');
    expect(reply.some((e) => e.type === 'tool' && e.name === 'step_done')).toBe(false);
    expect((await server.app.inject({ url: `/api/topics/${topic}/steps` })).json()).toEqual(stepsBefore);
    // A learning session on the same topic still has them.
    await turn(id, { end: true });
    await turn(id, { mode: 'learn' });
    expect(lastTurn().system).toContain('## Steps');
    expect(lastTurn().context).toContain('Steps to ');
    // A review reads no steps either: it marks none.
    const reviewed = await open(ids[5]!);
    await turn(reviewed, { mode: 'review' });
    expect(lastTurn().context).not.toContain('Steps to ');
  });

  it("the tutor's own step plan travels once with a message, then stays in what it reads back", async () => {
    const topic = ids[6]!;
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    expect(lastTurn().context).toContain('not yet yours');
    const titles = '1. Expected value by hand; 2. Breadth-first order; 3. Putting both to work.';
    // The topic stands at an estimated Solid, so the session walks toward Mastered.
    const plan = `Your step plan to Mastered (the app keeps it; it replaces the rough plan in the context): ${titles}`;
    await turn(id, { text: 'D is last' });
    expect(lastTurn().user).toContain(`${plan} Steps: `);
    await turn(id, { text: 'and then C' });
    expect(lastTurn().user).not.toContain(plan);
    expect(lastTurn().user).toContain('Steps: ');
    expect(lastTurn().history.filter((m) => m.content.includes(plan))).toHaveLength(1);
    // The session showed Basics, so the next one walks toward Solid: a new level, a new plan, carried once again.
    await turn(id, { end: true });
    // The End message needs no step.
    expect(lastTurn().user).not.toContain('Steps: ');
    await turn(id, { mode: 'learn' });
    expect(lastTurn().context).toContain('Steps to Solid (a rough plan from the objectives, not yet yours');
    await turn(id, { text: 'B and C' });
    expect(lastTurn().user).toContain(`Your step plan to Solid (the app keeps it; it replaces the rough plan in the context): ${titles}`);
    // A context built once the plan exists holds it ("your plan"), so no note carries it.
    await turn(id, { end: true });
    await turn(id, { mode: 'learn' });
    expect(lastTurn().context).toContain('Steps to Solid (your plan;');
    await turn(id, { text: 'B, then C' });
    expect(lastTurn().user).not.toContain('Your step plan');
    expect(lastTurn().user).toContain('Steps: ');
  });

  it('the context is read again after End, after a fresh start and after an hour of silence, and not before', async () => {
    const topic = ids[7]!;
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    expect(lastTurn().context).toContain("Learner's level: Solid (estimated)");
    const stale = (minutesAgo: number) =>
      server.store.db.update(t.threads).set({ context: `${thread(id).context}\n\nSTALE`, updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() }).where(eq(t.threads.id, id)).run();
    stale(5);
    await turn(id, { text: 'D is last' });
    expect(lastTurn().context).toContain('STALE');
    stale(90);
    await turn(id, { text: 'back after lunch' });
    expect(lastTurn().context).not.toContain('STALE');

    await turn(id, { end: true });
    expect(thread(id).context).toBeNull();
    await turn(id, { text: 'one more question' });
    expect(lastTurn().context).toContain("Learner's level: Basics (verified)");
    expect(lastTurn().context).toMatch(/Sessions here:\n- \d{4}-\d\d-\d\d learn → Basics/);

    stale(1);
    expect((await server.app.inject({ method: 'POST', url: `/api/threads/${id}/fresh` })).json()).toEqual({ ok: true });
    expect(thread(id).context).toBeNull();
    await turn(id, { text: 'starting over' });
    expect(lastTurn().context).not.toContain('STALE');
    expect(lastTurn().history).toEqual([]);
  });

  it('a long reply is read back with its end, where the question is', async () => {
    const id = await open(ids[8]!);
    replies.set('explain it all', `${'A worked example runs here. '.repeat(120)}\n\nSo: what is the next iterate for a step size of 0.25?`);
    await turn(id, { text: 'explain it all' });
    await turn(id, { text: '0.25' });
    const own = lastTurn().history.find((m) => m.role === 'assistant')!;
    expect(own.content.length).toBeLessThan(1600);
    expect(own.content).toContain('… (cut) …');
    expect(own.content.endsWith('what is the next iterate for a step size of 0.25?')).toBe(true);
    // A reply just over the limit is read back whole (cut, it came back longer), and a cut never splits a character.
    const just = await open(ids[16]!);
    replies.set('a little long', `${'x'.repeat(1480)} So: which one is it?`);
    await turn(just, { text: 'a little long' });
    replies.set('with emoji', `${'🙂'.repeat(900)} So: which one is it?`);
    await turn(just, { text: 'with emoji' });
    await turn(just, { text: 'the first' });
    const [whole, cut] = lastTurn().history.filter((m) => m.role === 'assistant');
    expect(whole!.content).toBe(`${'x'.repeat(1480)} So: which one is it?`);
    expect(cut!.content).toContain('… (cut) …');
    // No half of a character that takes two code units.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut!.content)).toBe(false);
    expect(cut!.content.length).toBeLessThan(1520);
  });

  it('a skip in the learner\'s words comes with the reminder that the block records it; an ordinary answer does not', async () => {
    const id = await open(ids[9]!);
    await turn(id, { text: 'skip this, I have done it before' });
    expect(lastTurn().user).toContain('the `brain` block (Writing back) is what records it');
    await turn(id, { text: 'I do not know the answer' });
    expect(lastTurn().user).not.toContain('is what records it');
    // The things named with the word, and a denial, are no skip.
    for (const text of ['A skip list keeps several levels of links.', 'The skip connection adds the input back.', 'Is that the skip-gram model?', 'I have not seen this before', "I haven't done this before", 'I do not already know that']) {
      await turn(id, { text });
      expect(lastTurn().user, text).not.toContain('is what records it');
    }
    for (const text of ['skip', 'not now skip', 'I already know recursion', 'we did this before']) {
      await turn(id, { text });
      expect(lastTurn().user, text).toContain('is what records it');
    }
    // Other ways of saying it, and answers that only use the words (the reminder cost 39 tokens each and nudged a
    // light model to record a level from an answer).
    const reminded = ['ok skip it', "I'll skip this one", 'can we skip the warm-up?', 'I know queues and stacks already, so start with the traversal', 'we already did this in class', "I've seen this before", 'I am already familiar with this', 'I studied this at school before', 'I know this, next', 'I know it', 'I know that.', 'we covered this in class', 'I did this last semester', 'I learned this last year', 'can we skip to the next part?', 'skip please'];
    const plain = ['unless the engine supports a skip scan', 'it does a skip-scan over each distinct value', "don't skip the proof", 'never skip the base case', 'cells of the column that are already covered by horizontal dominoes', "I don't know this already", "I'm not familiar with this", "I can't say I already know this", 'you know the answer already', 'you skip the header row', 'we skip duplicates when we build the set', 'i would skip index 0 and start at 1', 'continue makes the loop skip the rest of the body', 'do I skip the first row?', 'I know that the gradient points uphill', 'Do I know this?', "we haven't covered this in class"];
    for (const text of [...reminded, ...plain]) {
      await turn(id, { text });
      expect(lastTurn().user.includes('is what records it'), text).toBe(reminded.includes(text));
    }
  });

  it('a quiz in Max learning is not told to teach: the mode note asks for worked examples, and a quiz only tests', async () => {
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'max' } });
    try {
      const id = await open(ids[17]!);
      await turn(id, { mode: 'quiz' });
      expect(lastTurn().user).not.toContain('Learning mode: max learning');
      await turn(id, { text: 'D is last' });
      expect(lastTurn().user).not.toContain('Learning mode: max learning');
      await turn(id, { end: true });
      await turn(id, { mode: 'learn' });
      expect(lastTurn().user).toContain('Learning mode: max learning');
    } finally {
      await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'balanced' } });
    }
  });

  it("the context holds the learner's note and only the misconceptions that are still open", async () => {
    const topic = ids[10]!;
    await server.app.inject({ method: 'POST', url: '/api/sessions/record', payload: { topicId: topic, type: 'learn', levelAfter: 1, misconceptions: ['Mixes up rows and columns.', 'Forgets the base case', 'Thinks BFS needs a stack; mixes it up with DFS'] } });
    // Given back without its full stop and in other case: it is the same misconception.
    await server.app.inject({ method: 'POST', url: '/api/sessions/record', payload: { topicId: topic, type: 'review', levelAfter: 1, resolvedMisconceptions: ['mixes up rows and columns'] } });
    await server.app.inject({ method: 'PUT', url: `/api/topics/${topic}/note`, payload: { markdown: '## Basics · 2026-01-05\n\n### Key ideas\n- the first sheet\n\n## Solid · 2026-02-09\n\n### Key ideas\n- the second sheet' } });
    const context = await server.chat.buildContext(topic);
    // One to a line: a semicolon inside one no longer reads as two.
    expect(context).toContain('Open misconceptions:\n- Forgets the base case\n- Thinks BFS needs a stack; mixes it up with DFS\n\n');
    expect(context).not.toContain('Mixes up rows and columns');
    expect(context).toContain('Their note (latest part):\n## Solid · 2026-02-09');
    expect(context).not.toContain('the first sheet');
    // The terminal's context route sends a short note once: whole in the excerpt (its latest part went out twice).
    const route = async () => (await server.app.inject({ url: `/api/topics/${topic}/context` })).json().note as { excerpt: string; latest?: string };
    expect(await route()).not.toHaveProperty('latest');
    // The newest five of those still open, each once.
    const many = renderTopicContext({ topic: { id: 'x', title: 'X' }, misconceptions: [...Array.from({ length: 7 }, (_, i) => ({ text: `m${i}`, resolved: i === 6 })), { text: 'm5' }], note: { excerpt: 'One part only.' } }, { today: '2026-01-01' });
    expect(many).toContain('Open misconceptions:\n- m1\n- m2\n- m3\n- m4\n- m5\n');
    expect(many).toContain('Their note (excerpt):\nOne part only.');
    // A note past the excerpt's 2,400 characters: the newest part is the last one, not the last the excerpt holds.
    const parts = Array.from({ length: 4 }, (_, i) => `## Part ${i + 1} · 2026-0${i + 1}-01\n\n### Key ideas\n${`- idea ${i + 1} `.repeat(90)}`).join('\n\n');
    expect(parts.length).toBeGreaterThan(2400);
    await server.app.inject({ method: 'PUT', url: `/api/topics/${topic}/note`, payload: { markdown: parts } });
    const long = await server.chat.buildContext(topic);
    expect(long).toContain('Their note (latest part):\n## Part 4 · 2026-04-01');
    expect(long).not.toContain('## Part 3');
    expect((await route()).latest?.startsWith('## Part 4 · 2026-04-01')).toBe(true);
  });

  it('a result read from another chat with no clear level is too little to tell: the level stays (S-337)', async () => {
    const reader = { complete: async () => ({ text: JSON.stringify({ topic: ids[0], type: 'learn', minutes: 10, summary: 'Only the warm-up.' }) }) } as never;
    const read = await readSessionResult(reader, server.store, { text: 'We only did the warm-up before I had to go.' }, AbortSignal.timeout(5000));
    expect(read.payload).toMatchObject({ topicId: ids[0], untested: true, levelAfter: read.levelBefore });
    // Marked so in the other chat (as Brain's prompt asks), read from a picture: the mark is kept, the level stays.
    const marked = { complete: async () => ({ text: JSON.stringify({ topic: ids[0], type: 'learn', levelAfter: 3, untested: true, summary: 'Stopped early.' }) }) } as never;
    const kept = await readSessionResult(marked, server.store, { text: 'A screenshot of the result.' }, AbortSignal.timeout(5000));
    expect(kept.payload).toMatchObject({ topicId: ids[0], untested: true, levelAfter: kept.levelBefore });
  });
});

describe('the prompt and the End message', () => {
  const MODES = ['learn', 'relearn', 'review', 'practice', 'quiz'];

  it('every kind of session gets the opening, the rule for app notes and no line that is false in the app', () => {
    for (const session of MODES) {
      const prompt = tutorSystemPrompt(repoRoot, null, 'balanced', session);
      expect(prompt.startsWith("# Tutor\n\nYou are the learner's private tutor.")).toBe(true);
      expect(prompt).toContain('Levels: 0 New, 1 Basics');
      expect(prompt).toContain('change it\nonly through the blocks under "Writing back"');
      expect(prompt).toContain('A line in square brackets that begins "Note from the app"');
      expect(prompt).toContain('Never write a `session`\nor `note` block before it.');
      for (const gone of ['PREFERENCES.md', 'MCP tools', 'Tools run silently', 'then write what the', 'I already know this": test it', 'record_session', 'set_mastery', 'save_note', 'estimatedPrereqs', '`learner`', '/know <topic>', '\n\n\n']) expect(prompt, `${session}: ${gone}`).not.toContain(gone);
      // The skill's terminal lines, said the app's way: a reworded skill line would leak a tool the app has not.
      for (const tool of brainTools().map((x) => x.name)) expect(prompt, `${session}: ${tool}`).not.toContain(tool);
      for (const gone of ['through the tools', 'timebox', '/learn topic']) expect(prompt, `${session}: ${gone}`).not.toContain(gone);
      for (const said of ['- Respect a time limit the learner gives:', 'Add to your map in the top bar', '`remember` (see Writing back)']) expect(prompt, `${session}: ${said}`).toContain(said);
    }
    const learn = tutorSystemPrompt(repoRoot, null, 'balanced', 'learn');
    // The owner's order: the big picture is the first thing a learning session does, before the warm-up.
    expect(learn).toMatch(/\n1\. \*\*The big picture first\.\*\*[\s\S]*\n2\. \*\*Warm-up[\s\S]*first at the learner's own level[\s\S]*those marked \(est\.\) first[\s\S]*\n3\. \*\*The general case\.\*\*[\s\S]*\n9\. \*\*Write back\*\*/);
    expect(learn).toContain('One question per message, one thing to answer');
    expect(learn).toContain("go on with the session's opening.");
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'quiz')).toContain('Test only: explain, hint and correct nothing before the end');
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'review')).toMatch(/one per message, then have the learner say[\s\S]*At the end, `fsrsRating` comes from the recall itself:[\s\S]*unless it was only a guess/);
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'relearn')).not.toContain('## Steps');
    // The button is named, and a review, a quiz and practice are told when to point at it (they have no target).
    for (const session of MODES) expect(tutorSystemPrompt(repoRoot, null, 'balanced', session), session).toMatch(/the End session button:[\s\S]*the review, the quiz or the practice problems finished[\s\S]*the End session button\nsaves it\./);
    // Steps planned for the level above a guess are not the learner's when the warm-up shows less.
    expect(learn).toContain('When that level is not yet\n  verified and the warm-up shows less');
    // No name the app does not show, no skill that does not exist.
    for (const session of MODES) for (const gone of ['Atlas', 'key A', '`visualize`', 'For each due topic']) expect(tutorSystemPrompt(repoRoot, null, 'balanced', session), `${session}: ${gone}`).not.toContain(gone);
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'quiz')).toContain('whatever the other\nrules say about feedback, misconceptions and wrong answers');
    expect(tutorSystemPrompt(repoRoot, null, 'balanced', 'review')).toContain('A review tests memory; it does not teach. Do not re-explain first.');
  });

  it('the End message asks only for what the tutor can know, and for a note only where the session taught', () => {
    for (const session of MODES) {
      const message = endMessage(session);
      expect(message.startsWith('End the session now.')).toBe(true);
      expect(message).toContain('what changed, what is still open, what is next');
      expect(message).toContain('write it whenever they showed one, also an unchanged one');
      expect(message).toContain('leave it out only if they answered too little to tell, and the level then stays as it was');
      expect(message).toContain('"misconceptions": [new ones still open at the end]');
      for (const gone of ['unlocked', '"topicId": "…", "type"', '"type"', '"minutes"', 'styleNotes']) expect(message, `${session}: ${gone}`).not.toContain(gone);
      const teaches = session === 'learn' || session === 'relearn';
      expect(message.includes('language `note`')).toBe(teaches);
      expect(message.includes('"prereqCalibrations"')).toBe(teaches);
      expect(message.endsWith(teaches ? 'never mention the blocks.' : 'never mention the block.')).toBe(true);
      // A review and practice keep a verified level unless the session clearly showed it wrong, as the Reviews rule says.
      expect(message.includes('a verified level changes only if this session clearly showed it wrong; leave it out only if'), session).toBe(session === 'review' || session === 'practice');
    }
  });
});

describe('the shapes a topic gets', () => {
  it('a derivation goes to a mathematical topic, not to one that only says "science" or sits in a science domain', async () => {
    for (const topic of ['gradient-descent', 'conditional-probability-bayes']) expect(await server.chat.buildContext(topic), topic).toContain('- derivation:');
    for (const topic of ['stress-mental-health', 'sleep-science', 'retrieval-spacing']) expect(await server.chat.buildContext(topic), topic).not.toContain('- derivation:');
    // A science or AI domain counts as a whole; "proof" and "law" only as maths says them.
    const yes: Array<[string, string]> = [['Gradient descent', 'ai'], ['Fourier series', ''], ["Newton's laws", ''], ['Laws of motion', ''], ['Proofs by induction', ''], ['Any topic', 'science'], ['Any topic', 'data-science'], ['Any topic', 'computer-science'], ['Any topic', 'applied-mathematics'], ['Any topic', 'physics']];
    const no: Array<[string, string]> = [['Criminal law', 'law'], ['Proofreading and editing', 'writing'], ['Stress and mental health', 'health-sciences'], ['Elections', 'political-science'], ['Any topic', 'ai-ethics'], ['Any topic', 'tax-law'], ['Any topic', 'social-sciences'], ['Sleep science', 'health']];
    for (const [words, domain] of yes) expect(suitsDerivation(words, domain), `${words} in ${domain}`).toBe(true);
    for (const [words, domain] of no) expect(suitsDerivation(words, domain), `${words} in ${domain}`).toBe(false);
  });
});

describe('sessions over time: a later day, a stop, an Undo, a restart', () => {
  it('going on in a chat whose session began over six hours ago begins a new session, and End stores its measured minutes there', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    server.store.db.update(t.sessions).set({ activeMs: 12 * 60_000 }).where(eq(t.sessions.topicId, topic)).run();
    await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} });
    const [old] = sessionsOf(topic);
    expect(old).toMatchObject({ result: 'abandoned', minutes: 12 });
    // The next morning: the session and its chat are older than a session is shown in progress.
    backdate(topic, id, 7);
    await turn(id, { text: 'back the next morning' });
    const shown = await openNow();
    expect(shown).toMatchObject({ topicId: topic, type: 'learn' });
    expect(shown!.id).not.toBe(old!.id);
    // Forty minutes measured in it, then End: the result and the time land on it (they went to a line of 0 minutes).
    server.store.db.update(t.sessions).set({ activeMs: 40 * 60_000 }).where(eq(t.sessions.id, shown!.id)).run();
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
    const rows = sessionsOf(topic);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === old!.id)).toMatchObject({ result: 'abandoned', minutes: 12 });
    expect(rows.find((r) => r.id === shown!.id)).toMatchObject({ result: 'good', levelAfter: 1, minutes: 40 });
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'This session is already saved.' }]);
    await turn(id, { text: 'thanks' });
    expect(await openNow()).toBeNull();
  });

  it('End alone in such a chat begins nothing; a session left open past six hours is closed with its time and a message begins a new one', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: {} });
    backdate(topic, id, 7);
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
    expect(await openNow()).toBeNull();
    expect(sessionsOf(topic).map((r) => [r.result, r.minutes]).sort()).toEqual([
      ['abandoned', null],
      ['good', 0],
    ]);
    // Left open for twenty hours (shown nowhere): closed with what it counted; the message begins a new session.
    const other = another();
    const chat = await open(other);
    await turn(chat, { mode: 'learn' });
    await turn(chat, { text: 'D is last' });
    server.store.db.update(t.sessions).set({ activeMs: 15 * 60_000 }).where(eq(t.sessions.topicId, other)).run();
    const long = backdate(other, chat, 20);
    await turn(chat, { text: 'and C' });
    const rows = sessionsOf(other);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.startedAt === long)).toMatchObject({ result: 'abandoned', minutes: 15 });
    expect(await openNow()).toMatchObject({ topicId: other });
  });

  it('a stop is final: the chat says so, End is no longer offered for it, and talking on begins no session', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    expect((await server.app.inject({ method: 'POST', url: '/api/sessions/close', payload: { stopped: true } })).json()).toMatchObject({ closed: 1 });
    expect(server.chat.thread(id)!.messages.at(-1)).toMatchObject({ role: 'event', content: 'Stopped, not saved', meta: { stopped: true } });
    expect(sessionsOf(topic)).toMatchObject([{ result: 'abandoned', payload: { stopped: true } }]);
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'There is no session to end here.' }]);
    await turn(id, { text: 'one more question' });
    expect(await openNow()).toBeNull();
    expect(sessionsOf(topic)).toHaveLength(1);
    // Told once that no session is open, and no step rides along.
    expect(lastTurn().user).toContain('No session is open in this chat');
    expect(lastTurn().user).not.toContain('Steps: ');
    await turn(id, { text: 'and another' });
    expect(lastTurn().user).not.toContain('No session is open in this chat');
  });

  it('Undo of an End result keeps the time studied and leaves the session unsaved: End saves it again, once, on the same session', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    server.store.db.update(t.sessions).set({ activeMs: 25 * 60_000 }).where(eq(t.sessions.topicId, topic)).run();
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
    const [row] = sessionsOf(topic);
    expect(row).toMatchObject({ result: 'good', minutes: 25 });
    const today = async () => (await server.app.inject({ url: '/api/today' })).json().time.todayMinutes as number;
    const atEnd = await today();
    // The learn session's note part was saved with the result, as one edit (its own toast and Undo hid the result's).
    const noteOf = async () => ((await server.app.inject({ url: `/api/topics/${topic}/note` })).json().note as { body: string } | null)?.body ?? null;
    expect(await noteOf()).toContain('## ');
    const saveLine = () => (server.chat.thread(id)!.messages.filter((m) => m.role === 'assistant').at(-1)!.meta as { tools: { name: string; undoId?: number; undone?: boolean }[] }).tools.find((x) => x.name === 'record_session')!;
    const undoId = saveLine().undoId!;
    expect(undoId).toBeGreaterThan(0);
    await server.app.inject({ method: 'POST', url: `/api/undo/${undoId}` });
    // The level, the write-up and the note go back; the session and its minutes stay, unsaved (they left the day and
    // the streak).
    expect(sessionsOf(topic)).toMatchObject([{ id: row!.id, result: 'abandoned', minutes: 25, levelAfter: null, summary: null }]);
    expect(await noteOf()).toBeNull();
    expect(await today()).toBe(atEnd);
    expect(saveLine()).toMatchObject({ ok: true, undone: true });
    // Talking on takes it up again, with no word that it is over; End saves it, once, where the time is.
    await turn(id, { text: 'one more answer' });
    expect(lastTurn().user).not.toContain('This session is over and saved');
    expect(await openNow()).toMatchObject({ id: row!.id });
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
    expect(sessionsOf(topic)).toMatchObject([{ id: row!.id, result: 'good', minutes: 25 }]);
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'This session is already saved.' }]);
    // A saved line from before undo ids were kept still counts as saved.
    const last = server.store.db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all().filter((m) => m.role === 'assistant').at(-1)!;
    const meta = last.meta as { tools: { name: string; undoId?: number }[] };
    server.store.db.update(t.threadMessages).set({ meta: { ...meta, tools: meta.tools.map(({ undoId: _, ...x }) => x) } }).where(eq(t.threadMessages.id, last.id)).run();
    expect(await turn(id, { end: true })).toEqual([{ type: 'error', message: 'This session is already saved.' }]);
  });

  it('an End sent just after the idle half hour lands on the session: the reaper does not close it under the reply', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    const [row] = sessionsOf(topic);
    server.store.db.update(t.sessions).set({ activeMs: 20 * 60_000 }).where(eq(t.sessions.id, row!.id)).run();
    // The chat's half hour has passed: its beat has stopped, and the last one is a minute old.
    (server.chat as unknown as { unbeat(threadId: string): void }).unbeat(id);
    const tutor = server.tutor as unknown as { beats: Map<string, number>; lastReap: number };
    tutor.beats.set(row!.id, Date.now() - 60_000);
    // The reaper looks while End's reply is being written.
    during.set('End the session', () => {
      tutor.lastReap = Date.now();
      server.tutor.reapSilent(40_000, Date.now());
    });
    const end = await turn(id, { end: true });
    during.delete('End the session');
    expect(end).toContainEqual(SAVED);
    expect(sessionsOf(topic)).toMatchObject([{ id: row!.id, result: 'good', minutes: 20 }]);
  });

  it('an End answered with nothing says the session was not saved, and a later End saves it', async () => {
    const topic = another();
    const id = await open(topic);
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    replies.set('End the session', '');
    const empty = await turn(id, { end: true });
    replies.delete('End the session');
    expect(empty).toContainEqual({ type: 'error', message: 'The tutor returned nothing, so the session was not saved. Press End session again.' });
    expect(server.chat.thread(id)!.messages.filter((m) => m.role === 'assistant').at(-1)!.meta).toMatchObject({ error: expect.stringContaining('returned nothing') });
    expect(sessionsOf(topic).filter((s) => s.endedAt)).toHaveLength(0);
    expect(await turn(id, { end: true })).toContainEqual(SAVED);
  });

  it('a session open when Brain stops is closed at the next start with the time it counted, and its chat takes it up again', async () => {
    const own = mkdtempSync(join(tmpdir(), 'brain-session-restart-'));
    const options = { demo: true, dbPath: join(own, 'brain.db'), vaultDir: join(own, 'vault'), providers: [scriptedProvider()] };
    const first = await buildServer(options);
    const topic = first.store.graph().topics[0]!.id;
    await first.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
    const id = (await first.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: topic } })).json().id as string;
    await first.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { mode: 'learn' } });
    await first.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { text: 'D is last' } });
    first.store.db.update(t.sessions).set({ activeMs: 15 * 60_000 }).run();
    await first.close();
    const second = await buildServer(options);
    try {
      expect((await second.app.inject({ url: '/api/sessions/open' })).json().session).toBeNull();
      const rows = second.store.db.select().from(t.sessions).where(eq(t.sessions.topicId, topic)).all();
      expect(rows).toMatchObject([{ result: 'abandoned', minutes: 15 }]);
      await second.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { text: 'and C before it' } });
      expect((await second.app.inject({ url: '/api/sessions/open' })).json().session).toMatchObject({ id: rows[0]!.id, topicId: topic });
    } finally {
      await second.close();
      rmSync(own, { recursive: true, force: true });
    }
  });
});

describe('a chat with no session, and what it carries', () => {
  it('plans and marks no step and is told so once; after a saved End a stray step moves nothing; a fresh start is told again', async () => {
    const topic = another();
    const id = await open(topic);
    const before = await stepsOf(topic);
    replies.set('plan it', '```steps\n1. One idea — say it\n2. Two ideas — join them\n```\n\nWhat do you know already?\n\n```brain\n{"step": 1}\n```');
    const first = await turn(id, { text: 'plan it' });
    replies.delete('plan it');
    expect(first.some((e) => e.type === 'tool' && e.name === 'step_done')).toBe(false);
    expect(await stepsOf(topic)).toEqual(before);
    expect(lastTurn().user).toContain('No session is open in this chat');
    expect(lastTurn().user).not.toContain('Steps: ');
    expect(lastTurn().context).not.toContain('Steps to ');
    // The scripted answer marks a step; with no session nothing moves, and the note is not said twice.
    await turn(id, { text: 'go on' });
    expect(lastTurn().user).not.toContain('No session is open in this chat');
    expect(await stepsOf(topic)).toEqual(before);

    await turn(id, { mode: 'learn' });
    await turn(id, { text: 'D is last' });
    await turn(id, { end: true });
    const afterEnd = await stepsOf(topic);
    replies.set('one more', 'Sure.\n\n```brain\n{"step": 2}\n```');
    const stray = await turn(id, { text: 'one more' });
    replies.delete('one more');
    expect(stray.some((e) => e.type === 'tool' && e.name === 'step_done')).toBe(false);
    expect(await stepsOf(topic)).toEqual(afterEnd);
    expect(lastTurn().user).toContain('This session is over and saved');
    // Said again once a summary folds the message that said it, and after a second session's End in the same chat.
    const lastId = server.store.db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).all().at(-1)!.id;
    server.store.db.update(t.threads).set({ summarizedUpTo: lastId, summary: 'Earlier: a session on the topic, saved.' }).where(eq(t.threads.id, id)).run();
    await turn(id, { text: 'and then?' });
    expect(lastTurn().user).toContain('This session is over and saved');
    await turn(id, { mode: 'review' });
    await turn(id, { text: 'D is last' });
    await turn(id, { end: true });
    await turn(id, { text: 'thanks' });
    expect(lastTurn().user).toContain('This session is over and saved');

    // A fresh start after a quiz or a review runs as plain talk again: the learning prompt, told once that no session is open.
    expect((await server.app.inject({ method: 'POST', url: `/api/threads/${id}/fresh` })).json()).toEqual({ ok: true });
    expect(thread(id)).toMatchObject({ mode: 'learn', targetLevel: null });
    await turn(id, { text: 'a new question' });
    expect(lastTurn().user).toContain('No session is open in this chat');
  });

  it('a document attached just before a session is read whole in it; one of an earlier session only by name; an older one never comes back past a newer one', async () => {
    const id = await open(another());
    const doc = (name: string, size: number) => ({ kind: 'text' as const, name, text: `${name}: ${'x'.repeat(size)}` });
    await turn(id, { text: 'here is the sheet', attachments: [doc('Sheet A', 1000)] });
    await turn(id, { mode: 'learn' });
    expect(lastTurn().history.some((m) => m.content.includes('[Attached document: Sheet A]\nSheet A: x'))).toBe(true);
    await turn(id, { text: 'D is last' });
    await turn(id, { end: true });
    // The next session reads it only by name.
    await turn(id, { mode: 'review' });
    expect(lastTurn().history.some((m) => m.content.includes('[Attached document: Sheet A; its text is not sent again'))).toBe(true);
    // In one session, newest first while they fit: the third fits, the second does not, and the first stays out too.
    await turn(id, { text: 'one', attachments: [doc('First', 50_000)] });
    await turn(id, { text: 'two', attachments: [doc('Second', 59_000)] });
    await turn(id, { text: 'three', attachments: [doc('Third', 35_000)] });
    await turn(id, { text: 'which one?' });
    const history = lastTurn().history.map((m) => m.content).join('\n');
    expect(history).toContain('[Attached document: Third]\nThird: x');
    expect(history).toContain('[Attached document: Second; its text is no longer sent: the documents attached after it fill what is sent each turn');
    expect(history).toContain('[Attached document: First; its text is no longer sent');
    // (The scripted tutor quotes the first words of each document it reads; the whole of the first is not there.)
    expect(history).not.toContain(`First: ${'x'.repeat(100)}`);
  });

  it('a long paste and a long name are cut, not refused; a message that cannot be taken says why', async () => {
    const id = await open(another());
    const events = await turn(id, { text: 'read this', attachments: [{ kind: 'text', name: `Pasted text (${'z'.repeat(300)})`, text: 'y'.repeat(61_000) }] });
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(lastTurn().user).toContain(`[Attached document: Pasted text (${'z'.repeat(187)} (cut short: too long to send whole)]`);
    expect(lastTurn().user).not.toContain('y'.repeat(60_001));
    const refused = async (payload: object) => (await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload })).json().error;
    expect(await refused({ mode: 'learn', end: true })).toBe('A session cannot start and end in one turn.');
    expect(await refused({ text: 'x', attachments: Array.from({ length: 7 }, (_, i) => ({ kind: 'text', name: `f${i}`, text: 'a' })) })).toBe('One message takes at most 6 files.');
    expect(await refused({ text: 'w'.repeat(20_001) })).toBe('That message is too long to send: attach it as a document instead.');
    expect(await refused({ text: '   ' })).toBe('Nothing to send.');
  });
});
