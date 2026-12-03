import { findPrereqCycle } from './graph';
import { SLUG_RE, type GraphData } from './schema';

export type IssueSeverity = 'error' | 'warning';

export interface Issue {
  severity: IssueSeverity;
  code:
    | 'bad-id'
    | 'duplicate-id'
    | 'bad-ref'
    | 'self-edge'
    | 'duplicate-edge'
    | 'bad-edge-level'
    | 'cycle'
    | 'orphan'
    | 'root-flag'
    | 'incomplete'
    | 'levels'
    | 'hours'
    | 'bridge-same-domain'
    | 'empty-cluster';
  message: string;
  topicId?: string;
  clusterId?: string;
}

/** Upper bound of estimated hours per level (L1, L2, L3), from the seed quality bar. */
export const MAX_HOURS = [3, 12, 20] as const;
export const MIN_HOURS = 0.25;

export interface ValidateOptions {
  /**
   * Topics declared as roots (no prerequisites on purpose). When given, a topic
   * without prereqs must be in this set, and a root must not have prereqs.
   */
  roots?: ReadonlySet<string>;
  /** Topics that may still be unfinished stubs (no summary / levels yet). */
  stubs?: ReadonlySet<string>;
}

/**
 * Structural and quality checks for a graph: unique ids, valid references, no
 * prereq cycles, no orphans, three complete level definitions, plausible hours.
 */
export function validateGraph(graph: GraphData, options: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const err = (code: Issue['code'], message: string, extra: Partial<Issue> = {}) =>
    issues.push({ severity: 'error', code, message, ...extra });
  const warn = (code: Issue['code'], message: string, extra: Partial<Issue> = {}) =>
    issues.push({ severity: 'warning', code, message, ...extra });

  // --- ids ---
  const domainIds = new Set<string>();
  for (const d of graph.domains) {
    if (!SLUG_RE.test(d.id)) err('bad-id', `domain id "${d.id}" is not a slug`);
    if (domainIds.has(d.id)) err('duplicate-id', `duplicate domain id "${d.id}"`);
    domainIds.add(d.id);
  }
  const clusterDomain = new Map<string, string>();
  for (const c of graph.clusters) {
    if (!SLUG_RE.test(c.id)) err('bad-id', `cluster id "${c.id}" is not a slug`, { clusterId: c.id });
    if (clusterDomain.has(c.id)) err('duplicate-id', `duplicate cluster id "${c.id}"`, { clusterId: c.id });
    if (!domainIds.has(c.domainId)) {
      err('bad-ref', `cluster "${c.id}" references unknown domain "${c.domainId}"`, { clusterId: c.id });
    }
    clusterDomain.set(c.id, c.domainId);
  }
  const topicDomain = new Map<string, string | undefined>();
  const clusterSizes = new Map<string, number>();
  for (const t of graph.topics) {
    if (!SLUG_RE.test(t.id)) err('bad-id', `topic id "${t.id}" is not a slug`, { topicId: t.id });
    if (topicDomain.has(t.id)) err('duplicate-id', `duplicate topic id "${t.id}"`, { topicId: t.id });
    if (!clusterDomain.has(t.clusterId)) {
      err('bad-ref', `topic "${t.id}" references unknown cluster "${t.clusterId}"`, { topicId: t.id });
    }
    topicDomain.set(t.id, clusterDomain.get(t.clusterId));
    clusterSizes.set(t.clusterId, (clusterSizes.get(t.clusterId) ?? 0) + 1);
  }
  for (const c of graph.clusters) {
    if (!clusterSizes.has(c.id)) warn('empty-cluster', `cluster "${c.id}" has no topics`, { clusterId: c.id });
  }

  // --- edges ---
  const seenEdges = new Set<string>();
  const hasPrereq = new Set<string>();
  const touched = new Set<string>();
  for (const e of graph.edges) {
    const label = `${e.type} edge ${e.from} -> ${e.to}`;
    let ok = true;
    for (const end of [e.from, e.to]) {
      if (!topicDomain.has(end)) {
        err('bad-ref', `${label}: unknown topic "${end}"`, { topicId: e.to });
        ok = false;
      }
    }
    if (!ok) continue;
    if (e.from === e.to) {
      err('self-edge', `${label}: a topic cannot point to itself`, { topicId: e.to });
      continue;
    }
    touched.add(e.from);
    touched.add(e.to);
    if (e.type === 'prereq') {
      if (e.requiredLevel === undefined) {
        err('bad-edge-level', `${label}: prereq edges need requiredLevel`, { topicId: e.to });
      }
      hasPrereq.add(e.to);
    }
    const key =
      e.type === 'bridge'
        ? `bridge|${[e.from, e.to].sort().join('|')}`
        : `${e.type}|${e.from}|${e.to}|${e.targetLevel ?? 1}`;
    if (seenEdges.has(key)) err('duplicate-edge', `${label}: duplicate edge`, { topicId: e.to });
    seenEdges.add(key);
    if (e.type === 'bridge' && topicDomain.get(e.from) === topicDomain.get(e.to)) {
      err('bridge-same-domain', `${label}: bridges must connect two different domains`, { topicId: e.from });
    }
  }

  const cycle = findPrereqCycle(topicDomain.keys(), graph.edges);
  if (cycle) err('cycle', `prerequisite cycle: ${cycle.join(' -> ')}`, { topicId: cycle[0] });

  // --- topics ---
  for (const t of graph.topics) {
    const at = { topicId: t.id, clusterId: t.clusterId };
    if (!touched.has(t.id)) err('orphan', `topic "${t.id}" has no edges at all`, at);
    if (options.roots) {
      const isRoot = options.roots.has(t.id);
      if (!hasPrereq.has(t.id) && !isRoot) {
        err('root-flag', `topic "${t.id}" has no prerequisites; add some or mark it root: true`, at);
      }
      if (hasPrereq.has(t.id) && isRoot) {
        err('root-flag', `topic "${t.id}" is marked root but has prerequisites`, at);
      }
    }
    if (options.stubs?.has(t.id)) continue;

    if (!t.summary.trim()) err('incomplete', `topic "${t.id}" has no summary`, at);
    if (t.levels.length !== 3) {
      err('levels', `topic "${t.id}" needs exactly 3 level definitions, has ${t.levels.length}`, at);
      continue;
    }
    t.levels.forEach((level, i) => {
      const name = `topic "${t.id}" L${i + 1}`;
      if (level.objectives.length < 3 || level.objectives.length > 5) {
        err('levels', `${name}: needs 3-5 objectives, has ${level.objectives.length}`, at);
      }
      if (level.checkQuestions.length < 2 || level.checkQuestions.length > 4) {
        err('levels', `${name}: needs 2-4 check questions, has ${level.checkQuestions.length}`, at);
      }
      if ([...level.objectives, ...level.checkQuestions].some((s) => !s.trim())) {
        err('levels', `${name}: empty objective or question`, at);
      }
      const max = MAX_HOURS[i]!;
      if (!(level.estHours >= MIN_HOURS && level.estHours <= max)) {
        err('hours', `${name}: estHours ${level.estHours} is outside ${MIN_HOURS}-${max} h; split the topic`, at);
      }
    });
  }

  return issues;
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
