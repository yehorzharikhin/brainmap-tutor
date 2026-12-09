import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { planLevels, writeLevels } from './levels';
import { LEVEL_NAMES, draftLevels, findPrereqCycle, slugify, type Level, type MasteryLevel, type Profile } from '@brain/core';
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';

/** An edit the learner can take back. */
export interface EditResult {
  undoId: number;
  /** Short past-tense description, shown in the toast. */
  label: string;
  /** Topics the UI should refresh or select. */
  topicIds: string[];
}

export class EditError extends Error {}

export type Tx = Parameters<Parameters<Store['db']['transaction']>[0]>[0];

interface Snapshot {
  topics: Array<typeof t.topics.$inferSelect>;
  edges: Array<typeof t.edges.$inferSelect>;
  mastery: Array<typeof t.mastery.$inferSelect>;
  layout: Array<typeof t.layout.$inferSelect>;
  goals: Array<typeof t.goals.$inferSelect>;
}

interface UndoData extends Record<string, unknown> {
  /** Topics whose rows and edges are restored. */
  affected: string[];
  /** Topics created by the edit; removed on undo. */
  created: string[];
  before: Snapshot;
  tombstones: Array<{ kind: 'topic' | 'edge'; key: string }>;
  extra?: UndoExtra;
}

/** Things a session writes besides topics: rows to remove and files to put back on undo. */
export interface UndoExtra {
  sessions?: string[];
  /** Sessions a result finished: on undo each goes back to closed without a result, its counted minutes kept. */
  sessionsKept?: Array<{ id: string; type: string; levelBefore: number | null; payload: Record<string, unknown> | null }>;
  misconceptions?: string[];
  /** Misconceptions the edit marked as resolved. */
  resolved?: string[];
  inbox?: string[];
  profileBefore?: Profile;
  notes?: Array<{ path: string; before: string | null }>;
  /** Domains and clusters the edit created; removed on undo. */
  domainsCreated?: string[];
  clustersCreated?: string[];
  /** Domain and cluster rows as they were before a rename or move; put back on undo. */
  domainsBefore?: Array<typeof t.domains.$inferSelect>;
  clustersBefore?: Array<typeof t.clusters.$inferSelect>;
  /** Cluster positions on the map before a move. */
  regionsBefore?: Array<typeof t.regions.$inferSelect>;
  /** The map proposal this edit applied; it opens again on undo. */
  proposal?: string;
  /** A25: courses the edit created, with their topic lists and materials; removed on undo. */
  coursesCreated?: string[];
}

export interface EditOutcome {
  created?: string[];
  tombstones?: UndoData['tombstones'];
  topicIds?: string[];
  extra?: UndoExtra;
}

const chunked = <T,>(items: T[], size = 200): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};



/**
 * Everything the learner can change from the UI. Each edit runs in one
 * transaction, is checked for prerequisite cycles, and records a snapshot so
 * it can be undone.
 */
export class Editor {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  private snapshot(tx: Tx, ids: string[]): Snapshot {
    const snap: Snapshot = { topics: [], edges: [], mastery: [], layout: [], goals: tx.select().from(t.goals).all() };
    for (const chunk of chunked(ids)) {
      snap.topics.push(...tx.select().from(t.topics).where(inArray(t.topics.id, chunk)).all());
      snap.mastery.push(...tx.select().from(t.mastery).where(inArray(t.mastery.topicId, chunk)).all());
      snap.layout.push(...tx.select().from(t.layout).where(inArray(t.layout.topicId, chunk)).all());
      snap.edges.push(...tx.select().from(t.edges).where(or(inArray(t.edges.fromId, chunk), inArray(t.edges.toId, chunk))).all());
    }
    // An edge between two affected topics is found twice.
    snap.edges = [...new Map(snap.edges.map((e) => [e.id, e])).values()];
    return snap;
  }

  private remove(tx: Tx, ids: string[]): void {
    for (const chunk of chunked(ids)) {
      tx.delete(t.topics).where(inArray(t.topics.id, chunk)).run();
      tx.delete(t.mastery).where(inArray(t.mastery.topicId, chunk)).run();
      tx.delete(t.layout).where(inArray(t.layout.topicId, chunk)).run();
      tx.delete(t.edges).where(or(inArray(t.edges.fromId, chunk), inArray(t.edges.toId, chunk))).run();
    }
  }

  /**
   * Runs one undoable change. `affected` are the topics whose rows may change;
   * anything else the change creates is reported back through its outcome.
   */
  run(label: string, affected: string[], edit: (tx: Tx) => EditOutcome): EditResult {
    const result = this.db.transaction((tx) => {
      const before = this.snapshot(tx, affected);
      const { created = [], tombstones = [], topicIds, extra } = edit(tx);

      const edges = tx.select().from(t.edges).where(eq(t.edges.type, 'prereq')).all();
      const ids = tx.select({ id: t.topics.id }).from(t.topics).all().map((r) => r.id);
      const cycle = findPrereqCycle(
        ids,
        edges.map((e) => ({ from: e.fromId, to: e.toId, type: 'prereq' as const })),
      );
      if (cycle) {
        const titles = new Map(tx.select({ id: t.topics.id, title: t.topics.title }).from(t.topics).all().map((r) => [r.id, r.title]));
        // Throwing rolls the transaction back.
        throw new EditError(`That would make a loop: ${cycle.map((id) => titles.get(id) ?? id).join(' → ')}.`);
      }

      for (const stone of tombstones) tx.insert(t.seedRemoved).values(stone).onConflictDoNothing().run();
      const data: UndoData = { affected, created, before, tombstones, extra };
      const row = tx
        .insert(t.undoLog)
        .values({ label, createdAt: new Date().toISOString(), data })
        .returning({ id: t.undoLog.id })
        .get();
      return { undoId: row.id, label, topicIds: topicIds ?? [...affected, ...created] };
    });
    this.store.invalidate();
    return result;
  }

  topic(id: string) {
    const row = this.db.select().from(t.topics).where(eq(t.topics.id, id)).get();
    if (!row) throw new EditError(`There is no topic "${id}".`);
    return row;
  }

  uniqueId(tx: Tx, title: string, taken: Set<string> = new Set()): string {
    const base = slugify(title);
    const exists = (id: string) => taken.has(id) || tx.select({ id: t.topics.id }).from(t.topics).where(eq(t.topics.id, id)).get() !== undefined;
    let id = base;
    for (let n = 2; exists(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
  }

  /**
   * One click on the level track, or a level set by the tutor after a check.
   * A verified level at Solid or above also lifts the prerequisites it implies.
   */
  setMastery(topicId: string, level: MasteryLevel, evidence: 'self' | 'verified' | 'inferred' = 'self'): EditResult & { inferred: number } {
    const topic = this.topic(topicId);
    const now = new Date();
    const plan = planLevels(this.store.ctx(now), [{ topicId, level, evidence }], now);
    const also = plan.inferred.length > 0 ? `; ${plan.inferred.length} it builds on inferred` : '';
    const result = this.run(`${topic.title} set to ${LEVEL_NAMES[level]}${also}`, plan.affected, (tx) => {
      writeLevels(tx, plan, now.toISOString());
      return {};
    });
    return { ...result, inferred: plan.inferred.length };
  }

  /** Many levels at once, as from the self-rating sheet for a cluster. One Undo takes all of it back. */
  setMasteryBatch(entries: Array<{ topicId: string; level: MasteryLevel }>, evidence: 'self' | 'verified' = 'self', where?: string): EditResult {
    if (entries.length === 0) throw new EditError('Nothing to rate.');
    for (const entry of entries) this.topic(entry.topicId);
    const now = new Date();
    const plan = planLevels(
      this.store.ctx(now),
      entries.map((entry) => ({ ...entry, evidence })),
      now,
    );
    const label = `Rated ${entries.length} ${entries.length === 1 ? 'topic' : 'topics'}${where ? ` in ${where}` : ''}`;
    return this.run(label, plan.affected, (tx) => {
      writeLevels(tx, plan, now.toISOString());
      return { topicIds: entries.map((entry) => entry.topicId) };
    });
  }

  rename(topicId: string, title: string): EditResult {
    const clean = title.trim().replace(/\s+/g, ' ');
    if (clean.length < 2 || clean.length > 120) throw new EditError('A title needs between 2 and 120 characters.');
    const topic = this.topic(topicId);
    return this.run(`Renamed to ${clean}`, [topicId], (tx) => {
      tx.update(t.topics).set({ title: clean, edited: topic.createdBy === 'seed' ? true : topic.edited }).where(eq(t.topics.id, topicId)).run();
      return {};
    });
  }

  /**
   * Adds a prerequisite. Without a level it means the usual thing: Basics to
   * start, Solid to go past Basics.
   */
  addPrereq(topicId: string, fromId: string, requiredLevel?: Level): EditResult {
    const topic = this.topic(topicId);
    const from = this.topic(fromId);
    if (topicId === fromId) throw new EditError('A topic cannot build on itself.');
    return this.run(`${topic.title} now builds on ${from.title}`, [topicId], (tx) => {
      const existing = tx
        .select()
        .from(t.edges)
        .where(and(eq(t.edges.fromId, fromId), eq(t.edges.toId, topicId), eq(t.edges.type, 'prereq')))
        .all();
      if (existing.length > 0) throw new EditError(`${topic.title} already builds on ${from.title}.`);
      const pairs: Array<[number, number]> = requiredLevel ? [[requiredLevel, 1]] : [[1, 1], [2, 2]];
      for (const [required, target] of pairs) {
        tx.insert(t.edges)
          .values({ fromId, toId: topicId, type: 'prereq', requiredLevel: required, targetLevel: target, createdBy: 'user' })
          .run();
      }
      // If this edge was removed earlier, the removal no longer applies.
      tx.delete(t.seedRemoved).where(and(eq(t.seedRemoved.kind, 'edge'), eq(t.seedRemoved.key, `${fromId}|${topicId}|prereq`))).run();
      return {};
    });
  }

  removePrereq(topicId: string, fromId: string): EditResult {
    const topic = this.topic(topicId);
    const from = this.topic(fromId);
    return this.run(`${topic.title} no longer builds on ${from.title}`, [topicId], (tx) => {
      const where = and(eq(t.edges.fromId, fromId), eq(t.edges.toId, topicId), eq(t.edges.type, 'prereq'));
      const existing = tx.select().from(t.edges).where(where).all();
      if (existing.length === 0) throw new EditError(`${topic.title} does not build on ${from.title}.`);
      tx.delete(t.edges).where(where).run();
      const fromSeed = existing.some((e) => e.createdBy === 'seed');
      return { tombstones: fromSeed ? [{ kind: 'edge' as const, key: `${fromId}|${topicId}|prereq` }] : [] };
    });
  }

  insertTopic(
    tx: Tx,
    id: string,
    title: string,
    like: { clusterId: string; kind?: string; tier?: string; interestWeight?: number; sort?: number },
  ): void {
    tx.insert(t.topics)
      .values({
        id,
        title,
        clusterId: like.clusterId,
        summary: `${title}. Added by hand; its steps are planned in the first session.`,
        kind: (like.kind ?? 'concept') as 'concept',
        tier: (like.tier ?? 'core') as 'core',
        levels: draftLevels(title),
        tags: ['draft'],
        interestWeight: like.interestWeight ?? 0.6,
        createdBy: 'user',
        sort: like.sort ?? 100000,
        createdAt: new Date().toISOString(),
      })
      .run();
  }

  addTopic(input: { title: string; clusterId: string; prereqs?: string[] }): EditResult {
    const title = input.title.trim().replace(/\s+/g, ' ');
    if (title.length < 2 || title.length > 120) throw new EditError('A title needs between 2 and 120 characters.');
    if (!this.store.index().clusterById.has(input.clusterId)) throw new EditError('Choose a cluster for the new topic.');
    const prereqs = [...new Set(input.prereqs ?? [])];
    for (const id of prereqs) this.topic(id);
    return this.run(`Added ${title}`, [], (tx) => {
      const id = this.uniqueId(tx, title);
      this.insertTopic(tx, id, title, { clusterId: input.clusterId });
      for (const from of prereqs) {
        for (const [required, target] of [[1, 1], [2, 2]]) {
          tx.insert(t.edges).values({ fromId: from, toId: id, type: 'prereq', requiredLevel: required, targetLevel: target, createdBy: 'user' }).run();
        }
      }
      tx.insert(t.mastery).values({ topicId: id, level: 0, evidence: 'estimated', confidence: 0.5, fsrs: null, updatedAt: new Date().toISOString() }).run();
      return { created: [id], topicIds: [id] };
    });
  }

  /**
   * Replaces a topic with smaller ones. Each part inherits the original's
   * place: its prerequisites, what builds on it, its level and its goals.
   */
  split(topicId: string, titles: string[]): EditResult {
    const original = this.topic(topicId);
    const clean = [...new Set(titles.map((x) => x.trim().replace(/\s+/g, ' ')).filter((x) => x.length >= 2))];
    if (clean.length < 2) throw new EditError('Splitting needs at least two parts, one title per line.');
    if (clean.length > 8) throw new EditError('Split into at most eight parts at a time.');
    return this.run(`Split ${original.title} into ${clean.length}`, [topicId], (tx) => {
      const edges = tx.select().from(t.edges).where(or(eq(t.edges.fromId, topicId), eq(t.edges.toId, topicId))).all();
      const mastery = tx.select().from(t.mastery).where(eq(t.mastery.topicId, topicId)).get();
      const place = tx.select().from(t.layout).where(eq(t.layout.topicId, topicId)).get();
      const taken = new Set<string>();
      const created = clean.map((title) => this.uniqueId(tx, title, taken));
      const now = new Date().toISOString();

      created.forEach((id, i) => {
        this.insertTopic(tx, id, clean[i]!, { ...original, sort: original.sort });
        for (const e of edges) {
          tx.insert(t.edges)
            .values({
              fromId: e.fromId === topicId ? id : e.fromId,
              toId: e.toId === topicId ? id : e.toId,
              type: e.type,
              requiredLevel: e.requiredLevel,
              targetLevel: e.targetLevel,
              createdBy: 'user',
            })
            .onConflictDoNothing()
            .run();
        }
        tx.insert(t.mastery)
          .values({ topicId: id, level: mastery?.level ?? 0, evidence: 'estimated', confidence: 0.4, fsrs: null, updatedAt: now })
          .run();
        if (place) {
          const angle = (i / created.length) * Math.PI * 2;
          tx.insert(t.layout).values({ topicId: id, x: place.x + Math.cos(angle) * 22, y: place.y + Math.sin(angle) * 22, pinned: false }).run();
        }
      });

      // Goals that aimed at the original now aim at every part.
      for (const goal of tx.select().from(t.goals).all()) {
        const target = goal.targetTopics.find((x) => x.topicId === topicId);
        if (!target) continue;
        const targets = [...goal.targetTopics.filter((x) => x.topicId !== topicId), ...created.map((id) => ({ topicId: id, level: target.level }))];
        tx.update(t.goals).set({ targetTopics: targets }).where(eq(t.goals.id, goal.id)).run();
      }

      this.remove(tx, [topicId]);
      return {
        created,
        topicIds: created,
        tombstones: original.createdBy === 'seed' ? [{ kind: 'topic' as const, key: topicId }] : [],
      };
    });
  }

  /**
   * Undo is offered for a few seconds after a change, and for a map change while the change is listed. An entry
   * older than a month that no map change points to can never be asked for again, so it goes (each holds the rows
   * as they were before, and nothing else ever removed one).
   */
  prune(now: Date = new Date(), keepDays = 30): number {
    const before = new Date(now.getTime() - keepDays * 86_400_000).toISOString();
    return this.db
      .delete(t.undoLog)
      .where(and(lt(t.undoLog.createdAt, before), sql`${t.undoLog.id} not in (select undo_id from map_proposals where undo_id is not null)`))
      .run().changes;
  }

  /** Puts everything back the way it was before an edit. */
  undo(undoId: number): { label: string; topicIds: string[] } {
    const entry = this.db.select().from(t.undoLog).where(eq(t.undoLog.id, undoId)).get();
    if (!entry) throw new EditError('There is nothing to undo.');
    if (entry.undoneAt) throw new EditError('That was already undone.');
    const data = entry.data as UndoData;
    this.db.transaction((tx) => {
      this.remove(tx, [...data.affected, ...data.created]);
      for (const row of data.before.topics) tx.insert(t.topics).values(row).run();
      for (const row of data.before.mastery) tx.insert(t.mastery).values(row).run();
      for (const row of data.before.layout) tx.insert(t.layout).values(row).onConflictDoNothing().run();
      for (const { id: _id, ...edge } of data.before.edges) tx.insert(t.edges).values(edge).onConflictDoNothing().run();
      for (const goal of data.before.goals) {
        tx.update(t.goals).set({ targetTopics: goal.targetTopics }).where(eq(t.goals.id, goal.id)).run();
      }
      for (const stone of data.tombstones) {
        tx.delete(t.seedRemoved).where(and(eq(t.seedRemoved.kind, stone.kind), eq(t.seedRemoved.key, stone.key))).run();
      }
      const extra = data.extra;
      if (extra) {
        if (extra.sessions?.length) tx.delete(t.sessions).where(inArray(t.sessions.id, extra.sessions)).run();
        for (const s of extra.sessionsKept ?? []) {
          tx.update(t.sessions).set({ type: s.type, levelBefore: s.levelBefore, levelAfter: null, result: 'abandoned', summary: null, payload: s.payload }).where(eq(t.sessions.id, s.id)).run();
        }
        if (extra.misconceptions?.length) tx.delete(t.misconceptions).where(inArray(t.misconceptions.id, extra.misconceptions)).run();
        if (extra.resolved?.length) tx.update(t.misconceptions).set({ resolvedAt: null }).where(inArray(t.misconceptions.id, extra.resolved)).run();
        if (extra.inbox?.length) tx.delete(t.inboxItems).where(inArray(t.inboxItems.id, extra.inbox)).run();
        if (extra.profileBefore) {
          // Only what such an edit writes goes back: who the learner is and what the tutor learned about teaching them.
          // The rest of the profile holds the settings (the AI, the app, the budget), and whatever was changed there
          // since stays. (The whole profile was written back, and an Undo reverted them.)
          const now = tx.select().from(t.profile).where(eq(t.profile.id, 1)).get()?.data;
          const { about, learningStyle, learnedPreferences } = extra.profileBefore;
          tx.update(t.profile).set({ data: now ? { ...now, about, learningStyle, learnedPreferences } : extra.profileBefore }).where(eq(t.profile.id, 1)).run();
        }
        if (extra.clustersCreated?.length) {
          tx.delete(t.clusters).where(inArray(t.clusters.id, extra.clustersCreated)).run();
          tx.delete(t.regions).where(inArray(t.regions.id, extra.clustersCreated)).run();
        }
        if (extra.domainsCreated?.length) tx.delete(t.domains).where(inArray(t.domains.id, extra.domainsCreated)).run();
        for (const row of extra.domainsBefore ?? []) tx.update(t.domains).set(row).where(eq(t.domains.id, row.id)).run();
        for (const row of extra.clustersBefore ?? []) tx.update(t.clusters).set(row).where(eq(t.clusters.id, row.id)).run();
        for (const row of extra.regionsBefore ?? []) tx.insert(t.regions).values(row).onConflictDoUpdate({ target: t.regions.id, set: { x: row.x, y: row.y } }).run();
        if (extra.coursesCreated?.length) {
          tx.delete(t.courseTopics).where(inArray(t.courseTopics.courseId, extra.coursesCreated)).run();
          tx.delete(t.courseMaterials).where(inArray(t.courseMaterials.courseId, extra.coursesCreated)).run();
          tx.delete(t.courseExams).where(inArray(t.courseExams.courseId, extra.coursesCreated)).run();
          tx.delete(t.courses).where(inArray(t.courses.id, extra.coursesCreated)).run();
        }
        if (extra.proposal) tx.update(t.mapProposals).set({ status: 'open', undoId: null, closedAt: null }).where(eq(t.mapProposals.id, extra.proposal)).run();
      }
      tx.update(t.undoLog).set({ undoneAt: new Date().toISOString() }).where(eq(t.undoLog.id, undoId)).run();
    });
    // Notes live in files: put each one back the way it was.
    for (const note of data.extra?.notes ?? []) {
      if (note.before === null) {
        if (existsSync(note.path)) rmSync(note.path);
      } else {
        mkdirSync(dirname(note.path), { recursive: true });
        writeFileSync(note.path, note.before);
      }
    }
    this.store.invalidate();
    return { label: `Undone: ${entry.label}`, topicIds: data.affected };
  }
}
