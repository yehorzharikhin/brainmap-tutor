import { describe, expect, it } from 'vitest';
import { countdown } from './dates';

describe('countdown (S-226)', () => {
  const now = new Date('2026-11-29T15:00:00');
  it('says how far off a date is, in plain words', () => {
    expect(countdown('2026-12-11', now)).toBe('in 12 days');
    expect(countdown('2026-11-30', now)).toBe('tomorrow');
    expect(countdown('2026-11-29', now)).toBe('today');
    expect(countdown('2026-11-28', now)).toBe('yesterday');
    expect(countdown('2026-11-26', now)).toBe('3 days ago');
    expect(countdown('not a date', now)).toBe('');
  });
});
