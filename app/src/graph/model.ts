import { foundationLayers } from '@brain/core';
import { forceCollide, forceSimulation, forceX, forceY } from 'd3-force';
import type { GraphView } from '../lib/api';
import type { Routes } from './paint';

/** A cluster's place on the map: a disc that holds its topics. */
export interface GRegion {
  id: string;
  name: string;
  domainId: string;
  x: number;
  y: number;
  r: number;
  count: number;
  /** Mean level of its topics, 0..3. */
  avgLevel: number;
  /** Topics whose next level can be started now. */
  ready: number;
  /** Load-bearing gaps among its topics. */
  gaps: number;
  /** Best frontier rank among its topics, or null. */
  bestRank: number | null;
  /** True once the learner has dragged it somewhere (or the map placed it after it was added). */
  moved: boolean;
  /** Where it sat in each domain it has been in this visit, so a previewed move can go back. */
  spots?: Record<string, { x: number; y: number }>;
}

export interface GDomain {
  id: string;
  name: string;
  regions: GRegion[];
  count: number;
  /** Share of its topics above New, 0..1. */
  known: number;
}

/** A topic as the map draws it. d3-force adds and mutates x/y/vx/vy/fx/fy. */
export interface GNode {
  id: string;
  title: string;
  clusterId: string;
  domainId: string;
  region: GRegion;
  level: number;
  evidence: string;
  /** Retrievability 0..1. */
  recall: number;
  /** Whether the topic has a memory that can fade (a level above New that was learned or rated). */
  remembered: boolean;
  /** When the level last went up while the map was open, for the level-up moment. */
  raisedAt?: number;
  /** Topics this one holds back, when it is a load-bearing gap; otherwise null. */
  gap: number | null;
  /** Much of the map stands on it (three or more topics build on it directly), or it is a weak spot holding others back. */
  foundation: boolean;
  /** Hidden in fog: unknown, not startable and far from anything known. */
  fogged: boolean;
  /** Not started, but directly linked to a topic that is known: the unexplored edge of known ground. */
  edge: boolean;
  /** Position in the ranked frontier, or null when the next level is not ready. */
  frontierRank: number | null;
  /** S-211: its place among Today's picks (0 = the lead) when the Next view lights it, else null. */
  pick: number | null;
  /**
   * S-187: one of the few basics the Foundations view points at, with the reason in a word or two
   * (`basisWhy`); null for every other topic.
   */
  basis: number | null;
  basisWhy: string | null;
  /**
   * S-225: its layer in the Foundations view: 0 for a basis, 1..3 for a weak prerequisite under one
   * (a prerequisite of a prerequisite is 2), null otherwise. `basisFor` is the topic one layer up.
   */
  basisDepth: number | null;
  basisFor: string | null;
  /** A deeper layer that is itself short or fading; a firm one is drawn fainter. */
  basisWeak?: boolean;
  /** S-188: other clusters this topic shares a prerequisite line with; it leans towards them inside its own. */
  ties: GRegion[];
  /** When a drag let go of it: it springs back softly for a moment (S-188). */
  releasedAt?: number;
  /**
   * S-223: where the topic rests, as an offset from its cluster's centre: where it settled or was put
   * down. Pushed aside by something passing, it comes back here; a small drag moves it for good.
   */
  rest?: { dx: number; dy: number };
  radius: number;
  /** 0..1: how much hangs off this topic; decides how early its name appears. */
  importance: number;
  pinned: boolean;
  /** Stable 0..1 value used to desynchronise the frontier pulse. */
  phase: number;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number;
  fy?: number;
}

export interface GLink {
  source: string | GNode;
  target: string | GNode;
  kind: 'prereq';
  sameCluster: boolean;
  sameDomain: boolean;
}

export interface GraphModel {
  nodes: GNode[];
  links: GLink[];
  byId: Map<string, GNode>;
  regions: GRegion[];
  regionById: Map<string, GRegion>;
  domains: GDomain[];
  /** topic id -> direct prerequisites. */
  prereqsOf: Map<string, string[]>;
  /** topic id -> topics it is a direct prerequisite of. */
  unlocksOf: Map<string, string[]>;
  /** topic id -> non-blocking connections (helpful, bridge), drawn only for the topic in focus. */
  secondaryOf: Map<string, Array<{ id: string; kind: 'helpful' | 'bridge' | 'appliesTo' }>>;
  /** S-188: cluster id -> other cluster id -> how many prerequisite lines run between them. */
  ties: Map<string, Map<string, number>>;
  /** True when at least nine in ten nodes came with a saved position. */
  hasLayout: boolean;
}

/**
 * Map composition: mathematics sits in the middle because every other domain
 * leans on it; the rest form a ring ordered so that related domains are neighbours.
 */
const HUB = 'math';
// Only the domains a map has take part; an older map's ids (robotics, venture, quant) keep their old places.
const RING = ['cs', 'ai', 'robotics', 'engineering', 'science', 'life', 'human', 'venture', 'business', 'quant', 'economics'];
/** The ring is stretched sideways to suit a wide screen. */
const STRETCH_X = 1.16;
const STRETCH_Y = 0.94;
/** S-211: room between the clusters of one domain, so each reads as its own (16 was cramped). */
const REGION_GAP = 46;
const DOMAIN_GAP = 150;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export const regionRadius = (count: number): number => 13.5 * Math.sqrt(count) + 24;

function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

interface Disc {
  id: string;
  r: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
}

/** Settles discs so none overlap while each stays near its target. Deterministic. */
function settle(discs: Disc[], gap: number, pull: number, ticks: number): void {
  forceSimulation(discs)
    .force('collide', forceCollide<Disc>((d) => d.r + gap / 2).strength(1).iterations(3))
    .force('x', forceX<Disc>((d) => d.tx).strength(pull))
    .force('y', forceY<Disc>((d) => d.ty).strength(pull))
    .stop()
    .tick(ticks);
}

/** Radius of the smallest circle around a centre that holds every disc. */
function extent(discs: Array<{ x: number; y: number; r: number }>, cx: number, cy: number): number {
  let r = 0;
  for (const d of discs) r = Math.max(r, Math.hypot(d.x - cx, d.y - cy) + d.r);
  return r;
}

/** Live centre and radius of a domain, from wherever its clusters currently are. */
export function domainBounds(domain: GDomain): { x: number; y: number; r: number; top: number } {
  let x = 0;
  let y = 0;
  let weight = 0;
  let top = Infinity;
  for (const region of domain.regions) {
    x += region.x * region.count;
    y += region.y * region.count;
    weight += region.count;
    top = Math.min(top, region.y - region.r);
  }
  x /= weight || 1;
  y /= weight || 1;
  return { x, y, r: extent(domain.regions, x, y), top };
}

/** S-304: the domain known best: the one with the most topics above New; of equals, the larger. */
export function mostKnownDomain(model: GraphModel): GDomain | null {
  const known = new Map<string, number>();
  for (const n of model.nodes) if (n.level > 0) known.set(n.domainId, (known.get(n.domainId) ?? 0) + 1);
  let best: GDomain | null = null;
  for (const d of model.domains) {
    const more = (known.get(d.id) ?? 0) - (best ? (known.get(best.id) ?? 0) : -1);
    if (more > 0 || (more === 0 && d.count > best!.count)) best = d;
  }
  return best;
}

/**
 * Lays out clusters as non-overlapping discs: packed inside each domain, with
 * the domains arranged around the hub.
 */
function composeRegions(graph: GraphView, counts: Map<string, number>): Map<string, { x: number; y: number; r: number }> {
  const byDomain = new Map<string, Disc[]>();
  for (const c of graph.clusters) {
    if (!counts.has(c.id)) continue;
    const list = byDomain.get(c.domainId) ?? [];
    list.push({ id: c.id, r: regionRadius(counts.get(c.id) ?? 1), x: 0, y: 0, tx: 0, ty: 0 });
    byDomain.set(c.domainId, list);
  }

  // Pack clusters inside each domain, around the origin.
  const domainRadius = new Map<string, number>();
  for (const [domainId, discs] of byDomain) {
    const spread = Math.sqrt(discs.reduce((sum, d) => sum + d.r * d.r, 0));
    discs.forEach((d, i) => {
      const dist = discs.length === 1 ? 0 : spread * 0.9 * Math.sqrt((i + 0.5) / discs.length);
      const angle = i * GOLDEN_ANGLE + hash01(domainId) * Math.PI * 2;
      d.x = Math.cos(angle) * dist;
      d.y = Math.sin(angle) * dist;
    });
    settle(discs, REGION_GAP, 0.07, 260);
    // Re-centre on the packed shape.
    const cx = discs.reduce((s, d) => s + d.x, 0) / discs.length;
    const cy = discs.reduce((s, d) => s + d.y, 0) / discs.length;
    for (const d of discs) {
      d.x -= cx;
      d.y -= cy;
    }
    domainRadius.set(domainId, extent(discs, 0, 0));
  }

  // Place domains: hub in the middle, the rest around it at a constant gap.
  const ids = graph.domains.map((d) => d.id).filter((id) => byDomain.has(id));
  const ringIds = [...RING.filter((id) => ids.includes(id)), ...ids.filter((id) => id !== HUB && !RING.includes(id))];
  const hubRadius = ids.includes(HUB) ? domainRadius.get(HUB)! : 0;
  const share = ringIds.map((id) => domainRadius.get(id)! + DOMAIN_GAP / 2);
  const total = share.reduce((a, b) => a + b, 0) || 1;
  const domainDiscs: Disc[] = [];
  if (ids.includes(HUB)) domainDiscs.push({ id: HUB, r: hubRadius, x: 0, y: 0, tx: 0, ty: 0 });
  // The first ring domain is centred on the left.
  let angle = Math.PI - ((share[0] ?? 0) / total) * Math.PI;
  ringIds.forEach((id, i) => {
    const span = (share[i]! / total) * Math.PI * 2;
    const mid = angle + span / 2;
    const distance = hubRadius + domainRadius.get(id)! + DOMAIN_GAP;
    const x = Math.cos(mid) * distance * STRETCH_X;
    const y = Math.sin(mid) * distance * STRETCH_Y;
    domainDiscs.push({ id, r: domainRadius.get(id)!, x, y, tx: x, ty: y });
    angle += span;
  });
  settle(domainDiscs, DOMAIN_GAP * 0.7, 0.2, 200);

  const placed = new Map<string, { x: number; y: number; r: number }>();
  for (const domain of domainDiscs) {
    for (const d of byDomain.get(domain.id) ?? []) placed.set(d.id, { x: domain.x + d.x, y: domain.y + d.y, r: d.r });
  }
  return placed;
}

/**
 * Puts a cluster that just arrived where nothing else is: as close as it
 * fits to the rest of its domain, or, for a new domain, just outside the map.
 * Clusters of other domains keep a wider berth than its own.
 */
function placeArrival(region: GRegion, regions: GRegion[], pending: Set<GRegion>, links?: Map<string, number>): void {
  const others = regions.filter((q) => q !== region && !pending.has(q));
  const own = others.filter((q) => q.domainId === region.domainId);
  const weight = own.reduce((n, q) => n + q.count, 0);
  let cx: number;
  let cy: number;
  // S-180: a cluster arrives next to the clusters its topics link to, so a new course sits by what it builds on.
  const linked = others.filter((q) => (links?.get(q.id) ?? 0) > 0);
  const near = (list: GRegion[]) => {
    const w = list.reduce((n, q) => n + links!.get(q.id)!, 0);
    return { x: list.reduce((n, q) => n + q.x * links!.get(q.id)!, 0) / w, y: list.reduce((n, q) => n + q.y * links!.get(q.id)!, 0) / w };
  };
  const linkedOwn = linked.filter((q) => q.domainId === region.domainId);
  if (linkedOwn.length > 0) {
    ({ x: cx, y: cy } = near(linkedOwn));
  } else if (weight > 0 && linked.length > 0) {
    // Linked only across domains: on its own domain's edge, the side facing what it links to.
    const ox = own.reduce((n, q) => n + q.x * q.count, 0) / weight;
    const oy = own.reduce((n, q) => n + q.y * q.count, 0) / weight;
    const to = near(linked);
    const d = Math.hypot(to.x - ox, to.y - oy) || 1;
    const reach = extent(own, ox, oy);
    cx = ox + ((to.x - ox) / d) * reach;
    cy = oy + ((to.y - oy) / d) * reach;
  } else if (weight > 0) {
    cx = own.reduce((n, q) => n + q.x * q.count, 0) / weight;
    cy = own.reduce((n, q) => n + q.y * q.count, 0) / weight;
  } else {
    // A new domain starts from the middle of the map and goes outwards until it is clear of everything.
    const total = others.reduce((n, q) => n + q.count, 0) || 1;
    cx = others.reduce((n, q) => n + q.x * q.count, 0) / total;
    cy = others.reduce((n, q) => n + q.y * q.count, 0) / total;
  }
  const fits = (x: number, y: number) =>
    others.every((q) => Math.hypot(x - q.x, y - q.y) >= region.r + q.r + (q.domainId === region.domainId ? REGION_GAP : DOMAIN_GAP * 0.6));
  const turn = hash01(region.id) * Math.PI * 2;
  // A new domain goes to the edge of the map, never into a gap in the middle of other domains.
  const from = weight > 0 ? 0 : Math.max(0, extent(others, cx, cy) - region.r);
  for (let dist = from; dist < from + 6000; dist += 14) {
    const steps = Math.max(1, Math.round((dist * Math.PI * 2) / 40));
    for (let i = 0; i < steps; i++) {
      const a = turn + (i / steps) * Math.PI * 2;
      const x = cx + Math.cos(a) * dist * STRETCH_X;
      const y = cy + Math.sin(a) * dist * STRETCH_Y;
      if (fits(x, y)) {
        region.x = x;
        region.y = y;
        return;
      }
    }
  }
}

/**
 * Builds the drawable model. Node and region objects from `previous` are
 * reused so positions and velocities survive a data refresh.
 */
export function buildModel(graph: GraphView, previous?: GraphModel): GraphModel {
  const clusterDomain = new Map(graph.clusters.map((c) => [c.id, c.domainId]));
  const counts = new Map<string, number>();
  for (const t of graph.topics) counts.set(t.clusterId, (counts.get(t.clusterId) ?? 0) + 1);

  const composed = composeRegions(graph, counts);
  const regionById = new Map<string, GRegion>();
  // Once the map is on screen, a cluster that arrives (or changes domain) gets a free spot by its domain instead of a fresh layout.
  const settled = (previous?.regions.length ?? 0) > 0;
  const arrivals: GRegion[] = [];
  const regions: GRegion[] = graph.clusters
    .filter((c) => counts.has(c.id))
    .map((c) => {
      const place = composed.get(c.id) ?? { x: 0, y: 0, r: 40 };
      const saved = graph.regions[c.id];
      const old = previous?.regionById.get(c.id);
      if (old && old.domainId !== c.domainId) {
        (old.spots ??= {})[old.domainId] = { x: old.x, y: old.y };
        old.domainId = c.domainId;
        const back = old.spots[c.domainId];
        if (back) {
          old.x = back.x;
          old.y = back.y;
        } else arrivals.push(old);
        old.moved = true;
      }
      const region: GRegion = old ?? {
        id: c.id,
        name: c.name,
        domainId: c.domainId,
        x: saved?.x ?? place.x,
        y: saved?.y ?? place.y,
        r: place.r,
        count: 0,
        avgLevel: 0,
        ready: 0,
        gaps: 0,
        bestRank: null,
        moved: Boolean(saved),
      };
      if (!old && !saved && settled) {
        region.moved = true;
        arrivals.push(region);
      }
      region.name = c.name;
      region.r = place.r;
      region.count = counts.get(c.id) ?? 0;
      region.avgLevel = 0;
      region.ready = 0;
      region.gaps = 0;
      region.bestRank = null;
      regionById.set(c.id, region);
      return region;
    });

  // S-180: how many prerequisite lines (either way) join each arriving cluster to each other cluster.
  const clusterLinks = new Map<string, Map<string, number>>();
  if (arrivals.length > 0) {
    const arriving = new Set(arrivals.map((r) => r.id));
    const clusterOf = new Map(graph.topics.map((t) => [t.id, t.clusterId]));
    for (const e of graph.edges) {
      if (e.type !== 'prereq') continue;
      const a = clusterOf.get(e.from);
      const b = clusterOf.get(e.to);
      if (!a || !b || a === b) continue;
      for (const [x, y] of [[a, b], [b, a]] as const) {
        if (!arriving.has(x)) continue;
        const row = clusterLinks.get(x) ?? new Map<string, number>();
        row.set(y, (row.get(y) ?? 0) + 1);
        clusterLinks.set(x, row);
      }
    }
  }
  const pending = new Set(arrivals);
  // The best-linked arrive first, so the rest of a course can settle next to them.
  const order = [...arrivals].sort((a, b) => (clusterLinks.get(b.id)?.size ?? 0) - (clusterLinks.get(a.id)?.size ?? 0));
  for (const region of order) {
    placeArrival(region, regions, pending, clusterLinks.get(region.id));
    pending.delete(region);
  }

  const dependents = new Map<string, number>();
  const prereqsOf = new Map<string, string[]>();
  const unlocksOf = new Map<string, string[]>();
  const secondaryOf = new Map<string, Array<{ id: string; kind: 'helpful' | 'bridge' | 'appliesTo' }>>();
  const linkByKey = new Map<string, GLink>();
  const domainOfTopic = new Map(graph.topics.map((t) => [t.id, clusterDomain.get(t.clusterId) ?? '']));
  const clusterOfTopic = new Map(graph.topics.map((t) => [t.id, t.clusterId]));

  for (const e of graph.edges) {
    if (!domainOfTopic.has(e.from) || !domainOfTopic.has(e.to)) continue;
    if (e.type !== 'prereq') {
      for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
        const list = secondaryOf.get(a) ?? [];
        if (!list.some((x) => x.id === b)) list.push({ id: b, kind: e.type });
        secondaryOf.set(a, list);
      }
      continue;
    }
    // A bare prerequisite is stored as two edges (one per level); the map draws one line.
    const key = `${e.from}|${e.to}`;
    if (linkByKey.has(key)) continue;
    linkByKey.set(key, {
      source: e.from,
      target: e.to,
      kind: 'prereq',
      sameCluster: clusterOfTopic.get(e.from) === clusterOfTopic.get(e.to),
      sameDomain: domainOfTopic.get(e.from) === domainOfTopic.get(e.to),
    });
    dependents.set(e.from, (dependents.get(e.from) ?? 0) + 1);
    prereqsOf.set(e.to, [...(prereqsOf.get(e.to) ?? []), e.from]);
    unlocksOf.set(e.from, [...(unlocksOf.get(e.from) ?? []), e.to]);
  }

  let placed = 0;
  const fogged = new Set(graph.fogged);
  // S-211: the Next view lights Today's own picks (the server sends them in order); an older answer falls back to the ranking.
  const picks = graph.picks ?? null;
  const lit = nextCount(graph.topics.length);
  const byId = new Map<string, GNode>();
  const nodes: GNode[] = [];
  for (const t of graph.topics) {
    const region = regionById.get(t.clusterId);
    if (!region) continue;
    const m = graph.mastery[t.id];
    const saved = graph.layout[t.id];
    const old = previous?.byId.get(t.id);
    const node: GNode = old ?? {
      id: t.id,
      title: t.title,
      clusterId: t.clusterId,
      domainId: region.domainId,
      region,
      level: 0,
      evidence: 'estimated',
      recall: 1,
      remembered: false,
      gap: null,
      foundation: false,
      fogged: false,
      edge: false,
      frontierRank: null,
      pick: null,
      basis: null,
      basisWhy: null,
      basisDepth: null,
      basisFor: null,
      ties: [],
      radius: 4,
      importance: 0,
      pinned: false,
      phase: hash01(t.id),
    };
    const hangs = Math.min(dependents.get(t.id) ?? 0, 12);
    // Moved to another cluster, it finds a new place there.
    if (old && old.clusterId !== t.clusterId) node.rest = undefined;
    node.title = t.title;
    node.clusterId = t.clusterId;
    node.domainId = region.domainId;
    node.region = region;
    if (old && (m?.level ?? 0) > old.level) node.raisedAt = performance.now();
    node.level = m?.level ?? 0;
    node.evidence = m?.evidence ?? 'estimated';
    node.recall = m?.r ?? 1;
    node.remembered = node.level > 0 && node.recall < 1;
    node.gap = graph.gaps?.[t.id] ?? null;
    node.foundation = hangs >= 3 || node.gap !== null;
    node.fogged = fogged.has(t.id);
    node.frontierRank = graph.frontier[t.id]?.rank ?? null;
    const picked = picks ? picks.indexOf(t.id) : (node.frontierRank ?? -1);
    node.pick = picked >= 0 && picked < lit ? picked : null;
    node.radius = 3.6 + 1.25 * Math.sqrt(hangs);
    node.importance = Math.sqrt(hangs / 12);

    if (!old) {
      if (saved) {
        placed++;
        node.x = saved.x;
        node.y = saved.y;
        node.pinned = saved.pinned;
        if (saved.pinned) {
          node.fx = saved.x;
          node.fy = saved.y;
        }
      } else {
        // Start inside the cluster's disc so the first layout settles quickly.
        const angle = hash01(t.id) * Math.PI * 2;
        const dist = Math.sqrt(hash01(`${t.id}/r`)) * (region.r - 14);
        node.x = region.x + Math.cos(angle) * dist;
        node.y = region.y + Math.sin(angle) * dist;
      }
    } else {
      placed++;
    }

    region.avgLevel += node.level / region.count;
    if (node.frontierRank !== null) {
      region.ready++;
      region.bestRank = region.bestRank === null ? node.frontierRank : Math.min(region.bestRank, node.frontierRank);
    }
    if (node.gap !== null) region.gaps++;
    byId.set(t.id, node);
    nodes.push(node);
  }

  // S-188: topics shared between clusters lean towards the others and pull those clusters together a little.
  const ties = new Map<string, Map<string, number>>();
  for (const node of nodes) node.ties = [];
  for (const link of linkByKey.values()) {
    if (link.sameCluster) continue;
    const a = byId.get(link.source as string);
    const b = byId.get(link.target as string);
    if (!a || !b) continue;
    if (!a.ties.includes(b.region)) a.ties.push(b.region);
    if (!b.ties.includes(a.region)) b.ties.push(a.region);
    for (const [x, y] of [[a.clusterId, b.clusterId], [b.clusterId, a.clusterId]] as const) {
      const row = ties.get(x) ?? new Map<string, number>();
      row.set(y, (row.get(y) ?? 0) + 1);
      ties.set(x, row);
    }
  }

  // S-211: a course's topics lean towards each other the same way (each to the side of its cluster that faces the
  // others), so they light up as near to one another as their clusters allow; they never leave their clusters.
  for (const course of graph.courses ?? []) {
    const mates = course.topicIds.map((id) => byId.get(id)).filter((n): n is GNode => Boolean(n));
    if (mates.length < 2 || mates.length > 60) continue;
    for (const x of mates) for (const y of mates) if (x.region !== y.region && !x.ties.includes(y.region)) x.ties.push(y.region);
  }

  // S-187: the Foundations view points at a few basics only: the weak ones that hold back the most
  // (in the server's order), or, when none is weak, the most built-on topics not yet at Solid.
  const gapIds = Object.keys(graph.gaps ?? {}).filter((id) => byId.has(id));
  const bases = (gapIds.length > 0
    ? gapIds.map((id) => byId.get(id)!)
    : nodes.filter((n) => n.importance > 0 && (dependents.get(n.id) ?? 0) >= 3 && n.level < 2).sort((a, b) => b.importance - a.importance || a.level - b.level)
  ).slice(0, BASIS_COUNT);
  for (const node of nodes) {
    node.basis = null;
    node.basisWhy = null;
    node.basisDepth = null;
    node.basisFor = null;
    node.basisWeak = undefined;
  }
  bases.forEach((node, i) => {
    node.basis = i;
    node.basisWhy = node.level === 0 ? 'not started' : node.recall < 0.75 ? 'fading' : 'too shallow';
    node.basisDepth = 0;
  });
  // S-225: the weak layers under them, prerequisites of prerequisites, shown quieter the deeper they lie.
  const layers = foundationLayers({
    roots: bases.map((n) => n.id),
    edges: graph.edges.filter((e) => e.type === 'prereq' && byId.has(e.from) && byId.has(e.to)),
    level: (id) => byId.get(id)?.level ?? 0,
    fading: (id) => {
      const n = byId.get(id);
      return Boolean(n?.remembered && n.recall < FADING_RECALL);
    },
    maxDepth: BASIS_DEPTH,
    limit: BASIS_DEEPER,
    // What the basics rest on, the weak first: on most maps their own prerequisites hold, and those are still worth seeing.
    weakOnly: false,
  });
  for (const layer of layers) {
    const node = byId.get(layer.topicId)!;
    node.basisDepth = layer.depth;
    node.basisFor = layer.supports;
    node.basisWeak = layer.weak;
  }

  // The unexplored edge: untouched topics one prerequisite away from something known.
  for (const node of nodes) {
    node.edge =
      node.level === 0 &&
      !node.fogged &&
      [...(prereqsOf.get(node.id) ?? []), ...(unlocksOf.get(node.id) ?? [])].some((id) => (byId.get(id)?.level ?? 0) > 0);
  }

  const domains: GDomain[] = graph.domains
    .map((d) => {
      const own = regions.filter((r) => r.domainId === d.id);
      const stats = graph.domainStats[d.id];
      const total = stats?.total ?? 0;
      return {
        id: d.id,
        name: d.name,
        regions: own,
        count: total || own.reduce((n, r) => n + r.count, 0),
        known: total > 0 ? stats!.known / total : 0,
      };
    })
    .filter((d) => d.regions.length > 0);

  return {
    nodes,
    links: [...linkByKey.values()],
    byId,
    regions,
    regionById,
    domains,
    prereqsOf,
    unlocksOf,
    secondaryOf,
    ties,
    hasLayout: nodes.length > 0 && placed / nodes.length >= 0.9,
  };
}

/** S-187: how many best next steps the Next view lights and numbers, and how many basics Foundations points at. */
export const NEXT_COUNT = 10;
/** S-211: Next lights Today's picks, about ten, fewer on a small map (one per dozen topics, at least five). */
export const nextCount = (topics: number): number => Math.max(5, Math.min(NEXT_COUNT, Math.ceil(topics / 12)));
export const BASIS_COUNT = 6;
/** S-225: how many layers Foundations shows under its basics, and how many topics those layers hold at most. */
export const BASIS_DEPTH = 3;
export const BASIS_DEEPER = 18;
/** Below this recall a known topic counts as fading (the word `basisWhy` uses). */
const FADING_RECALL = 0.75;

/** How far past the rest of its domain a cluster may be put down, in map units. */
const STRAY_DISTANCE = 140;
/** S-223: how far a cluster may stand from its nearest sibling, facing another domain, and still count as put down. */
const STRAY_SLACK = 110;

/**
 * Whether a group of clusters that was just put down has left its domain: it touches a cluster of
 * another domain, its nearest neighbour belongs to another domain, or it lies well away from the
 * rest of its own. Such a group springs back; moving a cluster to another domain is an edit, not a
 * drag. A whole domain may go anywhere that does not touch another domain.
 */
export function strayed(model: GraphModel, group: GRegion[]): boolean {
  const inGroup = new Set(group.map((r) => r.id));
  const others = model.regions.filter((q) => !inGroup.has(q.id));
  for (const r of group) {
    let nearest: GRegion | null = null;
    let gap = Infinity;
    for (const q of others) {
      const d = Math.hypot(r.x - q.x, r.y - q.y) - r.r - q.r;
      if (q.domainId !== r.domainId && d < 0) return true;
      if (d < gap) {
        gap = d;
        nearest = q;
      }
    }
    const home = others.filter((q) => q.domainId === r.domainId);
    if (home.length === 0) continue;
    // S-223: a short move out of its domain counts, even towards another; only touching another domain, or
    // standing well clear of its own and nearer another, sends it back.
    const own = Math.min(...home.map((q) => Math.hypot(r.x - q.x, r.y - q.y) - r.r - q.r));
    if (nearest && nearest.domainId !== r.domainId && own > STRAY_SLACK) return true;
    const weight = home.reduce((n, q) => n + q.count, 0) || 1;
    const cx = home.reduce((n, q) => n + q.x * q.count, 0) / weight;
    const cy = home.reduce((n, q) => n + q.y * q.count, 0) / weight;
    const reach = extent(home, cx, cy);
    if (Math.hypot(r.x - cx, r.y - cy) - r.r > reach + STRAY_DISTANCE) return true;
  }
  return false;
}

/** How many direct neighbours of each kind a hover draws. */
export const ROUTE_CAP = 5;

/**
 * The direct neighbours of a topic that the map draws for it: what it builds on and what it opens.
 * With `cap`, at most that many of each, the most telling first: prerequisites that still block it,
 * then the load-bearing ones; topics it opens that are ready to start, then the load-bearing ones.
 */
export function routesOf(model: GraphModel, topicId: string, cap: number, blocked?: Set<string> | null): Routes {
  const weight = (id: string) => model.byId.get(id)?.importance ?? 0;
  const before = [...(model.prereqsOf.get(topicId) ?? [])].sort(
    (a, b) => Number(blocked?.has(b) ?? false) - Number(blocked?.has(a) ?? false) || weight(b) - weight(a),
  );
  const ready = (id: string) => model.byId.get(id)?.frontierRank != null;
  const after = [...(model.unlocksOf.get(topicId) ?? [])].sort((a, b) => Number(ready(b)) - Number(ready(a)) || weight(b) - weight(a));
  return {
    id: topicId,
    before: before.slice(0, cap),
    after: after.slice(0, cap),
    beforeTotal: before.length,
    afterTotal: after.length,
  };
}
