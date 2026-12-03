import { describe, expect, it } from 'vitest';
import { LEARNING_MODE_RATES, PLANS, planOfProvider, planShare } from '../src';

describe('plan estimates (S-283)', () => {
  it('scales with hours and gives a low and a high share', () => {
    const one = planShare('claude-max-20x', 'balanced');
    const ten = planShare('claude-max-20x', 'balanced', 10);
    expect(ten.low).toBeCloseTo(one.low * 10);
    expect(one.low).toBeLessThan(one.high);
    expect(one.high).toBeCloseTo((LEARNING_MODE_RATES.balanced.costPerHour / 1100) * 100);
  });

  it('counts uncached tokens for Codex (its own measured rate, S-290) and a cheaper price for Cursor', () => {
    const plus = planShare('chatgpt-plus', 'max');
    expect(plus.low).toBeCloseTo((PLANS['chatgpt-plus'].uncachedPerHour!.max[0] / 6e6) * 100);
    expect(plus.high).toBeCloseTo((PLANS['chatgpt-plus'].uncachedPerHour!.max[1] / 6e6) * 100);
    expect(plus.low).toBeGreaterThan((LEARNING_MODE_RATES.max.uncachedPerHour / 6e6) * 100);
    const cursor = planShare('cursor-pro', 'efficient');
    expect(cursor.low / cursor.high).toBeCloseTo(0.6);
  });

  it('knows which provider runs on which plan', () => {
    expect(planOfProvider('codex')).toBe('chatgpt-plus');
    expect(planOfProvider('anthropic')).toBeNull();
  });
});
