import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseVisual } from '@brain/core';
import { buildServer, type BrainServer } from '../src';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { tutorSystemPrompt, VISUAL_COUNT } from '../src/ai/prompt';

let dir: string;
let server: BrainServer;
const repoRoot = join(import.meta.dirname, '..', '..');

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brain-visual-repair-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: 'scripted' } });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function reply(topicId: string, text: string): Promise<{ content: string; tools: { name: string; ok: boolean }[] }> {
  const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId } })).json() as { id: string };
  await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { text } });
  const thread = (await server.app.inject({ url: `/api/threads/${id}` })).json() as { messages: { role: string; content: string; meta: { tools?: { name: string; ok: boolean }[] } }[] };
  const last = thread.messages.filter((m) => m.role === 'assistant').at(-1)!;
  return { content: last.content, tools: last.meta.tools ?? [] };
}

const specs = (content: string) => [...content.matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());

describe('visuals that do not validate (S-292)', () => {
  it('a broken explorer goes back to the model once and the repaired spec is kept', async () => {
    const { content, tools } = await reply('gradient-descent', 'show me a broken explorer');
    expect(tools).toContainEqual({ name: 'repair_visual', ok: true });
    expect(specs(content)).toHaveLength(1);
    expect(parseVisual(specs(content)[0]!).ok).toBe(true);
    expect(content).not.toContain('panel: expected object');
  });

  it('when the repair fails too, the valid parts are drawn; never an error or the raw spec', async () => {
    const { content, tools } = await reply('dynamic-programming', 'show me a hopeless explorer');
    expect(tools).toContainEqual({ name: 'repair_visual', ok: true });
    const [spec] = specs(content);
    const parsed = parseVisual(spec!);
    expect(parsed.ok && parsed.spec.kind).toBe('explorer');
    // The repair call is in the ledger under its own purpose.
    expect(server.store.db.all<{ n: number }>(`select count(*) as n from ai_usage where purpose = 'repair'` as never)[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it('every mode says how many visuals a reply may carry; Max has the explorer shape at hand', async () => {
    for (const mode of ['efficient', 'balanced', 'max'] as const) {
      const prompt = tutorSystemPrompt(repoRoot, null, mode);
      if (mode === 'efficient') expect(prompt).not.toContain(VISUAL_COUNT.balanced);
      else expect(prompt).toContain(VISUAL_COUNT[mode]);
      expect(prompt).not.toContain('At most one visual per message');
    }
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'max' } });
    expect(await server.chat.buildContext('gradient-descent')).toContain('- explorer: {"kind":"explorer"');
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: 'balanced' } });
    expect(await server.chat.buildContext('gradient-descent')).not.toContain('- explorer: {"kind":"explorer"');
  });
});
