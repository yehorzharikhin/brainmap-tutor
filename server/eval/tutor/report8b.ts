/**
 * The Phase 8B report (S-296): every row recomputed from saved transcripts
 * with the same metrics (`metrics.ts`) and the same judge (Opus), so the
 * original baseline, Phase 8 and Phase 8B compare like for like.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/report8b.ts --baseline baseline-a,baseline-b --p8 final-a,final-b --p8all ref-p8 --after final-8b [--pairwise compare-...json,...] [--cuts cut-a,cut-b]
 *
 * Baseline and Phase 8 ran the six original sessions; Phase 8B and `--p8all`
 * ran all twenty, so the Phase 8B row is also shown on the original six.
 * Writes `results/REPORT-8B.md`.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLANS, planShare, type PlanId } from '@brain/core';
import { MODES, NAMES, sd, summarize, type Mode, type ModeSummary, type SessionResult } from './metrics';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
const ORIGINAL = ['gd-learn', 'dp-learn-skip', 'bayes-review', 'bs-quiz', 'eig-practice', 'gd-review'];

/** A run's sessions, with the Opus scores of its latest re-judging when there is one. */
function sessions(label: string): SessionResult[] {
  const dir = join(here, 'runs', label);
  const rejudged = readdirSync(dir).filter((f) => f.startsWith('sessions.rejudged-')).sort().at(-1);
  return JSON.parse(readFileSync(join(dir, rejudged ?? 'sessions.json'), 'utf8')) as SessionResult[];
}

function row(labels: string[], only?: string[]): Record<Mode, ModeSummary & { runQualities: number[] }> {
  const runs = labels.map(sessions);
  const out = {} as Record<Mode, ModeSummary & { runQualities: number[] }>;
  for (const mode of MODES) {
    const all = runs.flatMap((r) => r.filter((s) => s.mode === mode && (!only || only.includes(s.scenario))));
    const runQualities = runs.map((r) => {
      const judged = r.filter((s) => s.mode === mode && s.score != null && (!only || only.includes(s.scenario)));
      return judged.length ? judged.reduce((n, s) => n + s.score!, 0) / judged.length : NaN;
    });
    out[mode] = { ...summarize(mode, all), runQualities };
  }
  return out;
}

const k = (n: number) => `${Math.round(n / 1000)}k`;
const pct = (a: number, b: number) => `${b >= a ? '+' : '−'}${Math.abs(Math.round(((b - a) / a) * 100))}%`;

function table(title: string, rows: [string, Record<Mode, ModeSummary & { runQualities: number[] }>][]): string {
  const lines = [`### ${title}`, '', '| Mode | Version | Tokens/h | Without cache reads/h | $/h (list) | $/h on a plan (1-hour cache) | Tokens per objective | p95 tokens/turn | Quality (Opus, 1-5) | First token p50 | Reply p50 |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const mode of MODES) {
    const base = rows[0]![1][mode];
    rows.forEach(([name, r], i) => {
      const s = r[mode];
      const vs = (a: number, b: number) => (i === 0 ? '' : ` (${pct(a, b)})`);
      const qs = s.runQualities.filter((q) => !Number.isNaN(q));
      lines.push(
        `| ${i === 0 ? NAMES[mode] : ''} | ${name} | ${k(s.perHour.tokens)}${vs(base.perHour.tokens, s.perHour.tokens)} | ${k(s.perHour.uncached)}${vs(base.perHour.uncached, s.perHour.uncached)} | $${s.perHour.costUsd.toFixed(2)}${vs(base.perHour.costUsd, s.perHour.costUsd)} | $${s.cache.costPerHour1h.toFixed(2)} | ${s.objectives.tokensPer ? k(s.objectives.tokensPer) : '-'} | ${k(s.perTurn.p95)} | ${s.quality.mean ?? '-'} ±${s.quality.sd ?? '-'}${qs.length > 1 ? ` (runs ${qs.map((q) => q.toFixed(2)).join(', ')})` : ''} | ${s.latency.ttftP50 ? `${(s.latency.ttftP50 / 1000).toFixed(1)} s` : '-'} | ${s.latency.replyP50 ? `${(s.latency.replyP50 / 1000).toFixed(1)} s` : '-'} |`,
      );
    });
  }
  return lines.join('\n');
}

function pairwise(files: string[]): string {
  const lines = ['### Pairwise (blind, Opus, order drawn per point; b − a in rubric points and as a share of a)', '', '| Comparison | Mode | Points | b − a | % | 95% interval | Detectable (80%) | b preferred : a preferred |', '|---|---|---|---|---|---|---|---|'];
  for (const f of files) {
    const c = JSON.parse(readFileSync(join(here, 'results', f), 'utf8')) as { a: string; b: string; kind: string; modes: Record<string, { points: number; diff: number; relative: number; ci: [number, number]; detectable: number; wins: number; losses: number }> };
    for (const mode of MODES) {
      const m = c.modes[mode];
      if (!m) continue;
      lines.push(`| ${c.a} → ${c.b} (${c.kind}) | ${NAMES[mode]} | ${m.points} | ${m.diff >= 0 ? '+' : ''}${m.diff.toFixed(3)} | ${(m.relative * 100).toFixed(1)}% | ${m.ci[0].toFixed(3)} to ${m.ci[1].toFixed(3)} | ±${(m.detectable * 100).toFixed(1)}% | ${m.wins} : ${m.losses} |`);
    }
  }
  return lines.join('\n');
}

function shares(after: Record<Mode, ModeSummary>): string {
  const lines = ['### 10 hours of study as a share of a plan', '', '| Plan | Token-efficient | Balanced | Max learning | Measured or estimated |', '|---|---|---|---|---|'];
  for (const id of Object.keys(PLANS) as PlanId[]) {
    const cells = MODES.map((m) => {
      const s = planShare(id, m, 10);
      return Math.abs(s.low - s.high) < 0.05 ? `${s.low.toFixed(1)}%` : `${s.low.toFixed(1)}-${s.high.toFixed(1)}%`;
    });
    lines.push(`| ${PLANS[id].label} (one ${PLANS[id].period}) | ${cells.join(' | ')} | ${PLANS[id].how} |`);
  }
  void after;
  return lines.join('\n');
}

const list = (name: string) => opt(name)?.split(',').filter(Boolean) ?? [];
const baseline = row(list('--baseline'));
const p8 = row(list('--p8'));
const after = list('--after');
const parts = ['# Phase 8B: tokens per hour of study, before and after', '', 'Every row is recomputed from saved transcripts with the same metrics and judged by the same fixed judge (Opus; the tutor is Sonnet). Tokens/h counts cache reads in full; "without cache reads" is new input, cache writes and output. "$/h (list)" prices cache writes at 1.25× input as Phase 8 did; Claude Code on a plan keeps its cache for an hour, whose writes cost 2× input: that is the next column. The study pace includes reading and thinking time (200 words a minute, half a minute per picture, three quarters of a minute per answer).', ''];
parts.push(table('The six original sessions', [['Original baseline', baseline], ['Phase 8', p8], ...(after.length ? [['Phase 8B', row(after, ORIGINAL)] as [string, ReturnType<typeof row>]] : [])]));
if (opt('--p8all') && after.length) {
  const p8all = row(list('--p8all'));
  const b8 = row(after);
  parts.push('', table('All twenty sessions (fourteen tuning, six held out)', [['Phase 8', p8all], ['Phase 8B', b8]]));
  // Shorter replies make the same session shorter, so a rate per hour rises when the work per session falls: per session, the same content.
  const per = (a: number, b: number) => `${b >= a ? '+' : '−'}${Math.abs(Math.round((b / a - 1) * 100))}%`;
  parts.push('', `Per session (the same twenty sessions in both): ${MODES.map((m) => `${NAMES[m]} tokens ${per(p8all[m].tokens.total / p8all[m].sessions, b8[m].tokens.total / b8[m].sessions)}, $ ${per(p8all[m].costUsd / p8all[m].sessions, b8[m].costUsd / b8[m].sessions)}, study minutes ${per(p8all[m].minutes, b8[m].minutes)}`).join('; ')}.`);
}
if (list('--cuts').length) {
  // Per session, not per hour: a forced run covers the same content in every version, so shorter replies must not read as a higher hourly rate.
  const base = row(['b0-c']);
  const lines = ['### Each cut on its own (forced replay on the tuning set, per session against the clean baseline b0-c: total tokens · uncached · $ · output)', '', '| Cut | Token-efficient | Balanced | Max learning |', '|---|---|---|---|'];
  const d = (a: number, b: number) => `${b >= a ? '+' : '−'}${Math.abs(Math.round((b / a - 1) * 100))}%`;
  for (const c of list('--cuts')) {
    const r = row([c]);
    lines.push(`| ${c} | ${MODES.map((m) => `${d(base[m].tokens.total, r[m].tokens.total)} · ${d(base[m].tokens.uncached, r[m].tokens.uncached)} · ${d(base[m].costUsd, r[m].costUsd)} · ${d(base[m].tokens.output, r[m].tokens.output)}`).join(' | ')} |`);
  }
  parts.push('', lines.join('\n'));
}
if (list('--pairwise').length) parts.push('', pairwise(list('--pairwise').filter((f) => existsSync(join(here, 'results', f)))));
if (list('--pairwise').some((f) => f.startsWith('compare-ref-'))) {
  parts.push('', 'Read the comparisons against `ref-p8` turn by turn with care: there the before side is the reference reply itself, and the judge sees the conversation continue from exactly that reply, which favours it. The control (`ref-p8 → b0-h`, the code before the cuts on the held-out set) shows that bias at about −3%; the held-out check without it is `b0-h → final-h` (candidate against candidate).');
}
if (after.length) parts.push('', shares(row(after)));
const variance = MODES.map((m) => `${NAMES[m]}: session scores sd ${p8[m].quality.sd ?? '-'} (Phase 8), runs ${p8[m].runQualities.map((q) => q.toFixed(2)).join(' / ')} (spread ${sd(p8[m].runQualities.filter((q) => !Number.isNaN(q))).toFixed(2)})`);
parts.push('', `Variance of the absolute scores: ${variance.join('; ')}.`);
const out = parts.join('\n');
writeFileSync(join(here, 'results', 'REPORT-8B.md'), `${out}\n`);
console.log(out);
