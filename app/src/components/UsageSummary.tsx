import { useState } from 'react';
import type { PeriodUse, UsagePeriods } from '../lib/learn';
import { Icon } from './Icon';

export const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const dollars = (n: number) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);

/** What a period cost: dollars for API keys, "in your plan" for a subscription, nothing when no price is known. */
export function costLine(p: PeriodUse): { text: string; title: string } {
  const planNote = p.planUsd != null ? `Paid by your plan; at API prices about ${dollars(p.planUsd)}.` : 'Paid by your plan.';
  const partial = p.costPartial ? ' Some models have no known price, so it is at least this.' : '';
  if (p.costUsd != null && p.plan) return { text: `${dollars(p.costUsd)} + your plan`, title: `API keys: ${dollars(p.costUsd)}.${partial} ${planNote}` };
  if (p.costUsd != null) return { text: dollars(p.costUsd), title: `What your API key was charged, from list prices.${partial}` };
  if (p.plan) return { text: 'in your plan', title: planNote };
  return { text: p.costPartial ? 'no price known' : '', title: p.costPartial ? 'This model has no known price.' : '' };
}

const PERIODS: Array<[keyof UsagePeriods, string]> = [
  ['today', 'Today'],
  ['week', 'This week'],
  ['month', 'This month'],
];

/** One row per model: a model used both through the plan and an API key is one line (the review of S-195). */
function byModel(models: UsagePeriods['month']['models']) {
  const rows = new Map<string, { model: string; tokens: number; costUsd: number | null; plan: boolean; api: boolean }>();
  for (const m of models) {
    const row = rows.get(m.model) ?? { model: m.model, tokens: 0, costUsd: null, plan: false, api: false };
    row.tokens += m.inputTokens + m.outputTokens;
    if (m.plan) row.plan = true;
    else if (m.costUsd != null) {
      row.api = true;
      row.costUsd = (row.costUsd ?? 0) + m.costUsd;
    }
    rows.set(m.model, row);
  }
  return [...rows.values()].sort((a, b) => b.tokens - a.tokens);
}

/**
 * Settings → Usage (S-195): one quiet line (tokens today, this week, this
 * month, and dollars only when an API key was charged); on expand one table
 * with in, out, cached, replies and cost, and the month by model.
 */
export function UsageSummary({ periods }: { periods: UsagePeriods }) {
  const [open, setOpen] = useState(false);
  if (periods.month.calls === 0) return <p className="usage-none">No AI use yet this month.</p>;
  const month = periods.month;
  return (
    <div className="usage">
      <button className="usage-line" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? 'Hide the details' : 'Show the details'}>
        {PERIODS.map(([key, name], i) => (
          <span key={key}>
            {i > 0 && <span className="usage-dot"> · </span>}
            {name} <span className="mono">{tokens(periods[key].inputTokens + periods[key].outputTokens)}</span>
          </span>
        ))}
        {month.costUsd != null && <span className="mono usage-dollars">{dollars(month.costUsd)}</span>}
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <div className="usage-more">
          <table className="usage-table mono">
            <thead>
              <tr>
                <th />
                <th title="What Brain sent to your AI: your messages, the topic and its context">Sent</th>
                <th title="What your AI wrote back">Written</th>
                <th title="Part of what was sent that your AI had seen before: it costs far less, and is already counted in Sent">Reused</th>
                <th title="How many times your AI answered">Answers</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {PERIODS.map(([key, name]) => {
                const cost = costLine(periods[key]);
                return (
                  <tr key={key}>
                    <th>{name}</th>
                    <td>{tokens(periods[key].inputTokens)}</td>
                    <td>{tokens(periods[key].outputTokens)}</td>
                    <td>{tokens(periods[key].cachedTokens)}</td>
                    <td>{periods[key].calls}</td>
                    <td title={cost.title}>{cost.text || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="usage-models mono" aria-label="This month, by model">
            {byModel(month.models).map((m) => (
              <li key={m.model}>
                <span className="usage-model">{m.model}</span>
                <span>{tokens(m.tokens)}</span>
                <span>{m.api ? `${dollars(m.costUsd ?? 0)}${m.plan ? ' (part on your plan)' : ''}` : m.plan ? 'your plan' : '—'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
