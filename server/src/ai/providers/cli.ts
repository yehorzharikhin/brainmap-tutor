import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { ChatRequest } from '../types';

/**
 * What the subscription providers share (ADR 0011, 0024): finding the
 * learner's own installed CLI on each OS, starting it without a shell, and
 * reading what it prints line by line. Claude Code, Codex and the Cursor CLI
 * differ only in their arguments and in the shape of their output.
 */

/** How to start a CLI here: the binary, or Node with the npm package's script behind a Windows `.cmd` shim (no shell needed). */
export interface CliCommand {
  command: string;
  prefix: string[];
  /** Only as a last resort (a `.cmd` without its package next to it); arguments then stay simple, never prompt text. */
  shell: boolean;
}

export interface CliPlaces {
  /** File names without an extension; Windows adds `.exe`, `.cmd` and the bare name. */
  names: string[];
  /** Folders under the home folder where an installer puts it, as path segments. */
  homeDirs?: string[][];
  /** Absolute folders per OS (Homebrew on macOS). */
  dirs?: Partial<Record<NodeJS.Platform, string[]>>;
  /** Folders under %LOCALAPPDATA% on Windows, as path segments. */
  localAppData?: string[][];
}

/** Where a CLI may be on each OS: PATH first, then the installers' own folders and npm's global folder on Windows. */
export function cliCandidates(places: CliPlaces, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  const names = platform === 'win32' ? places.names.flatMap((n) => [`${n}.exe`, `${n}.cmd`, n]) : places.names;
  // The target OS's own path rules, whatever this process runs on.
  const join = platform === 'win32' ? win32.join : posix.join;
  const dirs = [
    ...(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean),
    ...(places.homeDirs ?? []).map((segments) => join(home, ...segments)),
    ...(places.dirs?.[platform] ?? []),
    ...(platform === 'win32' && env.APPDATA ? [join(env.APPDATA, 'npm')] : []),
    ...(platform === 'win32' && env.LOCALAPPDATA ? (places.localAppData ?? []).map((segments) => join(env.LOCALAPPDATA!, ...segments)) : []),
  ];
  return [...new Set(dirs.flatMap((dir) => names.map((name) => join(dir, name))))];
}

/** Where editors keep their extensions, under the home folder (desktop, Insiders, open builds, forks, remote servers). */
const EDITOR_EXTENSION_DIRS = ['.vscode', '.vscode-insiders', '.vscode-oss', '.cursor', '.windsurf', '.vscode-server', '.vscode-server-insiders', '.cursor-server'];

/** `1.2.3-linux-x64` and the like, compared by their numbers. */
const versionOf = (dir: string, prefix: string) => dir.slice(prefix.length).split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : -1));
const newer = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? -1) !== (b[i] ?? -1)) return (b[i] ?? -1) - (a[i] ?? -1);
  return 0;
};

/**
 * A CLI that an editor extension carries inside it (the ChatGPT extension's
 * `codex`): `<editor>/extensions/<id>-<version>[-<platform>]/bin/<os-arch>/<name>`,
 * newest version first. Only what is there: nothing is read but folder names.
 */
export function extensionBinaries(extensionId: string, name: string, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  const join = platform === 'win32' ? win32.join : posix.join;
  const file = platform === 'win32' ? `${name}.exe` : name;
  const prefix = `${extensionId}-`;
  const list = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  return EDITOR_EXTENSION_DIRS.flatMap((editor) => {
    const root = join(home, editor, 'extensions');
    return list(root)
      .filter((dir) => dir.startsWith(prefix))
      .sort((a, b) => newer(versionOf(a, prefix), versionOf(b, prefix)))
      .flatMap((dir) => list(join(root, dir, 'bin')).map((target) => join(root, dir, 'bin', target, file)));
  });
}

/**
 * The first candidate that exists. `npmScript` is the package's entry under
 * `node_modules` (for example `['@openai', 'codex', 'bin', 'codex.js']`), run
 * through this Node when only a `.cmd` shim is found, so no shell is needed.
 */
export function findCli(candidates: string[], npmScript?: string[]): CliCommand | null {
  for (const file of candidates) {
    try {
      accessSync(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    } catch {
      continue;
    }
    if (/\.(cmd|bat|ps1)$/i.test(file)) {
      const script = npmScript ? join(dirname(file), 'node_modules', ...npmScript) : null;
      if (script && existsSync(script)) return { command: process.execPath, prefix: [script], shell: false };
      return { command: file, prefix: [], shell: true };
    }
    return { command: file, prefix: [], shell: false };
  }
  return null;
}

/** Arguments for a shell, which only a bare `.cmd` ever needs: empty and spaced arguments quoted. */
const forShell = (args: string[]) => args.map((a) => (a === '' ? '""' : /\s/.test(a) ? `"${a}"` : a));

export interface CliRun {
  /** Every non-empty line the CLI prints on stdout. */
  lines: AsyncIterable<string>;
  /** The exit code (null after a signal) and the end of stderr. */
  exited: Promise<{ code: number | null; stderr: string }>;
  stop(): void;
}

/** Starts a CLI with `input` on stdin; stopping `signal` stops the CLI. */
export function runCli(cli: CliCommand, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input: string; signal?: AbortSignal }): CliRun {
  const all = [...cli.prefix, ...args];
  const child = spawn(cli.command, cli.shell ? forShell(all) : all, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], shell: cli.shell, windowsHide: true });
  const stop = () => {
    if (child.exitCode === null) child.kill('SIGTERM');
  };
  options.signal?.addEventListener('abort', stop, { once: true });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr = (stderr + String(chunk)).slice(-2000)));
  let spawnError = '';
  child.on('error', (error) => (spawnError = error.message));
  const exited = new Promise<{ code: number | null; stderr: string }>((resolve) =>
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', stop);
      resolve({ code, stderr: stderr || spawnError });
    }),
  );
  child.stdin.on('error', () => {});
  child.stdin.end(options.input);
  async function* lines() {
    for await (const raw of createInterface({ input: child.stdout })) if (raw.trim()) yield raw;
  }
  return { lines: lines(), exited, stop };
}

/** A short command (a sign-in check): its exit code and output, or null when it did not finish in time. */
export async function runCliOnce(cli: CliCommand, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number | null; out: string } | null> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  const run = runCli(cli, args, { ...options, input: '', signal });
  let out = '';
  for await (const line of run.lines) out += `${line}\n`;
  const { code, stderr } = await run.exited;
  if (signal.aborted) return null;
  return { code, out: `${out}${stderr}` };
}

/** One file per distinct text (named by its hash) in `dir`, so a thread's turns reuse it; returns its path. */
export function textFile(dir: string, text: string, ext = 'md'): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash('sha1').update(text).digest('hex').slice(0, 16)}.${ext}`);
  if (!existsSync(file)) writeFileSync(file, text);
  return file;
}

/** S-282: the one line a CLI's prompt gets for a tutor thread, so the conversation can travel as plain, append-only parts. */
export const THREAD_FRAME = 'The message holds this thread\'s conversation as parts headed "Learner:" and "You (tutor):", oldest first, after a summary of earlier messages when there is one. Reply to the learner\'s last part.';

/**
 * S-282: a thread's conversation as parts, oldest first, the new message last
 * and written the way it will read as history next turn, so every turn is the
 * last one plus the reply and the new message (a cached prefix). Brain keeps
 * the history; every CLI turn runs stateless (S-73).
 */
export function threadParts(request: Pick<ChatRequest, 'summary' | 'history' | 'user'>): string[] {
  return [
    ...(request.summary ? [`Earlier in this thread (summary):\n${request.summary}`] : []),
    ...request.history.map((m) => `${m.role === 'user' ? 'Learner' : 'You (tutor)'}: ${m.content}`),
    `Learner: ${request.user}`,
  ];
}

/** What a CLI gets on stdin or as its argument: a thread's conversation, or the plain message of a one-off request. */
export const messageText = (request: ChatRequest) => (request.thread ? threadParts(request).join('\n\n') : request.user);

/** The prompt file of a CLI that has no separate system prompt for the thread's context (Codex, Cursor). */
export const promptWithContext = (request: ChatRequest) => [request.system, request.context, request.thread ? THREAD_FRAME : ''].filter(Boolean).join('\n\n');

/**
 * How long a CLI's answer about its sign-in is kept. "Signed in" for five minutes: the app asks after every reply and
 * each check starts the CLI once more; a sign-out in between shows as the next reply's failure, which drops the kept
 * answer. "Not signed in" for three seconds, so Check again sees a new sign-in at once.
 */
export const statusKeptMs = (ready: boolean) => (ready ? 5 * 60_000 : 3_000);

/** The last lines of a CLI's error output, in one line. */
export const lastLines = (text: string, n = 3) => text.trim().split('\n').slice(-n).join(' ').trim();

/** How a CLI starts Brain's MCP server for the tutor; `only` limits the tools it lists (`BRAIN_TOOLS`). */
export function brainMcpServer(repoRoot: string, brainUrl: string, only?: string[]): { command: string; args: string[]; env: Record<string, string> } {
  const loader = join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
  return {
    command: process.execPath,
    args: ['--import', pathToFileURL(loader).href, join(repoRoot, 'mcp', 'src', 'main.ts')],
    env: { BRAIN_URL: brainUrl, BRAIN_AUTOSTART: '0', BRAIN_KEEP_SESSION: '1', ...(only?.length ? { BRAIN_TOOLS: only.join(',') } : {}) },
  };
}
