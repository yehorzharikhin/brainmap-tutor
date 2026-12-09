import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src';
import { scriptedProvider } from '../src/ai/providers/scripted';
import type { ChatRequest, Provider } from '../src/ai/types';
import * as schema from '../src/db/schema';

/**
 * S-294: the token budget, locked in. The same scripted sessions run in each
 * learning mode on the scripted model, and every tutor request's size is
 * counted (instructions, context, summary, history and the message, at about
 * four characters a token: what a provider reads per turn, cached or not). The
 * test fails when a mode's total rises more than 10% over the numbers kept in
 * `token-budget.json`; after a deliberate change, write new numbers with
 * `BRAIN_UPDATE_TOKEN_BUDGET=1 pnpm vitest run server/test/token-budget.test.ts`.
 *
 * Size is half of the cost. A token a provider reads back from its cache costs
 * a tenth or less of one it has to take in again, and it reads back only what
 * begins exactly like the request before. So the second test checks the order
 * itself: every turn of a session starts with the whole of the turn before it
 * (the same tools, prompt, context and summary, the past messages as sent).
 */
const BUDGET_FILE = join(import.meta.dirname, 'token-budget.json');
const MODES = ['efficient', 'balanced', 'max'] as const;
const SESSIONS: { topicId: string; mode: string; says: string[] }[] = [
  { topicId: 'gradient-descent', mode: 'learn', says: ['It moves against the slope, roughly.', 'A bigger rate always converges faster, so I would pick the largest.', 'Why the negative gradient?', 'show me a picture of the steps', 'It overshoots and bounces.', 'I think I have got it.'] },
  { topicId: 'binary-search-technique', mode: 'quiz', says: ['O(log n).', 'while lo < hi with hi = n - 1', 'lo = mid + 1'] },
  { topicId: 'conditional-probability-bayes', mode: 'review', says: ['P(A|B) = P(A and B) / P(B).', 'It is P(B|A).', 'Oh, the base rate matters.'] },
];

function counting(): { provider: Provider; sent: () => number } {
  const real = scriptedProvider();
  let chars = 0;
  const provider: Provider = {
    ...real,
    async *chat(request: ChatRequest, settings) {
      if (request.thread) chars += request.system.length + request.context.length + (request.summary?.length ?? 0) + request.history.reduce((n, m) => n + m.content.length, 0) + request.user.length;
      yield* real.chat(request, settings);
    },
  };
  return { provider, sent: () => Math.round(chars / 4) };
}

async function tokensFor(mode: (typeof MODES)[number]): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'brain-token-budget-'));
  const { provider, sent } = counting();
  const server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [provider] });
  try {
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: provider.id } });
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: mode } });
    server.chat.random = () => 0.99;
    for (const s of SESSIONS) {
      const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: s.topicId } })).json() as { id: string };
      const turn = (payload: object) => server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload });
      await turn({ mode: s.mode });
      for (const text of s.says) await turn({ text });
      await turn({ end: true });
      await server.chat.summarizing.get(id);
    }
    return sent();
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A tutor request as the parts a provider caches, in the order it caches them. */
const partsOf = (r: ChatRequest) => [JSON.stringify(r.tools.map((tool) => tool.name)), r.system, r.context, r.summary ?? '', ...r.history.map((m) => `${m.role}: ${m.content}`)];

type Says = string | { text: string; attachments: { kind: 'text'; name: string; text: string }[] };
const SHEET = Array.from({ length: 12 }, (_, i) => `Problem ${i + 1}. ${'Find the index of the first value not below the target, and say why the loop ends. '.repeat(6)}`).join('\n');
/** What the size test never met: a topic in a course (its turns offer a tool), a document attached mid-session, a second session in the same chat. */
const CHATS: { topicId: string; course?: boolean; sessions: { mode: string; says: Says[] }[] }[] = [
  {
    topicId: 'gradient-descent',
    sessions: [
      { mode: 'learn', says: ['It moves against the slope, roughly.', 'softmax turns the scores into weights, I think.', 'And softmax again: why the exponent?', 'show me a picture of the steps'] },
      { mode: 'review', says: ['The step is the rate times the negative gradient.', 'It overshoots when the rate is too large.'] },
    ],
  },
  { topicId: 'binary-search-technique', course: true, sessions: [{ mode: 'quiz', says: ['O(log n).', { text: 'Here is my problem sheet.', attachments: [{ kind: 'text', name: 'sheet.md', text: SHEET }] }, 'Now problem 9.'] }] },
];

describe('token budget (S-294)', () => {
  it.each(MODES)('%s: every turn of a session starts with the whole of the turn before it, so a provider reads it from its cache', async (mode) => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-token-prefix-'));
    const real = scriptedProvider();
    const sent: ChatRequest[] = [];
    const provider: Provider = {
      ...real,
      async *chat(request: ChatRequest, settings) {
        if (request.thread) sent.push(request);
        yield* real.chat(request, settings);
      },
    };
    const server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [provider] });
    try {
      await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: provider.id } });
      await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: mode } });
      server.chat.random = () => 0.99;
      for (const chat of CHATS) {
        if (chat.course) {
          server.store.db.insert(schema.courses).values({ id: 'course-1', title: 'Algorithms', createdAt: new Date().toISOString() }).run();
          server.store.db.insert(schema.courseTopics).values({ courseId: 'course-1', topicId: chat.topicId }).run();
        }
        const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: chat.topicId } })).json() as { id: string };
        const turn = async (payload: object) => expect((await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload })).statusCode).toBe(200);
        for (const session of chat.sessions) {
          const first = sent.length;
          await turn({ mode: session.mode });
          for (const says of session.says) await turn(typeof says === 'string' ? { text: says } : says);
          await turn({ end: true });
          await server.chat.summarizing.get(id);
          const turns = sent.slice(first);
          expect(turns).toHaveLength(session.says.length + 2);
          for (let i = 1; i < turns.length; i++) {
            const before = [...partsOf(turns[i - 1]!), `user: ${turns[i - 1]!.user}`];
            expect(partsOf(turns[i]!).slice(0, before.length), `${chat.topicId}, ${session.mode}, turn ${i + 1} of ${turns.length}`).toEqual(before);
          }
          // A topic in a course offers its lookup on every turn, the end turn too; another topic offers none.
          expect(new Set(turns.map((r) => r.tools.map((tool) => tool.name).join()))).toEqual(new Set([chat.course ? 'get_course_materials' : '']));
          // The attached sheet is still whole two turns later.
          if (chat.course) expect(turns.at(-1)!.history.some((m) => m.role === 'user' && m.content.includes('Problem 12.') && m.content.includes('[End of sheet.md]'))).toBe(true);
        }
      }
      // A kind's shape travels with the first message that names it, not with every later one.
      const withShape = sent.flatMap((r) => [r.user]).filter((text) => /If you draw it: Visual shapes for this topic:\n- matrix-view: /.test(text));
      expect(withShape.length).toBeLessThanOrEqual(1);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);


  it('no learning mode sends more than 10% over its kept budget', async () => {
    const now = Object.fromEntries(await Promise.all(MODES.map(async (m) => [m, await tokensFor(m)] as const))) as Record<(typeof MODES)[number], number>;
    if (process.env.BRAIN_UPDATE_TOKEN_BUDGET === '1' || !existsSync(BUDGET_FILE)) writeFileSync(BUDGET_FILE, `${JSON.stringify(now, null, 1)}\n`);
    const kept = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as Record<string, number>;
    for (const m of MODES) expect(now[m], `${m}: ${now[m]} tokens against a budget of ${kept[m]}`).toBeLessThanOrEqual(Math.round(kept[m]! * 1.1));
  }, 120_000);
});
