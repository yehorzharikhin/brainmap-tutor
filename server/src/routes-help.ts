import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ChatTutor } from './ai/chat';
import type { BrainConfig } from './config';
import * as t from './db/schema';
import type { Store } from './store';

/**
 * Help that stays on this computer (6B-4): diagnostics to copy when something
 * goes wrong (S-122), feedback saved as a local file with a ready GitHub issue
 * draft (nothing is sent by Brain), and what changed in the last update
 * (S-123, from CHANGELOG.md).
 */

export interface Diagnostics {
  version: string | null;
  node: string;
  os: string;
  demo: boolean;
  ai: { provider: string | null; connected: boolean; models: { strong: string | null; light: string | null }; customAddress: boolean };
  map: { topics: number; clusters: number; domains: number; courses: number; sessions: number; own: boolean };
  dbBytes: number | null;
  /** The last server errors: when, where, what. No request bodies, no learner text. */
  errors: { at: string; route: string; message: string }[];
}

/** The first entry of CHANGELOG.md: its heading and bullet lines. */
export function latestChanges(markdown: string): { id: string; title: string; items: string[] } | null {
  const start = markdown.search(/^## /m);
  if (start < 0) return null;
  const rest = markdown.slice(start);
  const end = rest.slice(3).search(/^## /m);
  const section = end < 0 ? rest : rest.slice(0, end + 3);
  const [head, ...lines] = section.split('\n');
  const title = head!.replace(/^##\s*/, '').trim();
  const items: string[] = [];
  for (const line of lines) {
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet) items.push(bullet[1]!.trim());
    // A bullet that runs over several lines is one item.
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
  }
  // The app shows the lines as plain text: Markdown's marks for code and bold would stand there as typed.
  const plain = (s: string) => s.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');
  return title ? { id: title.slice(0, 60), title, items: items.slice(0, 12).map(plain) } : null;
}

/** Diagnostics as the text block that is copied or written into feedback. */
export function diagnosticsText(d: Diagnostics, browser?: string): string {
  return [
    `Brain ${d.version ?? 'unknown version'}${d.demo ? ' (demo data)' : ''}`,
    `Node ${d.node} on ${d.os}`,
    ...(browser ? [`Browser: ${browser.slice(0, 200)}`] : []),
    `AI: ${d.ai.provider ?? 'none'}${d.ai.connected ? ', connected' : ', not connected'}${d.ai.customAddress ? ', custom address' : ''}; models ${d.ai.models.strong ?? '-'} / ${d.ai.models.light ?? '-'}`,
    `Map: ${d.map.topics} topics, ${d.map.clusters} clusters, ${d.map.domains} domains, ${d.map.courses} courses, ${d.map.sessions} sessions${d.map.own ? ', own map' : ''}`,
    ...(d.dbBytes !== null ? [`Database: ${(d.dbBytes / 1_048_576).toFixed(1)} MB`] : []),
    d.errors.length ? `Last errors:\n${d.errors.map((e) => `- ${e.at} ${e.route}: ${e.message}`).join('\n')}` : 'No server errors since Brain started.',
  ].join('\n');
}

interface Deps {
  store: Store;
  chat: ChatTutor;
  config: BrainConfig;
  origin: () => string;
  /** Given only by the learner's launcher (scripts/brain.ts): this is a real learner's Brain (ADR 0028). */
  learnerRun?: boolean;
  /** Tests only: a stand-in form link, the function that would post to it, and the environment the guard reads. */
  feedback?: FeedbackStub;
}

export interface FeedbackStub {
  form?: string;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/** Marks of a test, CI, a browser test or a scripted run. Any of them set (and not "0" or "false") keeps the form shut. */
const NOT_A_LEARNER = ['CI', 'GITHUB_ACTIONS', 'CONTINUOUS_INTEGRATION', 'VITEST', 'VITEST_WORKER_ID', 'JEST_WORKER_ID', 'TEST_WORKER_INDEX', 'PLAYWRIGHT_TEST_BASE_URL', 'BRAIN_TEST_ROUTES', 'BRAIN_NO_FEEDBACK_FORM', 'BRAIN_FORM_TRIPWIRE'];

/**
 * ADR 0028: the form is reached only from a real learner's Brain, positively: started by the learner's launcher, on
 * the learner's own data (not the demo, not the sandbox), with no mark of a test, CI or scripted run. Returns why
 * this Brain must not send, or null when it may.
 */
export function formShut(run: { learnerRun: boolean; demo: boolean; learner: string }, env: NodeJS.ProcessEnv): string | null {
  if (!run.learnerRun) return 'not started by the learner’s launcher';
  if (run.demo) return 'demo data';
  if (run.learner === 'sandbox') return 'the sandbox';
  const mark = NOT_A_LEARNER.find((k) => env[k] !== undefined && !['', '0', 'false'].includes(String(env[k]).toLowerCase()));
  if (mark) return `${mark} is set: a test, CI or scripted run`;
  if (env.NODE_ENV === 'test') return 'NODE_ENV is test';
  return null;
}

/** A browser driven by a program (Playwright, Puppeteer, headless Chrome), not a learner at the keyboard. */
export const automatedBrowser = (browser: string | undefined, webdriver: boolean | undefined): boolean => webdriver === true || /headless/i.test(browser ?? '');

/**
 * The one place that posts to the form. With the form shut it makes no request at all and says why (`notSent`);
 * otherwise `sent` is whether the form took it.
 */
export async function postToForm(form: { url: string; body: URLSearchParams }, shut: string | null, send: typeof fetch = fetch): Promise<{ sent: boolean | null; notSent: string | null }> {
  if (shut) return { sent: null, notSent: shut };
  try {
    const res = await send(form.url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.body.toString(), signal: AbortSignal.timeout(12_000) });
    return { sent: res.ok, notSent: null };
  } catch {
    return { sent: false, notSent: null };
  }
}

/**
 * S-214: feedback that reaches the author. `feedback.json` in the data folder (`BRAIN_PRIVATE_DIR`; S-316: the author's, never in the code) holds one link: a Google Form's
 * pre-filled link, made with the word FEEDBACK typed into the question for the message and, if the form has a second
 * question, DETAILS typed into that one (Forms: the three dots, "Get pre-filled link"). From it comes where to post and
 * which fields to fill. Returns null when no usable link is set.
 */
export function formRequest(link: string, text: string, details: string): { url: string; body: URLSearchParams } | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  const m = /^(\/forms\/(?:u\/\d+\/)?d\/e\/[\w-]+)\/viewform/.exec(url.pathname);
  if (url.host !== 'docs.google.com' || !m) return null;
  const entries = [...url.searchParams].filter(([k]) => /^entry\.\d+$/.test(k));
  const main = entries.find(([, v]) => /feedback/i.test(v)) ?? entries[0];
  if (!main) return null;
  const extra = entries.find(([k, v]) => k !== main[0] && /details/i.test(v)) ?? entries.find(([k]) => k !== main[0]);
  const body = new URLSearchParams();
  body.set(main[0], extra || !details ? text : `${text}\n\n---\n${details}`.slice(0, 9000));
  if (extra && details) body.set(extra[0], details.slice(0, 9000));
  return { url: `https://docs.google.com${m[1]}/formResponse`, body };
}

export function registerHelpRoutes(app: FastifyInstance, { store, chat, config, origin, learnerRun, feedback }: Deps): void {
  const git = (args: string[]) => new Promise<string | null>((resolve) => execFile('git', args, { cwd: config.repoRoot, timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout.trim())));
  let version: string | null = null;
  let repo: string | null = null;
  void git(['rev-parse', '--short', 'HEAD']).then((v) => (version = v));
  // The GitHub project, from the checkout's own remote: where an issue draft opens.
  void git(['remote', 'get-url', 'origin']).then((url) => {
    const m = url ? /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(url) : null;
    repo = m ? `${m[1]}/${m[2]}` : null;
  });

  // The last ten server errors, for diagnostics. Messages only.
  const errors: Diagnostics['errors'] = [];
  app.addHook('onError', async (request, _reply, error) => {
    errors.push({ at: new Date().toISOString(), route: `${request.method} ${request.routeOptions?.url ?? request.url.split('?')[0]}`, message: String(error.message).slice(0, 200) });
    if (errors.length > 10) errors.shift();
  });

  const diagnostics = async (): Promise<Diagnostics> => {
    const graph = store.graph();
    const ai = await chat.providersView().catch(() => null);
    let dbBytes: number | null = null;
    try {
      dbBytes = statSync(config.dbPath).size;
    } catch {
      // In memory, or not there yet.
    }
    const settings = chat.settings();
    const shown = ai?.providers.find((p) => p.id === settings.provider)?.models;
    return {
      version,
      node: process.version,
      os: `${platform()} ${release()} ${arch()}`,
      demo: config.demo,
      ai: { provider: settings.provider ?? null, connected: Boolean(ai?.connected), models: { strong: shown?.strong ?? null, light: shown?.light ?? null }, customAddress: Boolean(settings.baseUrl) },
      map: {
        topics: graph.topics.length,
        clusters: graph.clusters.length,
        domains: graph.domains.length,
        courses: store.db.select({ id: t.courses.id }).from(t.courses).all().length,
        sessions: store.db.select({ id: t.sessions.id }).from(t.sessions).all().length,
        own: origin() === 'own',
      },
      dbBytes,
      errors: [...errors],
    };
  };

  app.get('/api/diagnostics', async () => {
    const d = await diagnostics();
    return { ...d, text: diagnosticsText(d) };
  });

  // ADR 0028: the form is for real learners only, and the guard comes before any link, stand-ins included.
  const shut = (): string | null => formShut({ learnerRun: learnerRun === true, demo: config.demo, learner: config.learner }, feedback?.env ?? process.env);
  const formLink = (): string => {
    if (shut()) return '';
    if (feedback?.form !== undefined) return feedback.form;
    try {
      // S-316: the author's own form link lives in their data folder, never in the public code.
      if (!config.privateDir) return '';
      return String((JSON.parse(readFileSync(join(config.privateDir, 'feedback.json'), 'utf8')) as { form?: unknown }).form ?? '').trim();
    } catch {
      return '';
    }
  };
  // Whether Send delivers it to the author (a form link is set), or only keeps it here.
  app.get('/api/feedback/config', async () => ({ canSend: formRequest(formLink(), 'x', '') !== null }));

  /** A picture of six megabytes, as base64. */
  const PICTURE_CHARS = 8_000_000;
  const FeedbackBody = z.object({
    text: z.string().trim().min(1).max(8000),
    page: z.string().max(200).optional(),
    browser: z.string().max(400).optional(),
    /** `navigator.webdriver`: the browser is driven by a program. */
    webdriver: z.boolean().optional(),
    diagnostics: z.boolean().default(true),
    /** A picture the learner attached (a screenshot), as base64. */
    screenshot: z.object({ mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), data: z.string().max(PICTURE_CHARS) }).optional(),
  });

  /** Feedback is written to a file next to the learner's data. Brain sends nothing anywhere; the issue link only opens a draft in the browser. */
  // The body may hold a picture: the server's usual megabyte refused one of 0.75 MB and up with 'Payload Too Large'.
  app.post('/api/feedback', { bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    const body = FeedbackBody.safeParse(request.body);
    if (!body.success) {
      const picture = body.error.issues.some((i) => i.path[0] === 'screenshot');
      return reply.code(400).send({ error: picture ? 'That picture is too large to keep with the feedback (6 MB at most), or not a PNG, JPEG, GIF or WebP.' : 'Write a few words first.' });
    }
    const dir = join(config.demo || !config.dataDir ? dirname(config.dbPath) : config.dataDir, 'feedback');
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const diag = body.data.diagnostics ? diagnosticsText(await diagnostics(), body.data.browser) : null;
    let picture: string | null = null;
    if (body.data.screenshot) {
      picture = `${stamp}.${body.data.screenshot.mime.split('/')[1]}`;
      writeFileSync(join(dir, picture), Buffer.from(body.data.screenshot.data, 'base64'));
    }
    const file = join(dir, `${stamp}.md`);
    const markdown = [`# Feedback, ${stamp.slice(0, 10)}`, '', body.data.text, '', ...(body.data.page ? [`Page: ${body.data.page}`, ''] : []), ...(picture ? [`![screenshot](${picture})`, ''] : []), ...(diag ? ['## Diagnostics', '', '```', diag, '```', ''] : [])].join('\n');
    writeFileSync(file, markdown);
    // A draft only: the learner reads it on GitHub and decides whether to submit. The picture is not uploaded.
    const title = body.data.text.split('\n')[0]!.slice(0, 80);
    const issueBody = [body.data.text, ...(body.data.page ? ['', `Page: ${body.data.page}`] : []), ...(picture ? ['', '(A screenshot was saved with the feedback; drag it in here if it helps.)'] : []), ...(diag ? ['', '<details><summary>Diagnostics</summary>', '', '```', diag, '```', '', '</details>'] : [])].join('\n').slice(0, 6000);
    const issueUrl = repo ? `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(issueBody)}` : null;
    // S-214: with a form set, the words (and the diagnostics, when included) go to the author; the picture stays here.
    // ADR 0028: nothing goes from a test, CI, a script or a browser driven by a program; `notSent` says why.
    const form = formRequest(formLink(), body.data.text, [body.data.page ? `Page: ${body.data.page}` : '', diag ?? ''].filter(Boolean).join('\n'));
    const why = shut() ?? (automatedBrowser(body.data.browser, body.data.webdriver) ? 'a browser driven by a program' : null);
    const { sent, notSent } = form ? await postToForm(form, why, feedback?.fetch) : { sent: null, notSent: why };
    return { ok: true, file, picture: picture ? join(dir, picture) : null, issueUrl, sent, notSent };
  });

  app.get('/api/whats-new', async () => {
    const file = join(config.repoRoot, 'CHANGELOG.md');
    const latest = existsSync(file) ? latestChanges(readFileSync(file, 'utf8')) : null;
    // A learner with no sessions yet has nothing to compare with: nothing is "new" to them.
    const fresh = store.db.select({ id: t.sessions.id }).from(t.sessions).limit(1).all().length === 0;
    return { latest, fresh, version };
  });
}
