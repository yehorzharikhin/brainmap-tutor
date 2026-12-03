import { randomUUID } from 'node:crypto';
import {
  describePlan,
  courseTopicIds,
  frontier,
  knownCard,
  LEVEL_NAMES,
  MapChangeSchema,
  planIsEmpty,
  resolveMapChange,
  trimPlan,
  type GraphData,
  type LevelDef,
  type MapChange,
  type MapPlan,
  type Profile,
  slugify,
} from '@brain/core';
import { desc, eq, inArray, max } from 'drizzle-orm';
import * as t from './db/schema';
import { EditError, type Editor, type EditResult, type UndoExtra } from './edits';
import { planLevels, writeLevels } from './levels';
import { canvasExamsIn } from './sources/canvas';
import type { Store } from './store';
import { rankedView } from './views';

/** Where a proposal came from. */
/** R2b: the model found nothing to add; its words are an answer, not a failure. */
export class NothingToAdd extends EditError {}

export type ProposalOrigin = 'build' | 'add' | 'grow' | 'tutor' | 'course';

/** A stored plan carries what the first map's interview said, to keep it in the profile. */
export type StoredPlan = MapPlan & { about?: string };

export interface ProposalView {
  id: string;
  origin: ProposalOrigin;
  request: string;
  sources: Array<{ name: string; chars: number }>;
  plan: StoredPlan;
  status: 'open' | 'applied' | 'dropped';
  undoId: number | null;
  createdAt: string;
  /** S-64: the refinements so far, oldest first. */
  rounds: ProposalRound[];
}

export interface ProposalRound {
  /** What the learner asked to change. */
  feedback: string;
  /** The draft before it, in one line. */
  before: string;
}

/** S-64: a learner's quick mark on a proposed topic. Know it = Solid, rated by the learner; new to me = New. */
export type TopicMark = 'know' | 'new';
export const MARK_LEVEL: Record<TopicMark, 0 | 2> = { know: 2, new: 0 };

export interface StartItem {
  topicId: string;
  title: string;
  where: string;
  targetLevel: number;
  hours: number;
  reasons: string[];
  /** Set when this is a foundation for something just added rather than one of the added topics. */
  opens?: string;
  /** S-74: why this is the place to begin (from the draft). */
  why?: string;
}

const NEW_INTEREST: Record<ProposalOrigin, number> = { build: 0.6, add: 0.75, grow: 0.7, tutor: 0.7, course: 0.85 };

/**
 * Map changes (A16, A17, ADR 0013): proposals are stored, previewed and then
 * applied as one undoable edit. Also the one-step "move this cluster to
 * another domain" (S-49).
 */
export class MapEditor {
  private referenceCache: Map<string, { levels: LevelDef[]; summary: string }> | null = null;

  constructor(
    private readonly store: Store,
    private readonly editor: Editor,
    /** The generic seed, a reference for level definitions of familiar topics. */
    private readonly seed: () => GraphData | null,
  ) {}

  private get db() {
    return this.store.db;
  }

  /** Level definitions of the generic seed's topics by lowercase title, so a generated "Linear regression" gets the written ones. */
  private reference(): Map<string, { levels: LevelDef[]; summary: string }> {
    if (this.referenceCache) return this.referenceCache;
    const map = new Map<string, { levels: LevelDef[]; summary: string }>();
    for (const topic of this.seed()?.topics ?? []) map.set(topic.title.trim().toLowerCase(), { levels: topic.levels, summary: topic.summary });
    this.referenceCache = map;
    return map;
  }

  resolve(change: MapChange): MapPlan {
    const reference = this.reference();
    return resolveMapChange(change, this.store.graph(), { reference: (title) => reference.get(title) });
  }

  // ----- proposals -----

  propose(input: { change: unknown; origin: ProposalOrigin; request?: string; sources?: Array<{ name: string; chars: number }>; about?: string; rounds?: ProposalRound[]; materials?: Array<{ name: string; text: string }> }): ProposalView {
    const parsed = MapChangeSchema.safeParse(input.change);
    if (!parsed.success) throw new EditError(`That proposal does not fit the format: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}.`);
    const plan: StoredPlan = this.resolve(parsed.data);
    if (input.about?.trim()) plan.about = input.about.trim().slice(0, 4000);
    // Nothing to do: the model's own words usually say why ("there is no biology on your map yet").
    if (planIsEmpty(plan) && !plan.about) {
      // A change that named topics, all of which the map already has, is not an error in the model's words: say that it is there.
      const named = (parsed.data.topics?.length ?? 0) + (parsed.data.clusters?.length ?? 0) > 0;
      throw new NothingToAdd(named ? 'Your map already has this. Nothing new to add; say what is missing, or find it with / on the Map.' : parsed.data.summary || plan.issues[0] || 'The proposal changes nothing on the map.');
    }
    const id = `mp_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    // One open proposal at a time: a new one replaces the one being previewed.
    this.db.update(t.mapProposals).set({ status: 'dropped', closedAt: now }).where(eq(t.mapProposals.status, 'open')).run();
    this.db
      .insert(t.mapProposals)
      .values({ id, origin: input.origin, request: input.request ?? '', sources: input.sources ?? [], change: parsed.data, plan: plan as unknown as Record<string, unknown>, rounds: input.rounds ?? [], materials: input.materials ?? null, createdAt: now })
      .run();
    return this.proposal(id)!;
  }

  proposal(id: string): ProposalView | null {
    const row = this.db.select().from(t.mapProposals).where(eq(t.mapProposals.id, id)).get();
    if (!row) return null;
    return {
      id: row.id,
      origin: row.origin as ProposalOrigin,
      request: row.request,
      sources: row.sources,
      plan: row.plan as unknown as StoredPlan,
      status: row.status as ProposalView['status'],
      undoId: row.undoId,
      createdAt: row.createdAt,
      rounds: row.rounds ?? [],
    };
  }

  /** What the model wrote for a proposal, for a refinement. */
  changeOf(id: string): MapChange | null {
    const row = this.db.select({ change: t.mapProposals.change }).from(t.mapProposals).where(eq(t.mapProposals.id, id)).get();
    const parsed = row ? MapChangeSchema.safeParse(row.change) : null;
    return parsed?.success ? parsed.data : null;
  }

  /** A25: the materials a course draft was made from, for its redraft. */
  materialsOf(id: string): Array<{ name: string; text: string }> {
    return this.db.select({ materials: t.mapProposals.materials }).from(t.mapProposals).where(eq(t.mapProposals.id, id)).get()?.materials ?? [];
  }

  /** The proposal being previewed, if any. */
  openProposal(): ProposalView | null {
    const row = this.db.select({ id: t.mapProposals.id }).from(t.mapProposals).where(eq(t.mapProposals.status, 'open')).orderBy(desc(t.mapProposals.createdAt)).limit(1).get();
    return row ? this.proposal(row.id) : null;
  }

  drop(id: string): void {
    const p = this.proposal(id);
    if (!p) throw new EditError('There is no such proposal.');
    if (p.status !== 'open') return;
    this.db.update(t.mapProposals).set({ status: 'dropped', closedAt: new Date().toISOString() }).where(eq(t.mapProposals.id, id)).run();
  }

  // ----- applying -----

  /** Applies an open proposal, without the parts the learner left out, as one undoable edit. */
  apply(id: string, leaveOut: string[] = [], marks: Record<string, TopicMark> = {}): EditResult & { start: StartItem[]; added: number; updated: number; courseId?: string } {
    const proposal = this.proposal(id);
    if (!proposal) throw new EditError('There is no such proposal.');
    if (proposal.status !== 'open') throw new EditError(proposal.status === 'applied' ? 'That change is already on the map.' : 'That proposal was dropped. Draft it again.');
    const plan = trimPlan(proposal.plan, leaveOut);
    const about = proposal.plan.about;
    if (planIsEmpty(plan) && !about) throw new EditError('Nothing is left to apply.');
    this.check(plan);

    const index = this.store.index();
    const now = new Date();
    const iso = now.toISOString();
    const existingEdgeEnds = plan.edges.flatMap((e) => [e.from, e.to]).filter((x) => index.topicById.has(x));
    const affected = [
      ...new Set([
        ...plan.updates.map((u) => u.topicId),
        ...plan.moves.filter((m) => m.kind === 'topic').map((m) => m.id),
        ...plan.moves.filter((m) => m.kind === 'cluster').flatMap((m) => index.graph.topics.filter((x) => x.clusterId === m.id).map((x) => x.id)),
        ...plan.renames.filter((r) => r.kind === 'topic').map((r) => r.id),
        ...existingEdgeEnds,
      ]),
    ];
    // The learner's own marks (S-64) win over the model's guesses and count as their rating.
    const markOf = (key: string): TopicMark | undefined => (marks[key] === 'know' || marks[key] === 'new' ? marks[key] : undefined);
    const marked = plan.updates.filter((u) => markOf(`u:${u.topicId}`));
    const guesses = plan.updates.filter((u) => !markOf(`u:${u.topicId}`) && u.level !== undefined && (this.store.state().mastery.get(u.topicId)?.evidence ?? 'estimated') === 'estimated');
    const levels = planLevels(
      this.store.ctx(now),
      [
        ...guesses.map((u) => ({ topicId: u.topicId, level: u.level!, evidence: 'estimated' as const })),
        ...marked.map((u) => ({ topicId: u.topicId, level: MARK_LEVEL[markOf(`u:${u.topicId}`)!], evidence: 'self' as const })),
      ],
      now,
    );
    const label = this.label(proposal, plan);
    const profile = this.store.state().profile;

    const result = this.editor.run(label, [...new Set([...affected, ...levels.affected])], (tx) => {
      const extra: UndoExtra = { proposal: id };
      const sortOf = (table: typeof t.domains | typeof t.clusters) => (tx.select({ n: max(table.sort) }).from(table).get()?.n ?? 0) + 1;

      // Renames and moves of existing domains and clusters: keep the rows as they were.
      const domainIds = plan.renames.filter((r) => r.kind === 'domain').map((r) => r.id);
      const clusterIds = [...plan.renames.filter((r) => r.kind === 'cluster').map((r) => r.id), ...plan.moves.filter((m) => m.kind === 'cluster').map((m) => m.id)];
      if (domainIds.length) extra.domainsBefore = tx.select().from(t.domains).where(inArray(t.domains.id, domainIds)).all();
      if (clusterIds.length) {
        extra.clustersBefore = tx.select().from(t.clusters).where(inArray(t.clusters.id, clusterIds)).all();
        extra.regionsBefore = tx.select().from(t.regions).where(inArray(t.regions.id, clusterIds)).all();
      }

      let sort = sortOf(t.domains);
      for (const d of plan.domains) tx.insert(t.domains).values({ id: d.id, name: d.name, hue: d.hue, description: d.description, sort: sort++, edited: true }).run();
      sort = sortOf(t.clusters);
      for (const c of plan.clusters) tx.insert(t.clusters).values({ id: c.id, domainId: c.domainId, name: c.name, description: c.description, sort: sort++, edited: true }).run();
      extra.domainsCreated = plan.domains.map((d) => d.id);
      extra.clustersCreated = plan.clusters.map((c) => c.id);

      for (const r of plan.renames) {
        if (r.kind === 'domain') tx.update(t.domains).set({ name: r.to, edited: true }).where(eq(t.domains.id, r.id)).run();
        else if (r.kind === 'cluster') tx.update(t.clusters).set({ name: r.to, edited: true }).where(eq(t.clusters.id, r.id)).run();
        else tx.update(t.topics).set({ title: r.to, edited: true }).where(eq(t.topics.id, r.id)).run();
      }
      for (const m of plan.moves) {
        if (m.kind === 'cluster') {
          tx.update(t.clusters).set({ domainId: m.to, edited: true }).where(eq(t.clusters.id, m.id)).run();
          // Its old spot belongs to the old domain; the map finds it a place in the new one.
          tx.delete(t.regions).where(eq(t.regions.id, m.id)).run();
        } else {
          tx.update(t.topics).set({ clusterId: m.to, edited: true }).where(eq(t.topics.id, m.id)).run();
          tx.delete(t.layout).where(eq(t.layout.topicId, m.id)).run();
        }
      }

      const interest = NEW_INTEREST[proposal.origin];
      for (const topic of plan.topics) {
        tx.insert(t.topics)
          .values({
            id: topic.id,
            title: topic.title,
            clusterId: topic.clusterId,
            summary: topic.summary,
            kind: topic.kind,
            tier: topic.tier,
            levels: topic.levels,
            tags: topic.draft ? ['draft'] : [],
            interestWeight: topic.interest ? Math.max(interest, 0.85) : interest,
            createdBy: 'expand',
            sort: 100000,
            createdAt: iso,
          })
          .run();
        const mark = markOf(`t:${topic.id}`);
        if (mark) {
          // The learner said so on the preview: their own rating, with a memory card when known.
          const level = MARK_LEVEL[mark];
          tx.insert(t.mastery).values({ topicId: topic.id, level, evidence: 'self', confidence: 0.8, fsrs: knownCard(level, 'self', now), updatedAt: iso }).run();
        } else {
          // A guess from the learner's own words: unverified until a session or calibration confirms it.
          tx.insert(t.mastery).values({ topicId: topic.id, level: topic.level, evidence: 'estimated', confidence: topic.level > 0 ? 0.4 : 0.5, fsrs: null, updatedAt: iso }).run();
        }
      }

      for (const e of plan.edges) {
        for (const [required, target] of [[1, 1], [2, 2]] as const) {
          tx.insert(t.edges).values({ fromId: e.from, toId: e.to, type: 'prereq', requiredLevel: required, targetLevel: target, createdBy: 'expand' }).onConflictDoNothing().run();
        }
      }

      for (const u of plan.updates) {
        const row = tx.select().from(t.topics).where(eq(t.topics.id, u.topicId)).get();
        if (!row) continue;
        const set: Partial<typeof t.topics.$inferInsert> = {};
        if (u.summary) set.summary = u.summary;
        if (u.objectives?.length && u.atLevel) {
          const levelsNow = row.levels.map((l) => ({ ...l, objectives: [...l.objectives] }));
          const slot = levelsNow[u.atLevel - 1]!;
          const draft = row.tags.includes('draft');
          const kept = draft ? [] : slot.objectives.slice(0, Math.max(3, 5 - u.objectives.length));
          slot.objectives = [...new Set([...kept, ...u.objectives, ...slot.objectives])].slice(0, 5);
          set.levels = levelsNow;
        }
        if (u.interest) set.interestWeight = Math.max(row.interestWeight, 0.8);
        if (Object.keys(set).length) tx.update(t.topics).set(set).where(eq(t.topics.id, u.topicId)).run();
      }
      writeLevels(tx, levels, iso);

      // A25: the course, its topics and its materials.
      if (plan.course) {
        const courseId = uniqueCourseId(tx, plan.course.title);
        tx.insert(t.courses).values({ id: courseId, title: plan.course.title, summary: plan.course.summary, proposalId: id, createdAt: iso }).run();
        for (const topicId of courseTopicIds(plan)) tx.insert(t.courseTopics).values({ courseId, topicId }).onConflictDoNothing().run();
        const materials = this.db.select({ materials: t.mapProposals.materials }).from(t.mapProposals).where(eq(t.mapProposals.id, id)).get()?.materials ?? [];
        for (const m of materials) tx.insert(t.courseMaterials).values({ courseId, name: m.name, text: m.text, createdAt: iso }).run();
        // S-183: the exams the syllabus names, with the topics each covers (all of the course when it says nothing).
        const all = courseTopicIds(plan);
        // S-226: exams Canvas dates in the materials join too, when the draft did not name them (the whole course).
        const exams = [...(plan.course.exams ?? [])];
        for (const e of materials.flatMap((m) => canvasExamsIn(m.text))) {
          if (!exams.some((x) => x.title.toLowerCase() === e.title.toLowerCase())) exams.push({ ...e, scope: '', topicIds: [] });
        }
        for (const e of exams)
          tx.insert(t.courseExams)
            .values({ id: randomUUID().slice(0, 8), courseId, title: e.title, date: e.date, topicIds: e.topicIds.length ? e.topicIds : all, scope: e.scope, createdAt: iso })
            .run();
        extra.coursesCreated = [courseId];
      }

      if (about) {
        extra.profileBefore = profile;
        const next: Profile = { ...profile, about };
        tx.insert(t.profile).values({ id: 1, data: next }).onConflictDoUpdate({ target: t.profile.id, set: { data: next } }).run();
      }

      tx.update(t.mapProposals).set({ status: 'applied', closedAt: iso }).where(eq(t.mapProposals.id, id)).run();
      return {
        created: plan.topics.map((x) => x.id),
        topicIds: [...plan.topics.map((x) => x.id), ...plan.updates.map((u) => u.topicId)],
        extra,
      };
    });
    this.db.update(t.mapProposals).set({ undoId: result.undoId }).where(eq(t.mapProposals.id, id)).run();
    // A course starts from all of its topics, the ones already on the map too.
    const touched = plan.course ? courseTopicIds(plan) : [...plan.topics.map((x) => x.id), ...plan.updates.map((u) => u.topicId), ...plan.moves.filter((m) => m.kind === 'topic').map((m) => m.id)];
    const courseId = plan.course ? this.db.select({ id: t.courses.id }).from(t.courses).where(eq(t.courses.proposalId, id)).orderBy(desc(t.courses.createdAt)).get()?.id : undefined;
    return { ...result, start: this.startHere(touched, 3, plan.start), added: plan.topics.length, updated: plan.updates.length + (plan.course?.existing.length ?? 0), ...(courseId ? { courseId } : {}) };
  }

  /** The map may have changed since the proposal was drafted; refuse rather than half-apply. */
  private check(plan: MapPlan): void {
    const index = this.store.index();
    const stale = (what: string) => new EditError(`The map changed since this was drafted (${what}). Draft it again.`);
    for (const d of plan.domains) if (index.domainById.has(d.id)) throw stale(`a domain "${d.name}" exists now`);
    for (const c of plan.clusters) if (index.clusterById.has(c.id)) throw stale(`a cluster "${c.name}" exists now`);
    for (const x of plan.topics) if (index.topicById.has(x.id)) throw stale(`"${x.title}" exists now`);
    const newDomains = new Set(plan.domains.map((d) => d.id));
    const newClusters = new Set(plan.clusters.map((c) => c.id));
    const newTopics = new Set(plan.topics.map((x) => x.id));
    for (const c of plan.clusters) if (!newDomains.has(c.domainId) && !index.domainById.has(c.domainId)) throw stale('a domain is gone');
    for (const x of plan.topics) if (!newClusters.has(x.clusterId) && !index.clusterById.has(x.clusterId)) throw stale('a cluster is gone');
    for (const e of plan.edges) for (const end of [e.from, e.to]) if (!newTopics.has(end) && !index.topicById.has(end)) throw stale('a topic is gone');
    for (const u of plan.updates) if (!index.topicById.has(u.topicId)) throw stale(`"${u.title}" is gone`);
    for (const m of plan.moves) {
      const there = m.kind === 'cluster' ? index.clusterById.has(m.id) : index.topicById.has(m.id);
      const target = m.kind === 'cluster' ? newDomains.has(m.to) || index.domainById.has(m.to) : newClusters.has(m.to) || index.clusterById.has(m.to);
      if (!there || !target) throw stale(`"${m.name}" or its new place is gone`);
    }
  }

  private label(proposal: ProposalView, plan: MapPlan): string {
    if (proposal.origin === 'build') return `Built your map: ${plan.topics.length} topics`;
    if (plan.course) return `Added the course ${plan.course.title}`;
    return describePlan(plan).replace(/\.$/, '');
  }

  /**
   * Where to start, from what was just added or updated: the ready ones first
   * (in the usual ranking), then, for added topics that are not ready yet, the
   * ready foundations they need.
   */
  startHere(topicIds: string[], limit = 3, first?: { topicId: string; why: string }): StartItem[] {
    if (topicIds.length === 0) return [];
    const ctx = this.store.ctx();
    const ranked = frontier(ctx, { limit: 2000 });
    const wanted = new Set(topicIds);
    const where = (item: { domainName: string; clusterName: string }) => `${item.domainName} / ${item.clusterName}`;
    // S-74: in teaching order (the order the draft lists them, as a course would), not by the usual ranking; the draft's own start first.
    const order = new Map(topicIds.map((id, i) => [id, i]));
    const ready = ranked.filter((r) => wanted.has(r.topicId)).sort((a, b) => (a.topicId === first?.topicId ? -1 : b.topicId === first?.topicId ? 1 : order.get(a.topicId)! - order.get(b.topicId)!));
    const items: StartItem[] = ready.slice(0, limit).map((r) => {
      const v = rankedView(ctx, r);
      const why = r.topicId === first?.topicId && first.why ? first.why : undefined;
      return { topicId: v.topicId, title: v.title, where: where(v), targetLevel: v.targetLevel, hours: v.hours, reasons: why ? [why, ...v.reasons.slice(0, 1)] : v.reasons, ...(why ? { why } : {}) };
    });
    // Where to start names only what was added (R2 friction 24); foundations appear only when none of it is ready yet.
    if (items.length > 0) return items;
    // Foundations: the nearest ready topics that the wanted ones build on, a few steps back at most.
    const rankOf = new Map(ranked.map((r, i) => [r.topicId, i]));
    const opens = new Map<string, { title: string; depth: number }>();
    let layer = topicIds.filter((id) => !rankOf.has(id));
    const seen = new Set(topicIds);
    for (let depth = 1; depth <= 4 && layer.length; depth++) {
      const next: string[] = [];
      for (const id of layer) {
        const title = opens.get(id)?.title ?? ctx.index.topicById.get(id)?.title ?? id;
        for (const e of ctx.index.prereqsInto.get(id) ?? []) {
          if (seen.has(e.from)) continue;
          seen.add(e.from);
          if (rankOf.has(e.from)) opens.set(e.from, { title, depth });
          else next.push(e.from);
        }
      }
      layer = next;
    }
    const foundations = [...opens.keys()].sort((a, b) => opens.get(a)!.depth - opens.get(b)!.depth || rankOf.get(a)! - rankOf.get(b)!);
    for (const id of foundations) {
      if (items.length >= limit) break;
      const v = rankedView(ctx, ranked[rankOf.get(id)!]!);
      const opensTitle = opens.get(id)!.title;
      items.push({ topicId: v.topicId, title: v.title, where: where(v), targetLevel: v.targetLevel, hours: v.hours, reasons: [`Needed first for ${opensTitle}`, ...v.reasons.slice(0, 1)], opens: opensTitle });
    }
    return items;
  }

  // ----- one-step edits -----

  /** Moves a cluster, with all its topics, to another domain (S-49). */
  moveCluster(clusterId: string, domainId: string): EditResult {
    const index = this.store.index();
    const cluster = index.clusterById.get(clusterId);
    if (!cluster) throw new EditError(`There is no cluster "${clusterId}".`);
    const domain = index.domainById.get(domainId);
    if (!domain) throw new EditError(`There is no domain "${domainId}".`);
    if (cluster.domainId === domainId) throw new EditError(`${cluster.name} is already in ${domain.name}.`);
    const topics = index.graph.topics.filter((x) => x.clusterId === clusterId).map((x) => x.id);
    return this.editor.run(`Moved ${cluster.name} to ${domain.name}`, topics, (tx) => {
      const extra: UndoExtra = {
        clustersBefore: tx.select().from(t.clusters).where(eq(t.clusters.id, clusterId)).all(),
        regionsBefore: tx.select().from(t.regions).where(eq(t.regions.id, clusterId)).all(),
      };
      tx.update(t.clusters).set({ domainId, edited: true }).where(eq(t.clusters.id, clusterId)).run();
      tx.delete(t.regions).where(eq(t.regions.id, clusterId)).run();
      return { topicIds: topics.slice(0, 1), extra };
    });
  }
}

/** A plain list of what a proposal does, for a tutor reading the tool result. */
export function proposalBrief(p: ProposalView) {
  const plan = p.plan;
  return {
    id: p.id,
    summary: plan.summary,
    newDomains: plan.domains.map((d) => d.name),
    newClusters: plan.clusters.map((c) => c.name),
    newTopics: plan.topics.map((x) => `${x.title}${x.level ? ` (guess: ${LEVEL_NAMES[x.level]})` : ''}`),
    updated: plan.updates.map((u) => u.title),
    moves: plan.moves.map((m) => `${m.name} → ${m.toName}`),
    renames: plan.renames.map((r) => `${r.from} → ${r.to}`),
    links: plan.edges.length,
    leftOut: plan.issues,
    note: 'Shown to the learner as a preview on the map. Nothing changes until they apply it.',
  };
}

/** A course id from its title, not taken yet. */
function uniqueCourseId(tx: Pick<Store['db'], 'select'>, title: string): string {
  const base = `course-${slugify(title, 'course')}`.slice(0, 70);
  let id = base;
  for (let n = 2; tx.select({ id: t.courses.id }).from(t.courses).where(eq(t.courses.id, id)).get(); n++) id = `${base}-${n}`;
  return id;
}
