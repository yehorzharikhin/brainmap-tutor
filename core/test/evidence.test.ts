import { describe, expect, it } from 'vitest';
import { EvidenceEventSchema, withAssumedLevel } from '../src';
import { ctxFor } from './helpers';

describe('EvidenceEventSchema', () => {
  const base = { source: 'github', kind: 'pr', url: 'https://example.com/pr/1', title: 'Fix it' };

  it('fills defaults for the optional fields', () => {
    const e = EvidenceEventSchema.parse(base);
    expect(e.summary).toBe('');
    expect(e.mergedAt).toBeNull();
    expect(e.topics).toEqual([]);
    expect(e.levelsSuggested).toEqual([]);
  });

  it('rejects a bad url, an unknown kind and an impact above 1', () => {
    expect(EvidenceEventSchema.safeParse({ ...base, url: 'nope' }).success).toBe(false);
    expect(EvidenceEventSchema.safeParse({ ...base, kind: 'tweet' }).success).toBe(false);
    expect(EvidenceEventSchema.safeParse({ ...base, impact: 1.5 }).success).toBe(false);
  });
});

describe('withAssumedLevel', () => {
  it('raises one topic in a copy and leaves the original alone', () => {
    const ctx = ctxFor({});
    const what = withAssumedLevel(ctx, 'a', 2);
    expect(what.eff('a')).toBe(2);
    expect(what.eff('b')).toBe(0);
    expect(ctx.eff('a')).toBe(0);
  });
});
