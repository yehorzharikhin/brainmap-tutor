import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BrainClient } from './client';
import { registerTools } from './tools';

export { BrainClient, BrainError } from './client';

export const INSTRUCTIONS =
  "Brain is the learner's knowledge graph. Read state with get_today, get_frontier, search_topics and get_topic_context; " +
  'never guess a topic id, look it up. Write results only through these tools: record_session at the end of a session, ' +
  'save_note for the cheat sheet, save_feedback when the learner comments on the teaching. Levels: 0 New, 1 Basics, 2 Solid, 3 Mastered.';

export function createBrainMcp(brain: BrainClient = new BrainClient()): McpServer {
  const server = new McpServer({ name: 'brain', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  registerTools(server, brain);
  return server;
}
