import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The store and the walk with just enough of a browser, and a server that records what the app asks of it.
describe('going back to a topic in session starts nothing over (S-332)', () => {
  const asked: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  const now = new Date().toISOString();
  const chat = (topicId: string) => ({
    id: `th-${topicId}`,
    topicId,
    title: topicId.toUpperCase(),
    mode: 'learn',
    targetLevel: 1,
    providerId: 'scripted',
    running: false,
    // A session with an answer in it, not saved.
    messages: [
      { id: 1, role: 'event', content: 'Learn · Basics', meta: { mode: 'learn', target: 1 }, createdAt: now },
      { id: 2, role: 'assistant', content: 'Which node is last?', meta: {}, createdAt: now },
      { id: 3, role: 'user', content: 'D', meta: {}, createdAt: now },
      { id: 4, role: 'assistant', content: 'Right.', meta: {}, createdAt: now },
    ],
  });
  const load = async () => {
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
      if (url === '/api/graph') return { ok: true, json: async () => ({ topics: [{ id: 'a' }, { id: 'b' }], mastery: { a: { level: 0 }, b: { level: 0 } }, courses: [] }) };
      // A turn: no stream (the app shows an error), which is enough to see that one was asked for.
      return { ok: true, json: async () => ({}) };
    });
    vi.resetModules();
    const { useApp } = await import('../src/lib/store');
    const { useWalk } = await import('../src/lib/walk');
    await useApp.getState().loadGraph();
    return { useApp, useWalk };
  };
  const turns = () => asked.filter((a) => a.method === 'POST' && a.url.endsWith('/turn')).map((a) => ({ thread: a.url.split('/')[3], ...a.body }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    asked.length = 0;
  });
  afterAll(() => vi.unstubAllGlobals());

  it('a start control on the topic in session goes to it; on another topic it starts a session there', async () => {
    const { useApp } = await load();
    useApp.setState({ session: { id: 'ses-a', topicId: 'a', title: 'A', type: 'learn', startedAt: now, activeMs: 0 } });
    useApp.getState().learnTopic('a', 'learn', 1);
    await settle();
    expect(useApp.getState()).toMatchObject({ screen: 'learn', topicId: 'a' });
    expect(turns()).toEqual([]);
    useApp.getState().learnTopic('b', 'learn', 1);
    for (let i = 0; i < 5; i++) await settle();
    expect(turns()).toEqual([{ thread: 'th-b', mode: 'learn', target: 1 }]);
  });

  it("Today's walk line goes back to the walk topic in session, not to the first one not done", async () => {
    const { useApp, useWalk } = await load();
    useWalk.setState({ walk: { kind: 'wish', title: 'Graphs', topicIds: ['b', 'a'], from: { a: 0, b: 0 } } });
    useApp.setState({ session: { id: 'ses-a', topicId: 'a', title: 'A', type: 'learn', startedAt: now, activeMs: 0 }, screen: 'today' });
    await useWalk.getState().next(null);
    for (let i = 0; i < 5; i++) await settle();
    expect(useApp.getState()).toMatchObject({ screen: 'learn', topicId: 'a' });
    expect(turns()).toEqual([]);
    // With no session in progress the line opens the first topic not done, as before.
    useApp.setState({ session: null, screen: 'today' });
    await useWalk.getState().next(null);
    for (let i = 0; i < 5; i++) await settle();
    expect(turns()).toEqual([{ thread: 'th-b', mode: 'learn', target: 1 }]);
  });
});
