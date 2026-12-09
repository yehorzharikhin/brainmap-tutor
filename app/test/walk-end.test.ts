import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The walk's Next topic and Today's walk line, against a stubbed server: the store, the learn store and the walk with
 * just enough of a browser. The server keeps one chat per topic; chat "a" can be given a session in any state, and its
 * End can save, fail, or take long enough for the learner to go elsewhere.
 */
const now = new Date().toISOString();
type Msg = { id: number; role: string; content: string; meta: Record<string, unknown>; createdAt: string };
const at = (id: number, role: string, meta: Record<string, unknown> = {}): Msg => ({ id, role, content: role === 'user' ? 'D' : 'Right.', meta, createdAt: now });
const OPENING = [at(1, 'event', { mode: 'learn', target: 1 }), at(2, 'assistant')];
const ANSWERED = [...OPENING, at(3, 'user'), at(4, 'assistant')];
const ENDED = (ok: boolean) => [...ANSWERED, at(5, 'user', { end: true }), at(6, 'assistant', { tools: [{ name: 'record_session', ok }] })];

const asked: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
const server = {
  /** Chat a's messages, as the server holds them. */
  a: ANSWERED as Msg[],
  /** What End on chat a does. */
  end: 'saved' as 'saved' | 'failed',
  /** Something that happens while End is being written. */
  during: null as null | (() => void),
  /** Chat a's reply is being written by a request this page did not send (an End that ran on after a reload). */
  running: false,
};
const chat = (topicId: string) => ({ id: `th-${topicId}`, topicId, title: topicId.toUpperCase(), mode: 'learn', targetLevel: 1, providerId: 'scripted', running: topicId === 'a' && server.running, messages: topicId === 'a' ? server.a : ANSWERED });
const stream = (lines: object[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
      controller.close();
    },
  });

async function load() {
  vi.stubGlobal('document', { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } } });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('location', { pathname: '/', search: '', protocol: 'http:', host: 'localhost' });
  vi.stubGlobal('history', { pushState() {}, replaceState() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    asked.push({ url, method, body });
    if (url === '/api/threads' && method === 'POST') return { ok: true, json: async () => ({ id: `th-${body?.topicId}` }) };
    const thread = /^\/api\/threads\/th-([a-z]+)$/.exec(url);
    if (thread) return { ok: true, json: async () => chat(thread[1]!) };
    if (url === '/api/threads/th-a/turn' && body?.end) {
      server.during?.();
      server.a = ENDED(server.end === 'saved');
      return { ok: true, body: stream([{ type: 'tool', name: 'record_session', phase: 'end', ok: server.end === 'saved' }, { type: 'done' }]) };
    }
    if (url === '/api/graph') return { ok: true, json: async () => ({ topics: [{ id: 'a' }, { id: 'b' }], mastery: { a: { level: 0 }, b: { level: 0 } }, courses: [] }) };
    // A model is connected (an empty answer here reads as none, and the next session opened the setup instead).
    if (url === '/api/ai') return { ok: true, json: async () => ({ connected: true, providers: [] }) };
    // Any other turn: a reply with nothing in it, which is enough to see that one was asked for.
    if (url.endsWith('/turn')) return { ok: true, body: stream([{ type: 'done' }]) };
    return { ok: true, json: async () => ({}) };
  });
  vi.resetModules();
  const { useApp } = await import('../src/lib/store');
  const { useWalk } = await import('../src/lib/walk');
  const { useLearn } = await import('../src/lib/learn');
  await useApp.getState().loadGraph();
  useWalk.setState({ walk: { kind: 'wish', title: 'Graphs', topicIds: ['a', 'b'], from: { a: 0, b: 0 } } });
  return { useApp, useWalk, useLearn };
}
const turns = () => asked.filter((a) => a.method === 'POST' && a.url.endsWith('/turn')).map((a) => ({ thread: a.url.split('/')[3], ...a.body }));
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  asked.length = 0;
  Object.assign(server, { a: ANSWERED, end: 'saved', during: null, running: false });
});
afterAll(() => vi.unstubAllGlobals());

describe('going back to a topic in session starts nothing over (S-332)', () => {
  it('a start control on the topic in session goes to it; on another topic it starts a session there', async () => {
    const { useApp } = await load();
    useApp.setState({ session: { id: 'ses-a', topicId: 'a', title: 'A', type: 'learn', startedAt: now, activeMs: 0 } });
    useApp.getState().learnTopic('a', 'learn', 1);
    await settle();
    expect(useApp.getState()).toMatchObject({ screen: 'learn', topicId: 'a' });
    expect(turns()).toEqual([]);
    useApp.getState().learnTopic('b', 'learn', 1);
    await settle();
    expect(turns()).toEqual([{ thread: 'th-b', mode: 'learn', target: 1 }]);
  });

  it("Today's walk line goes back to the walk topic in session, not to the first one not done", async () => {
    const { useApp, useWalk } = await load();
    useWalk.setState({ walk: { kind: 'wish', title: 'Graphs', topicIds: ['b', 'a'], from: { a: 0, b: 0 } } });
    useApp.setState({ session: { id: 'ses-a', topicId: 'a', title: 'A', type: 'learn', startedAt: now, activeMs: 0 }, screen: 'today' });
    await useWalk.getState().next(null);
    await settle();
    expect(useApp.getState()).toMatchObject({ screen: 'learn', topicId: 'a' });
    expect(turns()).toEqual([]);
    // With no session in progress the line opens the first topic not done, as before.
    useApp.setState({ session: null, screen: 'today' });
    await useWalk.getState().next(null);
    await settle();
    expect(turns()).toEqual([{ thread: 'th-b', mode: 'learn', target: 1 }]);
  });
});

describe("a walk's Next topic ends the session first, or stays and says why (S-338)", () => {
  /** The learner on chat a's Learn screen, its messages as the server holds them, a reply maybe in flight. */
  const onA = async (live: { sent: string | null } | null = null) => {
    const loaded = await load();
    loaded.useApp.setState({ screen: 'learn', topicId: 'a' });
    loaded.useLearn.setState({ thread: chat('a') as never, live: live ? ({ ...live, label: null, text: '', tools: [] } as never) : null });
    return loaded;
  };

  it('an answered session is ended, then the next topic opens', async () => {
    const { useApp, useWalk } = await onA();
    await useWalk.getState().next('a');
    await settle();
    expect(turns()).toEqual([
      { thread: 'th-a', end: true },
      { thread: 'th-b', mode: 'learn', target: 1 },
    ]);
    expect(useApp.getState()).toMatchObject({ screen: 'learn', topicId: 'b' });
  });

  it('while the reply to an answer is still coming, the first or a later one, the walk stays and says so', async () => {
    for (const messages of [OPENING, ANSWERED]) {
      asked.length = 0;
      server.a = messages;
      const { useApp, useWalk } = await onA({ sent: 'D is last' });
      await useWalk.getState().next('a');
      await settle();
      expect(turns(), String(messages.length)).toEqual([]);
      expect(useApp.getState().toast?.text).toBe('The tutor is still answering. Press Next topic when it has finished.');
      expect(useApp.getState().topicId).toBe('a');
    }
  });

  it('an opening reply in flight is no answer: the walk goes on without an End', async () => {
    server.a = OPENING;
    const { useApp, useWalk } = await onA({ sent: null });
    await useWalk.getState().next('a');
    await settle();
    expect(turns()).toEqual([{ thread: 'th-b', mode: 'learn', target: 1 }]);
    expect(useApp.getState().topicId).toBe('b');
  });

  it('an End that is not saved keeps the learner on the topic, with a word why', async () => {
    server.end = 'failed';
    const { useApp, useWalk } = await onA();
    await useWalk.getState().next('a');
    await settle();
    expect(turns()).toEqual([{ thread: 'th-a', end: true }]);
    expect(useApp.getState().toast).toMatchObject({ text: 'This session is not saved yet, so you are still on this topic.', failed: true });
    expect(useApp.getState().topicId).toBe('a');
  });

  it('during an End that runs on after a reload the walk stays and says so; Stop tells the server; the chat is read until it lands', async () => {
    server.running = true;
    const { useApp, useWalk, useLearn } = await onA();
    await useWalk.getState().next('a');
    await settle();
    expect(turns()).toEqual([]);
    expect(useApp.getState().toast?.text).toBe('The tutor is still answering. Press Next topic when it has finished.');
    // The composer's Stop reaches the server, where the End runs.
    useLearn.getState().stop();
    expect(asked.some((a) => a.method === 'POST' && a.url === '/api/threads/th-a/stop')).toBe(true);
    // The chat is read again while the reply is written, and no more once it has landed.
    vi.useFakeTimers();
    const reads = () => asked.filter((a) => a.method === 'GET' && a.url === '/api/threads/th-a').length;
    const quit = useLearn.getState().followRunning();
    await vi.advanceTimersByTimeAsync(1600);
    expect(reads()).toBe(1);
    server.running = false;
    await vi.advanceTimersByTimeAsync(1600);
    expect(useLearn.getState().thread?.running).toBe(false);
    const after = reads();
    await vi.advanceTimersByTimeAsync(6000);
    expect(reads()).toBe(after);
    quit();
    vi.useRealTimers();
  });

  it('a learner who went elsewhere while End was written is left there: nothing opens under them', async () => {
    const { useApp, useWalk } = await onA();
    server.during = () => useApp.setState({ screen: 'map' });
    await useWalk.getState().next('a');
    await settle();
    expect(turns()).toEqual([{ thread: 'th-a', end: true }]);
    expect(useApp.getState().screen).toBe('map');
  });
});
