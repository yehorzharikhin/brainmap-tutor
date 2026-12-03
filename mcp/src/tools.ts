import { brainTools } from '@brain/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BrainClient } from './client';

/**
 * Registers every tool the tutor uses. The definitions live in `@brain/core`
 * (`brainTools`), shared with the in-app tutor; each one is a thin call to the
 * Brain server through this client.
 */
/**
 * Registers Brain's tools. `only` (from `BRAIN_TOOLS`, a comma list) keeps just
 * those: the in-app tutor on Codex or the Cursor CLI, which cannot narrow an
 * MCP server's tools themselves, gets only its lookup (S-167).
 */
export function registerTools(server: McpServer, brain: BrainClient, only: string[] | null = toolList(process.env.BRAIN_TOOLS)): void {
  for (const def of brainTools()) {
    if (only && !only.includes(def.name)) continue;
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.shape, annotations: { readOnlyHint: def.readOnly, openWorldHint: false } },
      (async (args: Record<string, unknown>) => {
        try {
          const result = await def.run(args, brain);
          return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }] };
        } catch (error) {
          return { content: [{ type: 'text' as const, text: (error as Error).message }], isError: true };
        }
      }) as never,
    );
  }
}

export function toolList(value: string | undefined): string[] | null {
  const names = (value ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  return names.length ? names : null;
}
