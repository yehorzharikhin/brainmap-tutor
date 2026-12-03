/**
 * `node brain.mjs usage-report` (S-290): what a stretch of real study used,
 * per provider and model, from the learner's own usage ledger, and what that
 * would be as a share of the plan per hour and per 10 hours, using the plan
 * limits in core's `plan-estimates.ts` (estimates: no vendor publishes them).
 * Friends run it after an hour of study and send back the summary line with
 * the % their plan's own meter shows, so the estimates become measurements.
 * The report itself is pure (rows in, text out); `readUsageRows` opens the
 * database read-only.
 */
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { PLANS, planOfProvider, type PlanId } from '@brain/core';
import { estimateCost } from './pricing';

export interface ReportRow {
  /** ISO time of the call. */
  at: string;
  providerId: string;
  model: string;
  purpose: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The learning mode the call ran in (efficient, balanced, max), when the ledger has it. */
  learningMode?: string | null;
}

export interface ModelReport {
  providerId: string;
  model: string;
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Everything, cache reads counted in full. */
  total: number;
  /** New input, cache writes and output: what the plans that ignore cache reads count. */
  uncached: number;
  /** API-list-price equivalent; `pricedAs` names the model whose price stood in when this one's is unknown. */
  usd: number;
  pricedAs: string | null;
}

export interface ProviderReport {
  providerId: string;
  models: ModelReport[];
  calls: number;
  total: number;
  uncached: number;
  usd: number;
  /** Study minutes the provider's calls cover (first to last call, gaps over `GAP_MINUTES` left out). */
  minutes: number;
  /** Tutor turns (purposes teach and light) and their mean size, with and without cache reads. */
  turns: number;
  perTurn: { total: number; uncached: number } | null;
  /** The share of the input that was read from the cache. */
  cacheHit: number;
  /** Learning modes seen. */
  modes: string[];
  plan: { id: PlanId; label: string; period: string; perHour: [number, number]; per10Hours: [number, number]; how: string } | null;
}

export interface UsageReport {
  from: string;
  to: string;
  rows: number;
  minutes: number;
  providers: ProviderReport[];
  purposes: Record<string, number>;
}

/** A pause longer than this is not study time. */
export const GAP_MINUTES = 10;

/** Minutes covered by calls at these times: the gaps between neighbours, those over `GAP_MINUTES` left out. */
export function studyMinutes(times: string[]): number {
  const ms = times.map((t) => Date.parse(t)).filter(Number.isFinite).sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < ms.length; i++) {
    const gap = (ms[i]! - ms[i - 1]!) / 60_000;
    if (gap <= GAP_MINUTES) total += gap;
  }
  return total;
}

/** What stands in for a model without a listed price: GPT-5 on Codex, Sonnet elsewhere. */
const STAND_IN: Record<string, string> = { codex: 'gpt-5', openai: 'gpt-5' };

/** Claude Code names its models by family; the price table by id. Unknown: a stand-in's price, named. */
function priced(providerId: string, model: string, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): { usd: number; as: string | null } {
  const usage = { ...u, costUsd: null };
  const alias = /opus/i.test(model) ? 'claude-opus-5-5' : /haiku/i.test(model) ? 'claude-haiku-5-5' : /sonnet/i.test(model) ? 'claude-sonnet-5' : null;
  const own = estimateCost(model, usage) ?? (alias ? estimateCost(alias, usage) : null);
  if (own !== null) return { usd: own, as: null };
  const standIn = STAND_IN[providerId] ?? 'claude-sonnet-5';
  return { usd: estimateCost(standIn, usage) ?? 0, as: standIn };
}

/** The share of the plan's period (percent, low and high) that this use per hour takes, for `hours` hours. */
function share(plan: PlanId, perHour: { usd: number; uncached: number; sonnetUsd: number }, hours: number): [number, number] {
  const p = PLANS[plan];
  if (p.basis === 'uncached') return [((perHour.uncached * hours) / p.limit[1]) * 100, ((perHour.uncached * hours) / p.limit[0]) * 100];
  // A price factor is relative to Sonnet's price (core's rates are measured on Sonnet): Cursor's own prices are not known per model.
  const [cheap, dear] = p.priceFactor ?? [1, 1];
  const usd = p.priceFactor ? perHour.sonnetUsd : perHour.usd;
  return [((usd * hours * cheap) / p.limit[1]) * 100, ((usd * hours * dear) / p.limit[0]) * 100];
}

export function usageReport(rows: ReportRow[], from: string, to: string): UsageReport {
  const inRange = rows.filter((r) => r.at >= from && r.at <= to);
  const byProvider = new Map<string, ReportRow[]>();
  for (const r of inRange) byProvider.set(r.providerId, [...(byProvider.get(r.providerId) ?? []), r]);
  const purposes: Record<string, number> = {};
  for (const r of inRange) purposes[r.purpose] = (purposes[r.purpose] ?? 0) + 1;
  const providers: ProviderReport[] = [...byProvider.entries()].map(([providerId, list]) => {
    const models = new Map<string, ModelReport>();
    let sonnetUsd = 0;
    for (const r of list) {
      const m = models.get(r.model) ?? { providerId, model: r.model, calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, uncached: 0, usd: 0, pricedAs: null };
      m.calls++;
      m.input += r.inputTokens;
      m.cacheRead += r.cacheReadTokens;
      m.cacheWrite += r.cacheWriteTokens;
      m.output += r.outputTokens;
      m.total += r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
      m.uncached += r.inputTokens + r.cacheWriteTokens + r.outputTokens;
      const p = priced(providerId, r.model, r);
      m.usd += p.usd;
      m.pricedAs ??= p.as;
      sonnetUsd += estimateCost('claude-sonnet-5', { ...r, costUsd: null }) ?? 0;
      models.set(r.model, m);
    }
    const ms = [...models.values()].sort((a, b) => b.total - a.total);
    const sum = (f: (m: ModelReport) => number) => ms.reduce((n, m) => n + f(m), 0);
    const minutes = studyMinutes(list.map((r) => r.at));
    const planId = planOfProvider(providerId);
    const hours = minutes / 60;
    const perHour = hours > 0 ? { usd: sum((m) => m.usd) / hours, uncached: sum((m) => m.uncached) / hours, sonnetUsd: sonnetUsd / hours } : null;
    const plan = planId && perHour ? { id: planId, label: PLANS[planId].label, period: PLANS[planId].period, perHour: share(planId, perHour, 1), per10Hours: share(planId, perHour, 10), how: PLANS[planId].how } : null;
    const turnRows = list.filter((r) => r.purpose === 'teach' || r.purpose === 'light');
    const turnTotal = turnRows.reduce((n, r) => n + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens, 0);
    const turnUncached = turnRows.reduce((n, r) => n + r.inputTokens + r.cacheWriteTokens + r.outputTokens, 0);
    const promptIn = sum((m) => m.input + m.cacheRead + m.cacheWrite);
    const modes = [...new Set(list.map((r) => r.learningMode).filter((x): x is string => Boolean(x)))];
    return { providerId, models: ms, calls: sum((m) => m.calls), total: sum((m) => m.total), uncached: sum((m) => m.uncached), usd: sum((m) => m.usd), minutes, turns: turnRows.length, perTurn: turnRows.length ? { total: turnTotal / turnRows.length, uncached: turnUncached / turnRows.length } : null, cacheHit: promptIn ? sum((m) => m.cacheRead) / promptIn : 0, modes, plan };
  });
  providers.sort((a, b) => b.total - a.total);
  return { from, to, rows: inRange.length, minutes: studyMinutes(inRange.map((r) => r.at)), providers, purposes };
}

const calls = (n: number) => `${n} call${n === 1 ? '' : 's'}`;
const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const pct = ([low, high]: [number, number]) => {
  const f = (x: number) => (x >= 10 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2));
  return Math.abs(high - low) < 0.005 * Math.max(high, 0.01) ? `${f(low)}%` : `${f(low)}-${f(high)}%`;
};

const METERS = 'Claude Code: type /usage in Claude Code; Codex: type /status in Codex; Cursor: cursor.com/dashboard → Usage';

export function formatUsageReport(r: UsageReport): string {
  const lines: string[] = [];
  lines.push(`Brain usage report: ${r.from.slice(0, 16).replace('T', ' ')} to ${r.to.slice(0, 16).replace('T', ' ')} (UTC)`);
  if (!r.rows) {
    lines.push('', 'No tutor calls in this time. Study a while in Brain first, or widen it: --hours 3, or --since 2026-11-30T09:00.');
    return lines.join('\n');
  }
  lines.push(`${r.rows} model calls over ${Math.round(r.minutes)} study minutes (pauses over ${GAP_MINUTES} minutes left out). Purposes: ${Object.entries(r.purposes).map(([p, n]) => `${p} ${n}`).join(', ')}.`);
  for (const p of r.providers) {
    lines.push('', `${p.providerId}: ${calls(p.calls)}, ${Math.round(p.minutes)} study minutes`);
    lines.push('  model                      calls      input  cache read  cache write   output   total  total w/o cache reads');
    for (const m of p.models) {
      lines.push(`  ${m.model.padEnd(24).slice(0, 24)} ${String(m.calls).padStart(7)} ${k(m.input).padStart(10)} ${k(m.cacheRead).padStart(11)} ${k(m.cacheWrite).padStart(12)} ${k(m.output).padStart(8)} ${k(m.total).padStart(7)} ${k(m.uncached).padStart(22)}`);
    }
    const hours = p.minutes / 60;
    const standIns = [...new Set(p.models.map((m) => m.pricedAs).filter(Boolean))];
    if (p.perTurn) lines.push(`  Per tutor turn (${p.turns} turns): ${k(p.perTurn.total)} tokens (${k(p.perTurn.uncached)} without cache reads); ${Math.round(p.cacheHit * 100)}% of the input came from the cache${p.modes.length ? `; learning mode ${p.modes.join(', ')}` : ''}.`);
    if (hours > 0) lines.push(`  Per hour of study: ${k(p.total / hours)} tokens (${k(p.uncached / hours)} without cache reads), about $${(p.usd / hours).toFixed(2)} at API list prices${standIns.length ? ` (models without a listed price priced as ${standIns.join(', ')})` : ''}.`);
    if (p.plan) {
      lines.push(`  ${p.plan.label}, ESTIMATED share of one ${p.plan.period}: ${pct(p.plan.perHour)} per hour of study, ${pct(p.plan.per10Hours)} per 10 hours.`);
      lines.push(`  (How: ${p.plan.how}.)`);
    } else if (hours === 0) lines.push('  Too few calls to say anything per hour.');
    else lines.push('  No plan estimate for this provider (an API key is billed per use).');
  }
  lines.push('', `Please also note the % your plan's own meter shows now (${METERS}).`);
  lines.push('To send it: copy the BRAIN-USAGE line below, put that % in place of ___, and paste it in a message to whoever asked you to try Brain.', '', summaryLine(r));
  return lines.join('\n');
}

/** One line with numbers only, to paste back. */
export function summaryLine(r: UsageReport): string {
  const parts = r.providers.map((p) => {
    const plan = p.plan ? `, est ${pct(p.plan.per10Hours)}/10h of ${p.plan.label} ${p.plan.period}` : '';
    const turn = p.perTurn ? `, ${p.turns} turns, ${k(p.perTurn.total)}/turn (${k(p.perTurn.uncached)} w/o cache reads), cache hit ${Math.round(p.cacheHit * 100)}%` : '';
    return `${p.providerId} ${p.models.map((m) => m.model).join('+')}${p.modes.length ? ` [${p.modes.join(',')}]` : ''}: ${calls(p.calls)}, ${Math.round(p.minutes)} min${turn}, in ${k(p.models.reduce((n, m) => n + m.input, 0))}, cache read ${k(p.models.reduce((n, m) => n + m.cacheRead, 0))}, cache write ${k(p.models.reduce((n, m) => n + m.cacheWrite, 0))}, out ${k(p.models.reduce((n, m) => n + m.output, 0))}${plan}`;
  });
  return `BRAIN-USAGE v2 | ${r.to.slice(0, 10)} | ${parts.join(' | ')} | plan meter now: ___%`;
}

/**
 * The window to report: `--since <ISO>` (to now), else the `hours` (default 1)
 * before the last recorded call, so the report still covers the study when it
 * is run later. Null when the ledger is empty.
 */
export function reportWindow(lastAt: string | null, options: { hours?: number; since?: string }, now = new Date()): { from: string; to: string } | null {
  if (options.since) {
    const since = new Date(options.since);
    if (Number.isNaN(since.getTime())) throw new Error(`Not a date: ${options.since}. Use a form like 2026-11-30T09:00.`);
    return { from: since.toISOString(), to: now.toISOString() };
  }
  if (!lastAt) return null;
  const to = new Date(lastAt);
  return { from: new Date(to.getTime() - (options.hours ?? 1) * 3_600_000).toISOString(), to: to.toISOString() };
}

/** The ledger's rows from `from` on, read without changing anything (a missing database or table reads as none). */
export function readUsageRows(dbPath: string, from: string | null = null): { rows: ReportRow[]; lastAt: string | null } {
  if (!existsSync(dbPath)) return { rows: [], lastAt: null };
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const hasTable = db.prepare("select 1 from sqlite_master where type = 'table' and name = 'ai_usage'").get();
    if (!hasTable) return { rows: [], lastAt: null };
    const last = db.prepare('select max(at) as at from ai_usage').get() as { at: string | null };
    // Ledgers from before Phase 8 have no learning mode.
    const hasMode = (db.prepare('pragma table_info(ai_usage)').all() as { name: string }[]).some((c) => c.name === 'learning_mode');
    const rows = db
      .prepare(`select at, provider_id as providerId, model, purpose, input_tokens as inputTokens, output_tokens as outputTokens, cache_read_tokens as cacheReadTokens, cache_write_tokens as cacheWriteTokens, ${hasMode ? 'learning_mode' : 'null'} as learningMode from ai_usage where at >= ? order by at`)
      .all(from ?? '') as ReportRow[];
    return { rows, lastAt: last.at };
  } finally {
    db.close();
  }
}
