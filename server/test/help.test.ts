import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { buildServer, type BrainServer } from '../src/index';
import { isFormHost, takeFormHits } from '../../scripts/form-tripwire.mjs';
import { automatedBrowser, diagnosticsText, formRequest, formShut, latestChanges, postToForm } from '../src/routes-help';

const STAND_IN = 'https://docs.google.com/forms/d/e/STAND-IN-FORM/viewform?usp=pp_url&entry.1=FEEDBACK&entry.2=DETAILS';

let dir: string;
let server: BrainServer;
const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await server.app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-help-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the example map a newcomer can look at (S-205; Phase 9)', () => {
  it('is the public seed as a made-up student knows it, has the shape of the real map and Today, and never touches the learner', async () => {
    const before = (await call('GET', '/api/graph')).body.topics.length;
    const { body: graph } = await call('GET', '/api/sample/graph');
    expect(graph.topics.length).toBeGreaterThan(500);
    expect(graph.domains.map((d: { id: string }) => d.id).sort()).toEqual(['ai', 'business', 'cs', 'economics', 'engineering', 'human', 'life', 'math', 'science']);
    expect(graph.topics.every((x: { id: string }) => graph.mastery[x.id])).toBe(true);
    // Some of it known, so the land stands.
    expect(Object.values(graph.mastery as Record<string, { level: number }>).filter((m) => m.level >= 2).length).toBeGreaterThan(20);
    expect(Object.keys(graph.frontier).length).toBeGreaterThan(5);
    expect(graph).toMatchObject({ courses: [], steps: {}, gaps: {} });
    const { body: today } = await call('GET', '/api/sample/today');
    expect(today.items.length).toBeGreaterThan(0);
    expect(today.time.days).toHaveLength(7);
    expect(today.streak).toBeGreaterThan(0);
    const real = (await call('GET', '/api/graph')).body;
    expect(real.topics.length).toBe(before);
    expect(real.topics.length).toBe(before);
  }, 20_000); // The whole seed is read and laid out: 3-4 s alone, longer beside the other packages' tests.
});

describe('feedback that reaches the author (S-214)', () => {
  it('reads where to post and which fields to fill from a Google Form pre-filled link', () => {
    const two = formRequest('https://docs.google.com/forms/d/e/1FAIpQLSabc_DEF-123/viewform?usp=pp_url&entry.111=FEEDBACK&entry.222=DETAILS', 'The map jumps', 'Version 1');
    expect(two?.url).toBe('https://docs.google.com/forms/d/e/1FAIpQLSabc_DEF-123/formResponse');
    expect(Object.fromEntries(two!.body)).toEqual({ 'entry.111': 'The map jumps', 'entry.222': 'Version 1' });
    const one = formRequest('https://docs.google.com/forms/d/e/1FAIpQLSabc/viewform?usp=pp_url&entry.9=FEEDBACK', 'Hello', 'Version 1');
    expect(one!.body.get('entry.9')).toBe('Hello\n\n---\nVersion 1');
    expect(formRequest('', 'x', '')).toBeNull();
    expect(formRequest('https://example.com/forms/d/e/abc/viewform?entry.1=FEEDBACK', 'x', '')).toBeNull();
    expect(formRequest('https://docs.google.com/forms/d/e/abc/viewform', 'x', '')).toBeNull();
  });

  it('a demo or a test run never posts to the form, whatever feedback.json holds', async () => {
    expect((await call('GET', '/api/feedback/config')).body).toEqual({ canSend: false });
    const { body } = await call('POST', '/api/feedback', { text: 'Only kept here.' });
    expect(body.sent).toBeNull();
    expect(body.notSent).toBe('not started by the learner’s launcher');
  });
});

/** ADR 0028: the form is reached only from a real learner's Brain; tests, CI and scripts never reach it. */
describe('the form is shut to tests, CI and scripts (ADR 0028)', () => {
  const learner = { learnerRun: true, demo: false, learner: 'main' };

  it('opens only for a real learner run: the launcher, own data, no mark of a test or CI', () => {
    expect(formShut(learner, {})).toBeNull();
    expect(formShut(learner, { HOME: '/home/x', PORT: '4747', CLAUDECODE: '1', CI: 'false', VITEST: '' })).toBeNull();
    expect(formShut({ ...learner, learnerRun: false }, {})).toMatch(/launcher/);
    expect(formShut({ ...learner, demo: true }, {})).toBe('demo data');
    expect(formShut({ ...learner, learner: 'sandbox' }, {})).toBe('the sandbox');
    for (const mark of ['CI', 'GITHUB_ACTIONS', 'VITEST', 'VITEST_WORKER_ID', 'JEST_WORKER_ID', 'TEST_WORKER_INDEX', 'PLAYWRIGHT_TEST_BASE_URL', 'BRAIN_TEST_ROUTES', 'BRAIN_NO_FEEDBACK_FORM', 'BRAIN_FORM_TRIPWIRE']) {
      expect(formShut(learner, { [mark]: '1' })).toContain(mark);
    }
    expect(formShut(learner, { NODE_ENV: 'test' })).toBe('NODE_ENV is test');
    // This very run: vitest and the tripwire are both in the environment.
    expect(formShut(learner, process.env)).not.toBeNull();
    expect(automatedBrowser('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/159.0 Safari/537.36', false)).toBe(true);
    expect(automatedBrowser('Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0 Safari/537.36', true)).toBe(true);
    expect(automatedBrowser('Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0 Safari/537.36', false)).toBe(false);
  });

  it('shut, the sender makes no request at all and says why', async () => {
    const calls: string[] = [];
    const spy = (async (url: unknown) => (calls.push(String(url)), new Response('ok'))) as typeof fetch;
    const form = formRequest(STAND_IN, 'x', 'y')!;
    expect(await postToForm(form, formShut(learner, { CI: 'true' }), spy)).toEqual({ sent: null, notSent: 'CI is set: a test, CI or scripted run' });
    expect(calls).toEqual([]);
    expect(await postToForm(form, null, spy)).toEqual({ sent: true, notSent: null });
    expect(calls).toEqual(['https://docs.google.com/forms/d/e/STAND-IN-FORM/formResponse']);
  });

  it("a real learner's Brain builds the right request (a stand-in link and post); CI, tests and driven browsers send nothing", async () => {
    const posted: { url: string; body: string }[] = [];
    const stub = (async (url: unknown, init?: { body?: unknown }) => {
      posted.push({ url: String(url), body: String(init?.body ?? '') });
      return new Response('ok');
    }) as typeof fetch;
    const other = mkdtempSync(join(tmpdir(), 'brain-form-'));
    mkdirSync(join(other, 'private'));
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries({ BRAIN_PRIVATE_DIR: join(other, 'private'), BRAIN_MAP: 'own', BRAIN_NO_SNAPSHOT: '1', BRAIN_NO_GIT: '1', BRAIN_NO_UPDATE_CHECK: '1', BRAIN_DEMO: undefined, BRAIN_LEARNER: undefined })) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    // The environment the guard reads: a learner's own (nothing marked) first, then a CI run's.
    const env: NodeJS.ProcessEnv = {};
    const real = await buildServer({ learnerRun: true, providers: [scriptedProvider()], feedback: { form: STAND_IN, fetch: stub, env } });
    const send = async (payload: object) => (await real.app.inject({ method: 'POST', url: '/api/feedback', payload })).json();
    try {
      expect(real.config.demo).toBe(false);
      expect((await real.app.inject({ url: '/api/feedback/config' })).json()).toEqual({ canSend: true });
      expect(await send({ text: 'A stand-in message', page: '/graph', browser: 'Firefox 140', diagnostics: true })).toMatchObject({ sent: true, notSent: null });
      expect(posted).toHaveLength(1);
      expect(posted[0]!.url).toBe('https://docs.google.com/forms/d/e/STAND-IN-FORM/formResponse');
      const sent = new URLSearchParams(posted[0]!.body);
      expect(sent.get('entry.1')).toBe('A stand-in message');
      expect(sent.get('entry.2')).toContain('Page: /graph');
      expect(sent.get('entry.2')).toContain('Browser: Firefox 140');
      // A browser driven by a program, on that same Brain: kept here only.
      expect(await send({ text: 'From Playwright', webdriver: true })).toMatchObject({ sent: null, notSent: 'a browser driven by a program' });
      expect(await send({ text: 'From a headless browser', browser: 'Mozilla/5.0 HeadlessChrome/159.0' })).toMatchObject({ sent: null, notSent: 'a browser driven by a program' });
      for (const mark of ['CI', 'GITHUB_ACTIONS', 'VITEST']) {
        env[mark] = 'true';
        expect((await real.app.inject({ url: '/api/feedback/config' })).json()).toEqual({ canSend: false });
        expect(await send({ text: `On ${mark}` })).toMatchObject({ sent: null, notSent: `${mark} is set: a test, CI or scripted run` });
        delete env[mark];
      }
      expect(posted).toHaveLength(1);
    } finally {
      await real.close();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(other, { recursive: true, force: true });
    }
    // A second whole server is built here: on a busy machine that alone can take more than the default 5 s.
  }, 20_000);

  it("the tripwire stops any request to the form's hosts in tests, and the test sees it", async () => {
    expect(['docs.google.com', 'DOCS.google.com.', 'forms.gle', 'x.forms.gle', 'goo.gl'].every(isFormHost)).toBe(true);
    expect(['google.com', 'notdocs.google.com.evil', 'example.com', '127.0.0.1'].some(isFormHost)).toBe(false);
    expect(process.env.BRAIN_FORM_TRIPWIRE).toBe('1');
    expect(process.env.NODE_OPTIONS).toContain('form-tripwire.mjs');
    // A made-up sub-domain: should the tripwire ever fail, this ends in a DNS error, never at a form.
    await expect(fetch('https://tripwire-check.docs.google.com/forms/d/e/NONE/formResponse', { method: 'POST' })).rejects.toThrow(/FORM TRIPWIRE/);
    const hits = takeFormHits();
    expect(hits).toHaveLength(1);
    expect(takeFormHits()).toEqual([]);
  });
});

describe('help that stays on this computer (S-122, S-123)', () => {
  it('diagnostics say what runs, never keys or learner text', async () => {
    const { body } = await call('GET', '/api/diagnostics');
    expect(body.node).toBe(process.version);
    expect(body.map.topics).toBeGreaterThan(100);
    expect(body.ai).toMatchObject({ customAddress: false });
    expect(body.text).toContain('Map: ');
    expect(body.text).toContain('No server errors since Brain started.');
    expect(JSON.stringify(body)).not.toMatch(/sk-|api[_-]?key/i);
  });

  it('feedback is written to a local file with a picture and diagnostics; nothing is sent', async () => {
    expect((await call('POST', '/api/feedback', { text: '' })).status).toBe(400);
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const { body } = await call('POST', '/api/feedback', { text: 'The map jumps when I zoom.\nSecond line.', page: '/graph', browser: 'TestBrowser 1.0', screenshot: { mime: 'image/png', data: png } });
    expect(body.ok).toBe(true);
    expect(body.file.startsWith(join(dir, 'feedback'))).toBe(true);
    const written = readFileSync(body.file, 'utf8');
    expect(written).toContain('The map jumps when I zoom.');
    expect(written).toContain('Page: /graph');
    expect(written).toContain('Browser: TestBrowser 1.0');
    expect(written).toMatch(/!\[screenshot\]\(.+\.png\)/);
    expect(existsSync(body.picture)).toBe(true);
    // The issue draft, when the checkout has a GitHub remote: a link to open, with the first line as its title.
    if (body.issueUrl) {
      expect(body.issueUrl).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/new\?title=The%20map%20jumps/);
      expect(decodeURIComponent(body.issueUrl)).toContain('Diagnostics');
    }
    // A real screenshot is a megabyte or two (the server's usual limit for a request refused it), and may be a GIF.
    const large = await call('POST', '/api/feedback', { text: 'With a large picture.', screenshot: { mime: 'image/gif', data: Buffer.alloc(2 * 1024 * 1024, 7).toString('base64') } });
    expect(large.status).toBe(200);
    expect(statSync(large.body.picture).size).toBe(2 * 1024 * 1024);
    expect(large.body.picture.endsWith('.gif')).toBe(true);
    // Past six megabytes it is refused in words that say why.
    const huge = await call('POST', '/api/feedback', { text: 'Too large.', screenshot: { mime: 'image/png', data: 'A'.repeat(8_000_001) } });
    expect(huge.status).toBe(400);
    expect(huge.body.error).toContain('too large');
    const plain = (await call('POST', '/api/feedback', { text: 'No diagnostics please', diagnostics: false })).body;
    expect(readFileSync(plain.file, 'utf8')).not.toContain('## Diagnostics');
  });

  it("what's new is the first entry of the changelog; a learner without sessions is not shown it", async () => {
    expect(latestChanges('# Log\n\nIntro.\n\n## 2026-12 · Next\n\n- One thing.\n- Another.\n\n## 2026-11 · Before\n\n- Old.')).toEqual({ id: '2026-12 · Next', title: '2026-12 · Next', items: ['One thing.', 'Another.'] });
    expect(latestChanges('no headings')).toBeNull();
    // A bullet over two lines is one item, and Markdown's marks do not reach the app, which shows plain text.
    expect(latestChanges('## Next\n\n- Run `brain usage` to see\n  **your** use.\n- Second.')?.items).toEqual(['Run brain usage to see your use.', 'Second.']);
    const { body } = await call('GET', '/api/whats-new');
    expect(body.latest.items.length).toBeGreaterThan(0);
    expect(typeof body.fresh).toBe('boolean');
  });

  it('diagnostics read as plain lines', () => {
    const text = diagnosticsText({ version: 'abc1234', node: 'v22.0.0', os: 'linux 6 x64', demo: false, ai: { provider: 'openai', connected: true, models: { strong: 'gpt-x', light: 'gpt-y' }, customAddress: true }, map: { topics: 3, clusters: 2, domains: 1, courses: 0, sessions: 5, own: true }, dbBytes: 2_097_152, errors: [{ at: '2026-11-28T10:00:00.000Z', route: 'GET /api/x', message: 'boom' }] }, 'Firefox');
    expect(text).toContain('Brain abc1234');
    expect(text).toContain('AI: openai, connected, custom address; models gpt-x / gpt-y');
    expect(text).toContain('Database: 2.0 MB');
    expect(text).toContain('- 2026-11-28T10:00:00.000Z GET /api/x: boom');
  });
});
