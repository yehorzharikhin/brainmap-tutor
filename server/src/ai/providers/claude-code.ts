import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cleanEnv } from '../../launch';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderStatus } from '../types';
import { brainMcpServer, cliCandidates, findCli, lastLines, runCli, THREAD_FRAME, threadParts, textFile, type CliCommand } from './cli';

/**
 * The learner's own Claude Code, as they signed in to it (ADR 0011).
 *
 * Runs the installed, unmodified `claude` binary in headless mode, signed in
 * with the learner's own account: `claude -p` with stream-json output, one
 * Claude Code session per thread (`--session-id` first, then `--resume`). The
 * tutor reaches Brain through the same MCP server as in the terminal, limited
 * to the tutor tools; every built-in tool (files, shell, web) is switched off.
 * Brain never sees or stores the learner's Claude credentials.
 */

export interface ClaudeCodeOptions {
  /** An empty folder outside any project, so Claude Code loads no CLAUDE.md, skills or settings of a project (S-73). */
  workDir: string;
  repoRoot: string;
  /** The Brain server the MCP tools talk to. */
  brainUrl: () => string;
  /** Tool names (without the mcp__brain__ prefix) the tutor may call. */
  toolNames: string[];
  /** Override the binary (tests use a fake one). */
  bin?: string;
  /** Pass the request's effort to Claude Code (default). The evals' learner and judge turn it off to stay what they were at the baseline. */
  effort?: boolean;
}

export type ClaudeCommand = CliCommand;

/** Where Claude Code lands on each OS: PATH, the native installer's ~/.local/bin, the old ~/.claude/local, Homebrew, npm's global folder. */
export function claudeCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  return cliCandidates({ names: ['claude'], homeDirs: [['.local', 'bin'], ['.claude', 'local']], dirs: { darwin: ['/opt/homebrew/bin', '/usr/local/bin'] }, localAppData: [['Programs', 'claude']] }, env, platform, home);
}

export function findClaude(bin?: string): ClaudeCommand | null {
  return findCli(bin ? [bin] : claudeCandidates(), ['@anthropic-ai', 'claude-code', 'cli.js']);
}

/** The environment for the child: no markers of another Claude Code session, and no API key, so the subscription is used rather than billed to a key. */
function childEnv(): NodeJS.ProcessEnv {
  const env = cleanEnv();
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

/** Brain's MCP server with only the tools this turn offers: all 25 definitions were about 5,000 tokens in front of every turn on a course topic. */
function mcpConfig(options: ClaudeCodeOptions, names: string[]): string {
  mkdirSync(options.workDir, { recursive: true });
  const file = join(options.workDir, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { brain: brainMcpServer(options.repoRoot, options.brainUrl(), names) } }, null, 1));
  return file;
}

/**
 * S-73: every turn is one fresh, stateless `claude -p`: Brain keeps the
 * conversation (compact, bounded) and passes it in, so nothing replays a
 * growing transcript; the system prompt and the thread's context come first
 * and stay the same within a thread, so they are cached. No thinking, no
 * hooks, no session files, no built-in tools; MCP only when a lookup tool is
 * offered.
 */
export function claudeCodeArgs(request: ChatRequest, options: ClaudeCodeOptions): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', request.model];
  // In files, not arguments: Windows caps a command line at about 32k characters, and nothing here may need a shell.
  // S-282: in a thread the prompt is the same for every topic and session; the context travels as the message's first part.
  args.push('--system-prompt-file', promptFile(options.workDir, request.thread ? `${request.system}\n\n${THREAD_FRAME}` : request.context ? `${request.system}\n\n${request.context}` : request.system));
  // None of the learner's own Claude Code settings (effort, hooks, plugins) apply to Brain's turns.
  args.push('--setting-sources', '', '--settings', settingsFile(options.workDir));
  // S-282: without it Claude Code thinks at its default effort, whatever the settings say: about half of a reply's output was hidden thinking.
  if (options.effort !== false) args.push('--effort', request.effort);
  // S-231: web search and fetch only when the turn asks for the web; no other built-in tool, ever.
  const web = request.web ? ['WebSearch', 'WebFetch'] : [];
  args.push('--tools', web.join(','), '--strict-mcp-config', '--no-session-persistence');
  const allowed = [...web, ...request.tools.map((tool) => `mcp__brain__${tool.name}`)];
  if (request.tools.length > 0) args.push('--mcp-config', mcpConfig(options, request.tools.map((tool) => tool.name)));
  if (allowed.length > 0) args.push('--allowedTools', allowed.join(','));
  args.push('--permission-mode', 'dontAsk');
  // Images (S-63) and a thread's parts (S-282) need a structured message on stdin instead of plain text.
  if (request.images?.length || request.thread) args.push('--input-format', 'stream-json');
  return args;
}

const TUTOR_SETTINGS = { disableAllHooks: true, alwaysThinkingEnabled: false };

function settingsFile(workDir: string): string {
  mkdirSync(workDir, { recursive: true });
  const file = join(workDir, 'settings.json');
  writeFileSync(file, JSON.stringify(TUTOR_SETTINGS));
  return file;
}

const promptFile = (workDir: string, text: string) => textFile(join(workDir, 'prompts'), text);

/**
 * What goes to Claude Code's stdin: the plain message, or a stream-json user
 * message. In a thread every part is its own block (S-282): the context, the
 * summary, each past message, the new one; the cache matches at block edges,
 * so the next turn reads all of this one back and writes only what is new.
 */
export function claudeCodeInput(request: ChatRequest): string {
  const images = (request.images ?? []).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }));
  if (!request.thread && !images.length) return request.user;
  const parts = request.thread ? [request.context, ...threadParts(request)].filter(Boolean) : [request.user];
  const blocks = parts.map((text) => ({ type: 'text', text }));
  const content = [...blocks.slice(0, -1), ...images, blocks.at(-1)];
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

interface StreamLine {
  type?: string;
  subtype?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  event?: { type?: string; delta?: { type?: string; text?: string } };
  message?: { model?: string; content?: { type: string; name?: string; is_error?: boolean; tool_use_id?: string; id?: string }[] };
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; cache_creation?: { ephemeral_1h_input_tokens?: number }; output_tokens_details?: { thinking_tokens?: number } };
  modelUsage?: Record<string, unknown>;
}

export function claudeCodeProvider(options: ClaudeCodeOptions): Provider {
  return {
    id: 'claude-code',
    // Phase 9 terms review: named for the tool, not the plan (Anthropic's docs warn third parties off offering plan access).
    label: 'Claude Code',
    blurb: 'Uses Claude Code as you signed in to it, under Anthropic’s terms and your plan’s limits. For shared or heavy use, add an API key.',
    needsKey: false,
    subscription: {
      setup: (platform) => ({
        tool: 'Claude Code',
        url: 'https://claude.com/claude-code',
        install: platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
        signIn: 'claude',
      }),
    },
    keepsHistory: false,
    browses: true,
    // S-73: Sonnet teaches by default (Opus uses a plan several times faster); Opus stays a choice in Settings.
    models: { strong: 'sonnet', light: 'sonnet', cheap: 'haiku', choices: ['sonnet', 'opus', 'haiku'] },

    async status(): Promise<ProviderStatus> {
      const claude = findClaude(options.bin);
      if (!claude) return { ready: false, cli: 'missing', detail: 'Claude Code is not installed. Install it, sign in once with “claude”, then come back.' };
      return { ready: true, detail: 'Uses your installed Claude Code and its sign-in.' };
    },

    async *chat(request: ChatRequest): AsyncIterable<Delta> {
      const claude = findClaude(options.bin);
      if (!claude) throw new ProviderError('Claude Code is not installed on this computer.');
      if (!existsSync(options.workDir)) mkdirSync(options.workDir, { recursive: true });
      const run = runCli(claude, claudeCodeArgs(request, options), { cwd: options.workDir, env: childEnv(), input: claudeCodeInput(request), signal: request.signal });

      const pending = new Map<string, string>();
      let wrote = false;
      let finished = false;
      try {
        for await (const raw of run.lines) {
          let line: StreamLine;
          try {
            line = JSON.parse(raw) as StreamLine;
          } catch {
            continue;
          }
          if (line.parent_tool_use_id) continue;
          if (line.type === 'stream_event') {
            const ev = line.event;
            if (ev?.type === 'message_start' && wrote) yield { type: 'text', text: '\n\n' };
            if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
              wrote = true;
              yield { type: 'text', text: ev.delta.text };
            }
          } else if (line.type === 'assistant') {
            for (const block of line.message?.content ?? []) {
              if (block.type === 'tool_use' && block.name) {
                const name = block.name.replace(/^mcp__brain__/, '');
                pending.set(block.id ?? name, name);
                yield { type: 'tool', name, phase: 'start' };
              }
            }
          } else if (line.type === 'user') {
            for (const block of line.message?.content ?? []) {
              if (block.type === 'tool_result') {
                const name = pending.get(block.tool_use_id ?? '') ?? 'tool';
                yield { type: 'tool', name, phase: 'end', ok: !block.is_error };
              }
            }
          } else if (line.type === 'result') {
            finished = true;
            if (line.is_error) throw new ProviderError(line.result?.trim() || 'Claude Code stopped with an error.');
            const usage = emptyUsage();
            usage.inputTokens = line.usage?.input_tokens ?? 0;
            usage.outputTokens = line.usage?.output_tokens ?? 0;
            usage.cacheReadTokens = line.usage?.cache_read_input_tokens ?? 0;
            usage.cacheWriteTokens = line.usage?.cache_creation_input_tokens ?? 0;
            // S-291: on a plan Claude Code keeps the conversation's cache for an hour (written at twice the input price).
            usage.cacheWrite1hTokens = line.usage?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
            usage.thinkingTokens = line.usage?.output_tokens_details?.thinking_tokens ?? 0;
            const model = Object.keys(line.modelUsage ?? {})[0] ?? request.model;
            usage.costUsd = estimateCost(model, usage);
            yield { type: 'usage', model, usage };
          }
        }
        const { code, stderr } = await run.exited;
        if (request.signal.aborted) return;
        if (!finished) throw new ProviderError(explain(stderr, code));
      } finally {
        run.stop();
      }
    },
  };
}

function explain(stderr: string, code: number | null): string {
  const text = lastLines(stderr);
  if (/log ?in|auth|credential/i.test(text)) return 'Claude Code is not signed in. Run “claude” once in a terminal and sign in, then try again.';
  if (/No conversation found|session/i.test(text)) return 'Claude Code lost this conversation. Start the session again from the topic.';
  return text ? `Claude Code stopped: ${text}` : `Claude Code stopped (exit ${code ?? 'signal'}).`;
}
