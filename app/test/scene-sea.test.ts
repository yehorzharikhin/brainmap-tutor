import { describe, expect, it } from 'vitest';
import { groundSource } from '../src/scenes/ground';
import sea from '../src/scenes/sea';
import { AHEAD, blocked, LAND, Planner, planRoute, routePath, type Plan, type PlanApi } from '../src/scenes/sea/routes';

// ADR 0029: Sea, White's animated twin: its contract, and the boats' routes round the islands.

type Island = { x: number; y: number; r: number };
/** Round islands: known land rising from 0 at the coast (radius r) to 2 at the middle, weak ground out to 1.6 r. */
const islands: Island[] = [
  { x: 800, y: 500, r: 180 },
  { x: 1700, y: 900, r: 250 },
  { x: 2400, y: 400, r: 150 },
  { x: 1200, y: 1350, r: 200 },
  { x: 2500, y: 1400, r: 170 },
];
const fieldOf = (list: Island[]) => {
  let version = 0;
  return {
    list,
    bump() { version++; },
    get version() { return version; },
    at(x: number, y: number): [number, number] {
      let l = 0, d = 0;
      for (const i of list) {
        const q = Math.hypot(x - i.x, y - i.y) / i.r;
        l = Math.max(l, 2 * Math.max(0, 1 - q * q));
        d = Math.max(d, q < 1.6 ? 0.6 : 0);
      }
      return [l, d + 1.5 * l];
    },
  };
};
/** A camera on a 1440 x 900 window at half scale, its top-left at (100, -40) in map units. */
const apiOf = (field: ReturnType<typeof fieldOf>): PlanApi => ({
  cam: { origin: { x: 100, y: -40 }, scale: 0.5, width: 1440, height: 900 },
  toMap: (sx, sy) => [100 + sx / 0.5, -40 + sy / 0.5],
  field,
});
const toScreen = (x: number, y: number) => [(x - 100) * 0.5, (y + 40) * 0.5] as const;
const turnBy = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** A whole planner run, counting its slices. */
const plan = (api: PlanApi, seed: number) => {
  const gen = planRoute(api, seed);
  let slices = 0;
  for (;;) {
    const r = gen.next();
    slices++;
    if (r.done) return { plan: r.value, slices };
  }
};

describe('Sea', () => {
  it('keeps to the contract: moving water, the paper boat and two small agents, a tap, a backdrop', () => {
    expect(sea.id).toBe('sea');
    expect(sea.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // The water drifts, the wavelets come and go and the surf breathes: the ground is drawn every frame.
    expect(sea.stillHz).toBeUndefined();
    expect(sea.agents?.map((a) => a.kind)).toEqual(['flyby', 'farboat', 'buoy']);
    const [flyby, farboat, buoy] = sea.agents!;
    // The fly-by's timing is the runtime's; the ground is drawn every frame anyway.
    expect(flyby!.high ?? null).toBeNull();
    expect(flyby!.ground).toBeUndefined();
    // The small ones only on Lively visits, one of each at a time, under the topics.
    for (const k of [farboat!, buoy!]) {
      expect(k.high?.max).toBe(1);
      expect(k.low ?? null).toBeNull();
    }
    expect(typeof sea.tap).toBe('function');
    expect(sea.backdrop?.size).toBeGreaterThan(0);
    expect(sea.pointHalo?.({ bg: '#f4f4f1', surface: '#fbfbf9', ink: '#141416', contour: '#3a3a3c', pencil: '#a3a3a0', accent: '#000', dark: false })).toMatch(/^#/);
    // The owner's step from known to weak ground to the background; nothing boils; no phase scaled by the level
    // (a level change would slide the water): the blots' phase comes eased from JS.
    expect(sea.fragment).toMatch(/terrain\(f\)/);
    expect(sea.fragment).not.toMatch(/uBoil/);
    expect(sea.fragment).not.toMatch(/uTime \* [\d.]+ \* amp/);
    expect(sea.fragment).toMatch(/uBlot/);
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(sea);
    for (const name of ['uWind', 'uDrift', 'uBlot', 'uGust', 'uTap', 'uSea', 'uShallows']) expect(src.match(new RegExp(`uniform \\w+ ${name};`, 'g'))).toHaveLength(1);
    expect(src).toMatch(/^#version 300 es/);
  });
});

describe("Sea's routes", () => {
  const field = fieldOf(islands), api = apiOf(field);
  const plans: Plan[] = [];
  for (let seed = 1; seed <= 24; seed++) {
    const { plan: p } = plan(api, seed);
    if (p) plans.push(p);
  }

  it('a route is found for most views, in many small slices', () => {
    expect(plans.length).toBeGreaterThan(20);
    const { slices } = plan(api, 3);
    expect(slices).toBeGreaterThan(15);
  });

  it('never crosses known land, keeps clear of the islands, and starts and ends past the screen edges', () => {
    for (const p of plans) {
      const c = p.curve;
      for (let n = 0; n <= 2000; n++) {
        const [x, y] = c.point((c.smax * n) / 2000);
        expect(field.at(x, y)[0]).toBeLessThanOrEqual(LAND);
        // Room: at least ~30 px from every coast.
        for (const i of islands) expect((Math.hypot(x - i.x, y - i.y) - i.r) * 0.5).toBeGreaterThan(25);
      }
      const [x0] = toScreen(...c.point(0)), [x1] = toScreen(...c.point(c.smax));
      expect(Math.min(x0, x1)).toBeLessThan(-40);
      expect(Math.max(x0, x1)).toBeGreaterThan(1480);
    }
  }, 30_000); // the planner runs cold here: a few seconds on a busy machine

  it('a boat follows it smoothly: heading continuous, speed easing (never under 0.68 of its cruise), no jump', () => {
    for (const p of plans.slice(0, 8)) {
      const agent = { duration: 40 };
      const path = routePath(agent, 58, { plans: [p] });
      expect(path.plan).toBe(p);
      // Its duration is its route's.
      expect(agent.duration).toBeCloseTo(p.T / 58 + 0.2, 6);
      const n = Math.round(agent.duration * 60);
      let prev = path.at(0), lastSpeed = -1;
      for (let i = 1; i <= n; i++) {
        const q = path.at(i / n);
        if (q.done) break;
        expect(Math.abs(turnBy(prev.angle, q.angle))).toBeLessThan(0.03);
        const speed = (Math.hypot(q.x - prev.x, q.y - prev.y) * 0.5) / (agent.duration / n);
        expect(speed).toBeLessThan(58 * 1.02);
        expect(speed).toBeGreaterThan(58 * 0.66);
        if (lastSpeed >= 0) expect(Math.abs(speed - lastSpeed)).toBeLessThan(0.5);
        lastSpeed = speed;
        prev = q;
      }
    }
  });

  it('a boat without a route waits off screen and sets out when one is ready; the warm-up never takes one', () => {
    const agent = { duration: 40 };
    const path = routePath(agent, 26, { plans: [] });
    expect(path.at(0.3)).toMatchObject({ done: true });
    path.adopt(plans[0]!, 12);
    expect(agent.duration).toBeCloseTo(12 + plans[0]!.T / 26 + 0.2, 6);
    expect(path.at(12 / agent.duration).done).toBe(false);
    const pool = { plans: [plans[1]!] };
    routePath({ duration: 10, warmup: true }, 58, pool);
    expect(pool.plans).toHaveLength(1);
  });

  it('the look-out: land dragged into the way just ahead is seen before the boat reaches it', () => {
    const p = plans[0]!, path = routePath({ duration: 40 }, 58, { plans: [p] }), k = 2;
    const here = path.atD(path.length * 0.4);
    expect(blocked(path, here, k, field)).toBeNull();
    // A small island dropped on the route 80 px ahead (its coast about 60 px ahead): seen, the boat still on water.
    const ahead = path.atD(here.d + 80 * k);
    const moved = fieldOf([...islands, { x: ahead.x, y: ahead.y, r: 20 * k }]);
    expect(moved.at(here.x, here.y)[0]).toBeLessThanOrEqual(LAND);
    expect(blocked(path, here, k, moved)).toBe('ahead');
    // Past the look-out's reach, nothing yet.
    const far = path.atD(here.d + (AHEAD.at(-1)! + 60) * k);
    expect(blocked(path, here, k, fieldOf([...islands, { x: far.x, y: far.y, r: 20 * k }]))).toBeNull();
    // Dropped on the boat from behind (clear ahead): under it.
    const back = path.atD(here.d - 10 * k);
    expect(blocked(path, here, k, fieldOf([...islands, { x: back.x, y: back.y, r: 12 * k }]))).toBe('under');
  });

  it('plans two routes ahead and plans again when the view or the land changes', () => {
    const f = fieldOf(islands), a = apiOf(f), planner = new Planner();
    let seed = 1, now = 0;
    const tick = () => planner.step(a, (now += 1 / 60), () => seed++);
    // Not before the view has settled a moment.
    for (let i = 0; i < 10; i++) tick();
    expect(planner.busy).toBe(false);
    for (let i = 0; i < 4000 && planner.plans.length < 2; i++) tick();
    expect(planner.plans).toHaveLength(2);
    for (let i = 0; i < 50; i++) tick();
    expect(planner.busy).toBe(false);
    // A dragged region changes the land: the routes are thrown away and planned again on the land as it is now,
    // once it has settled.
    f.bump();
    tick();
    expect(planner.plans).toHaveLength(0);
    for (let i = 0; i < 20; i++) tick();
    expect(planner.busy).toBe(true);
  });
});
