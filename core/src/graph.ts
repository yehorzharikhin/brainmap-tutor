import type { Cluster, Domain, Edge, GraphData, Topic } from './schema';

/** Lookup structures over a graph. Build once, reuse for every query. */
export interface GraphIndex {
  graph: GraphData;
  topicById: Map<string, Topic>;
  clusterById: Map<string, Cluster>;
  domainById: Map<string, Domain>;
  /** topic id -> domain id */
  domainOf: Map<string, string>;
  /** prereq edges pointing INTO a topic */
  prereqsInto: Map<string, Edge[]>;
  /** prereq edges going OUT of a topic (its dependents) */
  prereqsFrom: Map<string, Edge[]>;
  /** every edge touching a topic, any type */
  incident: Map<string, Edge[]>;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function buildIndex(graph: GraphData): GraphIndex {
  const topicById = new Map(graph.topics.map((t) => [t.id, t]));
  const clusterById = new Map(graph.clusters.map((c) => [c.id, c]));
  const domainById = new Map(graph.domains.map((d) => [d.id, d]));
  const domainOf = new Map<string, string>();
  for (const t of graph.topics) {
    const cluster = clusterById.get(t.clusterId);
    if (cluster) domainOf.set(t.id, cluster.domainId);
  }
  const prereqsInto = new Map<string, Edge[]>();
  const prereqsFrom = new Map<string, Edge[]>();
  const incident = new Map<string, Edge[]>();
  for (const e of graph.edges) {
    push(incident, e.from, e);
    push(incident, e.to, e);
    if (e.type === 'prereq') {
      push(prereqsInto, e.to, e);
      push(prereqsFrom, e.from, e);
    }
  }
  return { graph, topicById, clusterById, domainById, domainOf, prereqsInto, prereqsFrom, incident };
}

/**
 * Finds a cycle among prereq edges, ignoring levels.
 * Returns the topic ids along one cycle (first id repeated at the end), or null.
 */
export function findPrereqCycle(topicIds: Iterable<string>, edges: Edge[]): string[] | null {
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (e.type !== 'prereq') continue;
    push(out, e.from, e.to);
  }
  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  const parent = new Map<string, string>();

  for (const start of topicIds) {
    if ((color.get(start) ?? WHITE) !== WHITE) continue;
    // Iterative DFS so deep chains cannot overflow the stack.
    const stack: Array<{ id: string; next: number }> = [{ id: start, next: 0 }];
    color.set(start, GREY);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const targets = out.get(frame.id) ?? [];
      if (frame.next >= targets.length) {
        color.set(frame.id, BLACK);
        stack.pop();
        continue;
      }
      const to = targets[frame.next++]!;
      const c = color.get(to) ?? WHITE;
      if (c === GREY) {
        const cycle = [to];
        let cur = frame.id;
        while (cur !== to) {
          cycle.push(cur);
          cur = parent.get(cur)!;
        }
        cycle.push(to);
        return cycle.reverse();
      }
      if (c === WHITE) {
        color.set(to, GREY);
        parent.set(to, frame.id);
        stack.push({ id: to, next: 0 });
      }
    }
  }
  return null;
}

/** Topological order of topics over prereq edges (prerequisites first). Throws on a cycle. */
export function topologicalOrder(topicIds: string[], edges: Edge[]): string[] {
  const indegree = new Map<string, number>(topicIds.map((id) => [id, 0]));
  const out = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.type !== 'prereq') continue;
    let set = out.get(e.from);
    if (!set) out.set(e.from, (set = new Set()));
    if (!set.has(e.to)) {
      set.add(e.to);
      indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    }
  }
  const queue = topicIds.filter((id) => (indegree.get(id) ?? 0) === 0);
  const order: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    order.push(id);
    for (const to of out.get(id) ?? []) {
      const d = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, d);
      if (d === 0) queue.push(to);
    }
  }
  if (order.length !== topicIds.length) throw new Error('prereq graph has a cycle');
  return order;
}

/**
 * Undirected hop distance from a set of source topics, over every edge type or
 * only the given ones. Topics that cannot be reached are absent from the result.
 */
export function hopDistances(
  index: GraphIndex,
  sources: Iterable<string>,
  types?: ReadonlySet<Edge['type']>,
): Map<string, number> {
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const id of sources) {
    if (!index.topicById.has(id) || dist.has(id)) continue;
    dist.set(id, 0);
    queue.push(id);
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    const d = dist.get(id)!;
    for (const e of index.incident.get(id) ?? []) {
      if (types && !types.has(e.type)) continue;
      const other = e.from === id ? e.to : e.from;
      if (!dist.has(other)) {
        dist.set(other, d + 1);
        queue.push(other);
      }
    }
  }
  return dist;
}
