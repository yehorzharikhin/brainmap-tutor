import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src';
import { scriptedProvider } from '../src/ai/providers/scripted';
import type { ChatRequest, Provider } from '../src/ai/types';

/**
 * S-294: the token budget, locked in. The same scripted sessions run in each
 * learning mode on the scripted model, and every tutor request's size is
 * counted (instructions, context, summary, history and the message, at about
 * four characters a token: what a provider reads per turn, cached or not). The
 * test fails when a mode's total rises more than 10% over the numbers kept in
 * `token-budget.json`; after a deliberate change, write new numbers with
 * `BRAIN_UPDATE_TOKEN_BUDGET=1 pnpm vitest run server/test/token-budget.test.ts`.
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

describe('token budget (S-294)', () => {
  it('no learning mode sends more than 10% over its kept budget', async () => {
    const now = Object.fromEntries(await Promise.all(MODES.map(async (m) => [m, await tokensFor(m)] as const))) as Record<(typeof MODES)[number], number>;
    if (process.env.BRAIN_UPDATE_TOKEN_BUDGET === '1' || !existsSync(BUDGET_FILE)) writeFileSync(BUDGET_FILE, `${JSON.stringify(now, null, 1)}\n`);
    const kept = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as Record<string, number>;
    for (const m of MODES) expect(now[m], `${m}: ${now[m]} tokens against a budget of ${kept[m]}`).toBeLessThanOrEqual(Math.round(kept[m]! * 1.1));
  }, 120_000);
});
