import type { Usage } from './types';

/**
 * USD per million tokens (input, output), list prices as of 2026-11-28; check them when a model is added. A cache
 * read costs a tenth of input unless the row says another share (the newest Claude models read for less, the gpt-4o
 * line for half); a cache write costs a quarter more than input (an hour-long write twice the input). Unknown models
 * get no estimate.
 */
const PRICES: [RegExp, number, number, number?][] = [
  [/claude-fable-5-2/, 8, 40, 0.025],
  [/claude-opus-5-5/, 4, 20, 0.05],
  [/claude-opus-5\b|claude-opus-4/, 5, 25],
  [/claude-sonnet-5-5/, 2, 10, 0.05],
  [/claude-sonnet-5/, 2, 10],
  [/claude-haiku-5-5/, 0.1, 0.5],
  [/claude-haiku-4-5/, 1, 5],
  [/^gpt-5\.?\d*-mini/, 0.25, 2],
  [/^gpt-5/, 1.25, 10],
  [/^gpt-4o-mini/, 0.15, 0.6, 0.5],
  [/^gpt-4o/, 2.5, 10, 0.5],
  // Gemini (list prices as of 2026-12-07; the Flash line is due to rise on 2027-01-01).
  [/^gemini-4-(argon|carbon)/, 4, 20],
  [/^gemini-4-hydrogen/, 1.5, 7.5],
  [/^gemini-3\.[5-9]-flash-lite/, 0.3, 2.5],
  [/^gemini-3\.\d-flash-lite/, 0.25, 1.5],
  [/^gemini-3\.\d-flash/, 0.75, 3.75],
  [/^gemini-2\.5-flash-lite/, 0.1, 0.4],
];

export function estimateCost(model: string, usage: Usage): number | null {
  const price = PRICES.find(([re]) => re.test(model));
  if (!price) return null;
  const [, input, output, read = 0.1] = price;
  // S-291: an hour-long cache write costs twice the input price, a five-minute one 1.25 times.
  const hour = Math.min(usage.cacheWrite1hTokens ?? 0, usage.cacheWriteTokens);
  const dollars = (usage.inputTokens * input + usage.cacheReadTokens * input * read + (usage.cacheWriteTokens - hour) * input * 1.25 + hour * input * 2 + usage.outputTokens * output) / 1e6;
  return Math.round(dollars * 1e6) / 1e6;
}

/** Tokens as the budget counts them: cache reads are cheap, so they count a tenth. */
export function budgetTokens(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number {
  return Math.round(u.inputTokens + u.outputTokens + u.cacheWriteTokens + u.cacheReadTokens * 0.1);
}
