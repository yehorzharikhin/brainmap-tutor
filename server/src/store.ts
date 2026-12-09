import { createHash } from 'node:crypto';
import {
  applyPriors,
  buildIndex,
  createContext,
  hasErrors,
  normalizeSeed,
  ProfileSchema,
  validateGraph,
  type Ctx,
  type Edge,
  type Goal,
  type GraphData,
  type GraphIndex,
  type LearnerState,
  type Level,
  type Mastery,
  knownCard,
  type MasteryLevel,
  type Profile,
} from '@brain/core';
import { loadSeedDir } from '@brain/core/node';
import { desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './db/open';
import * as t from './db/schema';
import type { LearnerInputs } from './inputs';

export interface LayoutEntry {
  topicId: string;
  x: number;
  y: number;
  pinned: boolean;
}

/** Bump when the map's composition changes so stale saved positions are dropped. */
const LAYOUT_VERSION = '3';

export interface SeedSyncResult {
  changed: boolean;
  topics: number;
  added: number;
  removed: number;
}

/**
 * Reads and validates the seed directory. Throws with a readable list when it is broken.
 * `parsedFile` keeps the parsed YAML between starts (`loadSeedDir`).
 */
export function readSeed(seedDir: string, parsedFile?: string | null): GraphData {
  const loaded = loadSeedDir(seedDir, parsedFile ?? undefined);
  if (loaded.errors.length > 0) {
    throw new Error(`Seed files failed to load:\n${loaded.errors.map((e) => `  ${e.file}: ${e.message}`).join('\n')}`);
  }
  const normalized = normalizeSeed(loaded.domains, loaded.clusters);
  const issues = [...normalized.issues, ...validateGraph(normalized.graph, { roots: normalized.roots })];
  if (hasErrors(issues)) {
    const errors = issues.filter((i) => i.severity === 'error');
    const shown = errors.slice(0, 12).map((i) => `  [${i.code}] ${i.message}`);
    const more = errors.length > shown.length ? `\n  ...and ${errors.length - shown.length} more` : '';
    throw new Error(`Seed graph is invalid (run \`pnpm seed:check\`):\n${shown.join('\n')}${more}`);
  }
  return normalized.graph;
}

/**
 * The one place that talks to the database. Graph and learner state are small
 * (hundreds of topics), so both are cached in memory and rebuilt after a write.
 */
export class Store {
  private graphCache: GraphData | null = null;
  private indexCache: GraphIndex | null = null;
  private stateCache: LearnerState | null = null;

  constructor(readonly db: Db) {
    // A change to how the map is composed makes saved positions meaningless.
    if (this.getMeta('layout_version') !== LAYOUT_VERSION) {
      this.db.delete(t.layout).run();
      this.db.delete(t.regions).run();
      this.setMeta('layout_version', LAYOUT_VERSION);
    }
  }

  invalidate(what: 'graph' | 'state' | 'all' = 'all'): void {
    if (what !== 'state') {
      this.graphCache = null;
      this.indexCache = null;
    }
    this.stateCache = null;
  }

  getMeta(key: string): string | undefined {
    return this.db.select().from(t.meta).where(eq(t.meta.key, key)).get()?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.insert(t.meta).values({ key, value }).onConflictDoUpdate({ target: t.meta.key, set: { value } }).run();
  }

  /**
   * Brings seed-owned rows in line with the seed graph without touching what
   * the learner has done: mastery, layout and anything not created by the seed
   * are kept. New topics get their starting mastery from the priors.
   */
  /**
   * Levels confirmed before memory was tracked have no card, so they would
   * never fade. Give each one the card for long-held knowledge, dated when the
   * level was set. Runs once per row; returns how many were given one.
   */
  backfillMemory(): number {
    const rows = this.db.select().from(t.mastery).where(isNull(t.mastery.fsrs)).all();
    let count = 0;
    this.db.transaction((tx) => {
      for (const row of rows) {
        const card = knownCard(row.level as MasteryLevel, row.evidence, new Date(row.updatedAt));
        if (!card) continue;
        tx.update(t.mastery).set({ fsrs: card }).where(eq(t.mastery.topicId, row.topicId)).run();
        count++;
      }
    });
    if (count > 0) this.invalidate('state');
    return count;
  }

  syncSeed(seed: GraphData, inputs: LearnerInputs): SeedSyncResult {
    const hash = createHash('sha256').update(JSON.stringify(seed)).digest('hex');
    const total = seed.topics.length;
    if (this.getMeta('seed_hash') === hash) return { changed: false, topics: total, added: 0, removed: 0 };

    const now = new Date().toISOString();
    const applied = applyPriors(seed, inputs.priors);
    const priorMastery = new Map(applied.mastery.map((m) => [m.topicId, m]));
    let added = 0;
    let removed = 0;

    this.db.transaction((tx) => {
      // A domain the learner renamed, or a cluster they renamed or moved, keeps that.
      const editedDomains = new Set(tx.select({ id: t.domains.id }).from(t.domains).where(eq(t.domains.edited, true)).all().map((r) => r.id));
      const editedClusters = new Set(tx.select({ id: t.clusters.id }).from(t.clusters).where(eq(t.clusters.edited, true)).all().map((r) => r.id));
      seed.domains.forEach((d, sort) => {
        const row = { name: d.name, hue: d.hue, description: d.description, sort };
        const { name: _name, ...kept } = row;
        tx.insert(t.domains).values({ id: d.id, ...row }).onConflictDoUpdate({ target: t.domains.id, set: editedDomains.has(d.id) ? kept : row }).run();
      });
      seed.clusters.forEach((c, sort) => {
        const row = { domainId: c.domainId, name: c.name, description: c.description, sort };
        const { name: _name, domainId: _domain, ...kept } = row;
        tx.insert(t.clusters).values({ id: c.id, ...row }).onConflictDoUpdate({ target: t.clusters.id, set: editedClusters.has(c.id) ? kept : row }).run();
      });

      const existing = new Map(tx.select({ id: t.topics.id, createdBy: t.topics.createdBy, edited: t.topics.edited }).from(t.topics).all().map((r) => [r.id, r]));
      const seedIds = new Set(seed.topics.map((topic) => topic.id));
      // What the learner removed stays removed.
      const tombstones = tx.select().from(t.seedRemoved).all();
      const removedTopics = new Set(tombstones.filter((r) => r.kind === 'topic').map((r) => r.key));
      const removedEdges = new Set(tombstones.filter((r) => r.kind === 'edge').map((r) => r.key));

      seed.topics.forEach((topic, sort) => {
        if (removedTopics.has(topic.id)) return;
        const row = {
          title: topic.title,
          clusterId: topic.clusterId,
          summary: topic.summary,
          kind: topic.kind,
          tier: topic.tier,
          levels: topic.levels,
          tags: topic.tags,
          sort,
        };
        const current = existing.get(topic.id);
        if (current) {
          // A topic the learner renamed or moved keeps its title and its cluster.
          const { title: _title, clusterId: _cluster, ...kept } = row;
          tx.update(t.topics).set(current.edited ? kept : row).where(eq(t.topics.id, topic.id)).run();
        } else {
          added++;
          tx.insert(t.topics)
            .values({
              id: topic.id,
              ...row,
              interestWeight: applied.interest.get(topic.id) ?? 0.5,
              createdBy: 'seed',
              createdAt: now,
            })
            .run();
        }
      });

      // Seed topics that no longer exist go away, together with what hangs off them.
      const gone = [...existing].filter(([id, row]) => row.createdBy === 'seed' && !seedIds.has(id)).map(([id]) => id);
      removed = gone.length;
      for (let i = 0; i < gone.length; i += 200) {
        const chunk = gone.slice(i, i + 200);
        tx.delete(t.topics).where(inArray(t.topics.id, chunk)).run();
        tx.delete(t.mastery).where(inArray(t.mastery.topicId, chunk)).run();
        tx.delete(t.layout).where(inArray(t.layout.topicId, chunk)).run();
        tx.delete(t.edges).where(inArray(t.edges.fromId, chunk)).run();
        tx.delete(t.edges).where(inArray(t.edges.toId, chunk)).run();
      }

      tx.delete(t.edges).where(eq(t.edges.createdBy, 'seed')).run();
      for (const e of seed.edges) {
        if (removedTopics.has(e.from) || removedTopics.has(e.to)) continue;
        if (removedEdges.has(`${e.from}|${e.to}|${e.type}`)) continue;
        tx.insert(t.edges)
          .values({
            fromId: e.from,
            toId: e.to,
            type: e.type,
            requiredLevel: e.requiredLevel ?? null,
            targetLevel: e.type === 'prereq' ? (e.targetLevel ?? 1) : 0,
            createdBy: 'seed',
          })
          .onConflictDoNothing()
          .run();
      }

      const haveMastery = new Set(tx.select({ id: t.mastery.topicId }).from(t.mastery).all().map((r) => r.id));
      for (const topic of seed.topics) {
        if (haveMastery.has(topic.id) || removedTopics.has(topic.id)) continue;
        const m = priorMastery.get(topic.id)!;
        tx.insert(t.mastery)
          .values({ topicId: m.topicId, level: m.level, evidence: m.evidence, confidence: m.confidence, fsrs: null, updatedAt: now })
          .run();
      }

      // Goals and profile are the learner's to edit, so they are only seeded once.
      if (tx.select({ id: t.goals.id }).from(t.goals).all().length === 0) {
        inputs.goals.forEach((g, sort) => {
          tx.insert(t.goals)
            .values({ id: g.id, title: g.title, targetTopics: g.targetTopics, deadline: g.deadline, priority: g.priority, active: g.active, sort })
            .run();
        });
      }
      if (!tx.select().from(t.profile).where(eq(t.profile.id, 1)).get()) {
        tx.insert(t.profile).values({ id: 1, data: inputs.profile }).run();
      }
    });

    this.setMeta('seed_hash', hash);
    this.invalidate();
    return { changed: true, topics: total, added, removed };
  }

  /** A map of the learner's own starts empty: only the profile and goals from the inputs. */
  startOwnMap(inputs: LearnerInputs): SeedSyncResult {
    this.db.transaction((tx) => {
      if (!tx.select().from(t.profile).where(eq(t.profile.id, 1)).get()) tx.insert(t.profile).values({ id: 1, data: inputs.profile }).run();
    });
    this.invalidate();
    return { changed: false, topics: this.graph().topics.length, added: 0, removed: 0 };
  }

  /**
   * Re-reads priors, goals and profile from the input files. Mastery that has
   * been confirmed in any way (anything other than `estimated`) is left alone.
   */
  reapplyInputs(inputs: LearnerInputs): { mastery: number; goals: number } {
    const graph = this.graph();
    const applied = applyPriors(graph, inputs.priors);
    const now = new Date().toISOString();
    let updated = 0;
    this.db.transaction((tx) => {
      const current = new Map(tx.select().from(t.mastery).all().map((r) => [r.topicId, r]));
      for (const m of applied.mastery) {
        const row = current.get(m.topicId);
        if (row && row.evidence !== 'estimated') continue;
        if (row && row.level === m.level && row.confidence === m.confidence) continue;
        updated++;
        tx.insert(t.mastery)
          .values({ topicId: m.topicId, level: m.level, evidence: 'estimated', confidence: m.confidence, fsrs: null, updatedAt: now })
          .onConflictDoUpdate({ target: t.mastery.topicId, set: { level: m.level, confidence: m.confidence, updatedAt: now } })
          .run();
      }
      for (const [topicId, interestWeight] of applied.interest) {
        tx.update(t.topics).set({ interestWeight }).where(eq(t.topics.id, topicId)).run();
      }
      tx.delete(t.goals).run();
      inputs.goals.forEach((g, sort) => {
        tx.insert(t.goals)
          .values({ id: g.id, title: g.title, targetTopics: g.targetTopics, deadline: g.deadline, priority: g.priority, active: g.active, sort })
          .run();
      });
      // What the tutor learned and what was set in the app outlive the input file.
      const stored = ProfileSchema.safeParse(tx.select().from(t.profile).where(eq(t.profile.id, 1)).get()?.data ?? {});
      const kept = stored.success ? stored.data : null;
      const profile: Profile = {
        ...inputs.profile,
        learnedPreferences: kept?.learnedPreferences.length ? kept.learnedPreferences : inputs.profile.learnedPreferences,
        preferences: {
          ...inputs.profile.preferences,
          ...Object.fromEntries(Object.entries(kept?.preferences ?? {}).filter(([key]) => key === 'tutorModel' || key === 'terminal')),
        },
      };
      tx.insert(t.profile).values({ id: 1, data: profile }).onConflictDoUpdate({ target: t.profile.id, set: { data: profile } }).run();
    });
    this.invalidate();
    return { mastery: updated, goals: inputs.goals.length };
  }

  graph(): GraphData {
    if (this.graphCache) return this.graphCache;
    const domains = this.db.select().from(t.domains).orderBy(t.domains.sort).all();
    const clusters = this.db.select().from(t.clusters).orderBy(t.clusters.sort).all();
    const topics = this.db.select().from(t.topics).orderBy(t.topics.sort).all();
    const edges = this.db.select().from(t.edges).all();
    this.graphCache = {
      domains: domains.map(({ sort: _sort, edited: _edited, ...d }) => d),
      clusters: clusters.map(({ sort: _sort, edited: _edited, ...c }) => c),
      topics: topics.map(({ sort: _sort, createdAt: _createdAt, edited: _edited, project, ...topic }) => ({ ...topic, project: project ?? null })),
      edges: edges.map((e): Edge => {
        const edge: Edge = { from: e.fromId, to: e.toId, type: e.type };
        if (e.type === 'prereq') {
          edge.requiredLevel = (e.requiredLevel ?? 1) as Level;
          edge.targetLevel = (e.targetLevel || 1) as Level;
        }
        return edge;
      }),
    };
    return this.graphCache;
  }

  index(): GraphIndex {
    return (this.indexCache ??= buildIndex(this.graph()));
  }

  state(): LearnerState {
    if (this.stateCache) return this.stateCache;
    const mastery = new Map<string, Mastery>();
    for (const m of this.db.select().from(t.mastery).all()) {
      mastery.set(m.topicId, {
        topicId: m.topicId,
        level: m.level as MasteryLevel,
        evidence: m.evidence,
        confidence: m.confidence,
        fsrs: m.fsrs ?? null,
      });
    }
    const goals: Goal[] = this.db
      .select()
      .from(t.goals)
      .orderBy(t.goals.sort)
      .all()
      .map(({ sort: _sort, ...g }) => g);
    const profileRow = this.db.select().from(t.profile).where(eq(t.profile.id, 1)).get();
    const profile: Profile = ProfileSchema.parse(profileRow?.data ?? {});
    const skips = new Map(this.db.select().from(t.skips).all().map((s) => [s.topicId, s.at]));
    // Clusters of the latest sessions, newest first: the ranking leans away from them for variety.
    const clusterOf = new Map(this.graph().topics.map((topic) => [topic.id, topic.clusterId]));
    const recentClusters = this.db
      .select({ topicId: t.sessions.topicId })
      .from(t.sessions)
      .orderBy(desc(t.sessions.startedAt))
      .limit(5)
      .all()
      .flatMap((row) => clusterOf.get(row.topicId) ?? []);
    this.stateCache = { mastery, goals, profile, skips, recentClusters };
    return this.stateCache;
  }

  ctx(now: Date = new Date()): Ctx {
    return createContext(this.index(), this.state(), now);
  }

  layout(): LayoutEntry[] {
    return this.db.select().from(t.layout).all();
  }

  /** Cluster positions the learner chose by dragging. */
  regions(): Array<{ id: string; x: number; y: number }> {
    return this.db.select().from(t.regions).all();
  }

  saveLayout(entries: LayoutEntry[], regions: Array<{ id: string; x: number; y: number }> = []): void {
    if (entries.length === 0 && regions.length === 0) return;
    const known = this.index().topicById;
    const clusters = this.index().clusterById;
    const places = regions.filter((r) => clusters.has(r.id)).map((r) => ({ id: r.id, x: r.x, y: r.y }));
    const spots = entries.filter((e) => known.has(e.topicId)).map((e) => ({ topicId: e.topicId, x: e.x, y: e.y, pinned: e.pinned }));
    // The app sends every topic's place after each drag: a statement for 500 rows at a time, not one a row (which took
    // 25 to 57 ms for a map of 600 topics).
    const parts = <T>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / 500) }, (_, i) => rows.slice(i * 500, (i + 1) * 500));
    this.db.transaction((tx) => {
      for (const part of parts(places)) tx.insert(t.regions).values(part).onConflictDoUpdate({ target: t.regions.id, set: { x: sql`excluded.x`, y: sql`excluded.y` } }).run();
      for (const part of parts(spots)) {
        tx.insert(t.layout).values(part).onConflictDoUpdate({ target: t.layout.topicId, set: { x: sql`excluded.x`, y: sql`excluded.y`, pinned: sql`excluded.pinned` } }).run();
      }
    });
  }

  recordSkip(topicId: string, at: Date = new Date()): boolean {
    if (!this.index().topicById.has(topicId)) return false;
    const iso = at.toISOString();
    this.db.insert(t.skips).values({ topicId, at: iso }).onConflictDoUpdate({ target: t.skips.topicId, set: { at: iso } }).run();
    this.invalidate('state');
    return true;
  }
}
