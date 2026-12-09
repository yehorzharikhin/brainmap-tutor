import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cleanEnv } from '../../launch';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderStatus } from '../types';
import { brainMcpServer, cliCandidates, extensionBinaries, findCli, lastLines, messageText, promptWithContext, runCli, runCliOnce, statusKeptMs, textFile, type CliCommand } from './cli';

/**
 * A ChatGPT subscription through the learner's own Codex CLI (S-167, ADR 0024).
 *
 * Runs the installed `codex exec` with JSONL events, signed in with the
 * learner's own ChatGPT account. Every turn is stateless (S-73, `--ephemeral`):
 * Brain keeps the conversation and passes it in on stdin. The tutor prompt
 * replaces Codex's built-in coding instructions (`model_instructions_file`),
 * so a turn carries Brain's prompt and little else. It runs read-only in an
 * empty folder of Brain's own, never asks for approval, and loads none of the
 * learner's own Codex config, rules or hooks; no web search. Brain's MCP
 * server, limited to the lookup tool, is there only when a lookup is offered.
 */

export interface CodexOptions {
  /** A folder outside any project, so Codex loads no project's AGENTS.md or config. */
  workDir: string;
  repoRoot: string;
  brainUrl: () => string;
  /** Override the binary (tests use a fake one). */
  bin?: string;
}

/**
 * The installers put `codex` in ~/.local/bin (macOS, Linux) or %LOCALAPPDATA%\Programs\OpenAI\Codex\bin; also Homebrew and npm.
 * Last, the one inside the ChatGPT extension of VS Code, Cursor or Windsurf, for a learner who has only that (signed in there, it shares ~/.codex).
 */
export function codexCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  const installed = cliCandidates({ names: ['codex'], homeDirs: [['.local', 'bin']], dirs: { darwin: ['/opt/homebrew/bin', '/usr/local/bin'] }, localAppData: [['Programs', 'OpenAI', 'Codex', 'bin']] }, env, platform, home);
  return [...installed, ...extensionBinaries('openai.chatgpt', 'codex', platform, home)];
}

export function findCodex(bin?: string): CliCommand | null {
  return findCli(bin ? [bin] : codexCandidates(), ['@openai', 'codex', 'bin', 'codex.js']);
}

/** No API key or token from the environment: they take precedence over the ChatGPT sign-in and bill per use. */
function childEnv(): NodeJS.ProcessEnv {
  const env = cleanEnv();
  for (const name of ['CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL']) delete env[name];
  return env;
}

/** A TOML literal string (no escapes, so Windows paths stay as they are). */
const lit = (value: string) => (value.includes("'") ? JSON.stringify(value) : `'${value}'`);

/**
 * The learner's Codex setup stays out of Brain's turns: no hooks, apps, memories, sub-agents, web, update checks or reasoning summaries.
 * S-290: and none of what a coding agent needs and a tutor does not, measured against Codex 0.172 (`server/eval/cli`): the shell,
 * image viewing and generation, sleep, goals, plan and question tools, sub-agent tools and role messages, the skills list,
 * the environment, permissions and collaboration-mode messages. A turn's request falls from about 12.7k to 7.1k tokens.
 * Unknown keys are ignored by Codex, so an older or newer version only loses a cut, never a turn.
 */
export const CODEX_OVERRIDES = [
  'approval_policy="never"',
  'features.hooks=false',
  'features.apps=false',
  'features.memories=false',
  'features.multi_agent=false',
  'features.multi_agent_v2=false',
  'agents.enabled=false',
  'features.shell_tool=false',
  'features.unified_exec=false',
  'features.view_image=false',
  'features.image_generation=false',
  'features.sleep_tool=false',
  'features.goals=false',
  'features.tool_suggest=false',
  'features.plugins=false',
  'features.browser_use=false',
  'features.computer_use=false',
  'tools.experimental_request_user_input.enabled=false',
  'tools.update_plan.enabled=false',
  'skills.include_instructions=false',
  'include_environment_context=false',
  'include_permissions_instructions=false',
  'include_collaboration_mode_instructions=false',
  'include_apps_instructions=false',
  'web_search="disabled"',
  'check_for_update_on_startup=false',
  'analytics.enabled=false',
  'hide_agent_reasoning=true',
  'model_reasoning_summary="none"',
];

/**
 * How the tutor prompt reaches Codex: as the replacement for its built-in
 * instructions (lean), or, when a plan refuses that, as the AGENTS.md of the
 * working folder, on top of Codex's own instructions.
 */
export type CodexPromptMode = 'replace' | 'agents';

export function codexArgs(request: ChatRequest, options: CodexOptions, mode: CodexPromptMode = 'replace'): { args: string[]; cwd: string } {
  const prompt = promptWithContext(request);
  const id = createHash('sha1').update(prompt).digest('hex').slice(0, 16);
  const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules'];
  for (const value of CODEX_OVERRIDES) args.push('-c', value);
  args.push('-c', `model_reasoning_effort="${request.effort === 'medium' ? 'medium' : 'low'}"`);
  let cwd: string;
  if (mode === 'replace') {
    cwd = join(options.workDir, 'codex', 'run');
    mkdirSync(cwd, { recursive: true });
    args.push('-c', `model_instructions_file=${lit(textFile(join(options.workDir, 'codex', 'prompts'), prompt))}`);
  } else {
    cwd = join(options.workDir, 'codex', id);
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, 'AGENTS.md'), prompt);
  }
  if (request.model && request.model !== 'default') args.push('-m', request.model);
  if (request.tools.length) {
    const server = brainMcpServer(options.repoRoot, options.brainUrl(), request.tools.map((t) => t.name));
    const env = Object.entries(server.env).map(([k, v]) => `${k}=${lit(v)}`).join(', ');
    args.push('-c', `mcp_servers.brain.command=${lit(server.command)}`);
    args.push('-c', `mcp_servers.brain.args=[${server.args.map(lit).join(', ')}]`);
    args.push('-c', `mcp_servers.brain.env={${env}}`);
    args.push('-c', 'mcp_servers.brain.default_tools_approval_mode="approve"');
    // S-290: Codex starts MCP servers lazily and leaves a server that is not ready out of the first request; a stateless turn has no second.
    args.push('-c', 'mcp_optional_startup_grace_ms=10000');
  }
  // Pictures (S-63) as files next to the run, attached with -i.
  const images = (request.images ?? []).map((image, i) => {
    const dir = join(options.workDir, 'codex', 'images');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${createHash('sha1').update(image.data).digest('hex').slice(0, 16)}-${i + 1}.${image.mime.split('/')[1]}`);
    writeFileSync(file, Buffer.from(image.data, 'base64'));
    return file;
  });
  if (images.length) args.push('-i', images.join(','));
  args.push('-C', cwd, '-');
  return { args, cwd };
}

interface CodexItem {
  id?: string;
  type?: string;
  text?: string;
  server?: string;
  tool?: string;
  status?: string;
  error?: { message?: string } | null;
  message?: string;
}

interface CodexLine {
  type?: string;
  thread_id?: string;
  item?: CodexItem;
  usage?: { input_tokens?: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens?: number; reasoning_output_tokens?: number };
  error?: { message?: string };
  message?: string;
}

/** `codex login status` (it writes to stderr): signed in with ChatGPT, with an API key, or not at all. */
export function codexLogin(result: { code: number | null; out: string } | null): 'chatgpt' | 'api-key' | 'other' | 'none' | null {
  if (!result) return null;
  if (/Logged in using ChatGPT/i.test(result.out)) return 'chatgpt';
  if (/API key configured/i.test(result.out)) return 'api-key';
  if (/Not logged in/i.test(result.out) || result.code === 1) return 'none';
  if (result.code === 0) return 'other';
  return null;
}

/** The account's models from `codex debug models` (its catalog as JSON), listed ones only, after "default". */
export function codexModels(out: string): string[] {
  try {
    const catalog = JSON.parse(out.trim().split('\n').find((l) => l.startsWith('{')) ?? '{}') as { models?: { slug?: string; visibility?: string }[] };
    const slugs = (catalog.models ?? []).filter((m) => m.slug && (!m.visibility || m.visibility === 'list')).map((m) => m.slug!);
    return slugs.length ? ['default', ...new Set(slugs)].slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function codexProvider(options: CodexOptions): Provider {
  let checked: { at: number; status: ProviderStatus } | null = null;
  // A plan that will not take replaced instructions gets them as AGENTS.md from then on.
  let promptMode: CodexPromptMode = 'replace';

  async function* turn(request: ChatRequest, cli: CliCommand, mode: CodexPromptMode): AsyncGenerator<Delta, 'retry' | void> {
    const { args, cwd } = codexArgs(request, options, mode);
    const run = runCli(cli, args, { cwd, env: childEnv(), input: messageText(request), signal: request.signal });
    let wrote = false;
    let finished = false;
    let failed = '';
    try {
      for await (const raw of run.lines) {
        let line: CodexLine;
        try {
          line = JSON.parse(raw) as CodexLine;
        } catch {
          continue;
        }
        const item = line.item;
        if (line.type === 'item.started' && item?.type === 'mcp_tool_call') {
          yield { type: 'tool', name: item.tool ?? 'tool', phase: 'start' };
        } else if (line.type === 'item.completed' && item?.type === 'mcp_tool_call') {
          yield { type: 'tool', name: item.tool ?? 'tool', phase: 'end', ok: item.status !== 'failed' && !item.error };
        } else if (line.type === 'item.completed' && item?.type === 'agent_message' && item.text) {
          // Codex sends each message whole: text arrives a message at a time.
          yield { type: 'text', text: wrote ? `\n\n${item.text}` : item.text };
          wrote = true;
        } else if (line.type === 'turn.completed') {
          finished = true;
          const usage = emptyUsage();
          const u = line.usage ?? {};
          // Codex counts cached tokens inside the input; Brain counts them apart.
          usage.cacheReadTokens = u.cached_input_tokens ?? 0;
          usage.inputTokens = Math.max(0, (u.input_tokens ?? 0) - usage.cacheReadTokens);
          usage.cacheWriteTokens = u.cache_write_input_tokens ?? 0;
          usage.outputTokens = (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0);
          usage.costUsd = estimateCost(request.model, usage);
          yield { type: 'usage', model: request.model, usage };
        } else if (line.type === 'turn.failed' || line.type === 'error') {
          failed = line.error?.message ?? line.message ?? failed;
        }
      }
      const { code, stderr } = await run.exited;
      if (request.signal.aborted) return;
      if (finished) return;
      const why = failed || lastLines(stderr);
      if (mode === 'replace' && !wrote && /instructions/i.test(why)) return 'retry';
      checked = null;
      throw new ProviderError(explain(why, code));
    } finally {
      run.stop();
    }
  }

  return {
    id: 'codex',
    label: 'Codex CLI',
    blurb: 'Uses OpenAI’s Codex CLI as you signed in to it (a ChatGPT account), under OpenAI’s terms and your plan’s limits.',
    needsKey: false,
    subscription: {
      setup: (platform) => ({
        tool: 'Codex',
        url: 'https://developers.openai.com/codex/cli',
        install: platform === 'win32' ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
        signIn: 'codex login',
      }),
    },
    keepsHistory: false,
    // "default" passes no -m: Codex's recommended model for the account; the plan's own list comes from its catalog.
    models: { strong: 'default', light: 'default', choices: ['default', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'] },

    async status(): Promise<ProviderStatus> {
      const cli = findCodex(options.bin);
      if (!cli) return { ready: false, cli: 'missing', detail: 'Codex is not installed. Install it, sign in once with “codex login”, then come back.' };
      if (checked && Date.now() - checked.at < statusKeptMs(checked.status.ready)) return checked.status;
      mkdirSync(options.workDir, { recursive: true });
      const login = codexLogin(await runCliOnce(cli, ['login', 'status'], { cwd: options.workDir, env: childEnv(), timeoutMs: 8_000 }).catch(() => null));
      const status: ProviderStatus =
        login === 'none'
          ? { ready: false, cli: 'signed-out', detail: 'Codex is not signed in. In a terminal, type “codex login”, sign in with your ChatGPT account, then try again.' }
          : login === 'api-key'
            ? { ready: true, cli: 'ready', detail: 'Uses your installed Codex and its API key.', warning: 'Codex is signed in with an API key, so it is billed per use, not to your ChatGPT plan. To use the plan, type “codex logout”, then “codex login”, in a terminal.' }
            : { ready: true, cli: login ? 'ready' : undefined, detail: 'Uses your installed Codex and its ChatGPT sign-in.' };
      checked = { at: Date.now(), status };
      return status;
    },

    async listModels(_settings, signal): Promise<string[]> {
      const cli = findCodex(options.bin);
      if (!cli || signal.aborted) return [];
      mkdirSync(options.workDir, { recursive: true });
      const listed = await runCliOnce(cli, ['debug', 'models'], { cwd: options.workDir, env: childEnv(), timeoutMs: 15_000 });
      return listed?.code === 0 ? codexModels(listed.out) : [];
    },

    async *chat(request: ChatRequest): AsyncIterable<Delta> {
      const cli = findCodex(options.bin);
      if (!cli) throw new ProviderError('Codex is not installed on this computer.');
      const first = yield* turn(request, cli, promptMode);
      if (first === 'retry') {
        promptMode = 'agents';
        yield* turn(request, cli, 'agents');
      }
    },
  };
}

function explain(text: string, code: number | null): string {
  if (/not logged in|log ?in|unauthori[sz]ed|401|auth/i.test(text)) return 'Codex is not signed in. In a terminal, type “codex login”, sign in with your ChatGPT account, then try again.';
  if (/usage limit|rate limit|429|quota/i.test(text)) return `Your ChatGPT plan’s Codex limit is reached for now: ${text}`;
  if (/model/i.test(text) && /not (supported|available|found)|does not exist|unknown/i.test(text)) return `Codex does not offer that model on your plan: ${text}. Choose another in Settings → Your AI.`;
  return text ? `Codex stopped: ${text}` : `Codex stopped (exit ${code ?? 'signal'}).`;
}
