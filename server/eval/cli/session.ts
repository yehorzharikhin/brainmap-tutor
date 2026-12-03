/**
 * The fixed Brain session the CLI measurements run (S-290): real turns on a
 * fresh demo database through `buildServer`, with the learning mode set, a
 * learn kickoff, four learner messages and the end turn. No model plays the
 * learner, so every run sends the same messages.
 */
import { join } from 'node:path';
import { buildServer } from '../../src';
import type { Provider } from '../../src/ai/types';

export type Mode = 'efficient' | 'balanced' | 'max';
export const MODES: Mode[] = ['efficient', 'balanced', 'max'];
export type TurnKind = 'kickoff' | 'message' | 'end';

export const SESSION = {
  topicId: 'gradient-descent',
  mode: 'learn',
  messages: [
    'A step goes against the gradient because the gradient points to where the loss grows, so minus it is downhill. The step size is the learning rate.',
    'So I would just pick the biggest learning rate I can, it gets to the minimum fastest.',
    'Ok, it overshoots. Why exactly the negative gradient and not just any downhill direction?',
    'Then with f(x) = x^2 and a rate of 1.5 the step from x = 1 lands on x = -2, further away each time.',
  ],
};

export interface TurnOutcome {
  turn: number;
  kind: TurnKind;
  /** What Brain's ledger recorded for the turn (the CLI's own usage report as the provider read it). */
  ledger: { input: number; cacheRead: number; cacheWrite: number; output: number; ms: number } | null;
  reply: string;
  error?: string;
}

/** Runs the session in one learning mode; `before`/`after` wrap each turn (to slice the requests a turn made). */
export async function runSession(provider: Provider, dir: string, mode: Mode, hooks: { before?: () => void; after: (t: TurnOutcome) => void }, model?: string): Promise<void> {
  const server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [provider] });
  try {
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: provider.id, ...(model ? { models: { [provider.id]: { strong: model, light: model } } } : {}) } });
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: mode } });
    // The visual exploration roll is the one random choice in a turn: fixed, so runs compare.
    let seed = 7;
    server.chat.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: SESSION.topicId } })).json() as { id: string };
    const bodies: { kind: TurnKind; payload: object }[] = [
      { kind: 'kickoff', payload: { mode: SESSION.mode } },
      ...SESSION.messages.map((text) => ({ kind: 'message' as const, payload: { text, confirm: true } })),
      { kind: 'end', payload: { end: true, confirm: true } },
    ];
    for (const [i, b] of bodies.entries()) {
      hooks.before?.();
      const res = await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: b.payload });
      const events = res.body.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; message?: string; messageId?: number });
      const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json() as { messages: { id: number; content: string; meta: { usage?: TurnOutcome['ledger'] } }[] };
      const done = events.find((e) => e.type === 'done');
      const msg = thread.messages.find((m) => m.id === done?.messageId);
      const error = events.find((e) => e.type === 'error')?.message;
      hooks.after({ turn: i + 1, kind: b.kind, ledger: msg?.meta.usage ?? null, reply: msg?.content ?? '', ...(error ? { error } : {}) });
    }
  } finally {
    await server.close();
  }
}
