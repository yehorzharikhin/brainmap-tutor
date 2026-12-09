import { eq, inArray, ne, sql } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';

/**
 * The learner-state export format. Bump it when the shape changes and extend
 * `upgrade` so older files still restore (spec A21: updates keep all progress).
 * Notes are Markdown files in the vault and are not part of this file.
 */
export const FORMAT_VERSION = 2;

type Db = Store['db'];
type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];

export interface StateSnapshot {
  format: 'brain-state';
  version: number;
  takenAt: string;
  appVersion?: string;
  /** How many drizzle migrations the exporting database had applied. */
  schemaMigrations: number;
  mastery: Row<typeof t.mastery>[];
  sessions: Row<typeof t.sessions>[];
  misconceptions: Row<typeof t.misconceptions>[];
  goals: Row<typeof t.goals>[];
  profile: Row<typeof t.profile>['data'] | null;
  inbox: Row<typeof t.inboxItems>[];
  resources: Row<typeof t.resources>[];
  visuals: Row<typeof t.visuals>[];
  /** In-app tutor conversations (A18) and the usage ledger. */
  threads: Row<typeof t.threads>[];
  threadMessages: Row<typeof t.threadMessages>[];
  aiUsage: Row<typeof t.aiUsage>[];
  /** Verdicts on visuals (A3). Added within version 2; older files have none. */
  visualFeedback: Row<typeof t.visualFeedback>[];
  /** Implicit signals on visuals (A23) and courses with their topics and materials (A25). Added within version 2; older files have none. */
  visualSignals: Row<typeof t.visualSignals>[];
  courses: Row<typeof t.courses>[];
  courseTopics: Row<typeof t.courseTopics>[];
  courseMaterials: Row<typeof t.courseMaterials>[];
  /** S-79: exams inside courses. Added within version 2; older files have none. */
  courseExams: Row<typeof t.courseExams>[];
  /** S-126: planned steps and the ones done. Added within version 2; older files have none. */
  topicSteps: Row<typeof t.topicSteps>[];
  /**
   * S-230, S-231: the pages the tutor wrote and the materials it found, and the topics set aside on Today. Added within
   * version 2; older files have none. (They were left out: a move to another computer by export lost them, while the
   * chat still pointed at its pages.)
   */
  topicPages: Row<typeof t.topicPages>[];
  topicMaterials: Row<typeof t.topicMaterials>[];
  skips: Row<typeof t.skips>[];
  /** Every domain and cluster: a map of the learner's own has no seed to rebuild them from. Added within version 2; older files have none. */
  domains: Row<typeof t.domains>[];
  clusters: Row<typeof t.clusters>[];
  ownTopics: Row<typeof t.topics>[];
  editedTopics: { id: string; title: string; interestWeight: number }[];
  ownEdges: Row<typeof t.edges>[];
  seedRemoved: Row<typeof t.seedRemoved>[];
  layout: Row<typeof t.layout>[];
  regions: Row<typeof t.regions>[];
  /** Learner-relevant meta keys only (never the seed hash or layout version). */
  meta: Record<string, string>;
}

const META_KEYS = ['lastTuneAt'];
/** Exported for information and for `restore` to pick the map's origin; never written back by `restoreState`. */
const INFO_META_KEYS = ['map_origin'];

function migrationCount(db: Db): number {
  try {
    const row = db.get<{ n: number }>(sql`select count(*) as n from __drizzle_migrations`);
    return row?.n ?? 0;
  } catch {
    return 0;
  }
}

/** A database last opened by an older Brain may lack a newer table (a read-only export does not migrate). */
function rows<T>(read: () => T[]): T[] {
  try {
    return read();
  } catch {
    return [];
  }
}

/** Pure read of all learner state; preferences live inside `profile`. */
export function exportState(store: Store, now: Date = new Date(), appVersion?: string): StateSnapshot {
  const db = store.db;
  const meta: Record<string, string> = {};
  for (const m of db.select().from(t.meta).where(inArray(t.meta.key, [...META_KEYS, ...INFO_META_KEYS])).all()) meta[m.key] = m.value;
  return {
    format: 'brain-state',
    version: FORMAT_VERSION,
    takenAt: now.toISOString(),
    ...(appVersion ? { appVersion } : {}),
    schemaMigrations: migrationCount(db),
    mastery: db.select().from(t.mastery).all(),
    sessions: db.select().from(t.sessions).all(),
    misconceptions: db.select().from(t.misconceptions).all(),
    goals: db.select().from(t.goals).all(),
    profile: db.select().from(t.profile).all()[0]?.data ?? null,
    inbox: db.select().from(t.inboxItems).all(),
    resources: db.select().from(t.resources).all(),
    visuals: db.select().from(t.visuals).all(),
    threads: db.select().from(t.threads).all(),
    threadMessages: db.select().from(t.threadMessages).all(),
    aiUsage: db.select().from(t.aiUsage).all(),
    visualFeedback: db.select().from(t.visualFeedback).all(),
    visualSignals: db.select().from(t.visualSignals).all(),
    courses: db.select().from(t.courses).all(),
    courseTopics: db.select().from(t.courseTopics).all(),
    courseMaterials: db.select().from(t.courseMaterials).all(),
    courseExams: db.select().from(t.courseExams).all(),
    topicSteps: rows(() => db.select().from(t.topicSteps).all()),
    topicPages: rows(() => db.select().from(t.topicPages).all()),
    topicMaterials: rows(() => db.select().from(t.topicMaterials).all()),
    skips: rows(() => db.select().from(t.skips).all()),
    domains: db.select().from(t.domains).all(),
    clusters: db.select().from(t.clusters).all(),
    // The seed rebuilds everything else; only the learner's own changes are kept here.
    ownTopics: db.select().from(t.topics).where(ne(t.topics.createdBy, 'seed')).all(),
    editedTopics: db
      .select({ id: t.topics.id, title: t.topics.title, interestWeight: t.topics.interestWeight })
      .from(t.topics)
      .all()
      .filter((x) => x.interestWeight !== 0.5),
    ownEdges: db.select().from(t.edges).where(ne(t.edges.createdBy, 'seed')).all(),
    seedRemoved: db.select().from(t.seedRemoved).all(),
    layout: db.select().from(t.layout).all(),
    regions: db.select().from(t.regions).all(),
    meta,
  };
}

/** Maps any supported older snapshot to the current shape. Throws on unknown or newer versions. */
export function upgrade(raw: unknown): StateSnapshot {
  if (typeof raw !== 'object' || raw === null) throw new Error('Not a Brain state file: expected a JSON object.');
  const s = raw as Record<string, unknown>;
  const version = s.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error('Not a Brain state file: missing or invalid "version".');
  }
  if (version > FORMAT_VERSION) {
    throw new Error(`This state file is version ${version}; this app understands up to version ${FORMAT_VERSION}. Update the app first.`);
  }
  const list = (k: string) => (Array.isArray(s[k]) ? (s[k] as never[]) : []);
  // v1 -> v2: no format tag, no migration count, pinned-only layout, no visuals or meta.
  return {
    format: 'brain-state',
    version: FORMAT_VERSION,
    takenAt: typeof s.takenAt === 'string' ? s.takenAt : new Date(0).toISOString(),
    ...(typeof s.appVersion === 'string' ? { appVersion: s.appVersion } : {}),
    schemaMigrations: typeof s.schemaMigrations === 'number' ? s.schemaMigrations : 0,
    mastery: list('mastery'),
    sessions: list('sessions'),
    misconceptions: list('misconceptions'),
    goals: list('goals'),
    profile: (s.profile as StateSnapshot['profile']) ?? null,
    inbox: list('inbox'),
    resources: list('resources'),
    visuals: list('visuals'),
    threads: list('threads'),
    threadMessages: list('threadMessages'),
    aiUsage: list('aiUsage'),
    visualFeedback: list('visualFeedback'),
    visualSignals: list('visualSignals'),
    courses: list('courses'),
    courseTopics: list('courseTopics'),
    courseMaterials: list('courseMaterials'),
    courseExams: list('courseExams'),
    topicSteps: list('topicSteps'),
    topicPages: list('topicPages'),
    topicMaterials: list('topicMaterials'),
    skips: list('skips'),
    domains: list('domains'),
    clusters: list('clusters'),
    ownTopics: list('ownTopics'),
    editedTopics: list('editedTopics'),
    ownEdges: list('ownEdges'),
    seedRemoved: list('seedRemoved'),
    layout: list('layout'),
    regions: list('regions'),
    meta: typeof s.meta === 'object' && s.meta !== null ? (s.meta as Record<string, string>) : {},
  };
}

export interface RestoreResult {
  restored: Record<string, number>;
  skipped: Record<string, number>;
}

/**
 * Writes a snapshot's learner rows into a database whose seed is already
 * synced. One transaction; rows pointing at topics that no longer exist are
 * skipped and counted, never fatal.
 */
export function restoreState(store: Store, input: unknown): RestoreResult {
  const snap = upgrade(input);
  const restored: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const ok = (k: string, n = 1) => (restored[k] = (restored[k] ?? 0) + n);
  const skip = (k: string) => (skipped[k] = (skipped[k] ?? 0) + 1);

  store.db.transaction((tx) => {
    // 1. Tombstones: seed items the learner removed stay removed.
    for (const r of snap.seedRemoved) {
      tx.insert(t.seedRemoved).values({ kind: r.kind, key: r.key }).onConflictDoNothing().run();
      if (r.kind === 'topic') {
        tx.delete(t.topics).where(eq(t.topics.id, r.key)).run();
        tx.delete(t.edges).where(eq(t.edges.fromId, r.key)).run();
        tx.delete(t.edges).where(eq(t.edges.toId, r.key)).run();
        tx.delete(t.mastery).where(eq(t.mastery.topicId, r.key)).run();
        tx.delete(t.layout).where(eq(t.layout.topicId, r.key)).run();
      } else {
        const [from, to, type] = r.key.split('|');
        tx.delete(t.edges).where(sql`${t.edges.fromId} = ${from} and ${t.edges.toId} = ${to} and ${t.edges.type} = ${type} and ${t.edges.createdBy} = 'seed'`).run();
      }
      ok('seedRemoved');
    }

    // 2. Domains and clusters the database lacks (a map of the learner's own), and the learner's renames and moves of seed ones.
    const domainIds = new Set(tx.select({ id: t.domains.id }).from(t.domains).all().map((d) => d.id));
    for (const d of snap.domains) {
      if (!domainIds.has(d.id)) {
        tx.insert(t.domains).values(d).run();
        domainIds.add(d.id);
        ok('domains');
      } else if (d.edited) {
        tx.update(t.domains).set({ name: d.name, description: d.description, edited: true }).where(eq(t.domains.id, d.id)).run();
        ok('domains');
      }
    }
    const haveClusters = new Set(tx.select({ id: t.clusters.id }).from(t.clusters).all().map((c) => c.id));
    for (const c of snap.clusters) {
      if (!domainIds.has(c.domainId)) {
        skip('clusters');
        continue;
      }
      if (!haveClusters.has(c.id)) {
        tx.insert(t.clusters).values(c).run();
        ok('clusters');
      } else if (c.edited) {
        tx.update(t.clusters).set({ name: c.name, domainId: c.domainId, description: c.description, edited: true }).where(eq(t.clusters.id, c.id)).run();
        ok('clusters');
      }
    }

    // 3. Learner-created topics, then edges (they may touch own topics).
    const clusterIds = new Set(tx.select({ id: t.clusters.id }).from(t.clusters).all().map((c) => c.id));
    for (const topic of snap.ownTopics) {
      if (!clusterIds.has(topic.clusterId)) {
        skip('ownTopics');
        continue;
      }
      tx.delete(t.topics).where(eq(t.topics.id, topic.id)).run();
      tx.insert(t.topics).values(topic).run();
      ok('ownTopics');
    }
    const known = () => new Set(tx.select({ id: t.topics.id }).from(t.topics).all().map((x) => x.id));
    const topicIds = known();

    for (const e of snap.ownEdges) {
      if (!topicIds.has(e.fromId) || !topicIds.has(e.toId)) {
        skip('ownEdges');
        continue;
      }
      const { id: _id, ...values } = e;
      tx.insert(t.edges).values(values).onConflictDoNothing().run();
      ok('ownEdges');
    }

    // 4. Edits to seed topics.
    for (const e of snap.editedTopics) {
      const current = tx.select().from(t.topics).where(eq(t.topics.id, e.id)).get();
      if (!current) {
        skip('editedTopics');
        continue;
      }
      tx.update(t.topics)
        .set({ title: e.title, interestWeight: e.interestWeight, edited: current.edited || e.title !== current.title })
        .where(eq(t.topics.id, e.id))
        .run();
      ok('editedTopics');
    }

    // 5. Rows keyed by topic.
    for (const m of snap.mastery) {
      if (!topicIds.has(m.topicId)) {
        skip('mastery');
        continue;
      }
      tx.delete(t.mastery).where(eq(t.mastery.topicId, m.topicId)).run();
      tx.insert(t.mastery).values(m).run();
      ok('mastery');
    }
    const replaceAll = <K extends 'sessions' | 'misconceptions' | 'resources' | 'visuals' | 'layout' | 'threads' | 'topicPages' | 'topicMaterials' | 'skips'>(
      key: K,
      table: (typeof t)[K],
      rows: { topicId: string }[],
    ) => {
      if (rows.length === 0 && key !== 'layout') return;
      tx.delete(table as never).run();
      for (const row of rows) {
        if (!topicIds.has(row.topicId)) {
          skip(key);
          continue;
        }
        tx.insert(table as never).values(row as never).run();
        ok(key);
      }
    };
    replaceAll('sessions', t.sessions, snap.sessions);
    replaceAll('misconceptions', t.misconceptions, snap.misconceptions);
    replaceAll('resources', t.resources, snap.resources);
    replaceAll('visuals', t.visuals, snap.visuals);
    replaceAll('topicPages', t.topicPages, snap.topicPages);
    replaceAll('topicMaterials', t.topicMaterials, snap.topicMaterials);
    replaceAll('skips', t.skips, snap.skips);
    if (snap.layout.length > 0) replaceAll('layout', t.layout, snap.layout);
    // Threads hang off topics; their messages off threads; the usage ledger off nothing.
    if (snap.threads.length > 0) {
      replaceAll('threads', t.threads, snap.threads);
      const kept = new Set(tx.select({ id: t.threads.id }).from(t.threads).all().map((r) => r.id));
      tx.delete(t.threadMessages).run();
      for (const m of snap.threadMessages) {
        if (!kept.has(m.threadId)) {
          skip('threadMessages');
          continue;
        }
        tx.insert(t.threadMessages).values(m).run();
        ok('threadMessages');
      }
    }
    if (snap.aiUsage.length > 0) {
      tx.delete(t.aiUsage).run();
      for (const u of snap.aiUsage) tx.insert(t.aiUsage).values(u).run();
      ok('aiUsage', snap.aiUsage.length);
    }
    if (snap.visualFeedback.length > 0) {
      tx.delete(t.visualFeedback).run();
      for (const v of snap.visualFeedback) tx.insert(t.visualFeedback).values(v).run();
      ok('visualFeedback', snap.visualFeedback.length);
    }
    if (snap.visualSignals.length > 0) {
      tx.delete(t.visualSignals).run();
      for (const v of snap.visualSignals) tx.insert(t.visualSignals).values(v).run();
      ok('visualSignals', snap.visualSignals.length);
    }
    if (snap.courses.length > 0) {
      for (const table of [t.courseTopics, t.courseMaterials, t.courses]) tx.delete(table).run();
      for (const c of snap.courses) tx.insert(t.courses).values(c).run();
      const topicIds = new Set(tx.select({ id: t.topics.id }).from(t.topics).all().map((r) => r.id));
      for (const ct of snap.courseTopics) {
        if (!topicIds.has(ct.topicId)) {
          skip('courseTopics');
          continue;
        }
        tx.insert(t.courseTopics).values(ct).onConflictDoNothing().run();
        ok('courseTopics');
      }
      for (const m of snap.courseMaterials) tx.insert(t.courseMaterials).values(m).run();
      tx.delete(t.courseExams).run();
      for (const e of snap.courseExams) tx.insert(t.courseExams).values({ ...e, topicIds: e.topicIds.filter((id) => topicIds.has(id)) }).run();
      if (snap.courseExams.length) ok('courseExams', snap.courseExams.length);
      ok('courses', snap.courses.length);
    }
    if (snap.topicSteps.length) {
      tx.delete(t.topicSteps).run();
      for (const { id: _id, ...step } of snap.topicSteps) {
        if (!topicIds.has(step.topicId)) {
          skip('topicSteps');
          continue;
        }
        tx.insert(t.topicSteps).values(step).run();
        ok('topicSteps');
      }
    }

    // 6. Everything else.
    if (snap.goals.length > 0) {
      tx.delete(t.goals).run();
      for (const g of snap.goals) tx.insert(t.goals).values(g).run();
      ok('goals', snap.goals.length);
    }
    if (snap.inbox.length > 0) {
      tx.delete(t.inboxItems).run();
      for (const i of snap.inbox) tx.insert(t.inboxItems).values(i).run();
      ok('inbox', snap.inbox.length);
    }
    if (snap.regions.length > 0) {
      tx.delete(t.regions).run();
      for (const r of snap.regions) tx.insert(t.regions).values(r).run();
      ok('regions', snap.regions.length);
    }
    if (snap.profile) {
      tx.delete(t.profile).run();
      tx.insert(t.profile).values({ id: 1, data: snap.profile }).run();
      ok('profile');
    }
    for (const [key, value] of Object.entries(snap.meta)) {
      if (!META_KEYS.includes(key)) continue;
      tx.insert(t.meta).values({ key, value }).onConflictDoUpdate({ target: t.meta.key, set: { value } }).run();
      ok('meta');
    }
  });

  store.invalidate();
  return { restored, skipped };
}
