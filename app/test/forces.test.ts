import { describe, expect, it } from 'vitest';
import { GROUP, groupStep, planDrop, regionForce, restOf, restoreTopics, separateTopics, slideTo, solveDrop, TOPIC_PAD, type DropOptions, type DropPlan, type GroupOptions } from '../src/graph/forces';
import { strayed, type GDomain, type GNode, type GraphModel, type GRegion } from '../src/graph/model';

// S-223: the four drag behaviours, on small made-up maps.

const region = (id: string, domainId: string, x: number, y: number, r = 40): GRegion =>
  ({ id, name: id, domainId, x, y, r, count: 6, avgLevel: 0, ready: 0, gaps: 0, bestRank: null, moved: false }) as GRegion;
const domainOf = (id: string, regions: GRegion[]): GDomain => ({ id, name: id, regions, count: regions.length * 6, known: 0 }) as unknown as GDomain;
const node = (id: string, r: GRegion, x: number, y: number, radius = 4): GNode =>
  ({ id, clusterId: r.id, domainId: r.domainId, region: r, x, y, vx: 0, vy: 0, radius, ties: [], phase: (id.length % 7) / 7, pinned: false }) as unknown as GNode;
const at = (r: GRegion) => ({ x: r.x, y: r.y });
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** Runs `frames` steps of the group physics while a group is held, carrying each move out, as the map does every frame. */
function run(regions: GRegion[], options: GroupOptions, frames: number, each?: (frame: number) => void) {
  for (let i = 0; i < frames; i++) {
    each?.(i);
    for (const m of groupStep(regions, options)) {
      m.region.x += m.dx;
      m.region.y += m.dy;
      options.active.add(m.region.id);
    }
  }
}

/** Puts a group down: solves where everything ends and carries out the whole slide, frame by frame at 60 fps. */
function drop(regions: GRegion[], domains: GDomain[], options: DropOptions, nodes: GNode[] = []) {
  const plan = planDrop(regions, domains, nodes, options);
  const frames = Math.ceil(plan.ms / (1000 / 60));
  const path: { x: number; y: number }[][] = [];
  const bodies = [...plan.regions.map((m) => m.region), ...plan.nodes.map((m) => m.node)] as { x?: number; y?: number }[];
  for (let i = 0; i <= frames; i++) {
    slideTo(plan, (i * 1000) / 60 / plan.ms);
    path.push(bodies.map((b) => ({ x: b.x!, y: b.y! })));
  }
  return { plan, frames, path };
}

/** Math: four clusters in a row, room between them; CS: three further right. */
function twoDomains() {
  const step = 2 * 40 + GROUP.clusterGap + 4;
  const math = [0, 1, 2, 3].map((i) => region(`m${i}`, 'math', i * step, 0));
  const csX = 3 * step + 2 * 40 + GROUP.domainGap + 40;
  const cs = [0, 1, 2].map((i) => region(`c${i}`, 'cs', csX + i * step, 0));
  return { math, cs, regions: [...math, ...cs], domains: [domainOf('math', math), domainOf('cs', cs)] };
}

describe('S-223 drag physics', () => {
  it('1. a short drag counts: a cluster put down a little apart stays there', () => {
    const { math, regions, domains } = twoDomains();
    const topology = math[0]!;
    topology.y += 70; // a short move away from the rest of Math
    const model = { regions, domains } as unknown as GraphModel;
    expect(strayed(model, [topology])).toBe(false);
    const dropped = at(topology);
    drop(regions, domains, { dropped: new Set([topology.id]) });
    expect(dist(at(topology), dropped)).toBeLessThan(1);

    // A topic put down a little off its spot inside its cluster stays there too.
    const t = node('t', math[1]!, math[1]!.x + 18, math[1]!.y - 10);
    t.rest = restOf(t);
    const force = regionForce();
    force.initialize([t]);
    for (let i = 0; i < 300; i++) {
      force(0.3);
      t.x! += t.vx!;
      t.y! += t.vy!;
      t.vx! *= 0.55;
      t.vy! *= 0.55;
    }
    expect(dist({ x: t.x!, y: t.y! }, { x: math[1]!.x + 18, y: math[1]!.y - 10 })).toBeLessThan(1);
  });

  it('2. no collapse: a cluster dropped in the middle of its domain only makes its neighbours give way', () => {
    // A ring of six clusters around an empty middle, one cluster further out.
    const ring = Array.from({ length: 6 }, (_, i) => region(`r${i}`, 'math', Math.cos((i * Math.PI) / 3) * 150, Math.sin((i * Math.PI) / 3) * 150));
    const far = region('far', 'math', 420, 0);
    const dropped = region('drop', 'math', 0, 0, 70);
    const regions = [...ring, far, dropped];
    const domains = [domainOf('math', regions)];
    const before = new Map(regions.map((r) => [r.id, at(r)]));
    drop(regions, domains, { dropped: new Set([dropped.id]) });

    // It stays where it was put; what was far from it did not move at all.
    expect(dist(at(dropped), before.get('drop')!)).toBeLessThan(0.5);
    expect(dist(at(far), before.get('far')!)).toBeLessThan(0.5);
    for (const r of ring) {
      // Each neighbour moved away from it, a little, never towards it.
      expect(dist(at(r), at(dropped))).toBeGreaterThanOrEqual(dist(before.get(r.id)!, at(dropped)) - 0.5);
      expect(dist(at(r), before.get(r.id)!)).toBeLessThan(60);
    }
    // Nothing overlaps at rest, the gaps kept.
    for (const a of regions)
      for (const b of regions) if (a !== b) expect(dist(at(a), at(b))).toBeGreaterThan(a.r + b.r + GROUP.clusterGap - 0.1);
  });

  it('3. passing through: a domain carried through another nudges it softly, and it settles back', () => {
    const { math, cs, regions, domains } = twoDomains();
    const origin = new Map(cs.map((r) => [r.id, at(r)]));
    const options: GroupOptions = { held: new Set(math.map((r) => r.id)), active: new Set(math.map((r) => r.id)), origin: new Map() };
    let most = 0;
    // Carry all of Math right through CS, 4 units a frame, and out the other side.
    const travel = cs[2]!.x + 600 - math[0]!.x;
    run(
      regions,
      options,
      Math.ceil(travel / 4),
      () => {
        for (const r of math) r.x += 4;
        for (const r of cs) most = Math.max(most, dist(at(r), origin.get(r.id)!));
      },
    );
    expect(most).toBeGreaterThan(2); // it gave way: not frozen in place
    expect(most).toBeLessThan(40); // softly: not scattered
    // Let go well past CS: CS comes back to where it was.
    drop(regions, domains, { dropped: new Set(math.map((r) => r.id)), origin: options.origin });
    for (const r of cs) expect(dist(at(r), origin.get(r.id)!)).toBeLessThan(1);
  });

  it('4. topics never overlap, and one pushed aside by a passing dot returns to its place', () => {
    const r = region('k', 'math', 0, 0, 80);
    const pile = Array.from({ length: 12 }, (_, i) => node(`n${i}`, r, (i % 3) * 0.5, Math.floor(i / 3) * 0.5, 3 + (i % 4)));
    for (let i = 0; i < 200; i++) separateTopics(pile, 0.5);
    for (const a of pile)
      for (const b of pile) if (a !== b) expect(dist({ x: a.x!, y: a.y! }, { x: b.x!, y: b.y! })).toBeGreaterThan(a.radius + b.radius);

    const resting = node('rest', r, 20, 0);
    resting.rest = restOf(resting);
    const passing = node('pass', r, -30, 0);
    const still = (n: GNode) => n === passing;
    let pushed = 0;
    for (let x = -30; x <= 70; x += 1) {
      passing.x = x;
      restoreTopics([resting], 0.12, still);
      separateTopics([resting, passing], 0.5, still);
      const gapNow = dist({ x: resting.x!, y: resting.y! }, { x: passing.x, y: passing.y! }) - resting.radius - passing.radius;
      expect(gapNow).toBeGreaterThan(0);
      pushed = Math.max(pushed, dist({ x: resting.x!, y: resting.y! }, { x: 20, y: 0 }));
    }
    expect(pushed).toBeGreaterThan(2);
    for (let i = 0; i < 120; i++) restoreTopics([resting], 0.12);
    expect(dist({ x: resting.x!, y: resting.y! }, { x: 20, y: 0 })).toBeLessThan(0.1);
  });
});

// S-258: whatever is dropped where, overlaps part in one calm slide, and what was not in the way does not move at all.

/** A domain of clusters on a grid of `cols` columns, each with a ring of six topics; the grid's top-left at (x, y). */
function grid(id: string, n: number, cols: number, x: number, y: number, r = 44) {
  const step = 2 * r + GROUP.clusterGap + 6;
  const regions = Array.from({ length: n }, (_, i) => region(`${id}${i}`, id, x + (i % cols) * step, y + Math.floor(i / cols) * step, r));
  const nodes = regions.flatMap((q) => Array.from({ length: 6 }, (_, k) => node(`${q.id}-t${k}`, q, q.x + Math.cos(k) * 20, q.y + Math.sin(k) * 20, 4)));
  return { regions, nodes, domain: domainOf(id, regions) };
}

/** Math (2x2) in the middle, CS (3x2) to its left, AI just above CS, Life far off to the right. */
function atlas() {
  const math = grid('math', 4, 2, 0, 0);
  const cs = grid('cs', 6, 3, -700, 0);
  const ai = grid('ai', 3, 3, -700, -380);
  const life = grid('life', 4, 2, 1600, 0);
  const all = [math, cs, ai, life];
  return { math, cs, ai, life, regions: all.flatMap((d) => d.regions), nodes: all.flatMap((d) => d.nodes), domains: all.map((d) => d.domain) };
}
const centreOf = (list: GRegion[]) => ({ x: list.reduce((s, r) => s + r.x, 0) / list.length, y: list.reduce((s, r) => s + r.y, 0) / list.length });
const snapshot = (nodes: GNode[]) => new Map(nodes.map((n) => [n.id, { x: n.x!, y: n.y! }]));
/** Moves a cluster and its topics, as a drag does. */
const carry = (list: GRegion[], nodes: GNode[], dx: number, dy: number) => {
  for (const r of list) {
    r.x += dx;
    r.y += dy;
  }
  for (const n of nodes) {
    if (!list.includes(n.region)) continue;
    n.x! += dx;
    n.y! += dy;
  }
};

/** No two clusters closer than their gap, and no two dots on each other. */
function expectApart(regions: GRegion[], nodes: GNode[]) {
  for (const a of regions)
    for (const b of regions) {
      if (a.id >= b.id) continue;
      const gap = a.domainId === b.domainId ? GROUP.clusterGap : GROUP.domainGap;
      expect(dist(at(a), at(b)), `${a.id} and ${b.id}`).toBeGreaterThanOrEqual(a.r + b.r + gap - 0.1);
    }
  for (const a of nodes)
    for (const b of nodes) if (a.id < b.id) expect(dist({ x: a.x!, y: a.y! }, { x: b.x!, y: b.y! })).toBeGreaterThanOrEqual(a.radius + b.radius + TOPIC_PAD - 0.1);
}

/** Every body in the slide only ever comes nearer its end, never turning back, and the slide is over within a second. */
function expectCalm({ plan, frames, path }: { plan: DropPlan; frames: number; path: { x: number; y: number }[][] }) {
  expect(plan.regions.length).toBeGreaterThan(0);
  expect(plan.ms).toBeLessThanOrEqual(900);
  expect(frames).toBeLessThanOrEqual(55);
  const end = path.at(-1)!;
  let worst = 0;
  for (let i = 1; i < path.length; i++) {
    path[i]!.forEach((p, k) => {
      worst = Math.max(worst, dist(p, end[k]!) - dist(path[i - 1]![k]!, end[k]!));
      if (i > 1) {
        const a = path[i - 2]![k]!;
        const b = path[i - 1]![k]!;
        worst = Math.max(worst, -((b.x - a.x) * (p.x - b.x) + (b.y - a.y) * (p.y - b.y)));
      }
    });
  }
  expect(worst).toBeLessThanOrEqual(1e-9);
}

/** Topics of clusters that never moved are exactly where they were, to the last bit. Returns how many. */
function expectStill(nodes: GNode[], before: Map<string, { x: number; y: number }>, plan: DropPlan, dropped: Set<string>) {
  const involved = new Set([...plan.regions.map((m) => m.region.id), ...dropped]);
  const still = nodes.filter((n) => !involved.has(n.clusterId));
  for (const n of still) expect(Object.is(n.x, before.get(n.id)!.x) && Object.is(n.y, before.get(n.id)!.y), n.id).toBe(true);
  return still.length;
}

describe('S-258 a dropped area separates', () => {
  it('a domain dropped onto the middle of another: domains part whole, calmly, and far topics do not move', () => {
    const { math, cs, life, regions, nodes, domains } = atlas();
    const from = centreOf(math.regions);
    const to = centreOf(cs.regions);
    carry(math.regions, nodes, to.x - from.x, to.y - from.y);
    const shape = (list: GRegion[]) => list.map((r) => ({ x: r.x - list[0]!.x, y: r.y - list[0]!.y }));
    const shapes = [shape(math.regions), shape(cs.regions)];
    const before = snapshot(nodes);
    const dropped = new Set(math.regions.map((r) => r.id));
    const slide = drop(regions, domains, { dropped, came: { x: to.x - from.x, y: to.y - from.y } }, nodes);
    expectApart(regions, nodes);
    expectCalm(slide);
    // Each domain moved as one body, its clusters kept their places to each other: they never interleave.
    [shape(math.regions), shape(cs.regions)].forEach((s, i) => s.forEach((p, k) => expect(dist(p, shapes[i]![k]!)).toBeLessThan(1e-6)));
    // Math took the larger share of a deep overlap, and CS gave way.
    expect(dist(centreOf(math.regions), to)).toBeGreaterThan(dist(centreOf(cs.regions), to));
    expect(dist(centreOf(cs.regions), to)).toBeGreaterThan(30);
    // Life, far away, did not move at all.
    expect(expectStill(nodes, before, slide.plan, dropped)).toBeGreaterThanOrEqual(life.nodes.length);
    for (const r of life.regions) expect(slide.plan.regions.some((m) => m.region === r)).toBe(false);
  });

  it('a cluster dropped inside a cluster of another domain separates, and far topics do not move', () => {
    const { math, cs, life, regions, nodes, domains } = atlas();
    const c = cs.regions[2]!;
    const m = math.regions[1]!;
    const dx = m.x - c.x + 5;
    const dy = m.y - c.y + 3;
    carry([c], nodes, dx, dy);
    const before = snapshot(nodes);
    const dropped = new Set([c.id]);
    const slide = drop(regions, domains, { dropped, came: { x: dx, y: dy } }, nodes);
    expectApart(regions, nodes);
    expectCalm(slide);
    expect(expectStill(nodes, before, slide.plan, dropped)).toBeGreaterThanOrEqual(life.nodes.length);
  });

  it('a cluster dropped inside a sibling of its own domain separates, and far topics do not move', () => {
    const { math, cs, life, regions, nodes, domains } = atlas();
    const c = math.regions[0]!;
    const m = math.regions[3]!;
    const dx = m.x - c.x - 4;
    const dy = m.y - c.y;
    carry([c], nodes, dx, dy);
    const before = snapshot(nodes);
    const dropped = new Set([c.id]);
    const slide = drop(regions, domains, { dropped, came: { x: dx, y: dy } }, nodes);
    expectApart(regions, nodes);
    expectCalm(slide);
    // Only Math's clusters took part: CS and Life kept every topic exactly.
    expect(expectStill(nodes, before, slide.plan, dropped)).toBeGreaterThanOrEqual(cs.nodes.length + life.nodes.length);
    for (const q of slide.plan.regions) expect(q.region.domainId).toBe('math');
  });

  it('nothing in the way: nothing moves at all', () => {
    const { regions, domains } = atlas();
    expect(solveDrop(regions, domains, { dropped: new Set(['math0']) }).size).toBe(0);
    // A whole domain put down far from the rest is drawn back towards them; nothing else moves.
    const back = solveDrop(regions, domains, { dropped: new Set(['math0', 'math1', 'math2', 'math3']) });
    expect([...back.keys()].sort()).toEqual(['math0', 'math1', 'math2', 'math3']);
  });
});
