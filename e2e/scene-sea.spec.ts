import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom } from './zoom';

/**
 * ADR 0029: Sea, White's animated twin, on the map. As in scene.spec.ts (Paper), the headless browser's software
 * WebGL is let through as if it were a GPU (`gpu`), or WebGL is turned off; `window.__brainScene` is the scene's test
 * hook (a demo server with test routes only), with Sea's own `sea()` (the planner and the boats), `land(x, y)` and
 * `along(id, d)`. Everything is followed in frames and scene seconds through the hook, never in wall-clock windows:
 * the CI runner draws with software GL and is slow.
 */

type GL = 'gpu' | 'off';
type AgentState = { id: number; kind: string; main: boolean; t: number; alpha: number; pos: { x: number; y: number } | null };
type Boat = { id: number; kind: string; sailing: boolean; d: number | null; length: number; gone: number | null; goneBy: 'ahead' | 'under' | null; goneWet: boolean | null; route: Array<{ x: number; y: number }> };
type Scene = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  motion(m: 'low' | 'high'): void;
  advance(s: number, h?: number): void;
  fixedStep(dt: number | null): void;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; nextFlyby: number; answerUntil: number; visit: [number, number]; taps: number; agents: AgentState[]; layers: { under: boolean; top: boolean } };
  sea(): { ready: number; boats: Boat[] };
  land(x: number, y: number): number;
  covered(x: number, y: number): number;
  along(id: number, d: number): { x: number; y: number } | null;
};
type Stats = { gpu: boolean; renders: number; scene: number };
type MapHook = {
  labels(): Array<{ box: number[] }>;
  nodes(): Array<{ id: string; x: number; y: number }>;
  regions(): Array<{ id: string; x: number; y: number; r: number }>;
  screenOf(id: string): { x: number; y: number };
  labelOf(kind: 'region', id: string): { x: number; y: number } | null;
  scale(): number;
};

/** Opens a page in Sea (White, animated) at the given motion, WebGL let through as a GPU or off. */
async function sea(page: Page, path: string, gl: GL = 'gpu', motion: 'low' | 'high' = 'high', animated = true): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, motion, animated]) => {
    localStorage.setItem('brain.theme', 'light');
    localStorage.setItem('brain.palette', 'graphite');
    localStorage.setItem('brain.animated', animated ? '1' : '0');
    localStorage.setItem('brain.motion', motion as string);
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
  }, [gl, motion, animated] as const);
  await page.goto(path);
  return errors;
}

const scene = <T,>(page: Page, fn: (s: Scene) => T) => page.evaluate((src) => new Function('s', `return (${src})(s)`)((window as unknown as { __brainScene: Scene }).__brainScene), fn.toString()) as Promise<Awaited<T>>;
const state = (page: Page) => page.evaluate(() => (window as unknown as { __brainScene?: Scene }).__brainScene?.state() ?? null);
const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __reliefStats: Stats }).__reliefStats }));
const boats = (page: Page) => scene(page, (s) => s.sea());

/** The map is up and the scene runs on it. */
async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
}

/** Routes planned ahead (a slice a frame), so a boat called now sets out at once. */
async function planned(page: Page) {
  await expect.poll(async () => (await boats(page)).ready, { timeout: 60_000 }).toBeGreaterThan(0);
}

type Sample = { time: number; level: number; answerUntil: number; redraws: number };
/** The scene's clock, level and the ground's redraw count, once a frame (after running `start`), until `until` holds or `max` frames pass. */
const frames = (page: Page, until: string, max: number, start = '') =>
  page.evaluate(([until, max, start]) => new Promise<Sample[]>((done) => {
    const w = window as unknown as { __brainScene: Scene; __reliefStats: Stats };
    const stop = new Function('s', `return ${until}`) as (s: Sample) => boolean;
    const out: Sample[] = [];
    new Function(start)();
    const tick = () => {
      const st = w.__brainScene.state();
      const s = { time: st.time, level: st.level, answerUntil: st.answerUntil, redraws: w.__reliefStats.scene };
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

// The CI runner draws with software GL and its speed varies (one Sea frame took about 0.2 s here and more there); these
// tests follow scene time and frames, so they get room rather than a wall-clock race.
test.describe.configure({ timeout: 120_000 });
// Software GL draws every pixel on the CPU: a smaller window makes each frame several times cheaper; nothing here
// depends on the window's size.
test.use({ viewport: { width: 960, height: 600 } });

test('Sea: picked in Settings it runs on the map, Lively, its water drawn every frame; the other screens get its faint wavelets', async ({ page }) => {
  const errors = await sea(page, '/settings', 'gpu', 'high', false);
  const html = page.locator('html');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(picker.getByRole('radio', { name: 'White', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await picker.getByRole('radio', { name: 'Sea', exact: true }).click();
  await expect(html).toHaveAttribute('data-scene', 'sea');
  await expect(html).toHaveAttribute('data-motion', 'high');
  await expect(html).toHaveAttribute('data-palette', 'graphite');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage)).toMatch(/^url\("blob:/);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'sea', failed: false, motion: 'high', level: 1 });
  // The water moves by itself: the ground is drawn on (nearly) every frame, at Calm too.
  expect(await redrawsOver(page, 12)).toBeGreaterThanOrEqual(10);
  await page.evaluate(() => { document.documentElement.dataset.motion = 'low'; });
  // The level eases down in scene seconds: run them at once.
  await expect.poll(async () => (await state(page))!.motion).toBe('low');
  await scene(page, (s) => s.advance(4));
  expect((await state(page))!.level).toBe(0);
  expect(await redrawsOver(page, 12)).toBeGreaterThanOrEqual(10);
  // The moon goes to Black's twin, Dark mirrors, the sun back to Sea, without a reload.
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-palette', 'graphite');
  await expect(html).toHaveAttribute('data-scene', 'mirrors');
  await page.getByRole('button', { name: 'Switch to the light theme' }).click();
  await expect(html).toHaveAttribute('data-scene', 'sea');
  await running(page);
  expect(errors).toEqual([]);
});

test('a called fly-by: the paper boat above the names, its shadow and wake under them, on a route that never crosses land, then gone', async ({ page }) => {
  const errors = await sea(page, '/graph');
  await running(page);
  await planned(page);
  await scene(page, (s) => { s.warm(); s.fly(0.4); s.freeze(true); });
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  expect((await state(page))!.agents).toMatchObject([{ kind: 'flyby', main: true }]);
  const [boat] = (await boats(page)).boats;
  expect(boat).toMatchObject({ kind: 'flyby', sailing: true });
  // Its route, sampled along its whole length: on water everywhere, as the ground shader sees the land.
  const land = await page.evaluate((route) => route.map((p) => (window as unknown as { __brainScene: Scene }).__brainScene.land(p.x, p.y)), boat!.route);
  expect(land.length).toBeGreaterThan(100);
  expect(Math.max(...land)).toBeLessThan(0.004);
  // The body on the top layer; its soft shadow (and, once it moves, its wake) on the layer under the points.
  await expect.poll(() => painted(page, '.map > .map-scene', 2)).toBeGreaterThan(200);
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(50);
  // It sails on for a few scene seconds (run at once) and is still on its route.
  await scene(page, (s) => { s.freeze(false); s.advance(2.1); });
  expect((await boats(page)).boats[0]).toMatchObject({ id: boat!.id, gone: null });
  // Past its walk and its linger, it is gone and the layers step aside. The schedule is held and the level is Calm for
  // the jump: 80 scene seconds on, Lively's next fly-by or visit may be due, and the layers are rightly shown ahead of it.
  await scene(page, (s) => { s.hold(true); s.motion('low'); s.setClock(s.state().time + 80); });
  await expect.poll(async () => (await state(page))!.agents.length, { timeout: 30_000 }).toBe(0);
  await expect.poll(async () => (await state(page))!.layers, { timeout: 20_000 }).toEqual({ under: false, top: false });
  expect(errors).toEqual([]);
});

// @writes: the drag saves the map's layout, so it runs with the serial tests (playwright.config.ts).
test("the boat's look-out: a region dragged into its way just ahead is seen while it is still on water, and the boat fades out", { tag: '@writes' }, async ({ page }) => {
  // A full-size window: the region is dragged by its name, which must be on screen.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await sea(page, '/graph');
  await running(page);
  await planned(page);
  // A boat a third of the way along, held still while the land is moved.
  await scene(page, (s) => { s.warm(); s.fly(0.35); s.freeze(true); });
  await expect.poll(async () => (await boats(page)).boats[0]?.d ?? null).not.toBeNull();
  const boat = (await boats(page)).boats[0]!;
  const plan = await page.evaluate((boat) => {
    const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const s = (window as unknown as { __brainScene: Scene }).__brainScene;
    const n0 = map.nodes()[0]!, s0 = map.screenOf(n0.id), k = map.scale();
    const toScreen = (x: number, y: number) => ({ x: s0.x + (x - n0.x) * k, y: s0.y + (y - n0.y) * k });
    // A region with known land at its middle and a name to hold; how far its land reaches (px).
    const reach = (r: { x: number; y: number }) => {
      let most = 0;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        let d = 0;
        while (d < 600 && s.land(r.x + (Math.cos(a) * d) / k, r.y + (Math.sin(a) * d) / k) > 0.004) d += 2;
        most = Math.max(most, d);
      }
      return most;
    };
    const candidates = map.regions().filter((r) => s.land(r.x, r.y) > 0.3 && map.labelOf('region', r.id)).map((r) => ({ r, reach: reach(r) })).sort((p, q) => p.reach - q.reach);
    const here = s.along(boat.id, boat.d!)!;
    for (const { r, reach: R } of candidates) {
      // Its middle put on the route ahead, so its coast lies ~45 px ahead of the bow and the boat itself stays on water.
      const target = s.along(boat.id, boat.d! + (R + 45) / k)!;
      const t = toScreen(target.x, target.y), h = toScreen(here.x, here.y);
      if (Math.hypot(t.x - h.x, t.y - h.y) < R + 30) continue;
      if (t.x < 80 || t.y < 80 || t.x > innerWidth - 80 || t.y > innerHeight - 80) continue;
      const label = map.labelOf('region', r.id)!, from = toScreen(r.x, r.y);
      return { label, dx: t.x - from.x, dy: t.y - from.y };
    }
    return null;
  }, boat);
  expect(plan).not.toBeNull();
  // Drag the region by its name into the boat's way, and hold it there.
  await page.mouse.move(plan!.label.x, plan!.label.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(plan!.label.x + (plan!.dx * i) / 6, plan!.label.y + (plan!.dy * i) / 6);
  await page.waitForTimeout(300);
  // The clock runs again: on the next frames the look-out sees the land ahead, before the bow reaches it.
  await scene(page, (s) => s.freeze(false));
  await expect.poll(async () => (await boats(page)).boats.find((b) => b.id === boat.id)?.gone ?? null, { timeout: 15_000 }).not.toBeNull();
  const seen = (await boats(page)).boats.find((b) => b.id === boat.id)!;
  expect(seen.goneBy).toBe('ahead');
  expect(seen.goneWet).toBe(true);
  // It fades out within ~1.2 scene seconds and ends (its wake fading), never sailing over the land.
  const at = (await state(page))!.time;
  await scene(page, (s) => s.advance(1.6));
  expect((await state(page))!.agents.find((a) => a.id === boat.id)?.t ?? 1).toBe(1);
  await page.mouse.up();
  expect(errors).toEqual([]);
});

test('a click on the water: a small ring, the answer running for about a second', async ({ page }) => {
  await sea(page, '/graph');
  await running(page);
  // Open water: outside every cluster (a click inside one goes into it) and clear of every name.
  const spot = await page.evaluate(() => {
    const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const nodes = map.nodes();
    const a = nodes[0]!, b = nodes.reduce((far, n) => (Math.abs(n.x - a.x) > Math.abs(far.x - a.x) ? n : far));
    const sa = map.screenOf(a.id), sb = map.screenOf(b.id), k = (sb.x - sa.x) / (b.x - a.x);
    const toScreen = (x: number, y: number) => ({ x: sa.x + (x - a.x) * k, y: sa.y + (y - a.y) * k });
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
  await scene(page, (s) => s.freeze(true));
  await page.mouse.click(spot!.x, spot!.y);
  await expect.poll(async () => (await state(page))!.taps).toBe(1);
  // The clock is held, so the tap's moment is now.
  const tapped = (await state(page))!.time;
  // A tenth of a scene second a frame: the answer lasts a dozen frames on any machine.
  const answer = await frames(page, 's.time > s.answerUntil + 0.2', 2000, '(window).__brainScene.fixedStep(0.1); (window).__brainScene.freeze(false)');
  await page.evaluate(() => (window as unknown as { __brainScene: { fixedStep(dt: number | null): void } }).__brainScene.fixedStep(null));
  const end = answer[0]!.answerUntil;
  expect(end - tapped).toBeGreaterThan(0.9);
  expect(end - tapped).toBeLessThanOrEqual(1.06);
  const inside = answer.filter((s) => s.time < end - 0.1);
  expect(inside.length).toBeGreaterThan(2);
  expect(answer.findLast((s) => s.time < end - 0.1)!.redraws - answer[0]!.redraws).toBeGreaterThanOrEqual(inside.length - 2);
});

test('a visit: the far sailing boat and a buoy under the topics, on water; they leave at Calm', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await sea(page, '/graph');
  await running(page);
  // The schedule's boat held back: a visit only.
  await scene(page, (s) => s.hold(true));
  await planned(page);
  expect((await state(page))!.agents).toEqual([]);
  await scene(page, (s) => s.setClock(s.state().visit[0] + 0.05));
  await expect.poll(async () => (await state(page))!.agents.map((a) => a.kind).sort(), { timeout: 15_000 }).toEqual(['buoy', 'farboat']);
  const st = (await state(page))!;
  expect(st.agents.every((a) => !a.main)).toBe(true);
  // The far boat's route never crosses land either.
  const far = (await boats(page)).boats.find((b) => b.kind === 'farboat')!;
  expect(far.sailing).toBe(true);
  const land = await page.evaluate((route) => route.map((p) => (window as unknown as { __brainScene: Scene }).__brainScene.land(p.x, p.y)), far.route);
  expect(Math.max(...land)).toBeLessThan(0.004);
  // The buoy floats in open water a little off a shelf: never over weak or known ground, a topic or a name.
  const buoy = st.agents.find((a) => a.kind === 'buoy')!;
  const spot = await page.evaluate((p) => {
    const s = (window as unknown as { __brainScene: Scene }).__brainScene, m = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const n = m.nodes()[0]!, o = m.screenOf(n.id), k = m.scale(), x = o.x + (p.x - n.x) * k, y = o.y + (p.y - n.y) * k;
    const ring = Array.from({ length: 8 }, (_, i) => s.covered(p.x + (Math.cos((i * Math.PI) / 4) * 10) / k, p.y + (Math.sin((i * Math.PI) / 4) * 10) / k));
    // How far out the shelf's edge is: the nearest covered point on 16 bearings, in CSS px.
    let edge = Infinity;
    for (let i = 0; i < 16; i++)
      for (let d = 2; d < 90 && d < edge; d += 2) if (s.covered(p.x + (Math.cos((i * Math.PI) / 8) * d) / k, p.y + (Math.sin((i * Math.PI) / 8) * d) / k) >= 0) edge = d;
    return {
      covered: Math.max(s.covered(p.x, p.y), ...ring),
      edge,
      topic: Math.min(...m.nodes().map((q) => Math.hypot(q.x - p.x, q.y - p.y) * k)),
      name: m.labels().some((l) => x > l.box[0]! && x < l.box[2]! && y > l.box[1]! && y < l.box[3]!),
    };
  }, buoy.pos!);
  expect(spot.covered).toBeLessThan(0);
  expect(spot.edge).toBeLessThan(60);
  expect(spot.topic).toBeGreaterThan(14);
  expect(spot.name).toBe(false);
  // Drawn under the points and names; nothing small on the top layer.
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(0);
  expect(await painted(page, '.map > .map-scene', 2)).toBe(0);
  // At Calm the small ones leave, fading out.
  await page.evaluate(() => { document.documentElement.dataset.motion = 'low'; });
  await expect.poll(async () => (await state(page))!.agents.length, { timeout: 30_000 }).toBe(0);
  expect(errors).toEqual([]);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await sea(page, '/graph');
  await running(page);
  await planned(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('reduced motion shows the still twin, White: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await sea(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'graphite');
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL the sea steps aside and the map is White on the 2D relief', async ({ page }) => {
  const errors = await sea(page, '/graph', 'off');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'sea');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  // No boat can set out.
  await scene(page, (s) => { s.fly(0.5); s.setClock(s.state().visit[0] + 0.05); });
  await page.waitForTimeout(500);
  expect((await state(page))!.agents.filter((a) => !a.main)).toEqual([]);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
