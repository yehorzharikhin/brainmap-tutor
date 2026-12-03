import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { PLANS } from '@brain/core';
import { formatUsageReport, readUsageRows, reportWindow, studyMinutes, summaryLine, usageReport, type ReportRow } from '../src/ai/usage-report';

const start = Date.parse('2026-11-30T10:00:00Z');
const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
const row = (minutes: number, providerId: string, model: string, u: Partial<ReportRow> = {}): ReportRow => ({ at: at(minutes), providerId, model, purpose: 'teach', inputTokens: 500, outputTokens: 400, cacheReadTokens: 7000, cacheWriteTokens: 0, ...u });

describe('usage report (S-290)', () => {
  it('counts study minutes between calls, leaving out pauses over 10 minutes', () => {
    expect(studyMinutes([at(0), at(5), at(9)])).toBe(9);
    expect(studyMinutes([at(0), at(5), at(40), at(42)])).toBe(7);
    expect(studyMinutes([at(3)])).toBe(0);
  });

  it('sums per provider and model and estimates the share of the plan', () => {
    // Codex: a call every 2 minutes for an hour, then one after a long pause (no study minutes added).
    const codex = Array.from({ length: 31 }, (_, i) => row(i * 2, 'codex', 'default'));
    codex.push(row(95, 'codex', 'default', { purpose: 'summary' }));
    const claude = [row(0, 'claude-code', 'sonnet', { inputTokens: 100, cacheReadTokens: 10_000, cacheWriteTokens: 1000, outputTokens: 300 }), row(6, 'claude-code', 'sonnet', { inputTokens: 100, cacheReadTokens: 11_000, cacheWriteTokens: 500, outputTokens: 300 })];
    const r = usageReport([...codex, ...claude, row(500, 'codex', 'default')], at(0), at(100));
    expect(r.rows).toBe(34);
    expect(r.purposes).toEqual({ teach: 33, summary: 1 });

    const c = r.providers.find((p) => p.providerId === 'codex')!;
    expect(c.calls).toBe(32);
    expect(c.minutes).toBe(60);
    expect(c.models[0]).toMatchObject({ model: 'default', input: 16_000, cacheRead: 224_000, cacheWrite: 0, output: 12_800, total: 252_800, uncached: 28_800 });
    // ChatGPT Plus counts uncached tokens: 28.8k an hour of a 6.0M week.
    const limit = PLANS['chatgpt-plus'].limit[0];
    expect(c.models[0]!.pricedAs).toBe('gpt-5');
    expect(c.plan?.perHour[0]).toBeCloseTo((28_800 / limit) * 100, 6);
    expect(c.plan?.per10Hours[1]).toBeCloseTo((288_000 / limit) * 100, 6);

    // Claude Code's family names are priced by their model's list price.
    const cc = r.providers.find((p) => p.providerId === 'claude-code')!;
    expect(cc.minutes).toBe(6);
    expect(cc.models[0]!.pricedAs).toBeNull();
    expect(cc.usd).toBeGreaterThan(0);
    expect(cc.plan?.id).toBe('claude-max-20x');
  });

  it('prices Cursor at Sonnet rates times the plan factor, and says it is an estimate', () => {
    const rows = [row(0, 'cursor', 'default'), row(10, 'cursor', 'default')];
    const r = usageReport(rows, at(0), at(10));
    const p = r.providers[0]!;
    expect(p.models[0]!.pricedAs).toBe('claude-sonnet-5');
    // Two calls in 10 minutes: six times that an hour, at Sonnet's $2 / $10, 0.6-1 of it against $20 a month.
    const usd = (2 * (500 * 2 + 7000 * 2 * 0.1) + 10 * 800) / 1e6;
    expect(p.plan?.perHour[0]).toBeCloseTo(((usd * 6 * 0.6) / 20) * 100, 6);
    expect(p.plan?.perHour[1]).toBeCloseTo(((usd * 6) / 20) * 100, 6);
    const text = formatUsageReport(r);
    expect(text).toContain('Cursor Pro, ESTIMATED share of one month');
    expect(text).toContain('priced as claude-sonnet-5');
    expect(text).toContain("plan's own meter");
    expect(text).toContain('/usage');
    expect(text).toContain('/status');
    expect(text.trim().split('\n').at(-1)).toBe(summaryLine(r));
    expect(summaryLine(r)).toMatch(/^BRAIN-USAGE v2 \| 2026-11-30 \| cursor default: 2 calls, 10 min.*, in 1\.0k, cache read 14k, cache write 0, out 800, est .*\/10h of Cursor Pro month \| plan meter now: ___%$/);
  });

  it('says so when nothing was used in the window', () => {
    expect(formatUsageReport(usageReport([], at(0), at(60)))).toContain('No tutor calls in this time');
  });

  it('picks the hour before the last call, a number of hours, or a start time', () => {
    expect(reportWindow(null, {})).toBeNull();
    expect(reportWindow(at(90), {})).toEqual({ from: at(30), to: at(90) });
    expect(reportWindow(at(90), { hours: 1.5 })).toEqual({ from: at(0), to: at(90) });
    const now = new Date(at(200));
    expect(reportWindow(at(90), { since: '2026-11-30T10:00:00Z' }, now)).toEqual({ from: at(0), to: at(200) });
    expect(() => reportWindow(at(90), { since: 'yesterday-ish' })).toThrow(/Not a date/);
  });

  describe('reading the ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-usage-report-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('reads rows read-only and treats a missing database or table as empty', () => {
      expect(readUsageRows(join(dir, 'none.db'))).toEqual({ rows: [], lastAt: null });
      const file = join(dir, 'brain.db');
      const db = new Database(file);
      db.exec('create table other (id integer)');
      db.close();
      expect(readUsageRows(file)).toEqual({ rows: [], lastAt: null });
      const db2 = new Database(file);
      db2.exec(
        "create table ai_usage (id integer primary key, at text not null, day text not null, provider_id text not null, model text not null, thread_id text, purpose text not null, input_tokens integer not null default 0, output_tokens integer not null default 0, cache_read_tokens integer not null default 0, cache_write_tokens integer not null default 0, cost_usd real)",
      );
      const insert = db2.prepare('insert into ai_usage (at, day, provider_id, model, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      insert.run(at(0), '2026-11-30', 'codex', 'default', 'teach', 10, 20, 30, 0);
      insert.run(at(5), '2026-11-30', 'codex', 'default', 'teach', 1, 2, 3, 4);
      db2.close();
      const { rows, lastAt } = readUsageRows(file, at(1));
      expect(lastAt).toBe(at(5));
      expect(rows).toEqual([{ at: at(5), providerId: 'codex', model: 'default', purpose: 'teach', inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, learningMode: null }]);
    });
  });
});
