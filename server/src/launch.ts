import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export const LAUNCH_ACTIONS = ['learn', 'quiz', 'review', 'know', 'calibrate', 'visualize', 'today', 'next'] as const;
export type LaunchAction = (typeof LAUNCH_ACTIONS)[number];

/** The slash command for an action. Built here, from validated parts, never from free text. */
export function slashCommand(action: LaunchAction, topicId?: string, level?: number): string {
  if (action === 'today' || action === 'next') return `/${action}`;
  if (action === 'review' && !topicId) return '/review';
  if (!topicId || !/^[a-z0-9-]+$/.test(topicId)) throw new Error('a topic is needed for this action');
  return action === 'learn' && level ? `/learn ${topicId} L${level}` : `/${action} ${topicId}`;
}

/**
 * Variables a running Claude Code session hands to its children. A tutoring
 * session opened from here must start clean: with these inherited it would
 * count as a child of that session (no transcript, no project MCP servers).
 */
const SESSION_VARS = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
]);
const SESSION_VAR_PATTERN = /^CLAUDE_CODE_(CHILD|SESSION|MESSAGING)_/;

export function sessionVars(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.keys(env).filter((key) => SESSION_VARS.has(key) || SESSION_VAR_PATTERN.test(key)).sort();
}

/** The environment for a new terminal: everything except another session's markers. */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const drop = new Set(sessionVars(env));
  return Object.fromEntries(Object.entries(env).filter(([key]) => !drop.has(key)));
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell line a terminal runs: Claude Code with the tutor's model and the slash command. */
/**
 * Display settings for a tutoring session, passed for that session only: no
 * thinking summaries, no spinner tips, no "cooked for" line. The terminal
 * should show the conversation and little else.
 */
const QUIET_SETTINGS = { showThinkingSummaries: false, spinnerTipsEnabled: false, showTurnDuration: false };

export function claudeLine(command: string, model: string, env: Record<string, string> = {}, unset: string[] = [], quiet = false): string {
  const vars = Object.entries(env).map(([key, value]) => `${key}=${quote(value)} `).join('');
  // Some terminals hand the new window the launcher's environment, so the markers are also dropped in the shell.
  const clean = unset.length > 0 || vars ? `env ${unset.map((name) => `-u ${name} `).join('')}${vars}` : '';
  const settings = quiet ? `--settings ${quote(JSON.stringify(QUIET_SETTINGS))} ` : '';
  return `${clean}claude --model ${quote(model)} ${settings}${quote(command)}`;
}

/** Terminals we know how to open with a working directory and a command, in order of preference. */
const TERMINALS: Record<string, (cwd: string, shell: string, line: string, title: string) => string[]> = {
  ptyxis: (cwd, shell, line, title) => ['--new-window', '-d', cwd, '-T', title, '--', shell, '-lic', line],
  'gnome-terminal': (cwd, shell, line, title) => [`--working-directory=${cwd}`, `--title=${title}`, '--', shell, '-lic', line],
  kgx: (cwd, shell, line) => ['--working-directory', cwd, '-e', `${shell} -lic ${quote(line)}`],
  konsole: (cwd, shell, line) => ['--workdir', cwd, '-e', shell, '-lic', line],
  ghostty: (cwd, shell, line) => [`--working-directory=${cwd}`, '-e', shell, '-lic', line],
  kitty: (cwd, shell, line, title) => ['--directory', cwd, '--title', title, shell, '-lic', line],
  alacritty: (cwd, shell, line) => ['--working-directory', cwd, '-e', shell, '-lic', line],
  wezterm: (cwd, shell, line) => ['start', '--cwd', cwd, '--', shell, '-lic', line],
  'x-terminal-emulator': (cwd, shell, line) => ['-e', `${shell} -lic ${quote(`cd ${quote(cwd)} && ${line}`)}`],
  xterm: (cwd, shell, line, title) => ['-T', title, '-e', shell, '-lic', `cd ${quote(cwd)} && ${line}`],
};

function onPath(command: string, path = process.env.PATH ?? ''): boolean {
  return path.split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, command), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function findTerminal(preferred?: string): string | null {
  if (preferred && TERMINALS[preferred] && onPath(preferred)) return preferred;
  return Object.keys(TERMINALS).find((name) => onPath(name)) ?? null;
}

export interface LaunchPlan {
  /** Program and arguments that open the terminal, or null when none is available. */
  argv: string[] | null;
  terminal: string | null;
  /** What to type by hand if the window cannot be opened. */
  fallback: string;
}

export function planLaunch(options: { cwd: string; command: string; model: string; terminal?: string; title?: string; env?: Record<string, string>; inherited?: NodeJS.ProcessEnv }): LaunchPlan {
  const line = claudeLine(options.command, options.model, options.env, sessionVars(options.inherited ?? process.env), true);
  const fallback = claudeLine(options.command, options.model, options.env).replace(/'([A-Za-z0-9._-]+)'/g, '$1').replace(/'(\/[^']*)'/, '"$1"');
  const shell = process.env.SHELL || '/bin/bash';
  const title = options.title ?? 'Brain';
  if (process.platform === 'win32') {
    // S-82: a new Command Prompt window in the project folder; values are safe (an action, a slug, a model name, a URL).
    const vars = Object.entries(options.env ?? {}).map(([key, value]) => `set "${key}=${value}" && `).join('');
    const unset = sessionVars(options.inherited ?? process.env).map((name) => `set "${name}=" && `).join('');
    const winLine = `cd /d "${options.cwd}" && ${unset}${vars}claude --model ${options.model} "${options.command}"`;
    return { argv: ['cmd.exe', '/c', 'start', `"${title}"`, 'cmd.exe', '/k', winLine], terminal: 'Command Prompt', fallback: `claude --model ${options.model} "${options.command}"` };
  }
  if (process.platform === 'darwin') {
    const script = `tell application "Terminal" to do script ${JSON.stringify(`cd ${quote(options.cwd)} && ${line}`)}`;
    return { argv: ['osascript', '-e', script, '-e', 'tell application "Terminal" to activate'], terminal: 'Terminal', fallback };
  }
  const terminal = findTerminal(options.terminal);
  if (!terminal) return { argv: null, terminal: null, fallback };
  return { argv: [terminal, ...TERMINALS[terminal]!(options.cwd, shell, line, title)], terminal, fallback };
}

/** Opens the terminal. Resolves to false when it could not be started. */
export function runLaunch(plan: LaunchPlan): Promise<boolean> {
  if (!plan.argv) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      const child = spawn(plan.argv![0]!, plan.argv!.slice(1), { detached: true, stdio: 'ignore', env: cleanEnv() });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
