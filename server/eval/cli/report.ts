/**
 * Writes `server/eval/cli/RESULTS.md` (S-290) from the measurements in
 * `results/`: Codex per turn and part before and after the lean overrides,
 * a real-account Codex run when there is one, and the Cursor runs when the
 * owner has made them.
 *
 *   pnpm --filter @brain/server exec tsx eval/cli/report.ts
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLANS, type StudyMode } from '@brain/core';
import { cursorTable, type CursorTurn } from './measure-cursor';
import { realTable, table, type TurnResult } from './measure-codex';
import { PART_NAMES, PARTS } from './tokens';

const here = import.meta.dirname;
const results = join(here, 'results');
const read = <T>(name: string): T | null => (existsSync(join(results, name)) ? (JSON.parse(readFileSync(join(results, name), 'utf8')) as T) : null);

interface CodexFile {
  codex: string;
  at: string;
  real?: boolean;
  results: Record<string, TurnResult[]>;
}
interface CursorFile {
  cursor: string;
  at: string;
  variant: string;
  model: string;
  results: Record<string, CursorTurn[]>;
}

const before = read<CodexFile>('codex-before.json');
const after = read<CodexFile>('codex-after.json');
const realCodex = read<CodexFile>('codex-real.json');
const cursorRuns = readdirSync(results)
  .filter((f) => f.startsWith('cursor-') && f.endsWith('.json'))
  .map((f) => read<CursorFile>(f)!);

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (a: number, b: number) => `${b < a ? '−' : '+'}${Math.abs(Math.round((1 - b / a) * 100))}%`;

function summary(): string {
  if (!before || !after) return '';
  const rows = Object.keys(after.results).map((mode) => {
    const b = before.results[mode] ?? [];
    const a = after.results[mode] ?? [];
    const per = (ts: TurnResult[], f: (t: TurnResult) => number) => Math.round(mean(ts.map(f)));
    const prefixShare = (ts: TurnResult[]) => `${Math.round(mean(ts.slice(1).map((t) => t.prefix / t.total)) * 100)}%`;
    return `| ${mode} | ${per(b, (t) => t.total)} → ${per(a, (t) => t.total)} (${pct(per(b, (t) => t.total), per(a, (t) => t.total))}) | ${per(b, (t) => t.total - t.parts.brainPrompt - t.parts.conversation)} → ${per(a, (t) => t.total - t.parts.brainPrompt - t.parts.conversation)} | ${per(a, (t) => t.parts.brainPrompt)} | ${prefixShare(b)} → ${prefixShare(a)} | ${[...new Set(a.map((t) => t.effort))].join(', ')} | ${a.slice(1).every((t) => t.cacheKeyChanged) ? 'new every turn' : 'stable'} |`;
  });
  return [
    '| Mode | Tokens per turn (mean of 6) | Codex’s own part per turn | Brain’s prompt and context | Prefix shared with the last turn | Effort sent | prompt_cache_key |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

function plusShares(): string {
  const plan = PLANS['chatgpt-plus'];
  if (!plan.uncachedPerHour) return '';
  const modes = Object.keys(plan.uncachedPerHour) as StudyMode[];
  const share = (n: number) => `${((n * 10) / plan.limit[0]) * 100 < 10 ? (((n * 10) / plan.limit[0]) * 100).toFixed(1) : Math.round(((n * 10) / plan.limit[0]) * 100)}%`;
  return [
    '| Mode | Uncached tokens per hour, cache works → no cache hits | 10 hours of a Plus week |',
    '|---|---|---|',
    ...modes.map((m) => {
      const [low, high] = plan.uncachedPerHour![m];
      return `| ${m} | ${Math.round(low / 1000)}k → ${Math.round(high / 1000)}k | ${share(low)} → ${share(high)} |`;
    }),
  ].join('\n');
}

const lines: string[] = [];
lines.push('# What Codex and Cursor send per Brain turn (S-290)');
lines.push('');
lines.push(
  `Written by \`server/eval/cli/report.ts\` from \`results/\`. Codex: ${after?.codex ?? before?.codex ?? 'not measured'} (\`npm i --prefix .tools/codex @openai/codex\`), measured ${after ? day(after.at) : '-'}. Cursor CLI: ${cursorRuns[0]?.cursor ?? '2026.11.30-6facbbb, downloaded, not signed in: not measured yet'}.`,
);
lines.push('');
lines.push('## How');
lines.push('');
lines.push(
  'Real Brain turns (`buildServer` on a fresh demo database, the real `codexProvider` and the real Codex CLI) for one fixed session per learning mode: a learn kickoff on gradient descent, four learner messages, the end turn (`session.ts`). Codex’s built-in OpenAI provider is pointed at a local fake Responses endpoint (`fake-openai.ts`, WebSocket and SSE, a short canned reply of about 70 tokens), so no account or network is used. Every request is counted with o200k_base (`js-tiktoken`) and split into parts (`tokens.ts`); tool definitions are counted as their JSON. "Prefix shared" is the run of tokens a request has in common with the previous one: what a prompt cache could reuse. Real replies are longer than the canned one, so the conversation part grows faster in real use.',
);
lines.push('');
lines.push('```');
lines.push('pnpm eval:cli:codex --label after          # the fake, all three modes');
lines.push('pnpm eval:cli:codex --label real --real    # your own signed-in Codex: real cache hits (spends a little of the plan)');
lines.push('pnpm eval:cli:cursor --label first         # the Cursor CLI, signed in (spends a little of the plan)');
lines.push('pnpm --filter @brain/server exec tsx eval/cli/report.ts');
lines.push('```');
lines.push('');
lines.push('## Codex: tokens per turn, before and after the lean overrides');
lines.push('');
lines.push(summary());
lines.push('');
lines.push(
  'Lean (in `CODEX_OVERRIDES`, `server/src/ai/providers/codex.ts`): each cut measured alone on a bare one-line turn (tokens it saves): sub-agent tools and role messages `agents.enabled=false` 2,052; web search off (already there) 2,859; shell `features.shell_tool=false` 758; goals 664; `tools.experimental_request_user_input.enabled=false` 563; skills list `skills.include_instructions=false` 511; collaboration-mode message 206; environment context (cwd, shell, date) 172; sleep tool 112; image viewing 100; permissions message 70. The rest of the list (plugins, browser and computer use, image generation, tool suggestions, plan tool, unified exec, apps) changed nothing here, signed in with a key; they stay off in case a ChatGPT sign-in turns them on. Codex’s own coding instructions (5k tokens) were already replaced by Brain’s prompt (`model_instructions_file`).',
);
lines.push('');
lines.push(
  'What stays: Codex’s code-mode tool `exec` with `wait` and `send_message_to_user_async`, 2,495 tokens. Every model in Codex 0.172’s catalog is `code_mode_only`; switching its host off (`features.code_mode_host=false`) leaves the tool in place and only makes it fail, and Brain’s lookup tool runs through it. The effort Brain asks for is sent (`reasoning.effort` low on every tutor turn), with `text.verbosity` low.',
);
lines.push('');
lines.push('Found on the way:');
lines.push('');
lines.push(
  '- **The lookup tool never reached the model.** Codex starts MCP servers lazily and leaves one that is not ready out of the first request; a stateless turn has only that request. `mcp_optional_startup_grace_ms=10000` (only when a lookup is offered) makes it wait; the request then lists `mcp__brain` as a deferred tool namespace.',
);
lines.push(
  '- **The prompt cache key changes every turn.** Codex sends `prompt_cache_key` = its thread id, and every `codex exec --ephemeral` is a new thread. OpenAI routes its cache by that key with the prefix, so a stateless turn may get few or no cache hits even though its prefix is stable (97-99% of each request is the previous request). No config key or environment variable sets it. `codex exec resume <thread>` keeps the key (checked with the fake) and sends exactly the previous request plus the reply and the new message; its `turn.completed` usage then counts the whole thread, not the turn. Whether real turns hit the cache is one command on a signed-in account: `pnpm eval:cli:codex --label real --real`.',
);
lines.push(
  '- Each turn also opens a WebSocket warm-up (`generate: false`) with no input; it is not counted.',
);
lines.push('');
lines.push('### Per turn and part, before');
lines.push('');
if (before) lines.push(table(before.results));
lines.push('');
lines.push('### Per turn and part, after');
lines.push('');
if (after) lines.push(table(after.results));
lines.push('');
lines.push(`Parts: ${PARTS.map((p) => `${PART_NAMES[p]}`).join('; ')}.`);
lines.push('');
if (realCodex) {
  lines.push('### A real account (`--real`)');
  lines.push('');
  lines.push(`${realCodex.codex}, ${day(realCodex.at)}. Codex’s own usage report per turn:`);
  lines.push('');
  lines.push(realTable(realCodex.results));
  lines.push('');
}
lines.push('## ChatGPT Plus: an hour of study (estimated)');
lines.push('');
lines.push(
  'The rate in `core/src/plan-estimates.ts` (`PLANS["chatgpt-plus"].uncachedPerHour`): turns per hour, new tokens per turn and output per turn from the Claude evals (`server/eval/tutor/results/final-a.json`, `final-b.json`; Claude Code’s own additions are nearly nothing: no tools, its prompt replaced), Codex’s 2,495 tokens of tools added to every request (counted once per session when the cache works). Low: OpenAI’s cache serves each turn’s prefix, so a turn costs its new part and its output. High: no cache hits, so every turn costs its whole request. Same tokenizer assumed; output at low effort assumed like Claude’s. The Plus limit (about 6.0M uncached tokens a week) is a community measurement, still an estimate.',
);
lines.push('');
lines.push(plusShares());
lines.push('');
lines.push('Before the lean overrides the same estimate was 26-30% (cache works) to 157-174% (no cache hits) per 10 hours; the former estimate from Claude’s numbers alone was 15-17%.');
lines.push('');
lines.push('## Cursor');
lines.push('');
lines.push(
  'The CLI (`agent`, version 2026.11.30-6facbbb) is Node: the installer script only downloads `downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz` and links it into `~/.local/bin`; it was unpacked into `.tools/cursor/<version>/` instead. It refuses to send anything before sign-in (`Authentication required`), and it is not signed in here, so nothing was measured. Cursor adds its own system prompt and tools on its servers, so a fake endpoint would not show them; the CLI’s own usage report does. What was checked offline:',
);
lines.push('');
lines.push(
  '- `--endpoint <url>` (or `CURSOR_API_ENDPOINT`) is honoured over plain HTTP: with a dummy key, its first request (`/auth/exchange_user_api_key`) reached the counting proxy (`cursor-proxy.ts`, HTTP/2 without TLS and HTTP/1.1 on one port, forwarding to `api2.cursor.sh` over TLS, Connect/gRPC frames unpacked into protobuf strings). So the proxy can count what the client uploads, with no certificate tricks.',
);
lines.push(
  '- Brain’s Cursor run is already lean where it can be checked offline: an empty workspace of Brain’s own per prompt (AGENTS.md and `.cursor/cli.json` only), `--mode ask`, `--trust`, writes, shell and web denied, no `--force`, MCP only for a lookup. The CLI has hidden flags that would cut more, not yet measured: `--exclude-workspace-context` strips rules, skills, transcripts and notes, AGENTS.md included (the `bare` variant of the measurement puts Brain’s prompt in the message instead); effort rides on the model id (`--model "name[effort=low]"`), which needs a named model, not the account default.',
);
lines.push(
  '- `CURSOR_EMIT_MODEL_CALL_USAGE=1` makes the CLI report usage per model call; the measurement sets it.',
);
lines.push('');
lines.push('To measure, once signed in (the owner, in a terminal at the repo root):');
lines.push('');
lines.push('```');
lines.push('.tools/cursor/2026.11.30-6facbbb/cursor-agent login');
lines.push('pnpm eval:cli:cursor --label first');
lines.push('pnpm eval:cli:cursor --label first --variant bare');
lines.push('pnpm --filter @brain/server exec tsx eval/cli/report.ts');
lines.push('```');
lines.push('');
for (const run of cursorRuns) {
  lines.push(`### Cursor, ${run.variant}, model ${run.model} (${run.cursor}, ${day(run.at)})`);
  lines.push('');
  lines.push(cursorTable(run.results));
  lines.push('');
}
writeFileSync(join(here, 'RESULTS.md'), `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`);
console.log(`Wrote ${join(here, 'RESULTS.md')}`);
