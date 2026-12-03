import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { brainTools, runTool, type BrainPort } from '../src/tools';

describe('tool contract', () => {
  const tools = brainTools();

  it('has unique names and converts every schema to JSON Schema', () => {
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    for (const t of tools) {
      const schema = z.toJSONSchema(z.object(t.shape), { io: 'input' }) as { type: string };
      expect(schema.type).toBe('object');
    }
  });

  it('keeps maintenance tools out of the in-app list', () => {
    const inApp = tools.filter((t) => t.inApp).map((t) => t.name);
    expect(inApp).toContain('record_session');
    expect(inApp).not.toContain('mark_tuned');
  });

  it('validates arguments before calling the server', async () => {
    const calls: string[] = [];
    const port: BrainPort = { get: async (p) => (calls.push(p), []) as never, post: async () => ({}) as never, put: async () => ({}) as never };
    const search = tools.find((t) => t.name === 'search_topics')!;
    await runTool(search, { query: 'bayes rule' }, port);
    expect(calls).toEqual(['/api/search?q=bayes%20rule']);
    await expect(runTool(search, {}, port)).rejects.toThrow(/Bad arguments for search_topics/);
  });
});
