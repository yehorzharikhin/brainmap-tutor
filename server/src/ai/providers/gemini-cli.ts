import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cleanEnv } from '../../launch';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderStatus } from '../types';
import { brainMcpServer, cliCandidates, findCli, lastLines, messageText, promptWithContext, runCli, textFile, type CliCommand } from './cli';

/**
 * The learner's own Gemini CLI, as they signed in to it (ADR 0036).
 *
 * Runs the installed `gemini` headless with stream-json output. Every turn is
 * stateless (S-73): Brain keeps the conversation and passes it on stdin. The
 * tutor prompt replaces Gemini's own (`GEMINI_SYSTEM_MD`). It runs from a
 * folder of Brain's own whose `.gemini/settings.json` (workspace settings win
 * over the learner's own; system settings would need a folder owned by root)
 * turns off every built-in tool, GEMINI.md files, skills, hooks, sub-agents,
 * telemetry and update checks; extensions are off (`-e none`) and the only MCP
 * server allowed is Brain's, there only when a lookup is offered.
 *
 * Google's terms for Gemini CLI warn against using a Google sign-in through
 * other tools; Settings says so, and an API key is the safe way (ADR 0036).
 */

export interface GeminiCliOptions {
  /** A folder outside any project, so the CLI loads no project's GEMINI.md or settings. */
  workDir: string;
  repoRoot: string;
  brainUrl: () => string;
  /** Override the binary (tests use a fake one). */
  bin?: string;
  /** Where the CLI keeps its sign-in and settings (tests use a folder of their own); else GEMINI_CLI_HOME or the home folder. */
  home?: string;
}

/** npm installs `gemini` on PATH (or ~/.npm-global/bin); Homebrew and MacPorts on macOS; npm's folder on Windows. */
export function geminiCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  return cliCandidates({ names: ['gemini'], homeDirs: [['.local', 'bin'], ['.npm-global', 'bin']], dirs: { darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'], linux: ['/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'] } }, env, platform, home);
}

export function findGemini(bin?: string): CliCommand | null {
  return findCli(bin ? [bin] : geminiCandidates(), ['@google', 'gemini-cli', 'bundle', 'gemini.js']);
}

/** The built-in tools a tutor never needs; `tools.core` already leaves them out, this is a second fence (older versions). */
const BUILT_IN_TOOLS = ['invoke_agent', 'run_shell_command', 'glob', 'grep_search', 'search_file_content', 'list_directory', 'read_file', 'read_many_files', 'replace', 'write_file', 'ask_user', 'write_todos', 'activate_skill', 'enter_plan_mode', 'exit_plan_mode', 'google_web_search', 'web_fetch', 'list_mcp_resources', 'read_mcp_resource', 'save_memory', 'codebase_investigator', 'update_topic'];

/** A name no context file has, so neither the learner's ~/.gemini/GEMINI.md nor any folder's is read. */
const NO_CONTEXT_FILE = 'BRAIN-NO-CONTEXT-FILE.md';

/** Brain's own settings for a turn: the workspace settings of its folder, which win over the learner's own. */
export function geminiSettings(server: ReturnType<typeof brainMcpServer> | null, toolNames: string[]): Record<string, unknown> {
  return {
    general: { enableAutoUpdate: false, enableAutoUpdateNotification: false, checkpointing: { enabled: false }, topicUpdateNarration: false },
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
    ide: { enabled: false },
    context: { fileName: NO_CONTEXT_FILE, includeDirectoryTree: false, discoveryMaxDirs: 1, loadMemoryFromIncludeDirectories: false },
    // An allowlist of Brain's tools by the CLI's MCP names (checked against Gemini CLI 0.72): every other tool, built-in or new, stays out.
    tools: { core: toolNames.map((name) => `mcp_brain_${name}`), exclude: BUILT_IN_TOOLS },
    skills: { enabled: false },
    hooksConfig: { enabled: false },
    experimental: { enableAgents: false, autoMemory: false },
    security: { folderTrust: { enabled: false } },
    mcp: { allowed: ['brain'] },
    mcpServers: server ? { brain: { command: server.command, args: server.args, env: server.env, trust: true, includeTools: toolNames, timeout: 30_000 } } : {},
  };
}

export function geminiArgs(request: ChatRequest, options: GeminiCliOptions): { args: string[]; cwd: string; env: NodeJS.ProcessEnv; input: string } {
  const prompt = promptWithContext(request);
  const names = request.tools.map((t) => t.name);
  const server = names.length ? brainMcpServer(options.repoRoot, options.brainUrl(), names) : null;
  // One folder per distinct settings (with and without the lookup), reused turn after turn.
  const settings = JSON.stringify(geminiSettings(server, names), null, 1);
  const cwd = join(options.workDir, 'gemini', createHash('sha1').update(settings).digest('hex').slice(0, 16));
  mkdirSync(join(cwd, '.gemini'), { recursive: true });
  writeFileSync(join(cwd, '.gemini', 'settings.json'), settings);
  const args = ['--output-format', 'stream-json', '--approval-mode', 'default', '--skip-trust', '--extensions', 'none', '--allowed-mcp-server-names', 'brain'];
  if (request.model && request.model !== 'default') args.push('--model', request.model);
  // Pictures (S-63) as files in the workspace, named with @ in the message: Gemini reads them in.
  const images = (request.images ?? []).map((image, i) => {
    const dir = join(cwd, 'images');
    mkdirSync(dir, { recursive: true });
    const name = `${createHash('sha1').update(image.data).digest('hex').slice(0, 16)}-${i + 1}.${image.mime.split('/')[1]}`;
    writeFileSync(join(dir, name), Buffer.from(image.data, 'base64'));
    return `@images/${name}`;
  });
  // The message comes on stdin; -p only makes the run headless and adds nothing to it.
  args.push('--prompt', '');
  const input = images.length ? `${messageText(request)}\n\n(The learner attached ${images.length === 1 ? 'a picture' : 'pictures'}: ${images.join(' ')})` : messageText(request);
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    GEMINI_SYSTEM_MD: textFile(join(options.workDir, 'gemini', 'prompts'), prompt),
    GEMINI_CLI_TRUST_WORKSPACE: 'true',
    NO_COLOR: '1',
    ...(options.home ? { GEMINI_CLI_HOME: options.home } : {}),
  };
  return { args, cwd, env, input };
}

interface GeminiLine {
  type?: string;
  role?: string;
  content?: string;
  delta?: boolean;
  tool_name?: string;
  tool_id?: string;
  status?: string;
  severity?: string;
  message?: string;
  error?: { type?: string; message?: string } | string;
  stats?: { input_tokens?: number; output_tokens?: number; cached?: number; input?: number };
}

/** How the CLI is signed in, from its settings and the environment: a Google account, a key, Vertex, or not at all. */
export function geminiAuth(home: string, env: NodeJS.ProcessEnv = process.env): 'google' | 'api-key' | 'vertex' | 'other' | 'none' {
  if (env.GOOGLE_GENAI_USE_GCA === 'true') return 'google';
  if (env.GOOGLE_GENAI_USE_VERTEXAI === 'true') return 'vertex';
  let selected: unknown;
  try {
    const settings = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')) as { security?: { auth?: { selectedType?: unknown } }; selectedAuthType?: unknown };
    selected = settings.security?.auth?.selectedType ?? settings.selectedAuthType;
  } catch {
    selected = undefined;
  }
  if (selected === 'oauth-personal') return 'google';
  if (selected === 'gemini-api-key') return 'api-key';
  if (selected === 'vertex-ai') return 'vertex';
  if (typeof selected === 'string' && selected) return 'other';
  if (env.GEMINI_API_KEY) return 'api-key';
  // An older CLI kept no choice in its settings: its Google sign-in file says enough.
  return existsSync(join(home, '.gemini', 'oauth_creds.json')) ? 'google' : 'none';
}

const RISK = 'Google’s terms for Gemini CLI say that using a Google sign-in through other tools may get the account suspended. To be safe, use the Gemini API key option instead.';

export function geminiCliProvider(options: GeminiCliOptions): Provider {
  const home = () => options.home ?? process.env.GEMINI_CLI_HOME ?? homedir();

  return {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    blurb: 'Uses Google’s Gemini CLI as you signed in to it, under Google’s terms and your plan’s limits. Google’s terms warn against using a Google sign-in through other tools: an API key is the safe way.',
    needsKey: false,
    subscription: {
      setup: () => ({ tool: 'Gemini CLI', url: 'https://geminicli.com/docs/get-started/installation/', install: 'npm install -g @google/gemini-cli', signIn: 'gemini' }),
    },
    keepsHistory: false,
    // The CLI's aliases, which follow Google's line-up. Flash by default: "default" (auto) spends two extra router requests a turn.
    models: { strong: 'flash', light: 'flash', choices: ['flash', 'pro', 'flash-lite', 'default'] },

    async status(): Promise<ProviderStatus> {
      const cli = findGemini(options.bin);
      if (!cli) return { ready: false, cli: 'missing', detail: 'Gemini CLI is not installed. Install it, start it once with “gemini” and sign in, then come back.' };
      const auth = geminiAuth(home());
      if (auth === 'none') return { ready: false, cli: 'signed-out', detail: 'Gemini CLI is not signed in. In a terminal, type “gemini”, choose how to sign in, then come back.' };
      if (auth === 'api-key') return { ready: true, cli: 'ready', detail: 'Uses your installed Gemini CLI and its API key.' };
      return { ready: true, cli: 'ready', detail: 'Uses your installed Gemini CLI and its sign-in.', ...(auth === 'google' ? { warning: RISK } : {}) };
    },

    async *chat(request: ChatRequest): AsyncIterable<Delta> {
      const cli = findGemini(options.bin);
      if (!cli) throw new ProviderError('Gemini CLI is not installed on this computer.');
      const { args, cwd, env, input } = geminiArgs(request, options);
      const run = runCli(cli, args, { cwd, env, input, signal: request.signal });
      let finished = false;
      let failed = '';
      const open = new Map<string, string>();
      try {
        for await (const raw of run.lines) {
          let line: GeminiLine;
          try {
            line = JSON.parse(raw) as GeminiLine;
          } catch {
            continue;
          }
          if (line.type === 'message' && line.role === 'assistant' && line.content) {
            yield { type: 'text', text: line.content };
          } else if (line.type === 'tool_use') {
            const name = (line.tool_name ?? 'tool').replace(/^mcp_brain_|^brain__/, '');
            if (line.tool_id) open.set(line.tool_id, name);
            yield { type: 'tool', name, phase: 'start' };
          } else if (line.type === 'tool_result') {
            yield { type: 'tool', name: open.get(line.tool_id ?? '') ?? 'tool', phase: 'end', ok: line.status !== 'error' };
          } else if (line.type === 'error' && line.severity !== 'warning') {
            failed = line.message ?? failed;
          } else if (line.type === 'result') {
            if (line.status === 'error') {
              failed = (typeof line.error === 'string' ? line.error : line.error?.message) ?? failed;
              continue;
            }
            finished = true;
            const s = line.stats ?? {};
            const usage = emptyUsage();
            // input_tokens is the whole prompt; Brain counts the cached part apart.
            usage.cacheReadTokens = s.cached ?? 0;
            usage.inputTokens = Math.max(0, (s.input_tokens ?? 0) - usage.cacheReadTokens);
            usage.outputTokens = s.output_tokens ?? 0;
            usage.costUsd = estimateCost(request.model, usage);
            yield { type: 'usage', model: request.model, usage };
          }
        }
        const { code, stderr } = await run.exited;
        if (request.signal.aborted || finished) return;
        throw new ProviderError(explain(failed || lastLines(stderr), code));
      } finally {
        run.stop();
      }
    },
  };
}

function explain(text: string, code: number | null): string {
  if (code === 41 || /auth method|not signed|log ?in|unauthenticated|401|credential/i.test(text)) return 'Gemini CLI is not signed in. In a terminal, type “gemini”, choose how to sign in, then try again.';
  if (/quota|rate limit|429|RESOURCE_EXHAUSTED/i.test(text)) return `Your Gemini limit is reached for now: ${text}`;
  if (/model/i.test(text) && /not (supported|available|found)|does not exist|unknown|invalid/i.test(text)) return `Gemini CLI does not offer that model: ${text}. Choose another in Settings → Your AI.`;
  return text ? `Gemini CLI stopped: ${text}` : `Gemini CLI stopped (exit ${code ?? 'signal'}).`;
}
