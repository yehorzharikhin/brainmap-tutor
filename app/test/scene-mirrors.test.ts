import { describe, expect, it } from 'vitest';
import { LEVELS } from '../src/graph/relief';
import { groundSource } from '../src/scenes/ground';
import mirrors, { trace, type Pane, type TraceApi } from '../src/scenes/mirrors';

// ADR 0029: Dark mirrors, Black's animated twin. Its contract, and the ray it traces against the land as it is now.

/** A window of 800 x 600 CSS px at one map unit a pixel, over land shaped as round hills (map units). */
function world(hills: Array<{ x: number; y: number; r: number }>): TraceApi {
  const land = (x: number, y: number) => Math.max(0, ...hills.map((h) => (1 - Math.hypot(x - h.x, y - h.y) / h.r) * 2));
  return {
    cam: { origin: { x: 0, y: 0 }, scale: 1, width: 800, height: 600, dpr: 1, fit: 1 },
    toMap: (sx, sy) => [sx, sy],
    field: { at: (x, y) => [land(x, y), 0], spline: (x, y) => [land(x, y), 0], box: () => ({ x: 0, y: 0, w: 800, h: 600 }), version: 0 },
  };
}
/** Where the rim is: the hill's land is RIM there. */
const rimOf = (r: number) => r * (1 - (LEVELS[0]! * 1.08) / 2);

describe('Dark mirrors', () => {
  it('keeps to the contract: a still ground, the ray and the motes, a tap, a backdrop, the weak-ground step', () => {
    expect(mirrors.id).toBe('mirrors');
    expect(mirrors.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // The glass is at rest: the ground redraws only while a ray lives (its kind moves the ground).
    expect(mirrors.stillHz).toBe(0);
    expect(mirrors.agents?.map((a) => a.kind)).toEqual(['flyby', 'mote']);
    expect(mirrors.agents?.find((a) => a.kind === 'flyby')?.ground).toBe(true);
    expect(mirrors.agents?.find((a) => a.kind === 'mote')?.ground).toBeFalsy();
    // Small agents visit at Lively only; the fly-by's timing is the runtime's.
    expect(mirrors.agents?.find((a) => a.kind === 'mote')?.high?.max).toBeGreaterThan(0);
    expect(typeof mirrors.tap).toBe('function');
    expect(mirrors.backdrop?.size).toBeGreaterThan(0);
    expect(mirrors.fragment).toMatch(/terrain\(f\)/);
    expect(mirrors.fragment).not.toMatch(/uBoil|uTime \* /);
    // Specks stay clearly visible: stronger than the app's faint ones, on a dark halo.
    expect(mirrors.pointStrength?.speck).toBeGreaterThan(1);
    expect(mirrors.pointHalo?.({ bg: '#0a0b0e', surface: '#111216', ink: '#eceae4', contour: '#d9d4c7', pencil: '#7b7d82', accent: '#f47b36', dark: true })).toMatch(/^#0/);
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(mirrors);
    for (const name of ['uView', 'uSlope', 'uSegN', 'uHead', 'uTap', 'uGlass']) expect(src.match(new RegExp(`uniform \\w+ ${name};`, 'g'))).toHaveLength(1);
    for (const name of ['uSeg', 'uSegI', 'uStrike']) expect(src.match(new RegExp(`uniform \\w+ ${name}\\[\\d+\\];`, 'g'))).toHaveLength(1);
    // No pow() of a value that can be negative (undefined in GLSL): the rim's running light squares instead.
    expect(src).not.toMatch(/pow\(\(/);
  });
});

describe('the ray', () => {
  it('reflects off a rim like a mirror and leaves the view', () => {
    const tr = trace(world([{ x: 400, y: 300, r: 100 }]), -30, 300, 0, []);
    expect(tr.hits).toHaveLength(1);
    expect(tr.hits[0]!.kind).toBe('rim');
    expect(tr.hits[0]!.x).toBeCloseTo(400 - rimOf(100), 0);
    // Straight back the way it came, at 85% of its light.
    const end = tr.pts.at(-1)!;
    expect(end.x).toBeLessThan(-30);
    expect(Math.abs(end.y - 300)).toBeLessThan(1);
    expect(tr.hits[0]!.I).toBeCloseTo(0.85);
    expect(tr.exits).toBe(true);
  });

  it('reflects off a standing pane, and ignores a hidden one', () => {
    const pane: Pane = { cx: 300, cy: 300, ax: 300, ay: 240, bx: 300, by: 360, hidden: false };
    const tr = trace(world([]), -30, 300, 0.1, [pane]);
    expect(tr.hits.map((h) => h.kind)).toEqual(['pane']);
    // The angle of reflection: going back left, mirrored about the pane.
    const [hit, end] = [tr.hits[0]!, tr.pts.at(-1)!];
    expect(end.x).toBeLessThan(hit.x);
    expect(Math.atan2(end.y - hit.y, -(end.x - hit.x))).toBeCloseTo(0.1, 2);
    expect(trace(world([]), -30, 300, 0.1, [{ ...pane, hidden: true }]).hits).toEqual([]);
  });

  it('is traced against the land as it is now: a hill moved into the beam deflects it at once', () => {
    const before = trace(world([{ x: 400, y: 80, r: 100 }]), -30, 300, 0, []);
    expect(before.hits).toEqual([]);
    // Dragged down across the beam: it strikes the hill's rim and turns.
    const after = trace(world([{ x: 400, y: 330, r: 100 }]), -30, 300, 0, []);
    expect(after.hits).toHaveLength(1);
    expect(after.hits[0]!.kind).toBe('rim');
    // Struck below the hill's middle-left: it leaves up and back.
    const [hit, next] = [after.hits[0]!, after.pts[2]!];
    expect(next.x).toBeLessThan(hit.x);
    expect(next.y).toBeLessThan(hit.y);
  });

  it('moves continuously with the land: a small slide of the hill moves the bounce a little', () => {
    const at = (y: number) => trace(world([{ x: 400, y, r: 100 }]), -30, 300, 0, []).hits[0]!;
    const a = at(330), b = at(331);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(2);
  });

  it('eases a bounce that swings (at most a few degrees a second), and follows at once while the land is dragged', () => {
    const api = world([{ x: 400, y: 330, r: 100 }]);
    const first = trace(api, -30, 300, 0, []);
    // Last frame's outgoing angle was 0.3 rad off: a calm frame moves it only a little towards the true one.
    const memo = first.memo.map((m) => ({ ...m, a: m.a + 0.3 }));
    const calm = trace(api, -30, 300, 0, [], memo, 1 / 60, false);
    expect(Math.abs(calm.memo[0]!.a - memo[0]!.a)).toBeLessThanOrEqual(0.06 / 60 + 1e-9);
    const fast = trace(api, -30, 300, 0, [], memo, 1 / 60, true);
    expect(Math.abs(fast.memo[0]!.a - memo[0]!.a)).toBeGreaterThan(Math.abs(calm.memo[0]!.a - memo[0]!.a));
    // A paused clock (dt 0) while the land is dragged: the true angle at once; while only the view moves: held.
    expect(trace(api, -30, 300, 0, [], memo, 0, true).memo[0]!.a).toBeCloseTo(first.memo[0]!.a, 9);
    expect(trace(api, -30, 300, 0, [], memo, 0, false).memo[0]!.a).toBeCloseTo(memo[0]!.a, 9);
  });

  it('lives in map units: a living ray takes the same way at every zoom, cut only where it leaves the view', () => {
    const hills = [{ x: 400, y: 330, r: 100 }];
    /** The same world seen at `scale` CSS px per map unit, the window's top-left at (ox, oy). */
    const seen = (scale: number, ox: number, oy: number): TraceApi => ({ ...world(hills), cam: { origin: { x: ox, y: oy }, scale, width: 800, height: 600, dpr: 1, fit: 1 }, toMap: (sx, sy) => [ox + sx / scale, oy + sy / scale] });
    // It began at the fit view (one map unit a pixel).
    const frame = { k: 1, box: [-40, -40, 840, 640] as const };
    const fit = trace(seen(1, 0, 0), -30, 300, 0, [], null, 0, false, frame);
    expect(fit.hits).toHaveLength(1);
    const way = (tr: ReturnType<typeof trace>) => tr.hits.map((h) => [Math.round(h.x * 100), Math.round(h.y * 100)]);
    // Zoomed in 12x on the bounce (its entry ~4300 px off screen): the same bounce, and it goes on the whole way.
    const deep = trace(seen(12, 300, 290), -30, 300, 0, [], null, 0, false, frame);
    expect(way(deep)).toEqual(way(fit));
    expect(deep.length).toBeCloseTo(fit.length, 6);
    // Zoomed out 4x: the same bounce, and it runs on to the edge of the wider view.
    const wide = trace(seen(0.25, -1200, -900), -30, 300, 0, [], null, 0, false, frame);
    expect(way(wide)).toEqual(way(fit));
    expect(wide.length).toBeGreaterThan(fit.length + 500);
  });

  it('stops after five bounces', () => {
    // A corridor of two long panes: the ray zigzags between them.
    const panes: Pane[] = [
      { cx: 400, cy: 250, ax: 0, ay: 250, bx: 800, by: 250, hidden: false },
      { cx: 400, cy: 350, ax: 0, ay: 350, bx: 800, by: 350, hidden: false },
    ];
    const tr = trace(world([]), 10, 300, 0.7, panes);
    expect(tr.hits).toHaveLength(5);
  });
});
