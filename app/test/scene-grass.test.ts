import { describe, expect, it } from 'vitest';
import { groundSource } from '../src/scenes/ground';
import grass, { TERRACES } from '../src/scenes/grass';
import { blockedAt, planRoute, replanFrom, routeAt, type Plan, type RouteApi } from '../src/scenes/grass/route';
import { grassTile } from '../src/scenes/grass/tile';

// ADR 0029: Grass, Lime's animated twin. Its contract, the tile it samples, and the mower's route: planned in slices,
// never over known land, covered ground or a topic, coming in and going out beyond the screen's edges.

type Hill = { x: number; y: number; r: number };
/** A window of 1440 x 900 CSS px at one map unit a pixel, over regions shaped as round hills (map units). */
function world(hills: Hill[], width = 1440, height = 900): RouteApi & { hills: Hill[] } {
  const field = (x: number, y: number): [number, number] => {
    let land = 0, dens = 0;
    for (const h of hills) {
      const d = Math.hypot(x - h.x, y - h.y);
      land = Math.max(land, (1 - d / h.r) * 2);
      // Covered ground reaches a little past the known land.
      dens = Math.max(dens, Math.min(1.2, (1 - d / (h.r * 1.5)) * 1.4));
    }
    return [Math.max(0, land), Math.max(0, dens)];
  };
  return {
    hills,
    cam: { origin: { x: 0, y: 0 }, scale: 1, width, height, dpr: 1, fit: 1 },
    toMap: (sx, sy) => [sx, sy],
    toScreen: (x, y) => [x, y],
    field: { at: field, spline: field, box: () => ({ x: 0, y: 0, w: width, h: height }), version: 0 },
    map: {
      topics: hills.map((h, i) => ({ id: `t${i}`, x: h.x, y: h.y, level: 1, r: 1, fog: false, c: `c${i}`, edge: false })),
      regions: hills.map((h, i) => ({ id: `r${i}`, x: h.x, y: h.y, r: h.r, domainId: 'd' })),
    },
  };
}
const HILLS: Hill[] = [
  { x: 380, y: 330, r: 110 },
  { x: 820, y: 520, r: 130 },
  { x: 1150, y: 260, r: 90 },
  { x: 560, y: 720, r: 80 },
];

/** Runs a sliced plan to its end, counting the slices. */
function run(gen: Generator<void, Plan | null>): { plan: Plan | null; slices: number } {
  let slices = 0;
  for (;;) {
    const r = gen.next();
    if (r.done) return { plan: r.value, slices };
    slices++;
  }
}
/** The route sampled every px along it. */
const samples = (plan: Plan) => Array.from({ length: Math.ceil(plan.L) + 1 }, (_, i) => routeAt(plan, Math.min(i, plan.L)));
const off = (p: { x: number; y: number }, W: number, H: number, m: number) => p.x < -m || p.y < -m || p.x > W + m || p.y > H + m;

describe('Grass', () => {
  it('keeps to the contract: a swaying ground, the mower and three rare visitors, a tap, a backdrop, a tile made off the main thread', () => {
    expect(grass.id).toBe('grass');
    expect(grass.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // The grass sways in one slow wave: the ground moves by itself, every frame (no stillHz), and nothing boils.
    expect(grass.stillHz).toBeUndefined();
    expect(grass.fragment).not.toMatch(/uBoil/);
    expect(grass.agents?.map((a) => a.kind)).toEqual(['flyby', 'butterfly', 'ladybird', 'seeds']);
    // The fly-by's timing is the runtime's; the visitors come only in the runtime's visits, one of each at a time.
    for (const k of grass.agents!.filter((a) => a.kind !== 'flyby')) expect(k.high?.max).toBe(1);
    expect(typeof grass.tap).toBe('function');
    expect(typeof grass.ready).toBe('function');
    expect(grass.textures?.uTile).toBeTypeOf('function');
    expect(grass.backdrop?.size).toBeGreaterThan(0);
    // Every dot reads: a light halo, the faint specks lifted.
    expect(grass.pointHalo?.({ bg: '#edf3d6', surface: '#f6f9e6', ink: '#171b10', contour: '#4a5a24', pencil: '#98a27e', accent: '#7b4a22', dark: false })).toMatch(/^#e/);
    expect(grass.pointStrength?.speck).toBeGreaterThan(2);
  });

  it('terraces the lawn: each better-known level a deeper green, saturated, never the wild grass\'s olive', () => {
    const lawn = [0.722, 0.878, 0.431], wild = [0.525, 0.659, 0.306];
    const luma = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    const sat = (c: number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
    // Each step clearly darker than the one below it, from the fresh light green up.
    [lawn, ...TERRACES].reduce((below, c) => (expect(luma(below) - luma(c)).toBeGreaterThan(0.06), c));
    for (const c of TERRACES) {
      // Greener than olive: green leads red by far more than in the wild grass, and more saturated.
      expect(c[1]! - c[0]!).toBeGreaterThan(wild[1]! - wild[0]! + 0.1);
      expect(sat(c)).toBeGreaterThan(sat(wild) + 0.05);
    }
    expect(grass.fragment).toMatch(/TERRACE\[i - 1\]/);
  });

  it('lets the flowers really go: for part of each cycle the bloom threshold is above any value of the noise', () => {
    const m = grass.fragment.match(/float thr = mix\(([\d.]+), ([\d.]+), smoothstep\(([\d.]+), 1\.0, season\)\)/);
    expect(m).not.toBeNull();
    const [none, full, from] = m!.slice(1).map(Number);
    // None at all (the noise never exceeds 1) while the season is below `from`: a third of a sine's cycle at 0.25.
    expect(none).toBeGreaterThan(1);
    expect(full).toBeLessThan(0.6);
    expect(Math.acos(1 - 2 * from!) / Math.PI).toBeGreaterThan(0.3);
    expect(grass.fragment).toMatch(/if \(thr > 1\.0\) return 0\.0;/);
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(grass);
    for (const name of ['uTap', 'uTrackN', 'uGrass', 'uDeep']) expect(src.match(new RegExp(`uniform \\w+ ${name};`, 'g'))).toHaveLength(1);
    expect(src.match(/uniform sampler2D uTile;/g)).toHaveLength(1);
    expect(src.match(/uniform vec4 uTrack\[32\];/g)).toHaveLength(1);
  });

  it('samples one tile of pen tufts: data in r, g, b and alpha never low (a flower halves it at most)', () => {
    const D = grassTile(1);
    expect(D.length).toBe(1024 * 1024 * 4);
    let pen = 0, flower = 0, minA = 255;
    for (let i = 0; i < D.length; i += 4) {
      if (D[i]! > 128) pen++;
      if (D[i + 3]! < 200) flower++;
      minA = Math.min(minA, D[i + 3]!);
    }
    expect(minA).toBeGreaterThanOrEqual(127);
    expect(pen / (1024 * 1024)).toBeGreaterThan(0.05);
    expect(pen / (1024 * 1024)).toBeLessThan(0.5);
    expect(flower).toBeGreaterThan(0);
  });
});

describe('the mower’s route', () => {
  it('is planned in many small slices and never crosses known land, covered ground or a topic', () => {
    const api = world(HILLS);
    const { plan, slices } = run(planRoute(api, 7));
    expect(plan).not.toBeNull();
    expect(slices).toBeGreaterThan(10);
    let shown = 0;
    for (const p of samples(plan!)) {
      if (off(p, 1440, 900, 0)) continue;
      shown++;
      expect(blockedAt(api.field, p.x, p.y)).toBe(false);
      for (const h of HILLS) expect(Math.hypot(p.x - h.x, p.y - h.y)).toBeGreaterThan(h.r);
    }
    expect(shown).toBeGreaterThan(400);
  });

  it('starts and ends beyond the screen’s edges, and past its end goes straight on', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { plan } = run(planRoute(world(HILLS), seed));
      expect(plan).not.toBeNull();
      expect(off(routeAt(plan!, 0), 1440, 900, 40)).toBe(true);
      const end = routeAt(plan!, plan!.L), on = routeAt(plan!, plan!.L + 200);
      expect(off(end, 1440, 900, 40)).toBe(true);
      expect(on.past).toBe(true);
      expect(Math.hypot(on.x - end.x, on.y - end.y)).toBeCloseTo(200, 0);
    }
  });

  it('moves smoothly: no step in position or heading between two frames', () => {
    const { plan } = run(planRoute(world(HILLS), 11));
    const s = samples(plan!);
    for (let i = 1; i < s.length; i++) {
      expect(Math.hypot(s[i]!.x - s[i - 1]!.x, s[i]!.y - s[i - 1]!.y)).toBeLessThan(1.01);
      let da = Math.abs(s[i]!.angle - s[i - 1]!.angle);
      if (da > Math.PI) da = Math.PI * 2 - da;
      expect(da).toBeLessThan(0.06);
    }
  });

  it('steers round land dragged into its way: the new way keeps the old one up to where it leaves it, then avoids the land', () => {
    const api = world(HILLS);
    const { plan } = run(planRoute(api, 7));
    // A region dropped on the route, well ahead of a mower a third of the way along.
    const ahead = routeAt(plan!, plan!.L * 0.6);
    const moved = world([...HILLS, { x: ahead.x, y: ahead.y, r: 45 }]);
    const at = routeAt(plan!, plan!.L * 0.3);
    const m = Math.min(plan!.ctrl.length - 1, Math.ceil(at.s + 0.1) + 2);
    const { plan: next } = run(replanFrom(moved, plan!, m));
    expect(next).not.toBeNull();
    // The same curve up to the mower's place.
    for (const f of [0, 0.1, 0.2, 0.3]) {
      const a = routeAt(plan!, plan!.L * f), b = routeAt(next!, plan!.L * f);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(0.01);
    }
    for (const p of samples(next!)) if (!off(p, 1440, 900, 0) && p.d > plan!.L * 0.3) expect(blockedAt(moved.field, p.x, p.y)).toBe(false);
  });
});
