/**
 * What Brain's Codex turns send (S-290). Runs real Brain turns through the
 * real `codexProvider` and the real Codex CLI, with Codex's built-in OpenAI
 * provider pointed at a local fake (`fake-openai.ts`): no account, no network,
 * no cost. Every request is counted with o200k_base and split into parts.
 *
 *   pnpm eval:cli:codex --label before                  one 6-turn session per learning mode
 *   pnpm eval:cli:codex --label try --modes balanced -c features.shell_tool=false
 *   pnpm eval:cli:codex --label real --real              your own signed-in Codex, real model, real cache
 *
 * Codex comes from `.tools/codex` (`npm i --prefix .tools/codex @openai/codex`)
 * or `BRAIN_CODEX_REAL`; its home is `.tools/codex-home`, signed in with a
 * dummy API key so it talks to the fake. `-c key=value` adds Codex overrides
 * on top of Brain's own (to try a cut before it goes into codex.ts).
 * `--real` skips the fake: Codex runs signed in to your own ChatGPT account
 * (its usual CODEX_HOME), spends a little of the plan (18 short turns), and
 * the table shows Codex's own usage report per turn, cached tokens included:
 * whether OpenAI's prompt cache really serves a stateless turn's prefix.
 * Numbers go to `server/eval/cli/results/codex-<label>.json` and a table.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { codexProvider } from '../../src/ai/providers/codex';
import { startFakeOpenAI, type FakeRequest } from './fake-openai';
import { MODES, runSession, SESSION, type Mode, type TurnKind } from './session';
import { breakdown, PART_NAMES, PARTS, type Part } from './tokens';


const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const extra = args.flatMap((a, i) => (a === '-c' && args[i + 1] ? [args[i + 1]!] : []));
const label = opt('--label') ?? 'run';
const modes = (opt('--modes')?.split(',') as Mode[] | undefined) ?? MODES;
const here = import.meta.dirname;
const repoRoot = join(here, '..', '..', '..');
const codexBin = process.env.BRAIN_CODEX_REAL ?? join(repoRoot, '.tools', 'codex', 'node_modules', '.bin', 'codex');
const codexHome = join(repoRoot, '.tools', 'codex-home');
const real = args.includes('--real');


export interface TurnResult {
  turn: number;
  kind: TurnKind;
  requests: number;
  warmups: number;
  /** Tokens of the turn's model requests (warm-ups not counted), by part. */
  parts: Record<Part, number>;
  total: number;
  /** Tokens the first request shares with an earlier one: what the prompt cache could reuse. */
  prefix: number;
  cached: number;
  effort: string | null;
  model: string | null;
  /** Whether the request's prompt_cache_key differs from the previous turn's (OpenAI routes its cache by it). */
  cacheKeyChanged: boolean | null;
  otherLabels: Record<string, number>;
  tools: string[];
  /** What Brain's ledger recorded for the turn (Codex's own usage report, read by codex.ts). */
  ledger: { input: number; cacheRead: number; output: number } | null;
  error?: string;
}

function ensureCodex(): void {
  if (!existsSync(codexBin)) throw new Error(`No Codex CLI at ${codexBin}. Install it: npm i --prefix .tools/codex @openai/codex`);
  if (real) {
    const status = spawnSync(codexBin, ['login', 'status'], { encoding: 'utf8' });
    if (!/Logged in using ChatGPT/i.test(`${status.stdout}${status.stderr}`)) throw new Error(`Codex is not signed in with ChatGPT. Sign in once, in a terminal: ${codexBin} login`);
    return;
  }
  if (!existsSync(join(codexHome, 'auth.json'))) {
    mkdirSync(codexHome, { recursive: true });
    // A dummy key: the requests go only to the local fake.
    const r = spawnSync(codexBin, ['login', '--with-api-key'], { input: 'sk-fake-local-only', env: { ...process.env, CODEX_HOME: codexHome }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`codex login failed: ${r.stderr}`);
  }
}

/** A stand-in for the `codex` binary: Brain's own arguments, plus the fake's address (unless real) and any extra overrides. */
function wrapper(dir: string, baseUrl: string | null): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const overrides = [...(baseUrl ? [`openai_base_url="${baseUrl}"`] : []), ...extra].map((o) => `-c ${q(o)}`).join(' ');
  const file = join(dir, 'codex');
  const home = baseUrl ? `export CODEX_HOME=${q(codexHome)}\nif [ "$1" = login ]; then echo 'Logged in using ChatGPT' >&2; exit 0; fi\n` : '';
  writeFileSync(file, `#!/bin/sh\n${home}if [ "$1" = exec ]; then shift; exec ${q(codexBin)} exec ${overrides} "$@"; fi\nexec ${q(codexBin)} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

/** Brain's prompt files for this run (replace mode) and AGENTS.md files (fallback). */
function brainTexts(workDir: string): string[] {
  const out: string[] = [];
  const prompts = join(workDir, 'codex', 'prompts');
  if (existsSync(prompts)) for (const f of readdirSync(prompts)) out.push(readFileSync(join(prompts, f), 'utf8'));
  for (const d of existsSync(join(workDir, 'codex')) ? readdirSync(join(workDir, 'codex')) : []) {
    const agents = join(workDir, 'codex', d, 'AGENTS.md');
    if (existsSync(agents)) out.push(readFileSync(agents, 'utf8'));
  }
  return out;
}

async function runMode(mode: Mode, scratch: string): Promise<TurnResult[]> {
  const fake = await startFakeOpenAI();
  const dir = mkdtempSync(join(scratch, `${mode}-`));
  const workDir = join(dir, 'work');
  const provider = codexProvider({ workDir, repoRoot, brainUrl: () => 'http://127.0.0.1:9', bin: wrapper(dir, real ? null : fake.url) });
  const out: TurnResult[] = [];
  let from = 0;
  let lastKey: string | null = null;
  try {
    await runSession(provider, dir, mode, {
      before: () => (from = fake.requests.length),
      after: (o) => {
        const turnRequests = fake.requests.slice(from);
        const key = turnRequests.find((r) => !r.warmup)?.body.prompt_cache_key ?? null;
        const ledger = o.ledger ? { input: o.ledger.input, cacheRead: o.ledger.cacheRead, output: o.ledger.output } : null;
        const t = summarizeTurn(o.turn, o.kind, turnRequests, brainTexts(workDir), ledger, o.turn === 1 || key === null ? null : key !== lastKey, o.error);
        lastKey = key;
        out.push(t);
        const said = real ? `Codex reports ${t.ledger ? `${t.ledger.input + t.ledger.cacheRead} in (${t.ledger.cacheRead} cached), ${t.ledger.output} out` : 'nothing'}` : `${t.total} tokens, prefix ${t.prefix}, effort ${t.effort}`;
        console.log(`${mode} turn ${t.turn} (${t.kind}): ${said}${t.error ? `, error: ${t.error}` : ''}`);
      },
    });
  } finally {
    await fake.close();
  }
  return out;
}

function summarizeTurn(turn: number, kind: TurnResult['kind'], requests: FakeRequest[], brain: string[], ledger: TurnResult['ledger'], cacheKeyChanged: boolean | null, error?: string): TurnResult {
  const isBrain = (text: string) => brain.some((b) => b.length > 200 && (text.includes(b.slice(0, 300)) || b.includes(text.slice(0, 300))));
  const real = requests.filter((r) => !r.warmup);
  const parts = Object.fromEntries(PARTS.map((p) => [p, 0])) as Record<Part, number>;
  const otherLabels: Record<string, number> = {};
  const tools = new Set<string>();
  for (const r of real) {
    const b = breakdown(r.body, isBrain);
    for (const p of PARTS) parts[p] += b.parts[p];
    for (const [k, v] of Object.entries(b.otherLabels)) otherLabels[k] = (otherLabels[k] ?? 0) + v;
    for (const n of b.toolNames) tools.add(n);
  }
  const first = real[0];
  return {
    turn,
    kind,
    requests: real.length,
    warmups: requests.length - real.length,
    parts,
    total: PARTS.reduce((s, p) => s + parts[p], 0),
    prefix: first?.prefixTokens ?? 0,
    cached: first?.cachedTokens ?? 0,
    effort: first?.body.reasoning?.effort ?? null,
    model: first?.body.model ?? null,
    cacheKeyChanged,
    otherLabels,
    tools: [...tools],
    ledger,
    ...(error ? { error } : {}),
  };
}

/** With --real: Codex's own usage report per turn (input includes the cached part; output includes reasoning). */
export function realTable(results: Record<string, TurnResult[]>): string {
  const rows = Object.entries(results).flatMap(([mode, turns]) => turns.map((t) => `| ${mode} | ${t.turn} ${t.kind} | ${t.ledger ? t.ledger.input + t.ledger.cacheRead : '-'} | ${t.ledger?.cacheRead ?? '-'} | ${t.ledger?.output ?? '-'} |`));
  return ['| Mode | Turn | Input | of it cached | Output (with reasoning) |', '|---|---|---|---|---|', ...rows].join('\n');
}

export function table(results: Record<string, TurnResult[]>): string {
  const head = `| Mode | Turn | ${PARTS.map((p) => PART_NAMES[p]).join(' | ')} | Total | Stable prefix | Effort |`;
  const rows = Object.entries(results).flatMap(([mode, turns]) => turns.map((t) => `| ${mode} | ${t.turn} ${t.kind} | ${PARTS.map((p) => t.parts[p]).join(' | ')} | ${t.total} | ${t.prefix} | ${t.effort ?? '-'} |`));
  return [head, `|---|---|${PARTS.map(() => '---|').join('')}---|---|---|`, ...rows].join('\n');
}

async function main(): Promise<void> {
  ensureCodex();
  const version = spawnSync(codexBin, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const scratch = mkdtempSync(join(tmpdir(), 'brain-cli-eval-'));
  const results: Record<string, TurnResult[]> = {};
  try {
    for (const mode of modes) results[mode] = await runMode(mode, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const resultsDir = join(here, 'results');
  mkdirSync(resultsDir, { recursive: true });
  const file = join(resultsDir, `codex-${label}.json`);
  writeFileSync(file, JSON.stringify({ label, at: new Date().toISOString(), codex: version, real, extraOverrides: extra, session: SESSION, results }, null, 1));
  console.log(`\n${version}${real ? ', real account' : ''}\n\n${real ? realTable(results) : table(results)}\n\nWrote ${file}`);
}

if (process.argv[1]?.endsWith('measure-codex.ts')) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
