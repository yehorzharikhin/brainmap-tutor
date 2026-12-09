import type { GDomain, GNode, GRegion } from './model';

/**
 * Physics by level (S-127). Topics push each other apart most strongly inside
 * their own cluster, less across clusters of one domain, and hardly at all
 * across domains, so dragging a whole domain past another does not shove the
 * other's topics around.
 */
export const COUPLING = { topic: 1, cluster: 0.3, domain: 0.04 };

const REACH = 150;

/** S-252: where something is being moved (or was last let go of), if the simulation is limited to its surroundings. */
export type Near = () => { x: number; y: number } | null;
/** How far from that place topics still move; everything further away stays exactly still and costs nothing. */
export const WAKE_REACH = 180;
const awake = (n: GNode, at: { x: number; y: number } | null) => at === null || Math.hypot((n.x ?? 0) - at.x, (n.y ?? 0) - at.y) <= WAKE_REACH;

/**
 * S-252: a d3 force that only sees the topics near `near` (with `margin` to spare), so a drag on a full map
 * costs what its neighbourhood costs. Used for short-range forces (collisions), whose answer near the drag
 * does not depend on topics further away.
 */
export function nearOnly<F extends { (alpha: number): void; initialize?: (nodes: GNode[], random: () => number) => void }>(inner: F, near: Near, margin = 60): F {
  let nodes: GNode[] = [];
  let random: () => number = Math.random;
  let seen: GNode[] | null = null;
  const force = ((alpha: number) => {
    const at = near();
    const subset = at === null ? nodes : nodes.filter((n) => Math.hypot((n.x ?? 0) - at.x, (n.y ?? 0) - at.y) <= WAKE_REACH + margin);
    if (!seen || subset.length !== seen.length || subset.some((n, i) => n !== seen![i])) {
      seen = subset;
      inner.initialize?.(subset, random);
    }
    inner(alpha);
  }) as F;
  force.initialize = (list: GNode[], r: () => number) => {
    nodes = list;
    random = r ?? Math.random;
    seen = null;
  };
  return force;
}

/** How strongly two topics interact, by what they share. */
export function coupling(a: Pick<GNode, 'clusterId' | 'domainId'>, b: Pick<GNode, 'clusterId' | 'domainId'>): number {
  return a.clusterId === b.clusterId ? COUPLING.topic : a.domainId === b.domainId ? COUPLING.cluster : COUPLING.domain;
}

/** Repulsion between nearby topics, scaled by `coupling`. A grid keeps it to neighbours, so it stays cheap for a thousand topics. */
export function levelCharge(strength = 34, near: Near = () => null) {
  let nodes: GNode[] = [];
  const force = (alpha: number) => {
    const at = near();
    const grid = new Map<number, GNode[]>();
    const cell = (v: number) => Math.floor(v / REACH);
    const key = (cx: number, cy: number) => cx * 73856093 + cy * 19349663;
    for (const n of nodes) {
      const k = key(cell(n.x ?? 0), cell(n.y ?? 0));
      const list = grid.get(k);
      if (list) list.push(n);
      else grid.set(k, [n]);
    }
    for (const a of nodes) {
      // S-252: every topic still pushes, but only those near a drag are pushed.
      if (!awake(a, at)) continue;
      const ax = a.x ?? 0;
      const ay = a.y ?? 0;
      const cx = cell(ax);
      const cy = cell(ay);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          for (const b of grid.get(key(gx, gy)) ?? []) {
            if (a === b) continue;
            let dx = ax - (b.x ?? 0);
            let dy = ay - (b.y ?? 0);
            let d2 = dx * dx + dy * dy;
            if (d2 > REACH * REACH) continue;
            if (d2 < 1) {
              // Two topics on one spot: nudge them apart in a fixed direction each.
              dx = a.phase - 0.5 || 0.1;
              dy = b.phase - 0.5 || 0.1;
              d2 = 1;
            }
            const push = (strength * coupling(a, b) * alpha) / d2;
            a.vx = (a.vx ?? 0) + dx * push;
            a.vy = (a.vy ?? 0) + dy * push;
          }
        }
      }
    }
  };
  force.initialize = (list: GNode[]) => {
    nodes = list;
  };
  return force;
}

/** How long a topic that was let go of springs back softly, in ms (S-188). */
export const SOFT_RETURN_MS = 1800;

/**
 * S-211: a deadband on motion, run after every other force. A topic whose net push is below `floor` (map units per
 * tick) stays exactly where it is, so moving one thing never sets the rest of the map trembling, and the relief
 * under still topics is not redrawn. `near` (when given) is where something is being moved, or was last let go
 * of: S-252, only topics within `reach` of it move at all; everything further away stays exactly still.
 */
export function calm(floor = 0.02, near: Near = () => null) {
  let nodes: GNode[] = [];
  const force = () => {
    const at = near();
    for (const n of nodes) {
      const v = Math.abs(n.vx ?? 0) + Math.abs(n.vy ?? 0);
      if (v === 0) continue;
      if (v < floor || !awake(n, at)) {
        n.vx = 0;
        n.vy = 0;
      }
    }
  };
  force.initialize = (list: GNode[]) => {
    nodes = list;
  };
  return force;
}

/**
 * Keeps every topic inside its cluster's region: a gentle pull to the centre
 * and a firm push back from the edge. S-188: a topic that shares lines with
 * other clusters is pulled to the side of its region that faces them, so it
 * sits between; one just let go of comes back slowly and smoothly.
 */
export function regionForce(near: Near = () => null) {
  let nodes: GNode[] = [];
  const force = (alpha: number) => {
    const now = performance.now();
    const at = near();
    for (const n of nodes) {
      if (!awake(n, at)) continue;
      const limit = n.region.r - n.radius - 8;
      let tx = n.region.x;
      let ty = n.region.y;
      if (n.rest) {
        // S-223: a topic with a place of its own goes back there, not to the middle.
        const k = Math.min(1, Math.max(0, limit) / (Math.hypot(n.rest.dx, n.rest.dy) || 1));
        tx += n.rest.dx * k;
        ty += n.rest.dy * k;
      } else if (n.ties.length > 0) {
        let lx = 0;
        let ly = 0;
        for (const t of n.ties) {
          const d = Math.hypot(t.x - n.region.x, t.y - n.region.y) || 1;
          lx += (t.x - n.region.x) / d;
          ly += (t.y - n.region.y) / d;
        }
        const len = Math.hypot(lx, ly);
        if (len > 0) {
          tx += (lx / len) * limit * 0.45;
          ty += (ly / len) * limit * 0.45;
        }
      }
      const dx = (n.x ?? 0) - tx;
      const dy = (n.y ?? 0) - ty;
      n.vx = (n.vx ?? 0) - dx * 0.05 * alpha;
      n.vy = (n.vy ?? 0) - dy * 0.05 * alpha;
      const ex = (n.x ?? 0) - n.region.x;
      const ey = (n.y ?? 0) - n.region.y;
      const distance = Math.hypot(ex, ey);
      if (distance > limit && distance > 0) {
        const soft = n.releasedAt !== undefined && now - n.releasedAt < SOFT_RETURN_MS;
        if (!soft) n.releasedAt = undefined;
        // S-211: a small point comes home a little quicker than it did (0.022).
        const over = ((distance - limit) / distance) * (soft ? 0.032 : 0.5);
        n.vx -= ex * over;
        n.vy -= ey * over;
      }
    }
  };
  force.initialize = (list: GNode[]) => {
    nodes = list;
  };
  return force;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * A slow, eased move of the camera (S-135): position and zoom travel together
 * on one curve, zoom in equal ratios, so a click on a topic glides to it.
 * `apply` is called every frame; the returned function stops the flight.
 */
export function flyCamera(from: { x: number; y: number; k: number }, to: { x: number; y: number; k: number }, ms: number, apply: (x: number, y: number, k: number) => void): () => void {
  if (ms <= 0) {
    apply(to.x, to.y, to.k);
    return () => {};
  }
  let frame = 0;
  const start = performance.now();
  const tick = (now: number) => {
    const t = Math.min(1, (now - start) / ms);
    const e = ease(t);
    const k = from.k * (to.k / from.k) ** e;
    // Move in screen terms: the point under the centre slides evenly even while the zoom changes.
    apply(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e, k);
    if (t < 1) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

/**
 * S-188, S-223: the room kept between clusters of one domain and between domains; how far a domain may
 * stray from its nearest neighbour; how far a cluster may stand from its nearest sibling before it is
 * drawn back (`slack`: a move shorter than that counts as it is).
 */
export const GROUP = { clusterGap: 46, domainGap: 90, reach: 260, slack: 110 };

/** S-223: while a group is held, what it touches is nudged aside by this share of the overlap per step... */
const NUDGE = 0.06;
/** ...and everything pushed comes back to where it was by this share of the way per step. */
const RETURN = 0.05;
/** While a group passes, nothing is nudged further than this share of its own radius from its place. */
const NUDGE_MAX = 0.4;

/** S-211: how readily a group follows the pointer, 0..1 per frame: a small cluster keeps up, a whole domain trails and glides. */
export const followRate = (topics: number): number => Math.max(0.09, Math.min(0.42, 0.5 / (1 + topics / 34)));

export interface GroupMove {
  region: GRegion;
  dx: number;
  dy: number;
}

export interface GroupOptions {
  /** Clusters in the hand: they never move here. */
  held: Set<string>;
  /** Clusters that act: the ones moved and those they pushed. */
  active: Set<string>;
  /** Where each pushed cluster was before anything pushed it; filled in here the first time one moves. */
  origin?: Map<string, { x: number; y: number }>;
  /** Only clusters of one domain part (used once on load, to give cramped clusters their room). */
  within?: boolean;
}

/**
 * One step of the physics between groups while a cluster or domain is held (S-188, S-223), run every frame.
 * It passes through what it meets: whatever it touches is nudged aside softly (cluster by cluster, about half
 * the overlap at most) and drifts back once it has passed. S-252: only by the group in the hand; what it
 * nudges nudges nothing in turn. Once let go, `planDrop` decides where everything ends (S-258).
 * With `within` (on load), cramped clusters of one domain ease apart. Returns the moves, so the caller
 * carries each cluster's topics.
 */
export function groupStep(regions: GRegion[], options: GroupOptions): GroupMove[] {
  const { held, active, origin = new Map(), within = false } = options;
  const holding = held.size > 0;
  const moves = new Map<GRegion, GroupMove>();
  const move = (r: GRegion, dx: number, dy: number) => {
    if (held.has(r.id)) return;
    if (!origin.has(r.id)) origin.set(r.id, { x: r.x, y: r.y });
    const m = moves.get(r) ?? { region: r, dx: 0, dy: 0 };
    m.dx += dx;
    m.dy += dy;
    moves.set(r, m);
  };
  for (const a of regions) {
    if (!active.has(a.id)) continue;
    for (const b of regions) {
      if (a === b || (active.has(b.id) && b.id < a.id)) continue;
      if (!holding && (!within || a.domainId !== b.domainId)) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dist = Math.hypot(dx, dy);
      if (dist < 0.01) {
        dx = 1;
        dy = 0;
        dist = 1;
      }
      const ux = dx / dist;
      const uy = dy / dist;
      if (holding) {
        const ha = held.has(a.id);
        const hb = held.has(b.id);
        if (ha === hb) continue;
        const over = a.r + b.r - dist;
        if (over <= 0) continue;
        const nudge = Math.min(over, 40) * NUDGE;
        if (ha) move(b, ux * nudge, uy * nudge);
        else move(a, -ux * nudge, -uy * nudge);
        continue;
      }
      const over = a.r + b.r + GROUP.clusterGap - dist;
      if (over <= 0) continue;
      const shove = Math.min(over, 60) * 0.085;
      move(b, (ux * shove) / 2, (uy * shove) / 2);
      move(a, (-ux * shove) / 2, (-uy * shove) / 2);
    }
  }
  if (holding) {
    // What was nudged comes back towards where it was once the group has passed...
    for (const r of regions) {
      if (!active.has(r.id) || held.has(r.id)) continue;
      const home = origin.get(r.id);
      if (!home) continue;
      const m = moves.get(r);
      let sx = (home.x - r.x - (m?.dx ?? 0)) * RETURN;
      let sy = (home.y - r.y - (m?.dy ?? 0)) * RETURN;
      const len = Math.hypot(sx, sy);
      if (len < 0.01) continue;
      if (len > 8) {
        sx *= 8 / len;
        sy *= 8 / len;
      }
      move(r, sx, sy);
    }
    // ...and however long the held group lingers, what it meets stays near its place.
    for (const m of moves.values()) {
      const home = origin.get(m.region.id);
      if (!home) continue;
      const ox = m.region.x + m.dx - home.x;
      const oy = m.region.y + m.dy - home.y;
      const off = Math.hypot(ox, oy);
      const max = Math.min(28, m.region.r * NUDGE_MAX);
      if (off > max) {
        m.dx -= ox * (1 - max / off);
        m.dy -= oy * (1 - max / off);
      }
    }
  }
  return [...moves.values()].filter((m) => Math.abs(m.dx) + Math.abs(m.dy) > 0.001);
}

/** S-258: once a group is put down, what it landed on gives way by up to this many map units... */
const GIVE = 60;
/** ...or this share of a deeper overlap; the group put down takes the rest, so the map as a whole does not drift. */
const GIVE_SHARE = 0.35;

type Point = { x: number; y: number };

export interface DropOptions {
  /** The clusters just put down (one cluster or a whole domain): they keep where they were put as far as they can. */
  dropped: Set<string>;
  /** Clusters that do not move here at all (a group springing back to its spot). */
  fixed?: Set<string>;
  /** Where the fixed ones will stand, if not where they are now. */
  at?: Map<string, Point>;
  /** Where clusters nudged aside while the group was carried came from: they go back there, as far as there is room. */
  origin?: Map<string, Point>;
  /** How the group put down travelled: landed deep inside something, the two part along it (the group backs out the way it came). */
  came?: Point;
}

/**
 * S-258: where every cluster ends after a drop, solved at once on a copy (positions by id, only those that move).
 * Overlaps (gaps included) are taken apart pair by pair along the line between the two bodies' centres, until none
 * is left. A body is the group put down, a cluster, or (when a whole domain was put down, against another domain)
 * that whole domain, so domains part whole and never interleave. What the group landed on gives way (`GIVE`);
 * a deeper overlap is shared and the group put down takes the larger part, backing out the way it came. What a
 * pushed body runs into shares the overlap with it (a chain that fades, pressing back on the group put down).
 * Only an overlap that a move made counts: two clusters that stood close before keep standing so, and nothing
 * that never overlaps anything moves at all.
 */
export function solveDrop(regions: GRegion[], domains: GDomain[], options: DropOptions): Map<string, Point> {
  const { dropped, fixed = new Set<string>(), at = new Map<string, Point>(), origin = new Map<string, Point>(), came } = options;
  const R = regions.length;
  const x = new Float64Array(R);
  const y = new Float64Array(R);
  const drop = regions.map((r) => dropped.has(r.id));
  const firm = regions.map((r) => fixed.has(r.id));
  regions.forEach((r, i) => {
    const p = at.get(r.id) ?? (drop[i] || firm[i] ? undefined : origin.get(r.id));
    x[i] = p?.x ?? r.x;
    y[i] = p?.y ?? r.y;
  });
  const whole = dropped.size > 0 && domains.some((d) => d.regions.length > 0 && d.regions.every((r) => dropped.has(r.id)));
  /** The distance each pair must keep: the full gap from the group put down, otherwise no less than they had. */
  const need = new Float64Array(R * R);
  for (let i = 0; i < R; i++) {
    for (let j = i + 1; j < R; j++) {
      const a = regions[i]!;
      const b = regions[j]!;
      const full = a.r + b.r + (a.domainId === b.domainId ? GROUP.clusterGap : GROUP.domainGap);
      need[i * R + j] = need[j * R + i] = drop[i] || drop[j] ? full : Math.min(full, Math.hypot(x[i]! - x[j]!, y[i]! - y[j]!));
    }
  }
  // Bodies by number: 0 the group put down, 1 + i a cluster, 1 + R + k a whole domain (`whole` only).
  const domainOf = new Map(domains.map((d, k) => [d.id, k]));
  const own = regions.map((_, i) => (drop[i] ? 0 : 1 + i));
  const across = regions.map((r, i) => (drop[i] ? 0 : whole && !firm[i] ? 1 + R + (domainOf.get(r.domainId) ?? 0) : 1 + i));
  const members = new Map<number, number[]>();
  regions.forEach((_, i) => {
    for (const k of new Set([own[i]!, across[i]!])) {
      const list = members.get(k);
      if (list) list.push(i);
      else members.set(k, [i]);
    }
  });
  /** Clusters that moved (or were put down): only pairs with one of them can overlap anew. */
  const touched = regions.map((r, i) => drop[i] || x[i] !== r.x || y[i] !== r.y);
  const shift = (list: number[], dx: number, dy: number) => {
    for (const i of list) {
      x[i] = x[i]! + dx;
      y[i] = y[i]! + dy;
      touched[i] = true;
    }
  };
  const centre = (list: number[]): Point => {
    let cx = 0;
    let cy = 0;
    let w = 0;
    for (const i of list) {
      const c = regions[i]!.count || 1;
      cx += x[i]! * c;
      cy += y[i]! * c;
      w += c;
    }
    return { x: cx / (w || 1), y: cy / (w || 1) };
  };
  const extent = (list: number[], c: Point) => Math.max(0, ...list.map((i) => Math.hypot(x[i]! - c.x, y[i]! - c.y) + regions[i]!.r));
  const group = members.get(0) ?? [];
  /** How deep the group put down presses into the rest. */
  const pressure = () => {
    let sum = 0;
    for (const i of group) for (let j = 0; j < R; j++) if (!drop[j]) sum += Math.max(0, need[i * R + j]! - Math.hypot(x[i]! - x[j]!, y[i]! - y[j]!));
    return sum;
  };

  // 1. A group put down well apart is drawn back, as far as that presses into nothing: a cluster to `slack` from its
  // nearest sibling, a whole domain to `reach` from its nearest neighbour.
  let pull: Point | null = null;
  if (whole) {
    const c = centre(group);
    const r = extent(group, c);
    let best = Infinity;
    for (const d of domains) {
      const list = regions.flatMap((q, i) => (q.domainId === d.id && !drop[i] ? [i] : []));
      if (list.length === 0) continue;
      const o = centre(list);
      const dist = Math.hypot(o.x - c.x, o.y - c.y) || 1;
      const gap = dist - r - extent(list, o);
      if (gap < best) {
        best = gap;
        pull = gap > GROUP.reach ? { x: ((o.x - c.x) / dist) * (gap - GROUP.reach), y: ((o.y - c.y) / dist) * (gap - GROUP.reach) } : null;
      }
    }
  } else if (group.length === 1) {
    const a = group[0]!;
    let best = Infinity;
    for (let b = 0; b < R; b++) {
      if (b === a || regions[b]!.domainId !== regions[a]!.domainId) continue;
      const dist = Math.hypot(x[b]! - x[a]!, y[b]! - y[a]!) || 1;
      const gap = dist - regions[a]!.r - regions[b]!.r - GROUP.clusterGap;
      if (gap < best) {
        best = gap;
        pull = gap > GROUP.slack ? { x: ((x[b]! - x[a]!) / dist) * (gap - GROUP.slack), y: ((y[b]! - y[a]!) / dist) * (gap - GROUP.slack) } : null;
      }
    }
  }
  if (pull) {
    const before = pressure();
    for (let k = 1; k > 0.1; k /= 2) {
      shift(group, pull.x * k, pull.y * k);
      if (pressure() <= before + 1e-6) break;
      shift(group, -pull.x * k, -pull.y * k);
    }
  }

  // 2. Overlaps part, body by body, until none is left.
  const EPS = 0.05;
  const moving = came && Math.hypot(came.x, came.y) > 0.01 ? came : null;
  const part = (ka: number, kb: number) => {
    const A = members.get(ka)!;
    const B = members.get(kb)!;
    const ca = centre(A);
    const cb = centre(B);
    let ux = cb.x - ca.x;
    let uy = cb.y - ca.y;
    let len = Math.hypot(ux, uy);
    if (len < 1 || (ka === 0 && moving && len < 0.5 * Math.min(extent(A, ca), extent(B, cb)))) {
      // Landed deep inside: what it landed on gives way the way the group travelled, and the group backs out the way
      // it came, where there is room since it just left it.
      ux = moving?.x ?? 1;
      uy = moving?.y ?? 0;
      len = Math.hypot(ux, uy);
    }
    ux /= len;
    uy /= len;
    let t = 0;
    for (const a of A) {
      for (const b of B) {
        const n = need[a * R + b]!;
        const dx = x[b]! - x[a]!;
        const dy = y[b]! - y[a]!;
        const d2 = dx * dx + dy * dy;
        if (d2 >= (n - EPS) ** 2) continue;
        // How far B must travel along u, away from A, for this pair to stand `n` apart (and a hair more).
        const p = dx * ux + dy * uy;
        const want = n + 0.25;
        t = Math.max(t, -p + Math.sqrt(Math.max(0, p * p - d2 + want * want)));
      }
    }
    if (t <= 0) return;
    const fa = A.some((i) => firm[i]);
    const fb = B.some((i) => firm[i]);
    const wb = fa ? 1 : fb ? 0 : ka === 0 ? Math.min(t, Math.max(GIVE, GIVE_SHARE * t)) / t : 0.5;
    shift(B, ux * t * wb, uy * t * wb);
    shift(A, -ux * t * (1 - wb), -uy * t * (1 - wb));
  };
  const span = 2 + R + domains.length;
  for (let sweep = 0; sweep < 400; sweep++) {
    const pairs = new Map<number, [number, number]>();
    for (let i = 0; i < R; i++) {
      if (!touched[i]) continue;
      for (let j = 0; j < R; j++) {
        if (j === i || (touched[j] && j < i)) continue;
        const same = regions[i]!.domainId === regions[j]!.domainId;
        const ka = same ? own[i]! : across[i]!;
        const kb = same ? own[j]! : across[j]!;
        if (ka === kb || (firm[i] && firm[j])) continue;
        const n = need[i * R + j]! - EPS;
        const dx = x[j]! - x[i]!;
        const dy = y[j]! - y[i]!;
        if (dx * dx + dy * dy >= n * n) continue;
        // The group put down (body 0) is always the first of its pair: the one others are pushed away from.
        const k1 = Math.min(ka, kb);
        const k2 = Math.max(ka, kb);
        pairs.set(k1 * span + k2, [k1, k2]);
      }
    }
    if (pairs.size === 0) break;
    for (const [k1, k2] of pairs.values()) part(k1, k2);
  }

  const moved = new Map<string, Point>();
  regions.forEach((r, i) => {
    if (!firm[i] && Math.hypot(x[i]! - r.x, y[i]! - r.y) > 0.01) moved.set(r.id, { x: x[i]!, y: y[i]! });
  });
  return moved;
}

/** S-258: a drop, planned: every cluster and topic that moves, from where it is to where it ends. */
export interface DropPlan {
  regions: { region: GRegion; fromX: number; fromY: number; x: number; y: number }[];
  nodes: { node: GNode; fromX: number; fromY: number; x: number; y: number }[];
  /** How long the slide takes, in ms. */
  ms: number;
}

/**
 * S-258: what happens once a group is put down. The clusters `solveDrop` moves carry their topics whole; a dot
 * that would land on another steps aside (and only such a dot). Everything else keeps its exact place.
 */
export function planDrop(regions: GRegion[], domains: GDomain[], nodes: GNode[], options: DropOptions): DropPlan {
  const targets = solveDrop(regions, domains, options);
  const free = new Set([...targets.keys(), ...options.dropped]);
  const placed = (r: GRegion) => targets.get(r.id) ?? options.at?.get(r.id) ?? { x: r.x, y: r.y };
  // Clusters that end close enough for their dots to meet (with the gaps kept, only where the solve could not finish).
  const close = new Set<string>();
  for (const r of regions) {
    if (!free.has(r.id)) continue;
    for (const q of regions) {
      if (q === r || Math.hypot(placed(r).x - placed(q).x, placed(r).y - placed(q).y) >= r.r + q.r + 12) continue;
      close.add(r.id);
      close.add(q.id);
    }
  }
  const regionOf = new Map(regions.map((r) => [r.id, r]));
  type Copy = { id: string; x: number; y: number; radius: number; phase: number; node: GNode };
  const copies: Copy[] = nodes
    .filter((n) => free.has(n.clusterId) || close.has(n.clusterId))
    .map((n) => {
      const r = regionOf.get(n.clusterId)!;
      const to = placed(r);
      return { id: n.id, x: (n.x ?? 0) + to.x - r.x, y: (n.y ?? 0) + to.y - r.y, radius: n.radius, phase: n.phase, node: n };
    });
  const crowded = copies.filter((c) => close.has(c.node.clusterId)) as unknown as GNode[];
  const still = (c: GNode) => (c as unknown as Copy).node.pinned || !free.has((c as unknown as Copy).node.clusterId);
  if (crowded.length > 0) for (let i = 0; i < 80; i++) if (separateTopics(crowded, 0.5, still) < 0.01) break;
  const plan: DropPlan = { regions: [], nodes: [], ms: 0 };
  let far = 0;
  for (const r of regions) {
    const t = targets.get(r.id);
    if (!t) continue;
    plan.regions.push({ region: r, fromX: r.x, fromY: r.y, x: t.x, y: t.y });
    far = Math.max(far, Math.hypot(t.x - r.x, t.y - r.y));
  }
  for (const c of copies) {
    const n = c.node;
    if (!free.has(n.clusterId) || (c.x === n.x && c.y === n.y)) continue;
    plan.nodes.push({ node: n, fromX: n.x ?? 0, fromY: n.y ?? 0, x: c.x, y: c.y });
    far = Math.max(far, Math.hypot(c.x - (n.x ?? 0), c.y - (n.y ?? 0)));
  }
  // Calm and unhurried, a little longer for a longer way: about half a second to 0.9 s.
  plan.ms = Math.min(900, Math.max(450, 400 + far * 1.5));
  return plan;
}

/** S-258: puts everything in a drop's plan where it is at `t` (0..1) of the slide: one eased, straight move each, never past its end. */
export function slideTo(plan: DropPlan, t: number): void {
  const e = ease(Math.max(0, Math.min(1, t)));
  for (const m of plan.regions) {
    m.region.x = m.fromX + (m.x - m.fromX) * e;
    m.region.y = m.fromY + (m.y - m.fromY) * e;
    m.region.moved = true;
  }
  for (const m of plan.nodes) {
    const n = m.node;
    n.x = m.fromX + (m.x - m.fromX) * e;
    n.y = m.fromY + (m.y - m.fromY) * e;
    n.vx = 0;
    n.vy = 0;
    if (n.fx !== undefined) n.fx = n.x;
    if (n.fy !== undefined) n.fy = n.y;
  }
}

/** S-223: room kept between two topics' dots, beyond their radii. */
export const TOPIC_PAD = 2.5;

/**
 * S-223: topics are bodies too: two dots never sit on each other. Soft: each step resolves `share` of every
 * overlap, split between the two (all of it on the free one when the other is `still`: held or pinned).
 * A grid keeps it to neighbours. Returns how far topics moved in all.
 */
export function separateTopics(nodes: GNode[], share = 0.5, still: (n: GNode) => boolean = () => false): number {
  const CELL_SIZE = 24;
  const grid = new Map<number, GNode[]>();
  const key = (cx: number, cy: number) => cx * 73856093 + cy * 19349663;
  for (const n of nodes) {
    const k = key(Math.floor((n.x ?? 0) / CELL_SIZE), Math.floor((n.y ?? 0) / CELL_SIZE));
    const list = grid.get(k);
    if (list) list.push(n);
    else grid.set(k, [n]);
  }
  let motion = 0;
  for (const a of nodes) {
    const cx = Math.floor((a.x ?? 0) / CELL_SIZE);
    const cy = Math.floor((a.y ?? 0) / CELL_SIZE);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const b of grid.get(key(gx, gy)) ?? []) {
          if (b.id <= a.id) continue;
          let dx = (b.x ?? 0) - (a.x ?? 0);
          let dy = (b.y ?? 0) - (a.y ?? 0);
          let d = Math.hypot(dx, dy);
          const min = a.radius + b.radius + TOPIC_PAD;
          if (d >= min) continue;
          if (d < 0.01) {
            dx = a.phase - b.phase || 0.1;
            dy = 0.5 - a.phase || 0.1;
            d = Math.hypot(dx, dy);
          }
          const sa = still(a);
          const sb = still(b);
          if (sa && sb) continue;
          // Against a dot that cannot move (in the hand, pinned), the free one clears it at once.
          const over = (min - d) * (sa || sb ? 1 : share);
          const wa = sa ? 0 : sb ? 1 : 0.5;
          const wb = 1 - wa;
          const ux = dx / d;
          const uy = dy / d;
          a.x = (a.x ?? 0) - ux * over * wa;
          a.y = (a.y ?? 0) - uy * over * wa;
          b.x = (b.x ?? 0) + ux * over * wb;
          b.y = (b.y ?? 0) + uy * over * wb;
          motion += over;
        }
      }
    }
  }
  return motion;
}

/** S-223: where a topic rests now, as an offset from its cluster's centre, kept inside the cluster. */
export function restOf(n: GNode): { dx: number; dy: number } {
  const dx = (n.x ?? 0) - n.region.x;
  const dy = (n.y ?? 0) - n.region.y;
  const limit = Math.max(0, n.region.r - n.radius - 8);
  const k = Math.min(1, limit / (Math.hypot(dx, dy) || 1));
  return { dx: dx * k, dy: dy * k };
}

/** S-223: topics pushed off their place drift back to it (`rest`), `rate` of the way each step. Returns how far they moved. */
export function restoreTopics(nodes: GNode[], rate = 0.12, still: (n: GNode) => boolean = () => false): number {
  let motion = 0;
  for (const n of nodes) {
    if (!n.rest || still(n)) continue;
    const dx = (n.region.x + n.rest.dx - (n.x ?? 0)) * rate;
    const dy = (n.region.y + n.rest.dy - (n.y ?? 0)) * rate;
    if (Math.abs(dx) + Math.abs(dy) < 0.005) continue;
    n.x = (n.x ?? 0) + dx;
    n.y = (n.y ?? 0) + dy;
    motion += Math.abs(dx) + Math.abs(dy);
  }
  return motion;
}
