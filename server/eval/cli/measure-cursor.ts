/**
 * What Brain's Cursor turns cost (S-290). Runs real Brain turns through the
 * real `cursorProvider` and the Cursor CLI signed in to the owner's account,
 * so it spends a little of that plan (18 short turns, about 0.1-0.3M tokens).
 * Per turn it keeps the CLI's own usage report (the whole prompt: Cursor's
 * server-side system prompt and tools included), the model calls, Brain's own
 * part (AGENTS.md and the message, counted with o200k_base), and, through a
 * counting proxy on the CLI's `--endpoint`, what the client itself uploaded.
 *
 *   pnpm eval:cli:cursor --label first                 the three learning modes, as Brain runs today
 *   pnpm eval:cli:cursor --label first --variant bare  Brain's prompt in the message, --exclude-workspace-context
 *   pnpm eval:cli:cursor --label x --modes balanced --model auto --no-proxy
 *
 * The CLI comes from `.tools/cursor/<version>/cursor-agent` or BRAIN_CURSOR_REAL
 * and must be signed in (`cursor-agent login`; this script never signs in).
 * Counts go to `results/cursor-<label>-<variant>.json`; nothing the proxy saw
 * is written there (it may hold account details): its strings go only to the
 * ignored `runs/` folder.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cursorProvider } from '../../src/ai/providers/cursor';
import { startCountingProxy, type CountingProxy } from './cursor-proxy';
import { MODES, runSession, SESSION, type Mode, type TurnKind } from './session';
import { countTokens } from './tokens';

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const label = opt('--label') ?? 'run';
const variant = (opt('--variant') ?? 'brain') as 'brain' | 'bare';
const modes = (opt('--modes')?.split(',') as Mode[] | undefined) ?? MODES;
const model = opt('--model');
const useProxy = !args.includes('--no-proxy');
const here = import.meta.dirname;
const repoRoot = join(here, '..', '..', '..');

/** The CLI to measure: BRAIN_CURSOR_REAL, else the newest version under `.tools/cursor`. */
export function cursorBin(root = repoRoot): string | null {
  if (process.env.BRAIN_CURSOR_REAL) return process.env.BRAIN_CURSOR_REAL;
  const dir = join(root, '.tools', 'cursor');
  if (!existsSync(dir)) return null;
  const versions = readdirSync(dir).filter((v) => existsSync(join(dir, v, 'cursor-agent'))).sort();
  return versions.length ? join(dir, versions.at(-1)!, 'cursor-agent') : null;
}

export interface CursorTurn {
  turn: number;
  kind: TurnKind;
  /** The CLI's own usage report for the turn (what the plan is charged for). */
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number } | null;
  /** Prompt tokens the turn sent in all (input, cache reads and writes). */
  prompt: number | null;
  modelCalls: number;
  toolCalls: string[];
  /** Brain's own part, counted with o200k_base: the workspace's AGENTS.md (the tutor prompt and context) and the message. */
  brain: { agentsMd: number; message: number };
  /** Prompt tokens beyond Brain's part: Cursor's system prompt, tools, rules, environment (an estimate: tokenizers differ). */
  cursorAdds: number | null;
  /** What the client uploaded through the proxy during the turn. */
  client: { requests: number; bytes: number; textTokens: number } | null;
  ms: number;
  error?: string;
}

/** A stand-in for `cursor-agent`: Brain's arguments plus the proxy endpoint; keeps the JSON lines and the prompt argument. */
function wrapper(dir: string, bin: string, endpoint: string | null): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const file = join(dir, 'cursor-agent');
  const bare = variant === 'bare';
  writeFileSync(
    file,
    [
      '#!/usr/bin/env bash',
      `C=${q(bin)}`,
      'if [ "$1" != "-p" ]; then exec "$C" "$@"; fi',
      'ARGS=("$@")',
      'LAST=$((${#ARGS[@]} - 1))',
      'WS=""',
      'for ((i = 0; i < LAST; i++)); do if [ "${ARGS[$i]}" = "--workspace" ]; then WS="${ARGS[$((i + 1))]}"; fi; done',
      `printf '%s' "\${ARGS[$LAST]}" > ${q(join(dir, 'last-prompt.txt'))}`,
      'EXTRA=()',
      endpoint ? `EXTRA+=(--endpoint ${q(endpoint)})` : '',
      // The bare variant: no workspace context (rules, skills, AGENTS.md); Brain's prompt rides in the message instead.
      bare ? 'EXTRA+=(--exclude-workspace-context); ARGS[$LAST]="$(cat "$WS/AGENTS.md")"$\'\\n\\n---\\n\\n\'"${ARGS[$LAST]}"' : '',
      `"$C" "\${EXTRA[@]}" "\${ARGS[@]}" | tee -a ${q(join(dir, 'lines.jsonl'))}`,
      'exit ${PIPESTATUS[0]}',
      '',
    ].join('\n'),
  );
  chmodSync(file, 0o755);
  return file;
}

interface Line {
  type?: string;
  subtype?: string;
  usage?: Record<string, number>;
  tool_call?: Record<string, unknown>;
}

const pick = (u: Record<string, number> | undefined, ...keys: string[]) => keys.map((k) => u?.[k]).find((v) => typeof v === 'number') ?? 0;

function readLines(file: string, from: number): { lines: Line[]; size: number } {
  if (!existsSync(file)) return { lines: [], size: from };
  const text = readFileSync(file, 'utf8');
  const lines = text
    .slice(from)
    .split('\n')
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Line];
      } catch {
        return [];
      }
    });
  return { lines, size: text.length };
}

/** The newest workspace Brain made (one per prompt) and its AGENTS.md. */
function agentsMd(workDir: string): string {
  const root = join(workDir, 'cursor');
  if (!existsSync(root)) return '';
  const dirs = readdirSync(root)
    .map((d) => join(root, d))
    .filter((d) => existsSync(join(d, 'AGENTS.md')))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return dirs.length ? readFileSync(join(dirs[0]!, 'AGENTS.md'), 'utf8') : '';
}

async function runMode(mode: Mode, scratch: string, bin: string, proxy: CountingProxy | null): Promise<CursorTurn[]> {
  const dir = mkdtempSync(join(scratch, `${mode}-`));
  const workDir = join(dir, 'work');
  const provider = cursorProvider({ workDir, repoRoot, brainUrl: () => 'http://127.0.0.1:9', bin: wrapper(dir, bin, proxy?.url ?? null) });
  const out: CursorTurn[] = [];
  let offset = 0;
  let fromRequest = 0;
  let started = 0;
  await runSession(
    provider,
    dir,
    mode,
    {
      before: () => {
        fromRequest = proxy?.requests.length ?? 0;
        started = Date.now();
      },
      after: (o) => {
        const { lines, size } = readLines(join(dir, 'lines.jsonl'), offset);
        offset = size;
        const result = lines.findLast((l) => l.type === 'result');
        const usage = result?.usage ? { input: pick(result.usage, 'inputTokens', 'input_tokens'), cacheRead: pick(result.usage, 'cacheReadTokens', 'cache_read_input_tokens'), cacheWrite: pick(result.usage, 'cacheWriteTokens', 'cache_creation_input_tokens'), output: pick(result.usage, 'outputTokens', 'output_tokens') } : null;
        const prompt = usage ? usage.input + usage.cacheRead + usage.cacheWrite : null;
        const promptArg = existsSync(join(dir, 'last-prompt.txt')) ? readFileSync(join(dir, 'last-prompt.txt'), 'utf8') : '';
        const brain = { agentsMd: countTokens(agentsMd(workDir)), message: countTokens(promptArg) };
        const requests = proxy?.requests.slice(fromRequest) ?? [];
        const t: CursorTurn = {
          turn: o.turn,
          kind: o.kind,
          usage,
          prompt,
          // Per-call usage lines (CURSOR_EMIT_MODEL_CALL_USAGE) when the CLI writes them, else one call per result.
          modelCalls: Math.max(lines.filter((l) => l.type !== 'result' && l.usage).length, result ? 1 : 0),
          toolCalls: lines.filter((l) => l.type === 'tool_call' && l.subtype === 'started').map((l) => Object.keys(l.tool_call ?? {})[0] ?? 'tool'),
          brain,
          cursorAdds: prompt === null ? null : prompt - brain.agentsMd - brain.message,
          client: proxy ? { requests: requests.length, bytes: requests.reduce((n, r) => n + r.requestBytes, 0), textTokens: requests.reduce((n, r) => n + r.textTokens, 0) } : null,
          ms: Date.now() - started,
          ...(o.error ? { error: o.error } : {}),
        };
        out.push(t);
        console.log(`${mode} turn ${t.turn} (${t.kind}): prompt ${t.prompt ?? '?'} (Brain ${brain.agentsMd} + ${brain.message}), output ${usage?.output ?? '?'}, ${t.modelCalls} model call(s)${t.error ? `, error: ${t.error}` : ''}`);
      },
    },
    model,
  );
  // Only the ignored runs folder gets what the proxy saw.
  if (proxy) {
    const runs = join(here, 'runs', `cursor-${label}-${variant}`);
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, `${mode}-requests.json`), JSON.stringify(proxy.requests.slice(0), null, 1));
  }
  return out;
}

export function cursorTable(results: Record<string, CursorTurn[]>): string {
  const head = '| Mode | Turn | AGENTS.md (Brain) | Message (Brain) | Prompt, CLI usage | of it cache reads | Cursor adds | Output | Model calls | Client upload (text tokens) |';
  const rows = Object.entries(results).flatMap(([mode, turns]) =>
    turns.map((t) => `| ${mode} | ${t.turn} ${t.kind} | ${t.brain.agentsMd} | ${t.brain.message} | ${t.prompt ?? '-'} | ${t.usage?.cacheRead ?? '-'} | ${t.cursorAdds ?? '-'} | ${t.usage?.output ?? '-'} | ${t.modelCalls} | ${t.client?.textTokens ?? '-'} |`),
  );
  return [head, '|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

async function main(): Promise<void> {
  const bin = cursorBin();
  if (!bin) throw new Error('No Cursor CLI. Download it into .tools/cursor/<version>/ (see server/eval/cli/RESULTS.md) or set BRAIN_CURSOR_REAL.');
  const status = spawnSync(bin, ['status'], { encoding: 'utf8', env: { ...process.env, NO_OPEN_BROWSER: '1' } });
  const said = `${status.stdout}${status.stderr}`;
  if (/not (logged|signed) in|authentication required/i.test(said) || status.status !== 0) {
    console.error(`The Cursor CLI is not signed in, so nothing can be measured. Sign in once, in a terminal:\n\n  ${bin} login\n\nthen run this again.`);
    process.exitCode = 2;
    return;
  }
  const version = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.trim();
  process.env.CURSOR_EMIT_MODEL_CALL_USAGE = '1';
  const proxy = useProxy ? await startCountingProxy() : null;
  const scratch = mkdtempSync(join(tmpdir(), 'brain-cursor-eval-'));
  const results: Record<string, CursorTurn[]> = {};
  try {
    for (const mode of modes) results[mode] = await runMode(mode, scratch, bin, proxy);
  } finally {
    await proxy?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  const resultsDir = join(here, 'results');
  mkdirSync(resultsDir, { recursive: true });
  const file = join(resultsDir, `cursor-${label}-${variant}.json`);
  writeFileSync(file, JSON.stringify({ label, variant, at: new Date().toISOString(), cursor: version, model: model ?? 'default', proxy: useProxy, session: SESSION, results }, null, 1));
  console.log(`\nCursor CLI ${version}, ${variant}\n\n${cursorTable(results)}\n\nWrote ${file}`);
}

if (process.argv[1]?.endsWith('measure-cursor.ts')) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
