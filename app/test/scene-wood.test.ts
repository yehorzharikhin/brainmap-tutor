import { describe, expect, it } from 'vitest';
import { groundSource } from '../src/scenes/ground';
import { SCENES } from '../src/scenes/registry';
import type { SceneApi } from '../src/scenes/types';
import wood from '../src/scenes/wood';
import { planePath } from '../src/scenes/wood/plane';
import { SCENES_READY } from '../src/lib/themes';

// ADR 0029: Wood, Brown's animated twin. Its contract, and the plane's pass (pure: a camera and a field).

describe('Wood', () => {
  it('is built: one registry line, offered and drawn', () => {
    expect(Object.keys(SCENES)).toContain('wood');
    expect(SCENES_READY).toContain('wood');
  });

  it('keeps to the contract: a still ground, the plane and two small kinds, no boil, a tap, a backdrop', () => {
    expect(wood.id).toBe('wood');
    expect(wood.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // The bench, the veneer and the slabs never move by themselves.
    expect(wood.stillHz).toBe(0);
    expect(wood.agents?.map((a) => a.kind)).toEqual(['flyby', 'firefly', 'ants']);
    // Small agents only at Lively, and no timing of the main fly-by's own (the runtime's schedule does it).
    for (const a of wood.agents!) expect(a.low ?? null).toBeNull();
    expect(wood.agents![0]!.high).toBeUndefined();
    // The stripe heals in ~40 s.
    expect(wood.decay?.[0]).toBe(40);
    expect(typeof wood.tap).toBe('function');
    expect(typeof wood.drawSpeck).toBe('function');
    expect(wood.backdrop?.size).toBeGreaterThan(0);
    expect(wood.fragment).not.toMatch(/uBoil|uTime \* /);
  });

  it('reads the disturbance once, at the top of ground(), outside every branch (a driver returned 0 inside one)', () => {
    const body = wood.fragment.slice(wood.fragment.indexOf('vec3 ground(vec2 map, vec2 css)'));
    const read = body.indexOf('disturb(map)');
    expect(read).toBeGreaterThan(0);
    expect(body.indexOf('if (')).toBeGreaterThan(read);
    expect(body.match(/disturb\(/g)).toHaveLength(1);
  });

  it('three levels: the veneer (weak ground) from the covered ground and a margin round known land, the slab from the coast', () => {
    expect(wood.fragment).toMatch(/float vin = max\(\(gv - uGroundLevel\)/);
    expect(wood.fragment).toMatch(/vec3 c = mix\(col, ven, veneer\)/);
    expect(wood.fragment).toMatch(/c = mix\(c, wood, slab\)/);
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(wood);
    for (const [name, type] of [['uTap', 'vec4'], ['uHeartwood', 'vec3'], ['uSapwood', 'vec3']]) expect(src.match(new RegExp(`uniform ${type} ${name};`, 'g'))).toHaveLength(1);
    expect(src.match(/uniform vec4 uCores\[12\];/g)).toHaveLength(1);
    expect(src).toMatch(/^#version 300 es/);
  });
});

describe("Wood's plane", () => {
  // A window of 1000 x 600 CSS px at 1 px per map unit, over two round slabs on the line y = 300.
  const slabs = [[300, 300], [700, 300]];
  const land = (x: number, y: number) => Math.max(...slabs.map(([cx, cy]) => 3 * Math.exp(-((x - cx!) ** 2 + (y - cy!) ** 2) / (2 * 60 * 60))));
  const api = {
    cam: { origin: { x: 0, y: 0 }, scale: 1, width: 1000, height: 600, dpr: 1, fit: 1 },
    toMap: (sx: number, sy: number) => [sx, sy],
    toScreen: (x: number, y: number) => [x, y],
    field: { spline: (x: number, y: number) => [land(x, y), 0] },
  } as unknown as SceneApi;

  it('one straight pass from beyond one edge to beyond the other, across every slab on its line', () => {
    const p = planePath(api, 3, 0);
    const a = p.at(0), b = p.at(1);
    expect(a.x).toBeLessThan(-100);
    expect(b.x).toBeGreaterThan(1100);
    for (const t of [0, 0.3, 0.6, 1]) expect(p.at(t).angle).toBe(0);
    // Both slabs are cut: two runs of slab, the plane down on each and up between them.
    expect(p.runs).toHaveLength(2);
    const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
    const timeAt = (u: number) => {
      let lo = 0, hi = 1;
      for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (p.way(m) < u) lo = m; else hi = m; }
      return lo;
    };
    for (const r of p.runs) expect(p.lift(timeAt(mid(r)))).toBeLessThan(0.05);
    expect(p.lift(timeAt((p.runs[0]![1] + p.runs[1]![0]) / 2))).toBeGreaterThan(0.5);
  });

  it('moves on smoothly: always forward, slower while it cuts', () => {
    const p = planePath(api, 3, 0);
    let last = -Infinity;
    const speeds: number[] = [];
    for (let i = 0; i <= 400; i++) {
      const x = p.at(i / 400).x;
      expect(x).toBeGreaterThan(last);
      if (i) speeds.push(x - last);
      last = x;
    }
    // Slower on a slab than over the bench, and no step in speed from one frame to the next.
    expect(Math.min(...speeds)).toBeLessThan(Math.max(...speeds) * 0.7);
    for (let i = 1; i < speeds.length; i++) expect(Math.abs(speeds[i]! - speeds[i - 1]!)).toBeLessThan(Math.max(...speeds) * 0.1);
  });
});
