import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BrainClient } from './client';
import { registerTools, toolList } from './tools';

export { BrainClient, BrainError } from './client';

export const INSTRUCTIONS =
  "Brain is the learner's knowledge graph. Read state with get_today, get_frontier, search_topics and get_topic_context; " +
  'never guess a topic id, look it up. Write results only through these tools: record_session at the end of a session ' +
  '(with the cheat sheet as its note), save_note for a note outside one, save_feedback when the learner comments on the teaching. ' +
  'Levels: 0 New, 1 Basics, 2 Solid, 3 Mastered.';

/**
 * `only` (from `BRAIN_TOOLS`): the in-app tutor's one lookup. That server says nothing about itself: the
 * instructions above describe the terminal tutor's whole set ("write results only through these tools"), the
 * opposite of what the app asks of its own tutor.
 */
export function createBrainMcp(brain: BrainClient = new BrainClient(), only: string[] | null = toolList(process.env.BRAIN_TOOLS)): McpServer {
  const server = new McpServer({ name: 'brain', version: '0.1.0' }, only ? {} : { instructions: INSTRUCTIONS });
  registerTools(server, brain, only);
  return server;
}
