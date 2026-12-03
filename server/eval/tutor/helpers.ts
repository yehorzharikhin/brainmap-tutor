/**
 * What the eval scripts share: the models outside the tutor (the simulated
 * learner and the judge, one stateless call each), a small job pool, and what
 * a learner sees of a reply.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripReplyBlocks } from '@brain/core';
import { claudeCodeProvider } from '../../src/ai/providers/claude-code';
import { scriptedProvider } from '../../src/ai/providers/scripted';
import type { Provider } from '../../src/ai/types';

/** S-288: the judge is fixed and is never the tutor's model (the tutor runs on Sonnet). */
export const JUDGE_MODEL = 'claude-opus-5-5';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
let helper: Provider | null = null;
let helperScripted: Provider | null = null;

export const helperUse = { learner: { calls: 0, tokens: 0, costUsd: 0 }, judge: { calls: 0, tokens: 0, costUsd: 0 } };

function provider(scripted: boolean): Provider {
  if (scripted) return (helperScripted ??= scriptedProvider());
  // The learner and the judge run without --effort, as they did at the Phase 8 baseline.
  return (helper ??= claudeCodeProvider({ workDir: join(mkdtempSync(join(tmpdir(), 'brain-eval-helper-')), 'cc'), repoRoot, brainUrl: () => 'http://127.0.0.1:9', toolNames: [], bin: process.env.BRAIN_CLAUDE_BIN, effort: false }));
}

export async function ask(scripted: boolean, role: 'learner' | 'judge', model: string, system: string, user: string): Promise<string> {
  let text = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      text = '';
      for await (const d of provider(scripted).chat({ system, context: '', history: [], user, model, effort: 'low', tools: [], runTool: async () => ({ ok: false, text: '' }), signal: AbortSignal.timeout(600_000) }, {})) {
        if (d.type === 'text') text += d.text;
        if (d.type === 'usage') {
          const u = helperUse[role];
          u.calls++;
          u.tokens += d.usage.inputTokens + d.usage.outputTokens + d.usage.cacheReadTokens + d.usage.cacheWriteTokens;
          u.costUsd += d.usage.costUsd ?? 0;
        }
      }
      if (text.trim()) return text.trim();
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    }
  }
  return text.trim();
}

/** Runs `work` over `items`, at most `limit` at a time, results in order. */
export async function pool<T, R>(items: T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]!, i);
      }
    }),
  );
  return out;
}

/** What the learner sees of a reply: no app blocks, a picture named instead of its spec. */
export function visible(reply: string): string {
  return stripReplyBlocks(reply)
    .replace(/```visual[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, body: string) => `[picture: ${/"title"\s*:\s*"([^"]{1,80})"/.exec(body)?.[1] ?? 'a visual'}]`)
    .replace(/```(?:steps|page)[^\n]*\n[\s\S]*?(?:```|$)/g, '[a plan or page]')
    .trim();
}

/** A deterministic random number in [0, 1) from a string (judge order, pauses). */
export function hashRandom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1_000_000) / 1_000_000;
}
