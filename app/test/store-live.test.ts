import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The store, with just enough of a browser for it to load, and a server that counts how often the map is asked for.
describe('the map is loaded once for a change, not once per notice of it', () => {
  let loads = 0;
  const load = async () => {
    vi.stubGlobal('document', { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } } });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
    vi.stubGlobal('location', { pathname: '/', search: '', protocol: 'http:', host: 'localhost' });
    vi.stubGlobal('history', { pushState() {}, replaceState() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/graph') loads++;
      return { ok: true, json: async () => (url === '/api/graph' ? { topics: [], loaded: loads } : { ok: true, undoId: 1, label: 'Renamed', topicIds: [] }) };
    });
    vi.resetModules();
    return import('../src/lib/store');
  };
  beforeEach(() => {
    loads = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());
  afterAll(() => vi.unstubAllGlobals());

  it('several notices in a row are one load, a moment after the first', async () => {
    const { useApp, LIVE_RELOAD_MS } = await load();
    const live = useApp.getState().onLive;
    live({ type: 'state-changed' });
    live({ type: 'state-changed' });
    await vi.advanceTimersByTimeAsync(LIVE_RELOAD_MS - 1);
    live({ type: 'state-changed' });
    expect(loads).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(loads).toBe(1);
    // A later change is loaded again.
    live({ type: 'state-changed' });
    await vi.advanceTimersByTimeAsync(LIVE_RELOAD_MS);
    expect(loads).toBe(2);
    expect((useApp.getState().graph as unknown as { loaded: number }).loaded).toBe(2);
  });

  it('an edit made here loads the map once: its own reload takes the place of the one its notice asked for', async () => {
    const { useApp, LIVE_RELOAD_MS } = await load();
    const app = useApp.getState();
    const reply = await app.edit(async () => {
      // The server tells every open page of the change just before it answers the edit.
      app.onLive({ type: 'state-changed' });
      return { ok: true, undoId: 1, label: 'Renamed', topicIds: ['a'] };
    });
    expect(reply?.label).toBe('Renamed');
    expect(loads).toBe(1);
    await vi.advanceTimersByTimeAsync(LIVE_RELOAD_MS * 3);
    expect(loads).toBe(1);
    // A notice that comes while a load is under way is of a change that load may have missed: it loads again.
    const first = app.loadGraph();
    app.onLive({ type: 'state-changed' });
    await first;
    await vi.advanceTimersByTimeAsync(LIVE_RELOAD_MS);
    expect(loads).toBe(3);
  });
});
