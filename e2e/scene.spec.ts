import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom } from './zoom';

/**
 * ADR 0029: an animated scene on the map (Paper, Warm light's twin). The headless browser's WebGL runs on the CPU,
 * which the map refuses (ADR 0025), so these tests let it through as if it were a GPU (`gpu`), or turn WebGL off.
 * `window.__brainScene` is the scene's test hook: it exists only on a demo server with test routes.
 */

type GL = 'gpu' | 'off';
type Scene = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; nextFlyby: number; answerUntil: number; taps: number; agents: Array<{ main: boolean; t: number; pos: { x: number; y: number } | null }>; layers: { under: boolean; top: boolean }; warmed: boolean };
};
type Stats = { gpu: boolean; renders: number; scene: number };

/** Opens a page in Paper (or the given motion), with WebGL let through as a GPU or turned off. */
async function paper(page: Page, path: string, gl: GL = 'gpu', motion: 'low' | 'high' = 'high'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, motion]) => {
    localStorage.setItem('brain.theme', 'light');
    localStorage.removeItem('brain.palette');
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

const scene = <T,>(page: Page, fn: (s: Scene) => T) => page.evaluate((src) => new Function('s', `return (${src})(s)`)((window as unknown as { __brainScene: Scene }).__brainScene), fn.toString()) as Promise<Awaited<T>>;
const state = (page: Page) => page.evaluate(() => (window as unknown as { __brainScene?: Scene }).__brainScene?.state() ?? null);
const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __reliefStats: Stats }).__reliefStats }));

/** The map is up and the scene runs on it. */
async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
}

type Sample = { time: number; level: number; answerUntil: number; redraws: number };
/**
 * The scene's clock, level and the ground's redraw count, sampled once a frame in the page (after running `start`),
 * until `until` holds for a sample or `max` frames pass. Counting frames and scene seconds, not wall-clock time,
 * keeps these checks the same on a fast GPU and on a slow runner's software GL.
 */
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

test('Paper runs on the map: its ground, Lively by default, and the picker switches to Warm light and back without a reload', { tag: '@key' }, async ({ page }) => {
  const errors = await paper(page, '/settings');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-scene', 'paper');
  await expect(html).toHaveAttribute('data-motion', 'high');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(picker.getByRole('radio', { name: 'Paper', exact: true })).toHaveAttribute('aria-checked', 'true');
  // The other screens keep Warm light's colours and get the scene's quiet backdrop over the paper grain.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage)).toMatch(/^url\("blob:.*url\("blob:/);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'paper', failed: false, motion: 'high', level: 1 });
  // The other mode, and back, without a reload: the moon goes to Warm dark's twin, Pencil space, then Paper returns.
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  await expect(html).toHaveAttribute('data-scene', 'space');
  await expect.poll(async () => (await state(page))?.id ?? null).toBe('space');
  await page.getByRole('button', { name: 'Switch to the light theme' }).click();
  await expect(html).toHaveAttribute('data-scene', 'paper');
  await running(page);
  expect(errors).toEqual([]);
});

test('Calm and Lively: the level eases over about a second, and a fly-by waits its turn', async ({ page }) => {
  await paper(page, '/graph', 'gpu', 'low');
  await running(page);
  const first = await state(page);
  expect(first).toMatchObject({ motion: 'low', level: 0 });
  // Calm: the first fly-by 12-20 minutes away.
  expect(first!.nextFlyby).toBeGreaterThanOrEqual(720);
  // Lively: followed frame by frame, the level climbs without a step and arrives in about a second of scene time.
  // A twentieth of a scene second a frame: about twenty frames of easing on any machine.
  const ease = await frames(page, 's.level === 1', 2000, "(window).__brainScene.fixedStep(0.05); document.documentElement.dataset.motion = 'high'");
  await page.evaluate(() => (window as unknown as { __brainScene: { fixedStep(dt: number | null): void } }).__brainScene.fixedStep(null));
  expect(ease.at(-1)!.level).toBe(1);
  expect(ease.some((s) => s.level > 0 && s.level < 1)).toBe(true);
  for (let i = 1; i < ease.length; i++) expect(ease[i]!.level).toBeGreaterThanOrEqual(ease[i - 1]!.level);
  const moving = ease.findIndex((s) => s.level > 0);
  expect(ease.at(-1)!.time - ease[Math.max(0, moving - 1)]!.time).toBeGreaterThan(0.85);
  expect(ease.at(-1)!.time - ease[moving]!.time).toBeLessThan(1.15);
  // The schedule: nothing before the next fly-by is due, then one comes by itself.
  const { nextFlyby } = (await state(page))!;
  await scene(page, (s) => s.setClock(s.state().nextFlyby - 5));
  await page.waitForTimeout(500);
  expect((await state(page))!.agents).toEqual([]);
  await scene(page, (s) => s.setClock(s.state().nextFlyby - 0.2));
  await expect.poll(async () => (await state(page))!.agents.filter((a) => a.main).length).toBe(1);
  expect(nextFlyby).toBeGreaterThan(0);
});

test('a called fly-by: its body above the names, its shadow and trail under them, then gone', async ({ page }) => {
  const errors = await paper(page, '/graph');
  await running(page);
  await scene(page, (s) => { s.warm(); s.fly(0.45); s.freeze(true); });
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  const plane = (await state(page))!.agents[0]!;
  expect(plane.main).toBe(true);
  // The body on the layer over the map's canvas, the shadow and the trail on the one under it.
  const top = page.locator('.map > .map-scene').last();
  const under = page.locator('.map > .map-scene').nth(1);
  await expect.poll(() => painted(page, '.map > .map-scene', 2)).toBeGreaterThan(200);
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(50);
  await expect(top).toBeVisible();
  await expect(under).toBeVisible();
  // Past its walk and its linger, it is gone and the layers step aside.
  await scene(page, (s) => { s.freeze(false); s.setClock(s.state().time + 25); });
  await expect.poll(async () => (await state(page))!.agents.length).toBe(0);
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: false, top: false });
  expect(errors).toEqual([]);
});

test('the agents\' layers are warmed before any fly-by: a few frames after start, again once a resize settles, then hidden', async ({ page }) => {
  // A 2D canvas makes a buffer of its full size each frame it changes until its pool is full (about 10 ms each at 2x
  // on an integrated GPU): the runtime fills the pools on frames that show nothing, so a fly-by's first frames never
  // wait for them. Followed frame by frame: warmed, and the layers hidden again with nothing alive.
  // Calm: nothing scheduled comes by during the test.
  await paper(page, '/graph', 'gpu', 'low');
  await running(page);
  /** Frames until the layers are warmed and hidden (`cold`: and were seen not warmed on the way), at most 600. */
  const settled = (cold: boolean) => page.evaluate((cold) => new Promise<{ frames: number; coldFrames: number; warmed: boolean; shown: boolean }>((done) => {
    const s = (window as unknown as { __brainScene: Scene }).__brainScene;
    let frames = 0, coldFrames = 0;
    const tick = () => {
      const st = s.state();
      frames++;
      if (!st.warmed) coldFrames++;
      const shown = st.layers.under || st.layers.top;
      if ((st.warmed && !shown && (!cold || coldFrames > 0)) || frames > 600) done({ frames, coldFrames, warmed: st.warmed, shown });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), cold);
  expect(await settled(false)).toMatchObject({ warmed: true, shown: false });
  expect((await state(page))!.agents).toEqual([]);
  // A new size drops the buffers: warmed again at it once it has held for a moment (20 frames), then hidden again.
  const resized = settled(true);
  await page.setViewportSize({ width: 1100, height: 760 });
  const again = await resized;
  expect(again).toMatchObject({ warmed: true, shown: false });
  expect(again.coldFrames).toBeGreaterThan(20);
});

test('a still page is not redrawn; a click on empty map gets a small answer that redraws it for about a second', async ({ page }) => {
  await paper(page, '/graph');
  await running(page);
  // Settled: nothing moves, so the ground is not drawn again over many frames.
  await expect.poll(() => redrawsOver(page, 30), { timeout: 30_000 }).toBe(0);
  // Empty paper: outside every cluster (a click inside one goes into it) and clear of every name.
  const spot = await page.evaluate(() => {
    type Map = { labels(): Array<{ box: number[] }>; nodes(): Array<{ id: string; x: number; y: number }>; regions(): Array<{ x: number; y: number; r: number }>; screenOf(id: string): { x: number; y: number } };
    const map = (window as unknown as { __brainMap: Map }).__brainMap;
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
  // The clock is held while the click is made, so the answer is followed from its first moment however slow the machine.
  await scene(page, (s) => s.freeze(true));
  await page.mouse.click(spot!.x, spot!.y);
  await expect.poll(async () => (await state(page))!.taps).toBe(1);
  // The answer lasts a second of scene time; every frame inside it redraws the ground, and then it stops.
  // The clock is held, so the tap's moment is now.
  const tapped = (await state(page))!.time;
  // A tenth of a scene second a frame: the answer lasts a dozen frames on any machine.
  const answer = await frames(page, 's.time > s.answerUntil + 0.2', 2000, '(window).__brainScene.fixedStep(0.1); (window).__brainScene.freeze(false)');
  await page.evaluate(() => (window as unknown as { __brainScene: { fixedStep(dt: number | null): void } }).__brainScene.fixedStep(null));
  const end = answer[0]!.answerUntil;
  expect(end - tapped).toBeGreaterThan(0.9);
  expect(end - tapped).toBeLessThanOrEqual(1.001);
  const inside = answer.filter((s) => s.time < end - 0.1);
  expect(inside.length).toBeGreaterThan(2);
  const drawn = answer.findLast((s) => s.time < end - 0.1)!.redraws - answer[0]!.redraws;
  expect(drawn).toBeGreaterThanOrEqual(inside.length - 2);
  // Still again.
  expect(await redrawsOver(page, 30)).toBe(0);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await paper(page, '/graph');
  await running(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('a map without saved places keeps the zoom its learner chose while the topics still settle', async ({ page }) => {
  // S-303 frames such a map at once and fits it again when its topics have settled, seconds later on a slow computer:
  // a learner who had zoomed in meanwhile was thrown back to the whole map.
  type Map = { scale(): number; fitted(): boolean };
  const map = <T,>(fn: (m: Map) => T) => page.evaluate((src) => new Function('m', `return (${src})(m)`)((window as unknown as { __brainMap: Map }).__brainMap), fn.toString()) as Promise<Awaited<T>>;
  // The map as a new learner has it: no saved places (an earlier visit to this server's map has saved some), and this
  // visit saves none.
  await page.route('**/api/graph', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), layout: {} } });
  });
  await page.route('**/api/layout', (route) => route.fulfill({ json: { saved: 0 } }));
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __brainMap?: Map }).__brainMap?.scale() ?? 0)).toBeGreaterThan(0);
  const box = (await page.locator('.map').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const framed = await map((m) => m.scale());
  await page.mouse.wheel(0, -400);
  await expect.poll(() => map((m) => m.scale())).toBeGreaterThan(framed * 1.2);
  // The topics still settle (two seconds of frames or more): the wheel came first.
  expect(await map((m) => m.fitted())).toBe(false);
  const chosen = await map((m) => m.scale());
  await expect.poll(() => map((m) => m.fitted()), { timeout: 20_000 }).toBe(true);
  // A few frames for a fit to move the camera, had one been made.
  await page.waitForTimeout(300);
  expect(await map((m) => m.scale())).toBeGreaterThan(chosen * 0.98);
});

test('reduced motion shows the still twin: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await paper(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  // The relief of Warm light, on the GPU, and no scene drawing.
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  await expect(page.locator('.map-scene')).toHaveCount(3);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL the scene steps aside and the map is Warm light on the 2D relief', async ({ page }) => {
  const errors = await paper(page, '/graph', 'off');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'paper');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  // The map's own ground is the still twin's (no squares under it), and no fly-by can start.
  const ground = await page.evaluate(() => ({ map: getComputedStyle(document.querySelector('.map')!, '::before').backgroundImage, backdrop: document.documentElement.style.getPropertyValue('--scene-backdrop') }));
  if (ground.backdrop) expect(ground.map).not.toContain(ground.backdrop.replace(/^url\(|\)$/g, ''));
  await scene(page, (s) => s.fly(0.5));
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
