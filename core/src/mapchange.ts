import { z } from 'zod';
import { isCalendarDay, keepExams } from './exams';
import { findPrereqCycle } from './graph';
import { SLUG_RE, type GraphData, type LevelDef, type MasteryLevel, type TopicKind, type TopicTier } from './schema';
import { MAX_HOURS } from './validate';

/**
 * Map changes (A16, A17, ADR 0013). A model, a tutor or a document importer
 * proposes a change in plain names (`MapChangeSchema`); `resolveMapChange`
 * turns it into a concrete plan against the current map (`MapPlan`): ids,
 * colours, starting levels and lines checked, broken parts dropped with a
 * readable note. The plan is what the map previews as ghosts and what the
 * server applies in one undoable step. Pure: no I/O.
 */

const name = z.string().trim().min(1).max(120);
const ref = z.string().trim().min(1).max(160);
const level = z.coerce.number().int().min(0).max(3);

/** What a model writes. Lenient on purpose: optional fields and loose shapes are tidied by the resolver. */
export const MapChangeSchema = z.object({
  summary: z.string().trim().max(400).default(''),
  domains: z.array(z.object({ name, description: z.string().max(300).optional() })).max(12).default([]),
  clusters: z
    .array(z.object({ name, domain: ref, description: z.string().max(300).optional() }))
    .max(40)
    .default([]),
  topics: z
    .array(
      z.object({
        title: name,
        cluster: ref,
        summary: z.string().max(400).optional(),
        kind: z.enum(['concept', 'skill', 'project']).optional().catch(undefined),
        tier: z.enum(['core', 'advanced']).optional().catch(undefined),
        /** Hours to reach Basics, Solid, Mastered from the level before. */
        hours: z.array(z.coerce.number().positive()).max(3).optional().catch(undefined),
        prereqs: z.array(ref).max(8).default([]),
        /** A starting guess, only when the learner's words or documents suggest it. */
        level: level.optional().catch(undefined),
        /** In an area the learner most wants: ranked higher in the suggestions. */
        interest: z.boolean().optional().catch(undefined),
        why: z.string().max(240).optional(),
      }),
    )
    .max(200)
    .default([]),
  updates: z
    .array(
      z.object({
        topic: ref,
        summary: z.string().max(400).optional(),
        objectives: z.array(z.string().trim().min(3).max(200)).max(5).optional(),
        atLevel: z.coerce.number().int().min(1).max(3).optional().catch(undefined),
        level: level.optional().catch(undefined),
        /** The learner wants this one: it moves up the suggestions. */
        interest: z.boolean().optional().catch(undefined),
        why: z.string().max(240).optional(),
      }),
    )
    .max(120)
    .default([]),
  moves: z
    .array(z.object({ cluster: ref.optional(), topic: ref.optional(), to: ref }))
    .max(40)
    .default([]),
  renames: z.array(z.object({ id: ref, name })).max(40).default([]),
  links: z.array(z.object({ from: ref, to: ref })).max(120).default([]),
  /**
   * A25: the change is a course. Its new and updated topics belong to it;
   * `covers` names topics already on the map that it covers too.
   */
  course: z
    .object({
      title: name,
      summary: z.string().max(400).optional(),
      covers: z.array(ref).max(150).default([]),
      /**
       * S-183: the exams the syllabus names (midterm, final...), each with the topics it covers; a date only when given.
       * Read entry by entry and cut as the exam finder cuts (`keepExams`): a ninth exam, a long title, a number in
       * `covers` or one unreadable entry dropped every exam of the course, the midterm and the final included.
       */
      exams: z
        .array(
          z
            .object({
              title: z
                .string()
                .trim()
                .min(1)
                .transform((title) => title.slice(0, 120)),
              date: z.string().refine(isCalendarDay).optional().catch(undefined),
              scope: z
                .string()
                .optional()
                .catch(undefined)
                .transform((scope) => scope?.slice(0, 200)),
              covers: z
                .array(ref.nullable().catch(null))
                .default([])
                .catch([])
                .transform((list) => list.filter((c): c is string => typeof c === 'string').slice(0, 150)),
            })
            .nullable()
            .catch(null),
        )
        .default([])
        .catch([])
        .transform((list) => keepExams(list.filter((e) => e !== null))),
    })
    .optional()
    .catch(undefined),
  /** S-74: where a new learner of this area should begin, and in one sentence why. */
  start: z.object({ topic: ref, why: z.string().trim().max(240).default('') }).optional().catch(undefined),
});
export type MapChange = z.infer<typeof MapChangeSchema>;

export interface PlanDomain {
  id: string;
  name: string;
  hue: number;
  description: string;
}
export interface PlanCluster {
  id: string;
  domainId: string;
  name: string;
  description: string;
}
export interface PlanTopic {
  id: string;
  title: string;
  clusterId: string;
  summary: string;
  kind: Exclude<TopicKind, 'goal'>;
  tier: TopicTier;
  /** Level definitions, from the reference (generic seed) when the title matches, else drafted. */
  levels: LevelDef[];
  /** True when `levels` are the generic draft that the tutor rewrites on first teaching. */
  draft: boolean;
  /** Starting guess, never above Solid; always unverified. */
  level: MasteryLevel;
  /** The learner most wants this area. */
  interest: boolean;
  why: string;
}
export interface PlanUpdate {
  topicId: string;
  title: string;
  summary?: string;
  objectives?: string[];
  atLevel?: 1 | 2 | 3;
  level?: MasteryLevel;
  interest?: boolean;
  why: string;
}
export interface PlanMove {
  kind: 'cluster' | 'topic';
  id: string;
  name: string;
  from: string;
  to: string;
  toName: string;
}
export interface PlanRename {
  kind: 'domain' | 'cluster' | 'topic';
  id: string;
  from: string;
  to: string;
}
export interface PlanEdge {
  from: string;
  to: string;
}

/** A25: the course a plan creates. Its topics are the plan's new and updated ones plus `existing`. */
export interface PlanCourse {
  title: string;
  summary: string;
  /** Topics already on the map that the course covers (and the plan does not update). */
  existing: { topicId: string; title: string }[];
  /** S-183: exams found in the materials; `topicIds` are plan or map topic ids. */
  exams: PlanExam[];
}

export interface PlanExam {
  title: string;
  date: string | null;
  scope: string;
  topicIds: string[];
}

export interface MapPlan {
  summary: string;
  course?: PlanCourse;
  /** S-74: the topic to begin with (new or existing) and why. */
  start?: { topicId: string; why: string };
  domains: PlanDomain[];
  clusters: PlanCluster[];
  topics: PlanTopic[];
  updates: PlanUpdate[];
  moves: PlanMove[];
  renames: PlanRename[];
  /** New prerequisite lines: `from` is needed before `to`. */
  edges: PlanEdge[];
  /** Parts of the proposal that were dropped, in plain words. */
  issues: string[];
}

export interface ResolveOptions {
  /** Known level definitions by lowercase title (the generic seed), reused instead of drafting. */
  reference?: (title: string) => { levels: LevelDef[]; summary: string } | undefined;
  /** Highest starting guess (default Solid). */
  maxLevel?: MasteryLevel;
}

export function slugify(text: string, fallback = 'topic'): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\+\+/g, 'pp')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return SLUG_RE.test(slug) ? slug : fallback;
}

/** Generic level definitions for a topic nobody has written yet; the tutor replaces them the first time it teaches it. */
export function draftLevels(title: string, hours: number[] = [1.5, 4, 8]): LevelDef[] {
  const h = (i: number) => Math.min(MAX_HOURS[i]!, Math.max(0.25, Number(hours[i]) || [1.5, 4, 8][i]!));
  return [
    {
      objectives: [`Explain the core idea of ${title}`, 'Recognise where it applies', 'Follow a worked example'],
      checkQuestions: [`What is ${title}, in your own words?`, 'Where would you reach for it?'],
      estHours: h(0),
    },
    {
      objectives: ['Solve standard problems without help', 'Implement or apply it yourself', 'Avoid the common mistakes'],
      checkQuestions: ['Walk through a standard problem from start to finish.', 'What is the most common mistake, and why does it happen?'],
      estHours: h(1),
    },
    {
      objectives: ['Apply it in an unfamiliar setting', 'Explain the trade-offs against the alternatives', 'Teach it to someone else'],
      checkQuestions: ['When is this the wrong tool?', 'Teach the key idea in two minutes.'],
      estHours: h(2),
    },
  ];
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** A hue as far as possible from every hue already used, so a new domain reads as its own colour. */
export function freeHue(used: number[]): number {
  if (used.length === 0) return 214;
  let best = 0;
  let bestGap = -1;
  for (let h = 0; h < 360; h += 3) {
    const gap = Math.min(...used.map((u) => Math.min(Math.abs(h - u), 360 - Math.abs(h - u))));
    if (gap > bestGap) {
      bestGap = gap;
      best = h;
    }
  }
  return best;
}

function unique(base: string, taken: Set<string>): string {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * Turns a proposal into a plan against `graph`. Names refer to new items of
 * the same proposal or to existing ones (by id, then by name, ignoring case).
 * Anything that cannot be placed is dropped and named in `issues`; a line that
 * would close a prerequisite loop is dropped too.
 */
export function resolveMapChange(change: MapChange, graph: GraphData, options: ResolveOptions = {}): MapPlan {
  const maxLevel = options.maxLevel ?? 2;
  const issues: string[] = [];
  const domainIds = new Set(graph.domains.map((d) => d.id));
  const clusterIds = new Set(graph.clusters.map((c) => c.id));
  const topicIds = new Set(graph.topics.map((t) => t.id));
  const domainById = new Map(graph.domains.map((d) => [d.id, d]));
  const clusterById = new Map(graph.clusters.map((c) => [c.id, c]));
  const topicById = new Map(graph.topics.map((t) => [t.id, t]));
  const domainByName = new Map(graph.domains.map((d) => [norm(d.name), d.id]));
  const clusterByName = new Map(graph.clusters.map((c) => [norm(c.name), c.id]));
  const topicByTitle = new Map(graph.topics.map((t) => [norm(t.title), t.id]));

  const findDomain = (r: string) => (domainIds.has(r) ? r : domainByName.get(norm(r)) ?? (domainIds.has(slugify(r)) ? slugify(r) : undefined));
  const findCluster = (r: string) => (clusterIds.has(r) ? r : clusterByName.get(norm(r)) ?? (clusterIds.has(slugify(r)) ? slugify(r) : undefined));
  // A title whose slug is an existing id is that topic ("Customer discovery" for customer-discovery).
  const findTopic = (r: string) => (topicIds.has(r) ? r : topicByTitle.get(norm(r)) ?? (topicIds.has(slugify(r)) ? slugify(r) : undefined));

  // New domains.
  const hues = graph.domains.map((d) => d.hue);
  const domains: PlanDomain[] = [];
  for (const d of change.domains) {
    if (findDomain(d.name)) continue; // already there: later references find it by name
    const id = unique(slugify(d.name, 'domain'), domainIds);
    const hue = freeHue(hues);
    hues.push(hue);
    domains.push({ id, name: d.name, hue, description: d.description ?? '' });
    domainByName.set(norm(d.name), id);
  }

  // New clusters.
  const clusters: PlanCluster[] = [];
  for (const c of change.clusters) {
    if (findCluster(c.name)) continue;
    const domainId = findDomain(c.domain);
    if (!domainId) {
      issues.push(`Left out the cluster "${c.name}": there is no domain "${c.domain}".`);
      continue;
    }
    const id = unique(slugify(c.name, 'cluster'), clusterIds);
    clusters.push({ id, domainId, name: c.name, description: c.description ?? '' });
    clusterByName.set(norm(c.name), id);
  }

  // New topics.
  const topics: PlanTopic[] = [];
  const pendingPrereqs: Array<{ to: string; from: string }> = [];
  // A course's topics that are already on the map join the course instead of being added again (A25).
  const alreadyThere: string[] = [];
  for (const t of change.topics) {
    const same = findTopic(t.title);
    if (same) {
      const title = topicById.get(same)?.title ?? t.title;
      if (change.course) alreadyThere.push(same);
      else issues.push(`"${t.title}" is already on the map${norm(title) !== norm(t.title) ? ` as "${title}"` : ''}, so it was not added twice.`);
      continue;
    }
    const clusterId = findCluster(t.cluster);
    if (!clusterId) {
      issues.push(`Left out "${t.title}": there is no cluster "${t.cluster}".`);
      continue;
    }
    const id = unique(slugify(t.title), topicIds);
    topicByTitle.set(norm(t.title), id);
    const known = options.reference?.(norm(t.title));
    const kind = t.kind ?? 'concept';
    topics.push({
      id,
      title: t.title,
      clusterId,
      summary: (t.summary?.trim() || known?.summary || `${t.title}.`).slice(0, 400),
      kind,
      tier: t.tier ?? 'core',
      levels: known?.levels ?? draftLevels(t.title, t.hours),
      draft: !known,
      level: Math.min(maxLevel, t.level ?? 0) as MasteryLevel,
      interest: t.interest === true,
      why: t.why?.trim() ?? '',
    });
    for (const p of t.prereqs) pendingPrereqs.push({ to: id, from: p });
  }

  // Updates to existing topics.
  const updates: PlanUpdate[] = [];
  const updated = new Set<string>();
  for (const u of change.updates) {
    const id = findTopic(u.topic);
    if (!id || !topicById.has(id)) {
      if (!id) issues.push(`Skipped a change to "${u.topic}": no such topic.`);
      continue;
    }
    if (updated.has(id)) continue;
    updated.add(id);
    const update: PlanUpdate = { topicId: id, title: topicById.get(id)!.title, why: u.why?.trim() ?? '' };
    if (u.summary?.trim()) update.summary = u.summary.trim();
    if (u.objectives?.length) {
      update.objectives = [...new Set(u.objectives.map((o) => o.trim()))];
      update.atLevel = (u.atLevel ?? 2) as 1 | 2 | 3;
    }
    if (u.level !== undefined) update.level = Math.min(maxLevel, u.level) as MasteryLevel;
    if (u.interest) update.interest = true;
    if (update.summary || update.objectives || update.level !== undefined || update.interest) updates.push(update);
  }

  // Moves: a cluster to another domain, or a topic to another cluster.
  const moves: PlanMove[] = [];
  const newClusterDomain = new Map(clusters.map((c) => [c.id, c.domainId]));
  for (const m of change.moves) {
    if (m.cluster) {
      const id = findCluster(m.cluster);
      const to = findDomain(m.to);
      const current = id ? (clusterById.get(id)?.domainId ?? newClusterDomain.get(id)) : undefined;
      if (!id || !to || !clusterById.has(id)) {
        issues.push(`Skipped moving "${m.cluster}" to "${m.to}": ${!id || !clusterById.has(id) ? 'no such cluster' : 'no such domain'}.`);
        continue;
      }
      if (current === to || moves.some((x) => x.id === id)) continue;
      moves.push({ kind: 'cluster', id, name: clusterById.get(id)!.name, from: current!, to, toName: domainById.get(to)?.name ?? domains.find((d) => d.id === to)?.name ?? to });
    } else if (m.topic) {
      const id = findTopic(m.topic);
      const to = findCluster(m.to);
      if (!id || !to || !topicById.has(id)) {
        issues.push(`Skipped moving "${m.topic}" to "${m.to}": ${!id || !topicById.has(id) ? 'no such topic' : 'no such cluster'}.`);
        continue;
      }
      const current = topicById.get(id)!.clusterId;
      if (current === to || moves.some((x) => x.id === id)) continue;
      moves.push({ kind: 'topic', id, name: topicById.get(id)!.title, from: current, to, toName: clusterById.get(to)?.name ?? clusters.find((c) => c.id === to)?.name ?? to });
    }
  }

  // Renames of existing items.
  const renames: PlanRename[] = [];
  for (const r of change.renames) {
    const kind = domainById.has(r.id) ? 'domain' : clusterById.has(r.id) ? 'cluster' : topicById.has(r.id) ? 'topic' : null;
    if (!kind) {
      issues.push(`Skipped renaming "${r.id}": not found.`);
      continue;
    }
    const from = kind === 'domain' ? domainById.get(r.id)!.name : kind === 'cluster' ? clusterById.get(r.id)!.name : topicById.get(r.id)!.title;
    if (norm(from) === norm(r.name)) continue;
    renames.push({ kind, id: r.id, from, to: r.name });
  }

  // Prerequisite lines, then drop any that would close a loop.
  const edges: PlanEdge[] = [];
  const seen = new Set(graph.edges.filter((e) => e.type === 'prereq').map((e) => `${e.from}|${e.to}`));
  const addEdge = (fromRef: string, to: string, label: string) => {
    const from = findTopic(fromRef);
    if (!from) {
      issues.push(`Left out a link: ${label} builds on "${fromRef}", which is not on the map.`);
      return;
    }
    if (from === to || seen.has(`${from}|${to}`)) return;
    seen.add(`${from}|${to}`);
    edges.push({ from, to });
  };
  const titleOf = (id: string) => topicById.get(id)?.title ?? topics.find((t) => t.id === id)?.title ?? id;
  for (const p of pendingPrereqs) addEdge(p.from, p.to, `"${titleOf(p.to)}"`);
  for (const l of change.links) {
    const to = findTopic(l.to);
    if (!to) {
      issues.push(`Left out a link to "${l.to}": not on the map.`);
      continue;
    }
    addEdge(l.from, to, `"${titleOf(to)}"`);
  }
  const allIds = [...graph.topics.map((t) => t.id), ...topics.map((t) => t.id)];
  const existing = graph.edges.filter((e) => e.type === 'prereq');
  for (;;) {
    const cycle = findPrereqCycle(allIds, [...existing, ...edges.map((e) => ({ ...e, type: 'prereq' as const }))]);
    if (!cycle) break;
    // Drop the newest proposed line on the loop.
    const onLoop = new Set(cycle.map((id, i) => `${id}|${cycle[(i + 1) % cycle.length]}`));
    const index = edges.map((e, i) => (onLoop.has(`${e.from}|${e.to}`) ? i : -1)).filter((i) => i >= 0).pop();
    if (index === undefined) break; // the loop is in the existing map; nothing of ours to drop
    const [gone] = edges.splice(index, 1);
    issues.push(`Left out "${titleOf(gone!.to)}" building on "${titleOf(gone!.from)}": it would make a loop.`);
  }

  // S-308: a guess carries down to what the topic rests on. Whoever is guessed at a level of a new topic has that
  // level of its new prerequisites (the plain link: Basics before starting, Solid before going past Basics), so a
  // drafted map does not show a known topic standing on blank ones. Only among the plan's own topics: what is
  // already on the map keeps its level. The lines have no loop, so this ends.
  const drafted = new Map(topics.map((t) => [t.id, t]));
  for (let moved = true; moved; ) {
    moved = false;
    for (const e of edges) {
      const from = drafted.get(e.from);
      const to = drafted.get(e.to);
      if (from && to && from.level < to.level) {
        from.level = to.level;
        moved = true;
      }
    }
  }

  // A new cluster with no topics would be an empty patch of map.
  const used = new Set([...topics.map((t) => t.clusterId), ...moves.filter((m) => m.kind === 'topic').map((m) => m.to)]);
  const keptClusters = clusters.filter((c) => {
    if (used.has(c.id)) return true;
    issues.push(`Left out the empty cluster "${c.name}".`);
    return false;
  });
  const domainUsed = new Set([...keptClusters.map((c) => c.domainId), ...moves.filter((m) => m.kind === 'cluster').map((m) => m.to)]);
  const keptDomains = domains.filter((d) => {
    if (domainUsed.has(d.id)) return true;
    issues.push(`Left out the empty domain "${d.name}".`);
    return false;
  });

  let course: PlanCourse | undefined;
  if (change.course) {
    const updated = new Set(updates.map((u) => u.topicId));
    const existing = new Map<string, string>();
    for (const r of [...change.course.covers, ...alreadyThere]) {
      const id = findTopic(r);
      if (id && !updated.has(id)) existing.set(id, topicById.get(id)!.title);
      else if (!id && !topics.some((t) => norm(t.title) === norm(r))) issues.push(`The course mentions "${r}", which is not on the map or in this change.`);
    }
    const inCourse = new Set([...topics.map((x) => x.id), ...updated, ...existing.keys()]);
    const examTopic = (r: string) => {
      const id = findTopic(r) ?? topics.find((x) => x.id === r || norm(x.title) === norm(r))?.id;
      return id && inCourse.has(id) ? id : undefined;
    };
    const exams: PlanExam[] = change.course.exams.map((e) => ({
      title: e.title,
      date: e.date ?? null,
      scope: e.scope?.trim() ?? '',
      topicIds: [...new Set(e.covers.map(examTopic).filter((id): id is string => Boolean(id)))],
    }));
    course = { title: change.course.title, summary: change.course.summary?.trim() ?? '', existing: [...existing].map(([topicId, title]) => ({ topicId, title })), exams };
  }

  let start: MapPlan['start'];
  if (change.start) {
    const id = findTopic(change.start.topic) ?? topics.find((t) => norm(t.title) === norm(change.start!.topic))?.id;
    if (id) start = { topicId: id, why: change.start.why };
  }

  return {
    ...(course ? { course } : {}),
    ...(start ? { start } : {}),
    summary: change.summary || describePlan({ domains: keptDomains, clusters: keptClusters, topics, updates, moves, renames, edges }),
    domains: keptDomains,
    clusters: keptClusters,
    topics,
    updates,
    moves,
    renames,
    edges,
    issues,
  };
}

/** Keys for the parts a learner can leave out of a plan before applying it. */
export const planKey = {
  domain: (id: string) => `d:${id}`,
  cluster: (id: string) => `c:${id}`,
  topic: (id: string) => `t:${id}`,
  update: (id: string) => `u:${id}`,
  move: (id: string) => `m:${id}`,
  rename: (id: string) => `r:${id}`,
  /** An existing topic a course covers (A25). */
  covers: (id: string) => `k:${id}`,
};

/**
 * The plan without the parts the learner left out. Leaving out a domain leaves
 * out its new clusters, a cluster its new topics, a topic its lines.
 */
export function trimPlan(plan: MapPlan, leaveOut: Iterable<string>): MapPlan {
  const out = new Set(leaveOut);
  if (out.size === 0) return plan;
  const domains = plan.domains.filter((d) => !out.has(planKey.domain(d.id)));
  const domainIds = new Set(domains.map((d) => d.id));
  const newDomains = new Set(plan.domains.map((d) => d.id));
  const clusters = plan.clusters.filter((c) => !out.has(planKey.cluster(c.id)) && (!newDomains.has(c.domainId) || domainIds.has(c.domainId)));
  const clusterIds = new Set(clusters.map((c) => c.id));
  const newClusters = new Set(plan.clusters.map((c) => c.id));
  const topics = plan.topics.filter((t) => !out.has(planKey.topic(t.id)) && (!newClusters.has(t.clusterId) || clusterIds.has(t.clusterId)));
  const topicIds = new Set(topics.map((t) => t.id));
  const newTopics = new Set(plan.topics.map((t) => t.id));
  const moves = plan.moves.filter(
    (m) => !out.has(planKey.move(m.id)) && (m.kind === 'cluster' ? !newDomains.has(m.to) || domainIds.has(m.to) : !newClusters.has(m.to) || clusterIds.has(m.to)),
  );
  const edges = plan.edges.filter((e) => (!newTopics.has(e.from) || topicIds.has(e.from)) && (!newTopics.has(e.to) || topicIds.has(e.to)));
  const trimmed = {
    domains,
    clusters,
    topics,
    updates: plan.updates.filter((u) => !out.has(planKey.update(u.topicId))),
    moves,
    renames: plan.renames.filter((r) => !out.has(planKey.rename(r.id))),
    edges,
  };
  const course = plan.course
    ? (() => {
        const existing = plan.course.existing.filter((e) => !out.has(planKey.covers(e.topicId)));
        const kept = new Set([...topics.map((x) => x.id), ...trimmed.updates.map((u) => u.topicId), ...existing.map((e) => e.topicId)]);
        return { ...plan.course, existing, exams: (plan.course.exams ?? []).map((e) => ({ ...e, topicIds: e.topicIds.filter((id) => kept.has(id)) })) };
      })()
    : undefined;
  const start = plan.start && (!newTopics.has(plan.start.topicId) || topicIds.has(plan.start.topicId)) ? plan.start : undefined;
  return { ...trimmed, ...(course ? { course } : {}), ...(start ? { start } : {}), summary: plan.summary, issues: plan.issues };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One plain line: what the plan does. */
export function describePlan(plan: Pick<MapPlan, 'domains' | 'clusters' | 'topics' | 'updates' | 'moves' | 'renames' | 'edges'>): string {
  const parts: string[] = [];
  if (plan.topics.length) parts.push(`add ${count(plan.topics.length, 'topic')}`);
  if (plan.clusters.length) parts.push(`${count(plan.clusters.length, 'new cluster')}`);
  if (plan.domains.length) parts.push(`${count(plan.domains.length, 'new domain')}`);
  if (plan.updates.length) parts.push(`update ${count(plan.updates.length, 'topic')}`);
  if (plan.moves.length) parts.push(`move ${count(plan.moves.length, 'item')}`);
  if (plan.renames.length) parts.push(`rename ${count(plan.renames.length, 'item')}`);
  if (!plan.topics.length && plan.edges.length) parts.push(`add ${count(plan.edges.length, 'link')}`);
  if (parts.length === 0) return 'No changes.';
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1) + '.';
}

/** True when applying the plan would change nothing. */
export const planIsEmpty = (plan: MapPlan): boolean =>
  plan.domains.length + plan.clusters.length + plan.topics.length + plan.updates.length + plan.moves.length + plan.renames.length + plan.edges.length + (plan.course?.existing.length ?? 0) === 0;

/** A25: every topic a plan's course holds once applied. */
export const courseTopicIds = (plan: MapPlan): string[] =>
  plan.course ? [...new Set([...plan.topics.map((t) => t.id), ...plan.updates.map((u) => u.topicId), ...plan.course.existing.map((e) => e.topicId)])] : [];

/**
 * Finds the proposal in a model's answer: a ```json block, or the first
 * balanced JSON object. Returns the parsed change or a short reason.
 */
export function parseMapChange(text: string): { ok: true; change: MapChange } | { ok: false; error: string } {
  const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const candidates = fenced.length ? fenced : [];
  if (!candidates.length) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  }
  if (!candidates.length) return { ok: false, error: 'The answer held no JSON proposal.' };
  let lastError = '';
  for (const raw of candidates.reverse()) {
    let data: unknown;
    try {
      data = JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'));
    } catch (error) {
      lastError = `The proposal was not valid JSON (${(error as Error).message}).`;
      continue;
    }
    const parsed = MapChangeSchema.safeParse(data);
    if (parsed.success) return { ok: true, change: parsed.data };
    lastError = `The proposal did not fit the format: ${parsed.error.issues
      .slice(0, 4)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ')}.`;
  }
  return { ok: false, error: lastError };
}

/**
 * New topics of a change that do not reach the existing map through any
 * prerequisite or link, directly or through other new topics (S-65). A
 * reference counts as existing when it names a topic on the map by id or title.
 */
export function standaloneTopics(change: MapChange, graph: GraphData): string[] {
  if (graph.topics.length === 0 || change.topics.length === 0) return [];
  const key = (s: string) => s.trim().toLowerCase();
  const existing = new Set<string>();
  for (const t of graph.topics) {
    existing.add(key(t.id));
    existing.add(key(t.title));
  }
  const fresh = new Map(change.topics.map((t) => [key(t.title), t.title]));
  const touches = new Set<string>();
  const near = new Map<string, Set<string>>([...fresh.keys()].map((k) => [k, new Set<string>()]));
  const tie = (a: string, b: string) => {
    const [ka, kb] = [key(a), key(b)];
    if (fresh.has(ka) && existing.has(kb) && !fresh.has(kb)) touches.add(ka);
    if (fresh.has(kb) && existing.has(ka) && !fresh.has(ka)) touches.add(kb);
    if (fresh.has(ka) && fresh.has(kb)) {
      near.get(ka)!.add(kb);
      near.get(kb)!.add(ka);
    }
  };
  for (const t of change.topics) for (const p of t.prereqs) tie(t.title, p);
  for (const l of change.links) tie(l.from, l.to);
  const reached = new Set(touches);
  const queue = [...touches];
  while (queue.length) for (const n of near.get(queue.pop()!) ?? []) if (!reached.has(n)) (reached.add(n), queue.push(n));
  return [...fresh].filter(([k]) => !reached.has(k)).map(([, title]) => title);
}
