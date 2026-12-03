import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BrainClient, createBrainMcp } from './index';

// Standard output carries the protocol, so nothing else may be printed there.
const brain = new BrainClient();
await createBrainMcp(brain).connect(new StdioServerTransport());

// When Claude Code goes away (the terminal was closed, or the session quit), a session that was
// started and never recorded is ended at once, so the app does not go on showing it.
let leaving = false;
const leave = () => {
  if (leaving) return;
  leaving = true;
  // Started by Brain's own tutor for one turn (BRAIN_KEEP_SESSION=1): the app keeps the session alive between turns.
  if (process.env.BRAIN_KEEP_SESSION === '1') {
    brain.unwatch();
    process.exit(0);
  }
  void brain.release().finally(() => process.exit(0));
};
process.stdin.on('end', leave);
process.stdin.on('close', leave);
for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.on(signal, leave);
