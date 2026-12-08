import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom } from './zoom';

/**
 * ADR 0029: Grass (Lime's animated twin) on the map. As in scene.spec.ts, the headless browser's software WebGL is let
 * through as if it were a GPU (`gpu`), or WebGL is turned off. `window.__brainScene` is the runtime's test hook (only
 * on a demo server with test routes); the scene adds `grass()` to it: whether the next route is planned, and the live
 * mower on screen with its route sampled every ~10 px (CSS px, and whether each point is on known or covered ground).
 * Everything is followed in frames and scene seconds, never in wall-clock windows: a CI runner draws very slowly.
 */

type GL = 'gpu' | 'off';
type Mower = { x: number; y: number; drawn: boolean; past: boolean; done: boolean; route: Array<{ x: number; y: number; blocked: boolean }> };
type Hook = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; answerUntil: number; taps: number; agents: Array<{ kind: string; main: boolean; t: number }>; layers: { under: boolean; top: boolean } };
  grass(): { planned: boolean; width: number; height: number; mower: Mower | null } | null;
};
type Stats = { gpu: boolean; renders: number; scene: number };
type MapHook = {
  labels(): Array<{ box: number[] }>;
  nodes(): Array<{ id: string; x: number; y: number }>;
  regions(): Array<{ x: number; y: number; r: number }>;
  screenOf(id: string): { x: number; y: number };
  scale(): number;
};

/** Opens a page in Grass (or the given motion), with WebGL let through as a GPU or turned off. */
async function grass(page: Page, path: string, gl: GL = 'gpu', motion: 'low' | 'high' = 'high'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, motion]) => {
    localStorage.setItem('brain.theme', 'light');
    localStorage.setItem('brain.palette', 'earth');
    localStorage.setItem('brain.animated', '1');
    localStorage.setItem('brain.motion', motion);
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: Record<string, unknown>) {
      if (['webgl', 'webgl2', 'experimental-webgl'].includes(kind) && gl === 'off') return null;
      if (kind !== 'webgl2') return original.call(this, kind, options);
      const { failIfMajorPerformanceCaveat: _, ...rest } = options ?? {};
      const ctx = original.call(this, kind, rest) as WebGL2RenderingContext | null;
      if (ctx && !(ctx as unknown as { masked?: boolean }).masked) {
        const read = ctx.getParameter.bind(ctx);
        ctx.getParameter = (p: number) => { const v = read(p); return typeof v === 'string' && /swiftshader|llvmpipe|software/i.test(v) ? 'Test GPU' : v; };
        (ctx as unknown as { masked?: boolean }).masked = true;
      }
      return ctx;
    } as typeof original;
  }, [gl, motion] as const);
  await page.goto(path);
  return errors;
}

// The software GL draws the grass a few times a second at most: the route is planned over many of those frames.
test.describe.configure({ timeout: 120_000 });
// Software GL draws every pixel on the CPU: a smaller window makes each frame several times cheaper; nothing here
// depends on the window's size.
test.use({ viewport: { width: 960, height: 600 } });

const hook = <T,>(page: Page, fn: (s: Hook) => T) => page.evaluate((src) => new Function('s', `return (${src})(s)`)((window as unknown as { __brainScene: Hook }).__brainScene), fn.toString()) as Promise<Awaited<T>>;
const state = (page: Page) => page.evaluate(() => (window as unknown as { __brainScene?: Hook }).__brainScene?.state() ?? null);
const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __reliefStats: Stats }).__reliefStats }));

/** The map is up, the scene runs on it, and the next mower's route is planned (ahead of time, in slices). */
async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
  await expect.poll(() => hook(page, (s) => s.grass?.()?.planned ?? false), { timeout: 60_000 }).toBe(true);
}

type Sample = { time: number; answerUntil: number; redraws: number };
/** The scene's clock and the ground's redraw count, once a frame (after running `start`), until `until` holds or `max` frames pass. */
const frames = (page: Page, until: string, max: number, start = '') =>
  page.evaluate(([until, max, start]) => new Promise<Sample[]>((done) => {
    const w = window as unknown as { __brainScene: Hook; __reliefStats: Stats };
    const stop = new Function('s', `return ${until}`) as (s: Sample) => boolean;
    const out: Sample[] = [];
    new Function(start)();
    const tick = () => {
      const st = w.__brainScene.state();
      const s = { time: st.time, answerUntil: st.answerUntil, redraws: w.__reliefStats.scene };
      out.push(s);
      if (stop(s) || out.length >= (max as number)) done(out);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), [until, max, start] as const);
/** How many times the ground was drawn over the next `n` frames. */
const redrawsOver = async (page: Page, n: number) => { const f = await frames(page, 'false', n); return f.at(-1)!.redraws - f[0]!.redraws; };

/** How many pixels of a canvas are painted. */
const painted = (page: Page, selector: string, index = 0) =>
  page.evaluate(([selector, index]) => {
    const canvas = document.querySelectorAll<HTMLCanvasElement>(selector)[index as number]!;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n++;
    return n;
  }, [selector, index] as const);

/** How far (CSS px) a point lies beyond the nearest screen edge (negative: on screen). */
const beyond = (p: { x: number; y: number }, w: number, h: number) => Math.max(-p.x, -p.y, p.x - w, p.y - h);

test('Grass is Lime’s twin: picked in Settings it runs on the map, with its faint tufts on the other screens', async ({ page }) => {
  const errors = await grass(page, '/settings');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-scene', 'grass');
  await expect(html).toHaveAttribute('data-palette', 'earth');
  await expect(html).toHaveAttribute('data-theme', 'light');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(picker.getByRole('radio', { name: 'Grass', exact: true })).toHaveAttribute('aria-checked', 'true');
  // The other screens keep Lime's colours and get the scene's quiet backdrop.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage)).toMatch(/url\("blob:/);
  // Lime and back: the scene goes and comes without a reload.
  await picker.getByRole('radio', { name: 'Lime', exact: true }).click();
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await picker.getByRole('radio', { name: 'Grass', exact: true }).click();
  await expect(html).toHaveAttribute('data-scene', 'grass');
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'grass', failed: false, motion: 'high', level: 1 });
  // The grass sways: the ground is drawn again on (nearly) every frame.
  expect(await redrawsOver(page, 20)).toBeGreaterThanOrEqual(15);
  expect(errors).toEqual([]);
});

test('a called mower: its body above the names, its shadow and clippings under them, then gone', async ({ page }) => {
  const errors = await grass(page, '/graph');
  await running(page);
  await hook(page, (s) => { s.warm(); s.fly(0.45); });
  // Its body on the layer above the names, its shadow and clippings on the one under them. Waited for while the clock
  // runs, then the clock is held: a slow browser (the 2-core Windows runner) has not always drawn both after a fixed
  // number of frames, and under a held clock nothing more would come.
  await expect.poll(() => painted(page, '.map > .map-scene', 2)).toBeGreaterThan(200);
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(50);
  await hook(page, (s) => s.freeze(true));
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  expect((await state(page))!.agents.find((a) => a.main)?.kind).toBe('flyby');
  expect((await hook(page, (s) => s.grass()!.mower))?.drawn).toBe(true);
  // Far past its route's end it has walked off screen: it is gone and the layers step aside. (At Calm, so no visit of
  // small agents and no scheduled mower comes meanwhile: at Lively one of them is about half the time.)
  await page.evaluate(() => { document.documentElement.dataset.motion = 'low'; });
  await hook(page, (s) => { s.freeze(false); s.setClock(s.state().time + 120); });
  await expect.poll(async () => (await state(page))!.agents.filter((a) => a.main).length).toBe(0);
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: false, top: false });
  expect(errors).toEqual([]);
});

test('the mower never crosses known land, and is already beyond the screen’s edge when it appears and when it leaves', async ({ page }) => {
  // A screen wide enough for the mower to cross well inside it.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await grass(page, '/graph');
  await running(page);
  await hook(page, (s) => s.warm());
  // Followed frame by frame, the scene clock moved on a quarter second a frame, from its first frame until it is gone.
  const walk = await page.evaluate(() => new Promise<{ w: number; h: number; seen: Mower[]; route: Mower['route'] }>((done) => {
    const s = (window as unknown as { __brainScene: Hook }).__brainScene;
    // Called here, in the same task as the walk, so a slow browser (the 2-core Windows runner) cannot carry the
    // mower on between the call and its first frame.
    s.fly(0);
    const seen: Mower[] = [];
    let route: Mower['route'] = [], w = 0, h = 0;
    const tick = () => {
      const g = s.grass();
      if (g?.mower) {
        ({ width: w, height: h } = g);
        if (!route.length) route = g.mower.route;
        seen.push({ ...g.mower, route: [] });
      }
      if (seen.length > 0 && (!g?.mower || g.mower.done || seen.length > 900)) return done({ w, h, seen, route });
      s.setClock(s.state().time + 0.25);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  const drawn = walk.seen.filter((m) => m.drawn);
  expect(drawn.length).toBeGreaterThan(10);
  // It comes in from beyond an edge already mowing (its whole body still off screen) and leaves beyond one.
  expect(beyond(drawn[0]!, walk.w, walk.h)).toBeGreaterThan(30);
  expect(beyond(drawn.at(-1)!, walk.w, walk.h)).toBeGreaterThan(60);
  // In between it crosses the screen, and nowhere on screen does its route touch known land or covered ground.
  expect(drawn.some((m) => beyond(m, walk.w, walk.h) < -100)).toBe(true);
  const shown = walk.route.filter((p) => beyond(p, walk.w, walk.h) < 0);
  expect(shown.length).toBeGreaterThan(20);
  expect(shown.filter((p) => p.blocked)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a click on the grass gets a small answer: the tufts lean apart for about a second', async ({ page }) => {
  await grass(page, '/graph');
  await running(page);
  // Empty grass: outside every cluster and clear of every name.
  const spot = await page.evaluate(() => {
    const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const n0 = map.nodes()[0]!, s0 = map.screenOf(n0.id), k = map.scale();
    const toScreen = (x: number, y: number) => ({ x: s0.x + (x - n0.x) * k, y: s0.y + (y - n0.y) * k });
    const boxes = map.labels().map((l) => l.box);
    for (let y = innerHeight - 140; y > 200; y -= 20)
      for (let x = 60; x < innerWidth - 140; x += 20) {
        if (boxes.some((q) => x > q[0]! - 30 && x < q[2]! + 30 && y > q[1]! - 30 && y < q[3]! + 30)) continue;
        if (map.regions().some((r) => { const c = toScreen(r.x, r.y); return Math.hypot(c.x - x, c.y - y) < r.r * k + 30; })) continue;
        return { x, y };
      }
    return null;
  });
  expect(spot).not.toBeNull();
  await hook(page, (s) => s.freeze(true));
  await page.mouse.click(spot!.x, spot!.y);
  await expect.poll(async () => (await state(page))!.taps).toBe(1);
  // The answer runs for 1.1 s of scene time, the ground drawn on every frame of it.
  // The clock is held, so the tap's moment is now.
  const tapped = (await state(page))!.time;
  // A tenth of a scene second a frame: the answer lasts a dozen frames on any machine.
  const answer = await frames(page, 's.time > s.answerUntil + 0.1', 2000, '(window).__brainScene.fixedStep(0.1); (window).__brainScene.freeze(false)');
  await page.evaluate(() => (window as unknown as { __brainScene: { fixedStep(dt: number | null): void } }).__brainScene.fixedStep(null));
  const end = answer[0]!.answerUntil;
  expect(end - tapped).toBeGreaterThan(1);
  expect(end - tapped).toBeLessThanOrEqual(1.101);
  const inside = answer.filter((s) => s.time < end - 0.1);
  expect(inside.length).toBeGreaterThan(2);
  expect(answer.findLast((s) => s.time < end - 0.1)!.redraws - answer[0]!.redraws).toBeGreaterThanOrEqual(inside.length - 2);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await grass(page, '/graph');
  await running(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('reduced motion shows Lime, still: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await grass(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'earth');
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL the grass steps aside and the map is Lime on the 2D relief', async ({ page }) => {
  const errors = await grass(page, '/graph', 'off');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'grass');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  await hook(page, (s) => s.fly(0.5));
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
