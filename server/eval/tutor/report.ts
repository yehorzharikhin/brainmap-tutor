/**
 * The Phase 8 report (S-283): before/after per learning mode from eval
 * results, and what 10 hours of study take from three plans.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/report.ts --before baseline-a,baseline-b --after final-a,final-b [--steps cut1-prefix,cut2-effort]
 *
 * Writes `results/REPORT.md` and prints it. Runs of one side are averaged.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEARNING_MODE_RATES, PLANS, planShare, type PlanId, type StudyMode } from '@brain/core';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = join(import.meta.dirname, 'results');
const MODES: StudyMode[] = ['efficient', 'balanced', 'max'];
const NAMES: Record<StudyMode, string> = { efficient: 'Token-efficient', balanced: 'Balanced', max: 'Max learning' };

interface Summary {
  mode: StudyMode;
  minutes: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  tokens: number;
  costUsd: number;
  quality: number;
}

interface Rate {
  tokensPerHour: number;
  uncachedPerHour: number;
  budgetPerHour: number;
  costPerHour: number;
  quality: number;
  qualities: number[];
}

function rates(labels: string[]): Record<StudyMode, Rate> {
  const runs = labels.map((l) => JSON.parse(readFileSync(join(dir, `${l}.json`), 'utf8')) as { summaries: Summary[] });
  const out = {} as Record<StudyMode, Rate>;
  for (const mode of MODES) {
    const s = runs.map((r) => r.summaries.find((x) => x.mode === mode)!).filter(Boolean);
    const sum = (f: (x: Summary) => number) => s.reduce((n, x) => n + f(x), 0);
    const hours = sum((x) => x.minutes) / 60;
    out[mode] = {
      tokensPerHour: sum((x) => x.tokens) / hours,
      uncachedPerHour: sum((x) => x.input + x.cacheWrite + x.output) / hours,
      budgetPerHour: sum((x) => x.input + x.cacheWrite + x.output + x.cacheRead * 0.1) / hours,
      costPerHour: sum((x) => x.costUsd) / hours,
      quality: sum((x) => x.quality) / s.length,
      qualities: s.map((x) => x.quality),
    };
  }
  return out;
}

const k = (n: number) => `${Math.round(n / 1000)}k`;
const pct = (a: number, b: number) => `${b >= a ? '+' : '−'}${Math.abs(Math.round(((b - a) / a) * 100))}%`;
const share = (r: { low: number; high: number }) => (Math.abs(r.high - r.low) < 0.05 ? `${r.low.toFixed(1)}%` : `${r.low.toFixed(1)}-${r.high.toFixed(1)}%`);

const before = rates((opt('--before') ?? 'baseline-a,baseline-b').split(','));
const afterLabels = (opt('--after') ?? '').split(',').filter(Boolean);
const after = rates(afterLabels);
const lines: string[] = ['# Phase 8: tokens per hour of study, before and after', ''];
lines.push(`Measured by the tutor evals (\`server/eval/tutor\`): six scripted sessions per mode on Claude Code (Sonnet tutor, Haiku learner, Sonnet judge with a fixed rubric, quality 1-5); before = ${(opt('--before') ?? 'baseline-a,baseline-b').replace(/,/g, ' + ')}, after = ${afterLabels.join(' + ')}. $ is the API-list-price equivalent. "Uncached" counts new input, cache writes and output; "budget" is Brain's own daily-budget count (cache reads at a tenth).`, '');
lines.push('| Mode | Tokens/h | Uncached/h | Budget tokens/h | $/h | Quality |', '|---|---|---|---|---|---|');
for (const m of MODES) {
  const a = before[m];
  const b = after[m];
  lines.push(`| ${NAMES[m]} | ${k(a.tokensPerHour)} → ${k(b.tokensPerHour)} (${pct(a.tokensPerHour, b.tokensPerHour)}) | ${k(a.uncachedPerHour)} → ${k(b.uncachedPerHour)} (${pct(a.uncachedPerHour, b.uncachedPerHour)}) | ${k(a.budgetPerHour)} → ${k(b.budgetPerHour)} (${pct(a.budgetPerHour, b.budgetPerHour)}) | $${a.costPerHour.toFixed(2)} → $${b.costPerHour.toFixed(2)} (${pct(a.costPerHour, b.costPerHour)}) | ${a.quality.toFixed(2)} → ${b.quality.toFixed(2)} (runs ${a.qualities.map((q) => q.toFixed(2)).join(', ')} → ${b.qualities.map((q) => q.toFixed(2)).join(', ')}) |`);
}
const steps = (opt('--steps') ?? '').split(',').filter(Boolean);
if (steps.length) {
  lines.push('', '## Each cut on its own (one run each)', '', '| Run | Mode | Uncached/h | $/h | Quality |', '|---|---|---|---|---|');
  for (const label of steps) {
    const r = rates([label]);
    for (const m of MODES) lines.push(`| ${label} | ${NAMES[m]} | ${k(r[m].uncachedPerHour)} | $${r[m].costPerHour.toFixed(2)} | ${r[m].quality.toFixed(2)} |`);
  }
}
lines.push('', '## 10 hours of study, as a share of a plan (estimated)', '');
lines.push('| Plan | Token-efficient | Balanced | Max learning | Measured or estimated |', '|---|---|---|---|---|');
for (const id of Object.keys(PLANS) as PlanId[]) {
  const plan = PLANS[id];
  lines.push(`| ${plan.label} (one ${plan.period}) | ${MODES.map((m) => share(planShare(id, m, 10))).join(' | ')} | ${plan.how} |`);
}
lines.push('', `The rates behind the shares are the "after" numbers, kept in \`core/src/plan-estimates.ts\` (${LEARNING_MODE_RATES.measured}). No plan vendor publishes its limit in tokens; the limits used and their sources are in that file.`);
const text = lines.join('\n');
writeFileSync(join(dir, 'REPORT.md'), `${text}\n`);
console.log(text);
