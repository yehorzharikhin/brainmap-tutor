/**
 * Usage so far (S-195): the ledger's rows summed for today, this week (from
 * Monday) and this month, in tokens in and out and, where the price is known,
 * dollars. A subscription is paid by the plan, so its dollars are only an
 * API-price equivalent, kept apart from what an API key actually costs.
 */

export interface UsageRow {
  day: string;
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
}

export interface ModelUse {
  providerId: string;
  model: string;
  /** Run through the learner's own plan (no bill per token). */
  plan: boolean;
  inputTokens: number;
  outputTokens: number;
  /** Of the input, what was read from the provider's cache. */
  cachedTokens: number;
  calls: number;
  costUsd: number | null;
}

export interface PeriodUse {
  /** First day counted, YYYY-MM-DD. */
  from: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  calls: number;
  /** What API keys cost, from known prices; null when nothing priced was used. */
  costUsd: number | null;
  /** Some API use had no known price, so `costUsd` is a lower bound. */
  costPartial: boolean;
  /** Use through a plan: its API-price equivalent, for information (null when none or unpriced). */
  planUsd: number | null;
  /** Some tokens went through a plan. */
  plan: boolean;
  models: ModelUse[];
}

export interface UsagePeriods {
  today: PeriodUse;
  week: PeriodUse;
  month: PeriodUse;
}

const dayOf = (d: Date) => d.toLocaleDateString('en-CA');

/** The first days of today, this week (Monday) and this month, in local time. */
export function periodStarts(now: Date): { today: string; week: string; month: string } {
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return { today: dayOf(now), week: dayOf(monday), month: dayOf(new Date(now.getFullYear(), now.getMonth(), 1)) };
}

/** The earliest day any period reads, so the caller fetches only those rows. */
export function usageSince(now: Date): string {
  const s = periodStarts(now);
  return s.week < s.month ? s.week : s.month;
}

function sum(rows: UsageRow[], from: string, isPlan: (providerId: string) => boolean): PeriodUse {
  const models = new Map<string, ModelUse>();
  const out: PeriodUse = { from, inputTokens: 0, outputTokens: 0, cachedTokens: 0, calls: 0, costUsd: null, costPartial: false, planUsd: null, plan: false, models: [] };
  const add = (a: number | null, b: number) => (a ?? 0) + b;
  for (const r of rows) {
    if (r.day < from) continue;
    const plan = isPlan(r.providerId);
    const input = r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens;
    out.inputTokens += input;
    out.outputTokens += r.outputTokens;
    out.cachedTokens += r.cacheReadTokens;
    out.calls += 1;
    if (plan) {
      out.plan = true;
      if (r.costUsd != null) out.planUsd = add(out.planUsd, r.costUsd);
    } else if (r.costUsd != null) out.costUsd = add(out.costUsd, r.costUsd);
    else if (input + r.outputTokens > 0) out.costPartial = true;
    const key = `${r.providerId}\u0000${r.model}`;
    const m = models.get(key) ?? { providerId: r.providerId, model: r.model, plan, inputTokens: 0, outputTokens: 0, cachedTokens: 0, calls: 0, costUsd: null };
    m.inputTokens += input;
    m.outputTokens += r.outputTokens;
    m.cachedTokens += r.cacheReadTokens;
    m.calls += 1;
    if (r.costUsd != null) m.costUsd = add(m.costUsd, r.costUsd);
    models.set(key, m);
  }
  const round = (n: number | null) => (n == null ? null : Math.round(n * 1e4) / 1e4);
  out.costUsd = round(out.costUsd);
  out.planUsd = round(out.planUsd);
  out.models = [...models.values()].map((m) => ({ ...m, costUsd: round(m.costUsd) })).sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
  return out;
}

/** Today, this week and this month from the ledger's rows (any order, any range). */
export function usagePeriods(rows: UsageRow[], now: Date, isPlan: (providerId: string) => boolean): UsagePeriods {
  const s = periodStarts(now);
  const upTo = rows.filter((r) => r.day <= s.today);
  return { today: sum(upTo, s.today, isPlan), week: sum(upTo, s.week, isPlan), month: sum(upTo, s.month, isPlan) };
}
