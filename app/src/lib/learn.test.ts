import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ThreadMessage } from './learn';

// The module loads the app's store, which reads the address bar: just enough of a browser for that.
let sessionIn: typeof import('./learn').sessionIn;
let SESSION_KEPT_MS: number;
let levelLeft: typeof import('./learn').levelLeft;
beforeAll(async () => {
  vi.stubGlobal('document', { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } } });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  vi.stubGlobal('location', { pathname: '/', search: '', protocol: 'http:', host: 'localhost' });
  vi.stubGlobal('history', { pushState() {}, replaceState() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  ({ sessionIn, SESSION_KEPT_MS, levelLeft } = await import('./learn'));
});
afterAll(() => vi.unstubAllGlobals());

const NOW = Date.parse('2026-03-02T12:00:00Z');
let id = 0;
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const msg = (role: ThreadMessage['role'], meta: ThreadMessage['meta'] = {}, minutesAgo = 5): ThreadMessage => ({ id: ++id, role, content: '', meta, createdAt: at(minutesAgo) });
const saved = { tools: [{ name: 'record_session', ok: true }] };

describe('sessionIn: where a chat’s session stands', () => {
  it('a chat with no session, or started fresh since, holds none', () => {
    expect(sessionIn([], NOW)).toEqual({ began: false, answered: false, saved: false, unsaved: false });
    expect(sessionIn([msg('user'), msg('assistant')], NOW).unsaved).toBe(false);
    expect(sessionIn([msg('event', { mode: 'learn' }), msg('assistant'), msg('user'), msg('event', { fresh: true }), msg('user')], NOW)).toMatchObject({ began: false, unsaved: false });
  });

  it('a session can be ended once the learner answered in it, until it is saved', () => {
    const opened = [msg('event', { mode: 'learn' }), msg('assistant')];
    expect(sessionIn(opened, NOW)).toMatchObject({ began: true, answered: false, unsaved: false });
    const answered = [...opened, msg('user'), msg('assistant')];
    expect(sessionIn(answered, NOW)).toMatchObject({ began: true, answered: true, saved: false, unsaved: true });
    // A result that failed to save leaves it open; one that saved closes it.
    expect(sessionIn([...answered, msg('assistant', { tools: [{ name: 'record_session', ok: false }] })], NOW).unsaved).toBe(true);
    expect(sessionIn([...answered, msg('assistant', saved)], NOW)).toMatchObject({ saved: true, unsaved: false });
    // Talking on after it was saved leaves it saved: nothing to end.
    expect(sessionIn([...answered, msg('assistant', saved), msg('user'), msg('assistant')], NOW)).toMatchObject({ saved: true, unsaved: false });
    // The next session of the same chat starts clean.
    expect(sessionIn([...answered, msg('assistant', saved), msg('event', { mode: 'review' }), msg('assistant')], NOW)).toMatchObject({ began: true, answered: false, saved: false, unsaved: false });
  });

  it('a result undone since leaves the session unsaved; a stop ends it for good', () => {
    const answered = [msg('event', { mode: 'learn' }), msg('assistant'), msg('user'), msg('assistant')];
    // Undo on the result's toast: End saves it again (S-330).
    expect(sessionIn([...answered, msg('assistant', { tools: [{ name: 'record_session', ok: true, undone: true }] })], NOW)).toMatchObject({ saved: false, unsaved: true });
    // The stop button is final (the owner, 2026-12-09): no End, nothing for a walk to write up.
    expect(sessionIn([...answered, msg('event', { stopped: true })], NOW)).toMatchObject({ began: false, unsaved: false });
    expect(sessionIn([...answered, msg('event', { stopped: true }), msg('user'), msg('assistant')], NOW)).toMatchObject({ began: false, unsaved: false });
  });

  it('an old conversation is not a session to end: six hours after its last message', () => {
    const old = [msg('event', { mode: 'learn' }, 600), msg('assistant', {}, 600), msg('user', {}, 590), msg('assistant', {}, SESSION_KEPT_MS / 60_000 + 1)];
    expect(sessionIn(old, NOW)).toMatchObject({ began: true, answered: true, saved: false, unsaved: false });
    // Going on in it makes it one again; a message just sent has no time yet.
    expect(sessionIn([...old, msg('user', {}, 0)], NOW).unsaved).toBe(true);
    expect(sessionIn([...old, { ...msg('user'), createdAt: '' }], NOW).unsaved).toBe(true);
  });
});

describe('the level a session result leaves', () => {
  it('is the level reached, or the level held when the result was too little to tell', () => {
    expect(levelLeft({ levelAfter: 3 }, 1)).toBe(3);
    expect(levelLeft({ untested: true, levelAfter: 3 }, 1)).toBe(1);
  });
});
