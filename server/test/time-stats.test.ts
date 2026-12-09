import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildServer, type BrainServer } from '../src';
import * as t from '../src/db/schema';

let dir: string;
let server: BrainServer;

// A zone whose clocks change: on 1 November 2026 the day there has 25 hours, on 14 March 2027 it has 23.
beforeAll(async () => {
  vi.stubEnv('TZ', 'America/Chicago');
  dir = mkdtempSync(join(tmpdir(), 'brain-days-'));
  server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault') });
}, 60_000);

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('the streak and the week are counted in calendar days', () => {
  it('each of the last days once, and the streak the same before and after an hour passes, around a clock change', () => {
    const topicId = server.store.graph().topics[0]!.id;
    const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();
    const days = [...Array.from({ length: 17 }, (_, i) => at(2026, 9, 20 + i)), ...Array.from({ length: 10 }, (_, i) => at(2027, 2, 9 + i))];
    days.forEach((startedAt, i) =>
      server.store.db.insert(t.sessions).values({ id: `day-${i}`, topicId, type: 'learn', startedAt, endedAt: startedAt, minutes: 20, levelBefore: 0, levelAfter: 1, result: 'ok', summary: '', payload: null }).run(),
    );

    // Autumn: 20 October to 5 November, a session every day (17 days). Counted by 24 hours, late on the 5th named
    // 1 November twice and left out 30 October.
    for (const hour of [22, 23]) {
      const stats = server.tutor.timeStats(new Date(2026, 10, 5, hour, 30));
      expect(stats.days.map((d) => d.date), `at ${hour}:30`).toEqual(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']);
      expect(stats.streak, `at ${hour}:30`).toBe(17);
      expect(stats.weekMinutes).toBe(140);
      expect(new Set(stats.history.map((d) => d.date)).size).toBe(42);
    }
    // Spring: 9 to 18 March, the short day in the middle; just after midnight nothing of today yet, the streak holds.
    for (const hour of [0, 1]) {
      const stats = server.tutor.timeStats(new Date(2027, 2, 19, hour, 30));
      expect(stats.days.map((d) => d.date), `at ${hour}:30`).toEqual(['2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19']);
      expect(stats.streak, `at ${hour}:30`).toBe(10);
    }
  });

  it("Today's date is the learner's day, not Greenwich's", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 5, 21, 0) });
    try {
      // Nine in the evening in Chicago is three in the morning of the 6th in Greenwich.
      expect((await server.app.inject({ url: '/api/today' })).json().date).toBe('2026-11-05');
    } finally {
      vi.useRealTimers();
    }
  });
});
