/**
 * S-289: what a run measures, per learning mode. Tokens per hour with and
 * without cache reads, API-equivalent dollars, tokens per learning objective
 * reached, p95 tokens per turn, time to the first token and to the whole
 * reply, the profile of the prompt by section and of the output by kind,
 * tokens per turn type, visual checks, and a study pace with think time that
 * also models cache expiry over the learner's pauses.
 */
import { parseVisual } from '@brain/core';
import { estimateCost } from '../../src/ai/pricing';
import { groupOf } from './probe';
import { hashRandom, visible } from './helpers';
import { TURN_TYPES, type TurnType } from './scenarios';

export type Mode = 'efficient' | 'balanced' | 'max';
export const MODES: Mode[] = ['efficient', 'balanced', 'max'];
export const CRITERIA = ['correct', 'diagnosis', 'method', 'continuity', 'clarity', 'record', 'teaching'] as const;
/** S-292: the most visuals one reply may carry in each mode (Max: the tutor decides). */
export const VISUAL_LIMIT: Record<Mode, number> = { efficient: 1, balanced: 3, max: Infinity };

type Tokens = { input: number; cacheRead: number; cacheWrite: number; output: number; thinking?: number };

export interface Turn {
  role: 'learner' | 'tutor';
  /** What the app stored (in a forced run: the reference reply). */
  text: string;
  /** What the code under test answered (the same as `text` in a free run). */
  candidate?: string;
  kind?: 'kickoff' | 'message' | 'end';
  type?: TurnType;
  usage?: Tokens;
  model?: string;
  ttftMs?: number | null;
  ms?: number;
  profile?: Record<string, number>;
  reply?: Record<string, number>;
  tools?: { name: string; ok: boolean }[];
  error?: string;
}

export interface SessionResult {
  scenario: string;
  mode: Mode;
  topicId: string;
  forced: boolean;
  turns: Turn[];
  /** Learning objectives reached in the session (levels gained, steps done). */
  objectives: number;
  levels: string;
  /** Model calls outside the turns (thread summaries). */
  summaries: ({ model: string } & Tokens)[];
  judge?: Record<string, { score: number; why: string }>;
  score?: number;
}

const total = (u: Tokens) => u.input + u.cacheRead + u.cacheWrite + u.output;
const uncached = (u: Tokens) => u.input + u.cacheWrite + u.output;
const cost = (model: string, u: Tokens) => {
  const usage = { inputTokens: u.input, cacheReadTokens: u.cacheRead, cacheWriteTokens: u.cacheWrite, outputTokens: u.output, costUsd: null };
  // Phase 8 runs kept the model's alias ("sonnet", "haiku"); price it as that family.
  const alias = /haiku/.test(model) ? 'claude-haiku-5-5' : /opus/.test(model) ? 'claude-opus-5-5' : 'claude-sonnet-5';
  return estimateCost(model, usage) ?? estimateCost(alias, usage) ?? 0;
};
const words = (text: string) => visible(text).split(/\s+/).filter(Boolean).length;

export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (i - lo);
}
const round = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
export const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
export const sd = (v: number[]) => (v.length > 1 ? Math.sqrt(v.reduce((n, x) => n + (x - mean(v)) ** 2, 0) / (v.length - 1)) : 0);

const visualsIn = (text: string) => [...text.matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());

/**
 * The study pace (S-289): before each message the learner reads the reply (200
 * words a minute, half a minute per picture) and answers (three quarters of a
 * minute); now and then they pause longer: 10% of turns 2-5 minutes, 5% a
 * break of 6-15 minutes (not counted as study). Seeded by scenario and turn.
 */
function pace(r: SessionResult): { minutes: number; gaps: number[] } {
  let minutes = 0;
  const gaps: number[] = [];
  let reading = 0;
  r.turns.forEach((t, i) => {
    if (t.role === 'tutor') {
      const text = t.candidate ?? t.text;
      reading = words(text) / 200 + visualsIn(text).length * 0.5;
      minutes += reading;
      return;
    }
    const roll = hashRandom(`${r.scenario}:${r.mode}:${i}`);
    const pause = roll < 0.1 ? 2 + roll * 30 : roll < 0.15 ? 6 + (roll - 0.1) * 180 : 0;
    minutes += 0.75 + (pause < 6 ? pause : 0);
    gaps.push((reading + 0.75 + pause) * 60);
  });
  return { minutes, gaps };
}

export interface ModeSummary {
  mode: Mode;
  sessions: number;
  minutes: number;
  turns: number;
  tokens: Tokens & { total: number; uncached: number };
  costUsd: number;
  perHour: { tokens: number; uncached: number; withoutCacheReads: number; budget: number; costUsd: number };
  perTurn: { p50: number; p95: number; uncachedP95: number; outputP95: number };
  latency: { ttftP50: number; ttftP95: number; replyP50: number; replyP95: number };
  objectives: { reached: number; tokensPer: number | null; uncachedPer: number | null };
  quality: { mean: number | null; sd: number | null; criteria: Record<string, number> };
  /** Prompt tokens per turn by group and section (attributed from characters, per call). */
  profile: { groups: Record<string, number>; sections: Record<string, number>; promptPerTurn: number; overhead: number; charsPerToken: number };
  /** Output per turn: visible text by kind (tokens, estimated) and hidden thinking (the rest of the output). */
  output: Record<string, number>;
  byType: Record<string, { turns: number; tokens: number; uncached: number; output: number; words: number }>;
  visuals: { total: number; replies: number; perReply: number; maxInReply: number; overLimit: number; invalid: number; kinds: Record<string, number> };
  /** Modeled: turns whose gap passed the cache's 5 minutes, and the $/h with that expiry or with a 1-hour cache. */
  cache: { expiredShare: number; costPerHour5m: number; costPerHour1h: number };
  checks: { recorded: string; skipRecorded: string; multiQuestionRate: number; wordsPerReply: number; errors: number };
}

/** Least squares of prompt tokens on prompt characters: the fixed overhead per call and tokens per character. */
function fit(points: { chars: number; tokens: number }[]): { overhead: number; perChar: number } {
  if (points.length < 3) return { overhead: 0, perChar: points.length ? mean(points.map((p) => p.tokens / Math.max(1, p.chars))) : 0.27 };
  const mx = mean(points.map((p) => p.chars));
  const my = mean(points.map((p) => p.tokens));
  const sxx = points.reduce((n, p) => n + (p.chars - mx) ** 2, 0);
  const sxy = points.reduce((n, p) => n + (p.chars - mx) * (p.tokens - my), 0);
  const perChar = sxx ? sxy / sxx : 0.27;
  return { overhead: Math.max(0, my - perChar * mx), perChar };
}

/** Calls outside the turns; Phase 8 runs kept them among all of a session's ledger rows (`calls`). */
function otherCalls(s: SessionResult): ({ model: string } & Tokens)[] {
  const old = (s as unknown as { calls?: ({ purpose: string; model: string } & Tokens)[] }).calls;
  return s.summaries ?? (old ?? []).filter((c) => c.purpose !== 'teach' && c.purpose !== 'light');
}

export function summarize(mode: Mode, sessions: SessionResult[]): ModeSummary {
  const tutorTurns = sessions.flatMap((s) => s.turns.filter((t) => t.role === 'tutor' && t.usage));
  const calls: ({ model: string } & Tokens)[] = [...tutorTurns.map((t) => ({ model: t.model ?? 'claude-sonnet-5', ...t.usage! })), ...sessions.flatMap(otherCalls)];
  const sum = (f: (u: Tokens) => number) => calls.reduce((n, c) => n + f(c), 0);
  const tokens = { input: sum((u) => u.input), cacheRead: sum((u) => u.cacheRead), cacheWrite: sum((u) => u.cacheWrite), output: sum((u) => u.output) };
  const all = total(tokens);
  const costUsd = calls.reduce((n, c) => n + cost(c.model, c), 0);
  const paces = sessions.map(pace);
  const minutes = paces.reduce((n, p) => n + p.minutes, 0);
  const hours = minutes / 60 || 1;

  // The profile: each call's prompt tokens shared out over its sections by characters, after the fixed overhead.
  const fitted = fit(tutorTurns.filter((t) => t.profile).map((t) => ({ chars: Object.values(t.profile!).reduce((a, b) => a + b, 0), tokens: t.usage!.input + t.usage!.cacheRead + t.usage!.cacheWrite })));
  const sections: Record<string, number> = {};
  const groups: Record<string, number> = { overhead: 0 };
  for (const t of tutorTurns) {
    const prompt = t.usage!.input + t.usage!.cacheRead + t.usage!.cacheWrite;
    const chars = Object.values(t.profile ?? {}).reduce((a, b) => a + b, 0);
    const overhead = Math.min(prompt, fitted.overhead);
    groups.overhead! += overhead;
    for (const [k, c] of Object.entries(t.profile ?? {})) {
      const share = chars ? ((prompt - overhead) * c) / chars : 0;
      sections[k] = (sections[k] ?? 0) + share;
      groups[groupOf(k)] = (groups[groupOf(k)] ?? 0) + share;
    }
  }
  const n = tutorTurns.length || 1;
  const perTurnMap = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, round(v / n)]));

  const output: Record<string, number> = {};
  for (const t of tutorTurns) {
    let visibleTokens = 0;
    for (const [k, c] of Object.entries(t.reply ?? {})) {
      const tok = c * fitted.perChar;
      visibleTokens += tok;
      output[k] = (output[k] ?? 0) + tok;
    }
    // Thinking as the provider reports it; otherwise the output beyond the visible text.
    output.thinking = (output.thinking ?? 0) + (t.usage!.thinking ?? Math.max(0, t.usage!.output - visibleTokens));
  }

  const byType: ModeSummary['byType'] = {};
  for (const type of TURN_TYPES) {
    const ts = tutorTurns.filter((t) => t.type === type);
    if (!ts.length) continue;
    byType[type] = { turns: ts.length, tokens: round(mean(ts.map((t) => total(t.usage!)))), uncached: round(mean(ts.map((t) => uncached(t.usage!)))), output: round(mean(ts.map((t) => t.usage!.output))), words: round(mean(ts.map((t) => words(t.candidate ?? t.text)))) };
  }

  const replies = sessions.flatMap((s) => s.turns.filter((t) => t.role === 'tutor'));
  const kinds: Record<string, number> = {};
  let visualCount = 0;
  let invalid = 0;
  let withVisuals = 0;
  let maxInReply = 0;
  let overLimit = 0;
  for (const t of replies) {
    const specs = visualsIn(t.candidate ?? t.text);
    visualCount += specs.length;
    if (specs.length) withVisuals++;
    maxInReply = Math.max(maxInReply, specs.length);
    if (specs.length > VISUAL_LIMIT[mode]) overLimit++;
    for (const spec of specs) {
      const parsed = parseVisual(spec);
      if (!parsed.ok) invalid++;
      const kind = parsed.ok ? parsed.spec.kind : (/"kind"\s*:\s*"([a-z-]+)"/.exec(spec)?.[1] ?? 'unknown');
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
  }

  // Cache expiry (modeled): a turn after a gap over 5 minutes re-writes what it would have read.
  let expired = 0;
  let gapsCounted = 0;
  let cost5m = 0;
  let cost1h = 0;
  sessions.forEach((s, si) => {
    const tutor = s.turns.filter((t) => t.role === 'tutor' && t.usage);
    tutor.forEach((t, i) => {
      const gap = i === 0 ? 0 : (paces[si]!.gaps[i - 1] ?? 0);
      const u = t.usage!;
      const model = t.model ?? 'claude-sonnet-5';
      if (i > 0) gapsCounted++;
      const late = gap > 300;
      if (late) expired++;
      cost5m += late ? cost(model, { ...u, cacheRead: 0, cacheWrite: u.cacheWrite + u.cacheRead }) : cost(model, u);
      // A 1-hour cache: writes at twice the input price instead of 1.25 times; nothing expires within a session's pauses.
      cost1h += cost(model, u) + (cost(model, { input: 0, cacheRead: 0, cacheWrite: u.cacheWrite, output: 0 }) * 0.6);
    });
    for (const sm of otherCalls(s)) {
      cost5m += cost(sm.model, sm);
      cost1h += cost(sm.model, sm);
    }
  });

  const judged = sessions.filter((s) => s.score != null);
  const reachedSum = sessions.reduce((n2, s) => n2 + s.objectives, 0);
  const skip = sessions.filter((s) => s.scenario === 'dp-learn-skip' || s.scenario === 'bfs-skip-explorer');
  const multi = replies.filter((t) => ((visible(t.candidate ?? t.text).split(/\n\s*\n/).at(-1) ?? '').match(/\?/g)?.length ?? 0) > 1).length;
  return {
    mode,
    sessions: sessions.length,
    minutes: round(minutes),
    turns: tutorTurns.length,
    tokens: { ...tokens, total: all, uncached: uncached(tokens) },
    costUsd: round(costUsd, 3),
    perHour: { tokens: round(all / hours), uncached: round(uncached(tokens) / hours), withoutCacheReads: round((all - tokens.cacheRead) / hours), budget: round((uncached(tokens) + tokens.cacheRead * 0.1) / hours), costUsd: round(costUsd / hours, 3) },
    perTurn: { p50: round(quantile(tutorTurns.map((t) => total(t.usage!)), 0.5)), p95: round(quantile(tutorTurns.map((t) => total(t.usage!)), 0.95)), uncachedP95: round(quantile(tutorTurns.map((t) => uncached(t.usage!)), 0.95)), outputP95: round(quantile(tutorTurns.map((t) => t.usage!.output), 0.95)) },
    latency: { ttftP50: round(quantile(tutorTurns.map((t) => t.ttftMs ?? 0).filter(Boolean), 0.5)), ttftP95: round(quantile(tutorTurns.map((t) => t.ttftMs ?? 0).filter(Boolean), 0.95)), replyP50: round(quantile(tutorTurns.map((t) => t.ms ?? 0), 0.5)), replyP95: round(quantile(tutorTurns.map((t) => t.ms ?? 0), 0.95)) },
    objectives: { reached: round(reachedSum, 2), tokensPer: reachedSum ? round(all / reachedSum) : null, uncachedPer: reachedSum ? round(uncached(tokens) / reachedSum) : null },
    quality: {
      mean: judged.length ? round(mean(judged.map((s) => s.score!)), 2) : null,
      sd: judged.length > 1 ? round(sd(judged.map((s) => s.score!)), 2) : null,
      criteria: Object.fromEntries(CRITERIA.map((c) => [c, judged.length ? round(mean(judged.map((s) => s.judge?.[c]?.score ?? 0)), 2) : 0])),
    },
    profile: { groups: perTurnMap(groups), sections: perTurnMap(sections), promptPerTurn: round(mean(tutorTurns.map((t) => t.usage!.input + t.usage!.cacheRead + t.usage!.cacheWrite))), overhead: round(fitted.overhead), charsPerToken: round(1 / (fitted.perChar || 1), 2) },
    output: perTurnMap(output),
    byType,
    visuals: { total: visualCount, replies: withVisuals, perReply: round(visualCount / (replies.length || 1), 2), maxInReply, overLimit, invalid, kinds },
    cache: { expiredShare: round(expired / (gapsCounted || 1), 3), costPerHour5m: round(cost5m / hours, 3), costPerHour1h: round(cost1h / hours, 3) },
    checks: {
      recorded: `${sessions.filter((s) => s.turns.some((t) => t.tools?.some((x) => x.name === 'record_session' && x.ok))).length}/${sessions.length}`,
      skipRecorded: `${skip.filter((s) => s.turns.some((t) => t.tools?.some((x) => x.name === 'rate_topics' && x.ok))).length}/${skip.length}`,
      multiQuestionRate: round(multi / (replies.length || 1), 2),
      wordsPerReply: round(mean(replies.map((t) => words(t.candidate ?? t.text)))),
      errors: replies.filter((t) => t.error).length,
    },
  };
}

export const NAMES: Record<Mode, string> = { efficient: 'Token-efficient', balanced: 'Balanced', max: 'Max learning' };
const k = (n: number) => `${(n / 1000).toFixed(0)}k`;

export function table(summaries: ModeSummary[]): string {
  const head = '| Mode | Sessions | Min | Tokens/h | Without reads/h | $/h | p95/turn | TTFT p50 | Tokens/objective | Quality | Visuals (bad/over) | Recorded | Words/reply |';
  const rows = summaries.map(
    (s) =>
      `| ${NAMES[s.mode]} | ${s.sessions} | ${s.minutes} | ${k(s.perHour.tokens)} | ${k(s.perHour.withoutCacheReads)} | $${s.perHour.costUsd.toFixed(2)} | ${k(s.perTurn.p95)} | ${(s.latency.ttftP50 / 1000).toFixed(1)} s | ${s.objectives.tokensPer ? k(s.objectives.tokensPer) : '-'} | ${s.quality.mean ?? '-'}${s.quality.sd != null ? ` ±${s.quality.sd}` : ''} | ${s.visuals.total} (${s.visuals.invalid}/${s.visuals.overLimit}) | ${s.checks.recorded} | ${s.checks.wordsPerReply} |`,
  );
  const profile = summaries.map((s) => `${NAMES[s.mode]} prompt/turn ${k(s.profile.promptPerTurn)}: ${Object.entries(s.profile.groups).map(([g, v]) => `${g} ${v}`).join(', ')}; output/turn: ${Object.entries(s.output).map(([g, v]) => `${g} ${v}`).join(', ')}`);
  return [head, '|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '', ...profile].join('\n');
}
