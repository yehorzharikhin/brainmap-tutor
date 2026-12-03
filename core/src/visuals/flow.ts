import { compileValue, type Env } from './formula';
import type { SystemFlowVisual } from './schema';

export interface LinkState {
  from: string;
  to: string;
  capacity: number;
  latency: number;
  load: number;
  /** load / capacity, 0 when the link has no capacity. */
  utilization: number;
  /** Full, and holding back at least one flow. */
  bottleneck: boolean;
  flows: number[];
}

export interface FlowState {
  label?: string;
  path: string[];
  demand: number;
  delivered: number;
  /** Sum of the link latencies along the path. */
  latency: number;
  /** Index of the link that limits it, if any. */
  limitedBy: number | null;
}

export interface FlowSolution {
  links: LinkState[];
  flows: FlowState[];
  delivered: number;
  demand: number;
  /** Index of the busiest full link, the one to name. */
  bottleneck: number | null;
}

const EPS = 1e-9;

/** The link from a to b (either direction, as data may flow back along a drawn link). */
function linkIndex(spec: SystemFlowVisual, a: string, b: string): number {
  const forward = spec.links.findIndex((l) => l.from === a && l.to === b);
  return forward >= 0 ? forward : spec.links.findIndex((l) => l.from === b && l.to === a);
}

/** Checks that every flow follows drawn links; returns the first problem in plain words. */
export function checkFlowPaths(spec: SystemFlowVisual): string | null {
  for (const f of spec.flows) {
    for (let i = 0; i + 1 < f.path.length; i++) {
      if (linkIndex(spec, f.path[i]!, f.path[i + 1]!) < 0) return `flow ${f.label ?? f.path.join('→')} has no link ${f.path[i]}→${f.path[i + 1]}`;
    }
  }
  return null;
}

/**
 * Throughput by progressive filling (max-min fairness with demands): every
 * flow grows at the same pace until it reaches its own rate or crosses a full
 * link. What a learner sees: who gets how much, and which link is the limit.
 */
export function solveFlow(spec: SystemFlowVisual, env: Env): FlowSolution {
  const names = Object.keys(env);
  const num = (v: number | string | undefined, fallback: number) => {
    if (v === undefined) return fallback;
    const n = compileValue(v, names)(env);
    return Number.isFinite(n) ? Math.max(0, n) : fallback;
  };
  const links: LinkState[] = spec.links.map((l) => ({
    from: l.from,
    to: l.to,
    capacity: num(l.capacity, Infinity),
    latency: num(l.latency, 0),
    load: 0,
    utilization: 0,
    bottleneck: false,
    flows: [],
  }));
  const flows: FlowState[] = spec.flows.map((f, fi) => {
    const route: number[] = [];
    for (let i = 0; i + 1 < f.path.length; i++) {
      const li = linkIndex(spec, f.path[i]!, f.path[i + 1]!);
      if (li >= 0) {
        route.push(li);
        links[li]!.flows.push(fi);
      }
    }
    return { label: f.label, path: f.path, demand: num(f.rate, 0), delivered: 0, latency: route.reduce((s, li) => s + links[li]!.latency, 0), limitedBy: null, route } as FlowState & { route: number[] };
  });
  const routes = (flows as Array<FlowState & { route: number[] }>).map((f) => f.route);
  const remaining = links.map((l) => l.capacity);
  const active = new Set(flows.map((_, i) => i).filter((i) => flows[i]!.demand > EPS));

  for (let guard = 0; active.size > 0 && guard < 100; guard++) {
    let inc = Infinity;
    for (const i of active) inc = Math.min(inc, flows[i]!.demand - flows[i]!.delivered);
    links.forEach((_, li) => {
      const n = links[li]!.flows.filter((f) => active.has(f)).length;
      if (n > 0 && Number.isFinite(remaining[li]!)) inc = Math.min(inc, remaining[li]! / n);
    });
    if (!Number.isFinite(inc)) break;
    for (const i of active) {
      flows[i]!.delivered += inc;
      for (const li of routes[i]!) remaining[li]! -= inc;
    }
    for (const i of [...active]) {
      const f = flows[i]!;
      const full = routes[i]!.find((li) => remaining[li]! <= EPS * Math.max(1, links[li]!.capacity));
      if (full !== undefined) {
        f.limitedBy = full;
        active.delete(i);
      } else if (f.demand - f.delivered <= EPS * Math.max(1, f.demand)) active.delete(i);
    }
  }

  for (const [li, l] of links.entries()) {
    l.load = l.flows.reduce((s, fi) => s + flows[fi]!.delivered, 0);
    l.utilization = Number.isFinite(l.capacity) && l.capacity > 0 ? l.load / l.capacity : l.capacity === 0 ? 1 : 0;
    l.bottleneck = flows.some((f) => f.limitedBy === li);
  }
  for (const f of flows) delete (f as Partial<FlowState & { route: number[] }>).route;
  const candidates = links.map((l, i) => ({ l, i })).filter(({ l }) => l.bottleneck);
  const bottleneck = candidates.length ? candidates.reduce((a, b) => (b.l.load > a.l.load ? b : a)).i : null;
  return {
    links,
    flows,
    delivered: flows.reduce((s, f) => s + f.delivered, 0),
    demand: flows.reduce((s, f) => s + f.demand, 0),
    bottleneck,
  };
}

/** Columns for nodes without positions: longest distance from a node nothing flows into (back edges ignored). */
export function flowColumns(spec: SystemFlowVisual): Map<string, number> {
  const order = spec.nodes.map((n) => n.id);
  const out = new Map<string, Set<string>>(order.map((id) => [id, new Set()]));
  const add = (a: string, b: string) => out.get(a)?.add(b);
  for (const f of spec.flows) for (let i = 0; i + 1 < f.path.length; i++) add(f.path[i]!, f.path[i + 1]!);
  // Links no flow uses still place their ends; links a flow uses go the flow's way.
  for (const l of spec.links) if (!out.get(l.from)?.has(l.to) && !out.get(l.to)?.has(l.from)) add(l.from, l.to);
  const col = new Map<string, number>(order.map((id) => [id, 0]));
  // Relax in node order a bounded number of times; a cycle cannot push columns past the node count.
  for (let pass = 0; pass < order.length; pass++) {
    let changed = false;
    for (const a of order) {
      for (const b of out.get(a)!) {
        const next = col.get(a)! + 1;
        if (next > col.get(b)! && next < order.length) {
          col.set(b, next);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return col;
}
