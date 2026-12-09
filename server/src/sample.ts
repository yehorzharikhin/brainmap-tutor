import { join } from 'node:path';
import { publicSeedParsed } from './config';
import { openDb } from './db/open';
import * as t from './db/schema';
import { loadInputs } from './inputs';
import { readSeed, Store } from './store';
import { dayBack } from './tutor';
import { graphView, todayView } from './views';

/**
 * The example map (S-205, S-207; Phase 9): the public seed, as a made-up
 * student knows it (`demo/priors.yaml`). A newcomer builds a map of their own
 * first; this is only there to look around ("See an example map", the tour
 * before their own map exists). Always the public `seed/`, never a learner's
 * own seed. Built with the real store and views in a database in memory, so it
 * has the shape the app expects; nothing of it is ever saved.
 */

let cached: { day: string; graph: unknown; today: unknown } | null = null;

/** What `/api/graph` and `/api/today` would answer for the sample learner. Built once a day (the dates in it move). */
export function sampleViews(repoRoot: string, migrationsDir: string, now: Date = new Date()): { graph: unknown; today: unknown } {
  const day = now.toLocaleDateString('en-CA');
  if (cached?.day === day) return cached;
  const { db, close } = openDb(':memory:', migrationsDir);
  try {
    const store = new Store(db);
    store.syncSeed(readSeed(join(repoRoot, 'seed'), publicSeedParsed(repoRoot)), loadInputs(join(repoRoot, 'demo')));
    // The sample learner has shown these levels, so the land stands at its full height.
    db.update(t.mastery).set({ evidence: 'self' }).run();
    store.invalidate();

    const today = todayView(store, now);
    // A lively week: some days met the goal, today is under way.
    const minutes = [35, 0, 30, 45, 20, 30, 15];
    const days = minutes.map((m, i) => ({ date: dayBack(now, 6 - i), minutes: m }));
    const history = Array.from({ length: 35 }, (_, i) => ({ date: dayBack(now, 34 - i), minutes: i >= 28 ? minutes[i - 28]! : [30, 0, 45, 20, 0, 35, 30][i % 7]! }));
    cached = {
      day,
      graph: { ...graphView(store, now), gaps: {}, courses: [], steps: {}, picks: [...today.items.filter((x) => x.kind !== 'review').map((x) => x.topicId), ...today.more.map((x) => x.topicId)].slice(0, 10) },
      today: {
        ...today,
        time: { todayMinutes: 15, weekMinutes: minutes.reduce((a, b) => a + b, 0), days, history },
        streak: 4,
        xp: { today: 15, goal: 30 },
        inboxCount: 0,
        session: null,
        reviewCount: 0,
        foundations: [],
        tune: { lastTuneAt: null, sessionsSince: 0, feedbackSessions: 0, suggested: false },
      },
    };
    return cached;
  } finally {
    close();
  }
}
