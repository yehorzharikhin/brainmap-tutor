/**
 * What an hour of study takes from a subscription (S-283, S-284). The rates
 * are measured by the tutor evals (`server/eval/tutor`, Claude Code with
 * Sonnet, after the Phase 8 cuts); the plan limits are estimates, because no
 * vendor publishes its limit in tokens. Update both together: run the evals,
 * then `server/eval/tutor/report.ts`. Codex has a rate of its own (S-290,
 * `server/eval/cli/RESULTS.md`): its request per turn is measured.
 */

export type StudyMode = 'efficient' | 'balanced' | 'max';

export interface ModeRate {
  /** API-list-price equivalent, USD per hour of study. */
  costPerHour: number;
  /** New input, cache writes and output per hour (cache reads left out). */
  uncachedPerHour: number;
}

export const LEARNING_MODE_RATES: { measured: string } & Record<StudyMode, ModeRate> = {
  measured: 'measured 2026-11-30, Phase 8B eval run final-8b (20 sessions per mode)',
  efficient: { costPerHour: 0.44, uncachedPerHour: 82_000 },
  balanced: { costPerHour: 0.49, uncachedPerHour: 83_000 },
  max: { costPerHour: 0.54, uncachedPerHour: 89_000 },
};

export type PlanId = 'claude-max-20x' | 'chatgpt-plus' | 'cursor-pro';

export interface Plan {
  label: string;
  /** The provider in Settings that runs on this plan. */
  provider: string;
  period: 'week' | 'month';
  /** What the limit is counted in: API-equivalent dollars, or uncached tokens. */
  basis: 'usd' | 'uncached';
  /** The limit per period, a low and a high estimate. */
  limit: [number, number];
  /** For a dollar limit: the plan's own price as a share of the measured (Claude Sonnet) price, cheapest and dearest. */
  priceFactor?: [number, number];
  /** For an uncached limit: this plan's own rate per mode (uncached tokens an hour, low and high), when it is not Claude's. */
  uncachedPerHour?: Record<StudyMode, [number, number]>;
  how: string;
}

export const PLANS: Record<PlanId, Plan> = {
  // Third-party measurements against API list prices (2026): about $1,100 (Botfarm, 80 coding tasks) to $3,400-3,900 (classmethod, ccusage logs) a week.
  'claude-max-20x': {
    label: 'Claude Max 20x',
    provider: 'claude-code',
    period: 'week',
    basis: 'usd',
    limit: [1100, 3900],
    how: 'rate measured (Claude Code, Sonnet); weekly limit estimated from third-party measurements ($1,100-3,900 API-equivalent)',
  },
  // A community measurement of 41 accounts (November 2026): about 6.0M uncached tokens a week on Plus (76M with cache reads).
  // S-290 (2026-11-30, Codex 0.172, lean turns): a turn's request measured against a local fake (Brain's prompt and context
  // plus 2.5k tokens of Codex tool definitions; re-measured on the Phase 8B prompts, codex-after-8b); turns and output per hour from
  // the Claude eval final-8b: low = turns × (request − the prefix shared with the last turn + output), high = turns × (request + output).
  // Low: OpenAI's prompt cache serves each turn's prefix. High: it serves nothing, which may happen because every stateless
  // `codex exec` sends a new prompt_cache_key (not yet checked on a real account: `pnpm eval:cli:codex --real`).
  'chatgpt-plus': {
    label: 'ChatGPT Plus (Codex)',
    provider: 'codex',
    period: 'week',
    basis: 'uncached',
    limit: [6_000_000, 6_000_000],
    uncachedPerHour: { efficient: [78_000, 329_000], balanced: [89_000, 374_000], max: [91_000, 358_000] },
    how: 'request per turn measured (Codex 0.172, local fake), turns and output from the Claude evals; low if OpenAI’s prompt cache reuses each turn’s prefix, high if it does not (not yet checked on a real account); weekly limit estimated from a community measurement (about 6.0M uncached tokens)',
  },
  // Pro includes about $20 of model usage a month at API prices; Auto is cheaper than Sonnet ($1.25 / $6 per million against $2 / $10).
  'cursor-pro': {
    label: 'Cursor Pro',
    provider: 'cursor',
    period: 'month',
    basis: 'usd',
    limit: [20, 20],
    priceFactor: [0.6, 1],
    how: 'estimated: Claude’s token counts (Cursor was not run here) priced between Cursor’s Auto rates and Sonnet’s, against about $20 of included usage a month',
  },
};

/** The share of a plan's period (percent, a low and a high estimate) that `hours` of study in a mode take. */
export function planShare(plan: PlanId, mode: StudyMode, hours = 1): { low: number; high: number } {
  const p = PLANS[plan];
  const rate = LEARNING_MODE_RATES[mode];
  const [cheap, dear] = p.priceFactor ?? [1, 1];
  const [few, many] = p.uncachedPerHour?.[mode] ?? [rate.uncachedPerHour, rate.uncachedPerHour];
  const use = p.basis === 'usd' ? [rate.costPerHour * hours * cheap, rate.costPerHour * hours * dear] : [few * hours, many * hours];
  return { low: (use[0]! / p.limit[1]) * 100, high: (use[1]! / p.limit[0]) * 100 };
}

/** The plan a provider runs on, when Brain has an estimate for it. */
export const planOfProvider = (provider: string | null | undefined): PlanId | null =>
  (Object.keys(PLANS) as PlanId[]).find((id) => PLANS[id].provider === provider) ?? null;
