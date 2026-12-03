import { describe, expect, it } from 'vitest';
import { FLYBY, FLYBY_SETTLE, FLYBY_SPACE, FlybySchedule, Level, LEVEL_EASE, perLevel, VISITS, VisitSchedule } from '../src/scenes/schedule';
import { groundSource } from '../src/scenes/ground';
import { SceneRuntime, ZOOM_MAX, ZOOM_MIN, type Layers } from '../src/scenes/runtime';
import type { SceneApi } from '../src/scenes/types';
import paper from '../src/scenes/paper';
import { SCENES } from '../src/scenes/registry';
import { sceneFor, SCENES_READY, THEMES } from '../src/lib/themes';

// ADR 0029: the scene runtime's pure parts: when fly-bys and visits come, how the motion level eases, and when a
// scene is drawn at all.

/** A fixed sequence of "random" numbers. */
const seq = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

describe('the fly-by schedule', () => {
  it('Lively: the first 15-30 s after the map opens, then one every 45-80 s, start to start', () => {
    expect(FLYBY.high).toEqual({ first: [15, 30], every: [45, 80] });
    for (const r of [0, 0.5, 0.999]) {
      const s = new FlybySchedule('high', () => r);
      expect(s.next).toBeGreaterThanOrEqual(15);
      expect(s.next).toBeLessThanOrEqual(30);
      expect(s.due(s.next - 0.01, false)).toBe(false);
      expect(s.due(s.next, false)).toBe(true);
      const at = s.next + 3;
      // A short one (14 s, Dark mirrors' ray): about once a minute.
      s.started(at, 14);
      expect(s.next - at).toBeGreaterThanOrEqual(45);
      expect(s.next - at).toBeLessThanOrEqual(80);
    }
  });

  it('a long fly-by is followed by a longer quiet: start to start at least 3-4 times its length', () => {
    expect(FLYBY_SPACE).toEqual([3, 4]);
    // Sea's boat: 40 s and a 4.5 s linger.
    const s = new FlybySchedule('high', () => 0);
    s.started(100, 44.5);
    expect(s.next).toBe(100 + 44.5 * 3);
    // Drawn at random each time: never mechanical.
    const nexts = new Set<number>();
    const t = new FlybySchedule('high', seq(0.1, 0.8, 0.4, 0.95, 0.25, 0.6, 0.7));
    for (let i = 0, at = 0; i < 6; i++, at = t.next) {
      t.started(at, 14);
      nexts.add(Math.round(t.next - at));
    }
    expect(nexts.size).toBeGreaterThan(3);
  });

  it('Lively over 10 minutes: a fly-by about once a minute, on screen about a fifth to a third of the time', () => {
    // A rough random, the same each run.
    let x = 0.37;
    const rand = () => (x = (x * 9301 + 0.49297) % 1);
    for (const length of [14, 20, 26, 44.5]) {
      const s = new FlybySchedule('high', rand);
      let count = 0, busy = 0, end = -1;
      for (let t = 0; t < 600; t += 0.25) {
        if (s.due(t, t < end)) {
          s.started(t, length);
          end = t + length;
          count++;
        }
        if (t < end) busy += 0.25;
      }
      expect(count).toBeGreaterThanOrEqual(length > 30 ? 3 : 6);
      expect(busy / 600).toBeLessThan(0.36);
      expect(busy / 600).toBeGreaterThan(0.15);
    }
  });

  it('Calm: one every 12-20 minutes, the first too', () => {
    const lo = new FlybySchedule('low', () => 0), hi = new FlybySchedule('low', () => 0.999);
    expect([lo.next, hi.next]).toEqual([720, expect.closeTo(1200, 0)]);
    lo.started(800);
    expect(lo.next).toBe(800 + 720);
  });

  it('one at a time: a fly-by due while another is alive waits', () => {
    const s = new FlybySchedule('high', () => 0);
    expect(s.due(1000, true)).toBe(false);
    expect(s.due(1000, false)).toBe(true);
  });

  it('a level change plans again from the last fly-by at the new pace, never sooner than a moment from now', () => {
    // Calm for ten minutes with none yet, then Lively: soon, but not in the same breath.
    const s = new FlybySchedule('low', () => 0.5);
    s.setMotion(600, 'high');
    expect(s.next).toBe(600 + FLYBY_SETTLE);
    // Lively, one at 100 s, then Calm: the next 12-20 minutes after that one.
    const t = new FlybySchedule('high', () => 0.5);
    t.started(100);
    t.setMotion(130, 'low');
    expect(t.next).toBe(100 + 960);
    // The same level again changes nothing.
    t.setMotion(140, 'low');
    expect(t.next).toBe(100 + 960);
  });
});

describe('small agents come in visits, only at Lively', () => {
  it('a rest, then a visit, then a rest', () => {
    const s = new VisitSchedule(() => 0, 0);
    expect(s.window).toEqual([VISITS.first[0], VISITS.first[0] + VISITS.length[0]]);
    expect(s.open(5, 'high')).toBe(false);
    expect(s.open(VISITS.first[0] + 1, 'high')).toBe(true);
    // Never at Calm, even inside a visit.
    expect(s.open(VISITS.first[0] + 1, 'low')).toBe(false);
    // Over: the next starts after a rest.
    const end = s.window[1];
    expect(s.open(end, 'high')).toBe(false);
    expect(s.window[0]).toBe(end + VISITS.rest[0]);
    expect(s.open(end + VISITS.rest[0] + 1, 'high')).toBe(true);
  });

  it('visits and rests of about the same, randomised length: open about half the time', () => {
    expect(VISITS).toEqual({ first: [20, 45], rest: [25, 50], length: [25, 50] });
    const s = new VisitSchedule(seq(0.3, 0.7, 0.5, 0.1, 0.9), 0);
    let open = 0;
    for (let t = 0; t < 3600; t += 1) if (s.open(t, 'high')) open++;
    expect(open / 3600).toBeGreaterThan(0.4);
    expect(open / 3600).toBeLessThan(0.6);
  });
});

describe('the motion level', () => {
  it('eases over about a second, with no step, and stays put once there', () => {
    const level = new Level('high');
    expect(level.value).toBe(1);
    const values = [level.value];
    for (let i = 0; i < 80; i++) {
      level.step(1 / 60, 'low');
      values.push(level.value);
    }
    expect(values.at(-1)).toBe(0);
    // Reached in LEVEL_EASE seconds (60 frames), not before 0.9 of it.
    expect(values[54]).toBeGreaterThan(0);
    expect(values[Math.round(60 * LEVEL_EASE)]).toBe(0);
    // Smooth: monotonic, and no frame moves it by more than 2.6% (smoothstep's steepest slope over 1/60 s is 1.5/60).
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeLessThanOrEqual(values[i - 1]!);
      expect(values[i - 1]! - values[i]!).toBeLessThan(0.026);
    }
    // Halfway in time is halfway in value.
    expect(values[30]).toBeCloseTo(0.5, 1);
    expect(level.step(1 / 60, 'low')).toBe(false);
  });

  it('a paused clock (dt 0) changes nothing', () => {
    const level = new Level('low');
    expect(level.step(0, 'high')).toBe(false);
    expect(level.value).toBe(0);
  });

  it('per-level settings blend by the eased level', () => {
    expect(perLevel({ low: 2, high: 10 }, 0.25)).toBe(4);
    expect(perLevel(3, 0.7)).toBe(3);
    expect(perLevel(undefined, 0.7)).toBeUndefined();
  });
});

describe('when a scene is drawn', () => {
  it('only when built, asked for, and motion is not reduced: otherwise the still twin', () => {
    const warmLight = THEMES.find((t) => t.scene.id === 'paper')!;
    expect(sceneFor(warmLight.id, true, false)).toBe('paper');
    expect(sceneFor(warmLight.id, true, true)).toBeNull();
    expect(sceneFor(warmLight.id, false, false)).toBeNull();
  });

  it('every registered scene is a module of its own, loaded only when asked for', () => {
    expect(Object.keys(SCENES).sort()).toEqual([...SCENES_READY].sort());
    for (const load of Object.values(SCENES)) expect(typeof load).toBe('function');
  });
});

describe('Paper', () => {
  it('keeps to the contract: a ground, the plane as its only agent, no boil, a tap, a backdrop', () => {
    expect(paper.id).toBe('paper');
    expect(paper.fragment).toMatch(/vec3 ground\(vec2 map, vec2 css\)/);
    // Nothing moves by itself: the ground is not redrawn every frame.
    expect(paper.stillHz).toBe(0);
    expect(paper.agents?.map((a) => a.kind)).toEqual(['flyby']);
    expect(typeof paper.tap).toBe('function');
    expect(paper.backdrop?.size).toBeGreaterThan(0);
    // No hatching left, and the owner's step from known to weak ground to the background.
    expect(paper.fragment).not.toMatch(/hatch/);
    expect(paper.fragment).toMatch(/terrain\(f\)/);
    expect(paper.fragment).not.toMatch(/uBoil|uTime \* /);
  });

  it('shades known land in terraces in Paper, Pencil space, Sea and Dark mirrors, as Grass and Wood do', async () => {
    // The owner: well known, medium and weak must read apart in every scene; each step up the contours is a tone of its own.
    expect(groundSource(paper)).toMatch(/vec2 terraces\(float land, float g, float px\)/);
    for (const id of ['paper', 'space', 'mirrors'] as const) {
      const scene = (await import(`../src/scenes/${id}/index.ts`)).default;
      expect(scene.fragment, id).toMatch(/terraces\(land, g, [\d.]+\)/);
      expect(scene.fragment, id).toMatch(/tr\.x/);
    }
    // Sea tints its islands by height: sand, then greener ground behind each upper contour.
    const sea = (await import('../src/scenes/sea/index.ts')).default;
    expect(sea.fragment).toMatch(/RISE\[i - 1\]/);
  });

  it('draws every unknown topic as a clear graphite speck on a paper-white halo, as plain paths', () => {
    expect(typeof paper.drawSpeck).toBe('function');
    const ctx = recorder();
    // Known's strength (0.36) at the fit view (half a CSS px per map unit): the app's own speck is 0.85 px across.
    paper.drawSpeck!(ctx as unknown as CanvasRenderingContext2D, 0, 0, 1.7, 0.36, '#a19a8d', 0.5);
    const [halo, dot] = ctx.fills;
    expect(halo!.style.toLowerCase()).toBe('#fbf9f4');
    // A dark graphite, clearly drawn, at least 1.2 CSS px in radius: countable at the fit view.
    expect(parseInt(dot!.style.slice(1, 3), 16)).toBeLessThan(0x60);
    expect(dot!.alpha).toBeGreaterThan(0.5);
    expect(dot!.r * 0.5).toBeGreaterThanOrEqual(1.2);
    expect(halo!.r).toBeGreaterThan(dot!.r);
    // The rings and known dots a little stronger than the app's, the specks not stamped.
    expect(paper.pointStrength?.ring).toBeGreaterThan(1);
    expect(paper.pointStrength?.speck).toBeUndefined();
  });

  it('declares every uniform it uses, once', () => {
    const src = groundSource(paper);
    for (const name of ['uTap', 'uSquare', 'uRule']) expect(src.match(new RegExp(`uniform \\w+ ${name};`, 'g'))).toHaveLength(1);
    expect(src).toMatch(/^#version 300 es/);
  });
});

/** A 2D context that notes each filled arc: its colour, strength and radius. */
function recorder() {
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    fills: [] as Array<{ style: string; alpha: number; r: number }>,
    r: 0,
    beginPath() {},
    arc(_x: number, _y: number, r: number) {
      ctx.r = r;
    },
    fill() {
      ctx.fills.push({ style: ctx.fillStyle, alpha: ctx.globalAlpha, r: ctx.r });
    },
  };
  return ctx;
}

describe('a main fly-by leaves the same marks at both levels', () => {
  it('a stamp is at full strength at Calm as at Lively (Calm differs only in how rarely things come)', () => {
    const layers = { under: {}, top: {}, back: {} } as unknown as Layers;
    for (const motion of ['low', 'high'] as const) {
      const rt = new SceneRuntime(paper, layers, motion);
      expect(rt.level).toBe(motion === 'low' ? 0 : 1);
      const api = (rt as unknown as { api: SceneApi }).api;
      api.stamp(10, 20, 7.5, 1, 0.5, { edge: 0.45 });
      expect(rt.takeStamps()).toEqual([{ x: 10, y: 20, radius: 7.5, r: 1, g: 0.5, add: false, edge: 0.45 }]);
    }
  });
});

describe('agents and effects live in map space', () => {
  type Cam = { origin: { x: number; y: number }; scale: number; width: number; height: number; dpr: number; fit: number };
  const at = (scale: number) => {
    const rt = new SceneRuntime(paper, { under: {}, top: {}, back: {} } as unknown as Layers, 'low');
    const r = rt as unknown as { cam: Cam; home: number; zoom: number; off: { x: number; y: number }; zoomOf(): void; api: SceneApi };
    // The map opens at 0.5 px a unit; the camera zooms about the map point (400, 300).
    r.home = 0.5;
    r.cam = { origin: { x: 400 - 500 / scale, y: 300 - 300 / scale }, scale, width: 1000, height: 600, dpr: 2, fit: 0.5 };
    r.zoomOf();
    // Where a map point lands on screen (CSS px) through the scene's pixels, and where the map draws it.
    const screen = (x: number, y: number) => {
      const [sx, sy] = r.api.toScreen(x, y);
      return [sx * r.zoom + r.off.x, sy * r.zoom + r.off.y];
    };
    const map = (x: number, y: number) => [(x - r.cam.origin.x) * scale, (y - r.cam.origin.y) * scale];
    return { rt, r, screen, map };
  };

  it('at the default zoom the scene sees the map’s own camera', () => {
    const { r } = at(0.5);
    expect(r.zoom).toBe(1);
    expect(r.api.cam).toMatchObject({ origin: r.cam.origin, scale: 0.5, width: 1000, height: 600, dpr: 2 });
  });

  it('zoomed in or out, a scene pixel grows or shrinks with the map and every point stays where the map draws it', () => {
    for (const scale of [0.04, 0.15, 0.25, 0.5, 1, 1.5, 4.5]) {
      const { rt, r, screen, map } = at(scale);
      const z = scale / 0.5;
      expect(r.zoom).toBeCloseTo(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
      for (const [x, y] of [[400, 300], [-250, 910], [1200, -40]] as const) {
        const [a, b] = screen(x, y), [c, d] = map(x, y);
        expect(a).toBeCloseTo(c, 6);
        expect(b).toBeCloseTo(d, 6);
      }
      // Effects drawn by the ground use the same scale; between the clamps it is the default zoom's.
      expect(rt.fxScale).toBeCloseTo(scale / r.zoom);
      if (z >= ZOOM_MIN && z <= ZOOM_MAX) expect(r.api.cam.scale).toBeCloseTo(0.5);
      // The scene's window is never past 2.5 windows across; up to that it reaches the screen's edges (zoomed out) and
      // the default view's (zoomed in), so a new agent comes in from beyond the edge.
      const w = r.api.cam.width;
      expect(w).toBeLessThanOrEqual(2500 + 1e-6);
      if (w < 2500 - 1e-6) expect(w * r.zoom).toBeCloseTo(1000 * Math.max(z, 1));
    }
  });

  it('a path is laid in map units over the scene’s window, the same length on the map at any zoom within the clamps', () => {
    const len = (scale: number) => at(scale).r.api.path(42).length;
    expect(len(1)).toBeCloseTo(len(0.5));
    expect(len(1.4)).toBeCloseTo(len(0.5));
  });
});
