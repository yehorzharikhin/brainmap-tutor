import { describe, expect, it } from 'vitest';
import { groundSource } from '../src/scenes/ground';
import space from '../src/scenes/space';
import { arcPath, meteorPath, ROCKET_SPEED, rocketPath, type RouteApi } from '../src/scenes/space/paths';

// ADR 0029: Pencil space, Warm dark's animated twin: its contract, and the routes of its agents.

/** A camera on a 1440 x 900 window at half scale, its top-left at (100, -40) in map units. */
const api: RouteApi = {
  cam: { origin: { x: 100, y: -40 }, scale: 0.5, width: 1440, height: 900, dpr: 1, fit: 0.5 },
  toMap: (sx, sy) => [100 + sx / 0.5, -40 + sy / 0.5],
};
const toScreen = (x: number, y: number) => [(x - 100) * 0.5, (y + 40) * 0.5] as const;
/** The change from one heading to the next, wrapped into -pi..pi. */
const turnBy = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

describe('Pencil space', () => {
  it('keeps to the contract: a still ground, the satellite and two small agents, a tap, a backdrop', () => {
    expect(space.id).toBe('space');
    expect(space.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // The stars are still: the ground is redrawn only on view changes, the satellite's light and a tap.
    expect(space.stillHz).toBe(0);
    expect(space.agents?.map((a) => a.kind)).toEqual(['flyby', 'rocket', 'meteor']);
    const [flyby, rocket, meteor] = space.agents!;
    // The satellite's light is in the ground, so the ground follows it; its timing is the runtime's.
    expect(flyby).toMatchObject({ ground: true, duration: [26, 26] });
    expect(flyby!.high ?? null).toBeNull();
    // The small ones only on Lively visits, one of each at a time, behind the topics (not in the ground).
    for (const k of [rocket!, meteor!]) {
      expect(k.high?.max).toBe(1);
      expect(k.low ?? null).toBeNull();
      expect(k.ground).toBeUndefined();
    }
    expect(typeof space.tap).toBe('function');
    expect(space.backdrop?.size).toBeGreaterThan(0);
    // The owner's step from known to weak ground to the background, and nothing boils.
    expect(space.fragment).toMatch(/terrain\(f\)/);
    expect(space.fragment).not.toMatch(/uBoil|uTime \* /);
  });

  it('known land gets more chalk dust than weak ground, both from terrain(), and more again on each terrace', () => {
    const weak = space.fragment.match(/t\.y \* ([\d.]+) \* mix\(/);
    const known = space.fragment.match(/float known = ([\d.]+) \+ ([\d.]+) \* tr\.x/);
    expect(weak).not.toBeNull();
    expect(known).not.toBeNull();
    expect(Number(known![1])).toBeGreaterThan(Number(weak![1]));
    expect(Number(known![2])).toBeGreaterThan(0.05);
    expect(space.fragment).toMatch(/t\.x \* known/);
  });

  it('draws every unknown topic as a clear chalk speck on a dark halo, as plain paths', () => {
    expect(typeof space.drawSpeck).toBe('function');
    const fills: Array<{ style: string; alpha: number; r: number }> = [];
    let r = 0;
    const ctx = { fillStyle: '', globalAlpha: 1, beginPath() {}, arc(_x: number, _y: number, R: number) { r = R; }, fill() { fills.push({ style: ctx.fillStyle, alpha: ctx.globalAlpha, r }); } };
    space.init?.({ palette: { bg: '#14181d', surface: '#1a1f25', ink: '#f0e8d6', contour: '#e2cfa0', pencil: '#868b90', accent: '#000', dark: true }, set() {} } as never);
    // Known's strength in a dark theme (0.16) at the fit view (half a CSS px per map unit).
    space.drawSpeck!(ctx as unknown as CanvasRenderingContext2D, 0, 0, 1.7, 0.16, '#f0e8d6', 0.5);
    const [halo, dot] = fills;
    expect(halo!.style).toBe('#14181d');
    expect(parseInt(dot!.style.slice(1, 3), 16)).toBeGreaterThan(0xd0);
    expect(dot!.alpha).toBeGreaterThan(0.4);
    expect(dot!.r * 0.5).toBeGreaterThanOrEqual(1.1);
  });

  it("the other screens' stars: a large tile, sparse and irregular, one four-point star only", () => {
    expect(space.backdrop!.size).toBeGreaterThanOrEqual(1024);
    const dots: Array<[number, number, number]> = [];
    let crosses = 0;
    const ctx = {
      fillStyle: '', strokeStyle: '', globalAlpha: 1, lineWidth: 1, lineCap: '',
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() { crosses++; },
      arc(x: number, y: number, r: number) { dots.push([x, y, r]); },
      fill() {},
    };
    space.backdrop!.draw(ctx as unknown as CanvasRenderingContext2D, space.backdrop!.size, { bg: '#14181d', surface: '#1a1f25', ink: '#f0e8d6', contour: '#e2cfa0', pencil: '#868b90', accent: '#000', dark: true });
    expect(crosses).toBe(1);
    expect(dots.length).toBeLessThanOrEqual(16);
    // Each its own size, never close together.
    expect(new Set(dots.map((d) => d[2].toFixed(2))).size).toBeGreaterThan(dots.length / 2);
    for (const a of dots) for (const b of dots) if (a !== b) expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(150);
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(space);
    expect(src.match(/uniform \w+ uTap;/g)).toHaveLength(1);
    expect(src).toMatch(/^#version 300 es/);
  });
});

describe("Pencil space's routes", () => {
  it('the rocket: slow, in and out past the edges, and four in five turn right round', () => {
    let turning = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const agent = { duration: 80 };
      const path = rocketPath(api, seed, agent);
      // Its duration comes from its route.
      expect(agent.duration).toBe(path.seconds);
      expect(path.seconds).toBeGreaterThan(50);
      expect(path.seconds).toBeLessThan(110);
      for (const u of [0, 1]) {
        const p = path.at(u), [x] = toScreen(p.x, p.y);
        expect(x < -60 || x > 1500).toBe(true);
      }
      if (path.turns) turning++;
    }
    expect(turning).toBeGreaterThan(60);
    expect(turning).toBeLessThan(95);
  });

  it('the warm-up plans a rocket without touching the duration', () => {
    const agent = { duration: 80, warmup: true };
    rocketPath(api, 3, agent);
    expect(agent.duration).toBe(80);
  });

  it("the rocket's heading is continuous through its turn: one curve, eased speed, a puff as it begins", () => {
    let seen = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const path = rocketPath(api, seed);
      if (!path.turns) continue;
      seen++;
      // Followed at 60 frames a second of its walk.
      const n = Math.round(path.seconds * 60), dt = path.seconds / n;
      let prev = path.at(0), total = 0, maxStep = 0, maxBend = 0, slowest = Infinity, slowAt = 0;
      const speeds: number[] = [];
      for (let i = 1; i <= n; i++) {
        const p = path.at(i / n), step = turnBy(prev.angle, p.angle);
        total += step;
        maxStep = Math.max(maxStep, Math.abs(step));
        // The heading also matches the way it actually moves: no sideways slip.
        const moved = Math.atan2(p.y - prev.y, p.x - prev.x);
        maxBend = Math.max(maxBend, Math.abs(turnBy(moved, p.angle)));
        const v = (Math.hypot(p.x - prev.x, p.y - prev.y) * api.cam.scale) / dt;
        speeds.push(v);
        if (v < slowest) { slowest = v; slowAt = i * dt; }
        prev = p;
      }
      // Right round: about half a turn in all, and never more than about a degree a frame.
      expect(Math.abs(total)).toBeGreaterThan(Math.PI * 0.85);
      expect(Math.abs(total)).toBeLessThan(Math.PI * 1.2);
      expect(maxStep).toBeLessThan(0.02);
      expect(maxBend).toBeLessThan(0.02);
      // Slower in the turn (about 70% of its cruise), its speed easing with no jump from frame to frame.
      expect(slowest / ROCKET_SPEED).toBeGreaterThan(0.6);
      expect(slowest / ROCKET_SPEED).toBeLessThan(0.8);
      // (One assertion for the largest jump: one per frame made the test take seconds.)
      let jump = 0;
      for (let i = 1; i < speeds.length; i++) jump = Math.max(jump, Math.abs(speeds[i]! - speeds[i - 1]!));
      expect(jump).toBeLessThan(0.5);
      // The puff comes as it begins to slow, before the slowest point.
      expect(path.puff).not.toBeNull();
      expect(path.puff!.time).toBeLessThan(slowAt);
      expect(path.puff!.time).toBeGreaterThan(slowAt - 30);
    }
    expect(seen).toBeGreaterThan(20);
  });

  it('the satellite crosses past both edges, clearly faster than the rocket', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const path = arcPath(api, seed);
      const pxPerSecond = (path.length * api.cam.scale) / 26;
      expect(pxPerSecond).toBeGreaterThan(ROCKET_SPEED * 2);
      for (const u of [0, 1]) {
        const p = path.at(u), [x] = toScreen(p.x, p.y);
        expect(x < -50 || x > 1490).toBe(true);
      }
    }
  });

  it('a shooting star: half cross the whole screen, from past one edge to past the other', () => {
    let crossing = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const path = meteorPath(api, seed);
      if (!path.cross) continue;
      crossing++;
      const a = path.at(0), b = path.at(1), [xa] = toScreen(a.x, a.y), [xb] = toScreen(b.x, b.y);
      expect(Math.min(xa, xb)).toBeLessThan(0);
      expect(Math.max(xa, xb)).toBeGreaterThan(1440);
    }
    expect(crossing).toBeGreaterThan(15);
    expect(crossing).toBeLessThan(45);
  });
});
