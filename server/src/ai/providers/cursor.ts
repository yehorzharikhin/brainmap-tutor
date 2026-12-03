import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { cleanEnv } from '../../launch';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderStatus } from '../types';
import { brainMcpServer, cliCandidates, findCli, lastLines, messageText, promptWithContext, runCli, runCliOnce, type CliCommand } from './cli';

/**
 * The learner's own Cursor CLI, as they signed in to it (S-168, ADR 0024).
 *
 * Runs the installed `agent` (once `cursor-agent`) in print mode with
 * stream-json output, signed in with the learner's own Cursor account. Every
 * turn is stateless (S-73): Brain keeps the conversation and passes it in.
 * The CLI has no system-prompt flag, so the tutor prompt is the `AGENTS.md`
 * of a workspace folder of Brain's own (one per prompt, so it is reused);
 * that folder also denies writes, shell and web in `.cursor/cli.json`, and
 * the CLI runs in ask mode, never with `--force`. Brain's MCP server, limited
 * to the lookup tool, is there only when a lookup is offered.
 */

export interface CursorOptions {
  /** A folder outside any project, so the CLI loads no project's rules or MCP servers. */
  workDir: string;
  repoRoot: string;
  brainUrl: () => string;
  /** Override the binary (tests use a fake one). */
  bin?: string;
}

/** The installer puts `agent` (and the older `cursor-agent`) in ~/.local/bin, on Windows under %LOCALAPPDATA%\cursor-agent. */
export function cursorCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  // `agent` is a common word: on PATH only the unambiguous `cursor-agent` counts; `agent` only in the installer's own folders.
  const own = cliCandidates({ names: ['cursor-agent'], homeDirs: [['.local', 'bin']], localAppData: [['cursor-agent']] }, env, platform, home);
  const plain = cliCandidates({ names: ['agent'], homeDirs: [['.local', 'bin']], localAppData: [['cursor-agent']] }, { ...env, PATH: '', Path: '' }, platform, home);
  return [...own, ...plain];
}

/**
 * On Windows the installer's `.cmd` starts its own Node with `index.js` next
 * to it; run those directly so no shell is needed. Without them the `.cmd`
 * runs through a shell, and the message then travels in a file.
 */
export function findCursor(bin?: string): CliCommand | null {
  const found = findCli(bin ? [bin] : cursorCandidates());
  if (!found?.shell) return found;
  for (const dir of [dirname(found.command), ...versionDirs(dirname(found.command))]) {
    const node = join(dir, 'node.exe');
    const script = join(dir, 'index.js');
    if (existsSync(node) && existsSync(script)) return { command: node, prefix: [script], shell: false };
  }
  return found;
}

function versionDirs(dir: string): string[] {
  try {
    return readdirSync(join(dir, 'versions'))
      .sort()
      .reverse()
      .map((v) => join(dir, 'versions', v));
  } catch {
    return [];
  }
}

/** No API key or token from the environment (they would bill elsewhere), no browser opened from a background run. */
function childEnv(): NodeJS.ProcessEnv {
  const env = cleanEnv();
  delete env.CURSOR_API_KEY;
  delete env.CURSOR_AUTH_TOKEN;
  env.NO_OPEN_BROWSER = '1';
  return env;
}

/** Read-only for the tutor: deny rules win over any allow rule (Cursor's permissions reference). */
export const CURSOR_PERMISSIONS = { permissions: { allow: [], deny: ['Write(**)', 'Shell(*)', 'WebFetch(*)'] } };

/** Above this the message goes in a file: Windows caps a command line at about 32k characters. */
const ARG_LIMIT = 16_000;

const hash = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16);

/** The workspace for one prompt: its AGENTS.md is the tutor's instructions, its `.cursor/cli.json` the deny rules. */
export function cursorWorkspace(request: ChatRequest, options: CursorOptions): string {
  const prompt = promptWithContext(request);
  const dir = join(options.workDir, 'cursor', hash(prompt));
  mkdirSync(join(dir, '.cursor'), { recursive: true });
  if (!existsSync(join(dir, 'AGENTS.md'))) writeFileSync(join(dir, 'AGENTS.md'), prompt);
  writeFileSync(join(dir, '.cursor', 'cli.json'), JSON.stringify(CURSOR_PERMISSIONS, null, 1));
  const mcp = join(dir, '.cursor', 'mcp.json');
  if (request.tools.length) {
    const server = brainMcpServer(options.repoRoot, options.brainUrl(), request.tools.map((t) => t.name));
    writeFileSync(mcp, JSON.stringify({ mcpServers: { brain: server } }, null, 1));
  } else if (existsSync(mcp)) rmSync(mcp);
  return dir;
}

/** The prompt argument: the message itself, or (too long, a shell, or images) a pointer to files in the workspace. */
export function cursorPrompt(request: ChatRequest, dir: string, viaShell: boolean): string {
  let text = messageText(request);
  const images = (request.images ?? []).map((image, i) => {
    const name = `image-${hash(image.data)}-${i + 1}.${image.mime.split('/')[1]}`;
    writeFileSync(join(dir, name), Buffer.from(image.data, 'base64'));
    return `./${name}`;
  });
  if (images.length) text += `\n\n(The learner attached ${images.length === 1 ? 'a picture' : 'pictures'}: ${images.join(', ')}. Look at ${images.length === 1 ? 'it' : 'them'}.)`;
  if (viaShell || text.length > ARG_LIMIT) {
    const name = `message-${hash(text)}.md`;
    writeFileSync(join(dir, name), text);
    return `The learner's message is in the file ./${name}. Read it, then answer it as the tutor.`;
  }
  // A leading dash would read as an option.
  return text.startsWith('-') ? `The learner now:\n\n${text}` : text;
}

export function cursorArgs(request: ChatRequest, dir: string, prompt: string): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--mode', 'ask', '--trust', '--workspace', dir];
  if (request.model && request.model !== 'default') args.push('--model', request.model);
  if (request.tools.length) args.push('--approve-mcps');
  return [...args, prompt];
}

interface CursorLine {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  model?: string;
  timestamp_ms?: number;
  model_call_id?: string;
  call_id?: string;
  message?: { content?: { type?: string; text?: string }[] };
  tool_call?: Record<string, { args?: Record<string, unknown>; result?: { success?: unknown; error?: unknown }; name?: string }>;
  usage?: Record<string, number | undefined>;
}

/** The tool's own name: a function tool by name, an MCP tool by its tool name, else the kind (`readToolCall` → read). */
function toolName(call: CursorLine['tool_call']): { name: string; ok: boolean } {
  const [kind, body] = Object.entries(call ?? {})[0] ?? ['tool', {}];
  const named = body?.name ?? (body?.args?.toolName as string | undefined) ?? (body?.args?.name as string | undefined) ?? kind.replace(/ToolCall$/, '');
  return { name: String(named).replace(/^mcp__brain__|^brain[-_:]/, ''), ok: !body?.result?.error };
}

/** Token counts in either spelling (the CLI's `usage` follows the SDK's camelCase; older builds may differ). */
function usageOf(raw: CursorLine['usage']) {
  const pick = (...keys: string[]) => keys.map((k) => raw?.[k]).find((v) => typeof v === 'number') ?? 0;
  const usage = emptyUsage();
  usage.inputTokens = pick('inputTokens', 'input_tokens');
  usage.outputTokens = pick('outputTokens', 'output_tokens');
  usage.cacheReadTokens = pick('cacheReadTokens', 'cache_read_input_tokens');
  usage.cacheWriteTokens = pick('cacheWriteTokens', 'cache_creation_input_tokens');
  return usage;
}

/** What `agent status` says, read loosely: its wording and exit codes are not documented. */
export function cursorSignedIn(result: { code: number | null; out: string } | null): boolean | null {
  if (!result) return null;
  if (/not (logged|signed) in|not authenticated|unauthenticated|log ?in required|please (log|sign) in|no (account|credentials)/i.test(result.out)) return false;
  if (/logged in|signed in|authenticated|@/i.test(result.out)) return true;
  return result.code === 0 ? null : false;
}

/** Model ids from `agent models`: the first word of each line that looks like an id (its layout is not documented). */
export function cursorModels(out: string): string[] {
  const ids = out
    .split('\n')
    .map((line) => line.replace(/^[\s*•>-]+/, '').split(/[\s:(]/)[0] ?? '')
    .filter((id) => /^[a-z][a-z0-9._-]*$/i.test(id) && /[\d-]|^auto$/i.test(id) && !/^https?/i.test(id));
  return [...new Set(ids.filter((id) => id !== 'default'))].slice(0, 11);
}

export function cursorProvider(options: CursorOptions): Provider {
  let checked: { at: number; status: ProviderStatus } | null = null;
  return {
    id: 'cursor',
    label: 'Cursor CLI',
    blurb: 'Runs your installed Cursor CLI, signed in with your own Cursor account. Usage counts against your plan; your plan’s terms apply.',
    needsKey: false,
    subscription: {
      setup: (platform) => ({
        tool: 'the Cursor CLI',
        url: 'https://cursor.com/docs/cli/installation',
        install: platform === 'win32' ? "irm 'https://cursor.com/install?win32=true' | iex" : 'curl https://cursor.com/install -fsS | bash',
        signIn: 'agent login',
      }),
    },
    keepsHistory: false,
    // "default" passes no --model: the account's own default (Plus plans have no Auto); model ids differ per plan, see `agent models`.
    models: { strong: 'default', light: 'default', choices: ['default', 'auto'] },

    async status(): Promise<ProviderStatus> {
      const cli = findCursor(options.bin);
      if (!cli) return { ready: false, cli: 'missing', detail: 'The Cursor CLI is not installed. Install it, sign in once with “agent login”, then come back.' };
      // A ready answer is kept a while (Settings asks often); a signed-out one only briefly, so Check again sees a new sign-in.
      if (checked && Date.now() - checked.at < (checked.status.ready ? 15_000 : 3_000)) return checked.status;
      mkdirSync(options.workDir, { recursive: true });
      const signedIn = cursorSignedIn(await runCliOnce(cli, ['status'], { cwd: options.workDir, env: childEnv(), timeoutMs: 8_000 }).catch(() => null));
      const status: ProviderStatus =
        signedIn === false
          ? { ready: false, cli: 'signed-out', detail: 'The Cursor CLI is not signed in. In a terminal, type “agent login”, sign in, then try again.' }
          : { ready: true, cli: signedIn ? 'ready' : undefined, detail: 'Uses your installed Cursor CLI and its sign-in.' };
      checked = { at: Date.now(), status };
      return status;
    },

    /** The account's models from `agent models` (S-108), after "default", so the test keeps the account's own default. */
    async listModels(_settings, signal): Promise<string[]> {
      const cli = findCursor(options.bin);
      if (!cli || signal.aborted) return [];
      mkdirSync(options.workDir, { recursive: true });
      const listed = await runCliOnce(cli, ['models'], { cwd: options.workDir, env: childEnv(), timeoutMs: 15_000 });
      return listed?.code === 0 ? ['default', ...cursorModels(listed.out)] : [];
    },

    async *chat(request: ChatRequest): AsyncIterable<Delta> {
      const cli = findCursor(options.bin);
      if (!cli) throw new ProviderError('The Cursor CLI is not installed on this computer.');
      const dir = cursorWorkspace(request, options);
      const run = runCli(cli, cursorArgs(request, dir, cursorPrompt(request, dir, cli.shell)), { cwd: dir, env: childEnv(), input: '', signal: request.signal });
      const pending = new Map<string, string>();
      let wrote = false;
      let gap = false;
      let finished = false;
      try {
        for await (const raw of run.lines) {
          let line: CursorLine;
          try {
            line = JSON.parse(raw) as CursorLine;
          } catch {
            continue;
          }
          if (line.type === 'assistant') {
            // Only streamed deltas carry new text; the flush before a tool call and the final one repeat it.
            if (line.timestamp_ms === undefined || line.model_call_id) continue;
            const text = (line.message?.content ?? []).map((c) => c.text ?? '').join('');
            if (!text) continue;
            if (gap && wrote) yield { type: 'text', text: '\n\n' };
            gap = false;
            wrote = true;
            yield { type: 'text', text };
          } else if (line.type === 'tool_call') {
            const { name, ok } = toolName(line.tool_call);
            if (line.subtype === 'started') {
              pending.set(line.call_id ?? name, name);
              yield { type: 'tool', name, phase: 'start' };
            } else if (line.subtype === 'completed') {
              gap = true;
              yield { type: 'tool', name: pending.get(line.call_id ?? '') ?? name, phase: 'end', ok };
            }
          } else if (line.type === 'result') {
            finished = true;
            if (line.is_error || (line.subtype && line.subtype !== 'success')) throw new ProviderError(line.result?.trim() || 'The Cursor CLI stopped with an error.');
            // A build without partial output still ends with the whole reply.
            if (!wrote && line.result) yield { type: 'text', text: line.result };
            const usage = usageOf(line.usage);
            usage.costUsd = estimateCost(request.model, usage);
            yield { type: 'usage', model: request.model, usage };
          }
        }
        const { code, stderr } = await run.exited;
        if (request.signal.aborted) return;
        if (!finished) {
          // A failed run may mean a sign-out since the last check: look again next time.
          checked = null;
          throw new ProviderError(explain(stderr, code));
        }
      } finally {
        run.stop();
      }
    },
  };
}

function explain(stderr: string, code: number | null): string {
  const text = lastLines(stderr);
  if (/log ?in|auth|credential|unauthori[sz]ed/i.test(text)) return 'The Cursor CLI is not signed in. In a terminal, type “agent login”, sign in, then try again.';
  if (/headless.*disabled|disable.*headless/i.test(text)) return 'Your Cursor team has turned off the CLI’s headless mode, which Brain needs.';
  if (/model/i.test(text) && /not (available|allowed)|restrict|blocked|unknown/i.test(text)) return `Cursor does not offer that model on your plan: ${text}. Choose another in Settings → Your AI.`;
  return text ? `The Cursor CLI stopped: ${text}` : `The Cursor CLI stopped (exit ${code ?? 'signal'}).`;
}
