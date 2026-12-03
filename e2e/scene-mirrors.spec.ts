import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom, zoomInAndOut } from './zoom';

/**
 * ADR 0029: Dark mirrors (Black's animated twin) on the map. As in scene.spec.ts, the headless browser's software
 * WebGL is let through as if it were a GPU (`gpu`), or WebGL is turned off. `window.__brainScene` is the runtime's
 * test hook (only on a demo server with test routes); the scene adds `mirrors()` (the ray's bounces, whether the next
 * entry is planned) and `land(x, y)` to it.
 */

type GL = 'gpu' | 'off';
type Ray = { standing: boolean; hits: Array<{ kind: string; x: number; y: number }>; pts: Array<{ x: number; y: number }> };
type Hook = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; taps: number; agents: Array<{ kind: string; main: boolean; t: number }>; layers: { under: boolean; top: boolean } };
  mirrors(): { planned: boolean; panes: number; standing: string; named: boolean; ray: Ray | null };
  land(x: number, y: number): number;
};
type Stats = { gpu: boolean; renders: number; scene: number };
type MapHook = {
  labels(): Array<{ box: number[] }>;
  nodes(): Array<{ id: string; x: number; y: number }>;
  regions(): Array<{ id: string; x: number; y: number; r: number }>;
  screenOf(id: string): { x: number; y: number };
  scale(): number;
  labelOf(kind: 'region', id: string): { x: number; y: number } | null;
};

/** Opens a page in Dark mirrors (or the given motion), with WebGL let through as a GPU or turned off. */
async function mirrors(page: Page, path: string, gl: GL = 'gpu', motion: 'low' | 'high' = 'high'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, motion]) => {
    localStorage.setItem('brain.theme', 'dark');
    localStorage.setItem('brain.palette', 'graphite');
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

const hook = <T,>(page: Page, fn: (s: Hook) => T) => page.evaluate((src) => new Function('s', `return (${src})(s)`)((window as unknown as { __brainScene: Hook }).__brainScene), fn.toString()) as Promise<Awaited<T>>;
const state = (page: Page) => page.evaluate(() => (window as unknown as { __brainScene?: Hook }).__brainScene?.state() ?? null);
const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __reliefStats: Stats }).__reliefStats }));

/** The map is up and the scene runs on it; the next ray's entry is planned (ahead of time, once the view is still). */
async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
  await expect.poll(() => hook(page, (s) => s.mirrors?.().planned ?? false), { timeout: 15_000 }).toBe(true);
}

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

test('Dark mirrors is Black’s twin: picked in Settings it runs on the map, with its panes and its backdrop on the other screens', async ({ page }) => {
  const errors = await mirrors(page, '/settings');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-scene', 'mirrors');
  await expect(html).toHaveAttribute('data-palette', 'graphite');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(picker.getByRole('radio', { name: 'Dark mirrors', exact: true })).toHaveAttribute('aria-checked', 'true');
  // The other screens keep Black's colours and get the faint facet seams.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage)).toMatch(/url\("blob:/);
  // Black and back: the scene goes and comes without a reload.
  await picker.getByRole('radio', { name: 'Black', exact: true }).click();
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await picker.getByRole('radio', { name: 'Dark mirrors', exact: true }).click();
  await expect(html).toHaveAttribute('data-scene', 'mirrors');
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'mirrors', failed: false, motion: 'high', level: 1 });
  // The standing panes are on the backdrop layer, under the points.
  expect((await hook(page, (s) => s.mirrors())).panes).toBeGreaterThan(0);
  await expect.poll(() => painted(page, '.map > .map-scene', 0)).toBeGreaterThan(200);
  expect(errors).toEqual([]);
});

test('a called ray: its head travels in on top, the beam lies under the names, then it fades and the layers step aside', async ({ page }) => {
  const errors = await mirrors(page, '/graph');
  await running(page);
  await hook(page, (s) => { s.warm(); s.fly(0.08); s.freeze(true); });
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  const ray = (await state(page))!.agents.find((a) => a.main)!;
  expect(ray.t).toBeGreaterThan(0);
  // The head's glow on the layer over the map's canvas, the beam on the one under it.
  await expect.poll(() => painted(page, '.map > .map-scene', 2)).toBeGreaterThan(20);
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(100);
  expect((await hook(page, (s) => s.mirrors())).ray?.pts.length).toBeGreaterThan(1);
  // Past its stand and its fade it is gone, the layers step aside and the ground is still again.
  await hook(page, (s) => { s.freeze(false); s.setClock(s.state().time + 20); });
  await expect.poll(async () => (await state(page))!.agents.filter((a) => a.main).length).toBe(0);
  await expect.poll(async () => { const a = (await stats(page)).scene; await page.waitForTimeout(500); return (await stats(page)).scene - a; }, { timeout: 15_000 }).toBe(0);
  expect(errors).toEqual([]);
});

// @writes: the drag saves the map's layout, so it runs with the serial tests (playwright.config.ts).
test('the ray is traced against the land as it is now: a region dragged into the standing beam changes its bounces', { tag: '@writes' }, async ({ page }) => {
  // A full-size window: the region to drag is the one farthest from the beam, and its name must be on screen.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await mirrors(page, '/graph');
  await running(page);
  // A standing ray, held still (its clock stopped), so only the land changes.
  await hook(page, (s) => { s.warm(); s.fly(0.5); s.freeze(true); });
  await expect.poll(async () => (await hook(page, (s) => s.mirrors().ray?.standing)) ?? false, { timeout: 30_000 }).toBe(true);
  const before = (await hook(page, (s) => s.mirrors().ray))!;
  // Where to put a region: the middle of the part of the incoming beam that is on screen, away from the names.
  const plan = await page.evaluate((ray) => {
    const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const scene = (window as unknown as { __brainScene: Hook }).__brainScene;
    const n0 = map.nodes()[0]!, s0 = map.screenOf(n0.id), k = map.scale();
    const toScreen = (x: number, y: number) => ({ x: s0.x + (x - n0.x) * k, y: s0.y + (y - n0.y) * k });
    const W = innerWidth, H = innerHeight;
    const inside = (p: { x: number; y: number }) => p.x > 120 && p.x < W - 120 && p.y > 140 && p.y < H - 120;
    // The first stretch of the beam (before any bounce), sampled for points on screen.
    const [a, b] = [ray.pts[0]!, ray.pts[1]!];
    const onBeam: Array<{ x: number; y: number }> = [];
    for (let i = 1; i < 40; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / 40, y: a.y + ((b.y - a.y) * i) / 40 };
      if (inside(toScreen(p.x, p.y))) onBeam.push(p);
    }
    if (!onBeam.length) return null;
    const target = onBeam[Math.floor(onBeam.length / 2)]!;
    // A region with known land at its middle and a name to hold, as far from the beam as possible.
    const RIM = 0.08 * 1.08;
    const candidates = map
      .regions()
      .filter((r) => { const l = map.labelOf('region', r.id); return scene.land(r.x, r.y) > RIM * 4 && l && l.x > 20 && l.x < W - 20 && l.y > 20 && l.y < H - 20; })
      .map((r) => ({ r, d: Math.hypot(r.x - target.x, r.y - target.y) }))
      .sort((p, q) => q.d - p.d);
    const pick = candidates[0];
    if (!pick) return null;
    const label = map.labelOf('region', pick.r.id)!, from = toScreen(pick.r.x, pick.r.y), to = toScreen(target.x, target.y);
    return { label, dx: to.x - from.x, dy: to.y - from.y };
  }, before);
  expect(plan).not.toBeNull();
  const signature = (ray: Ray | null) => (ray ? ray.hits.map((h) => `${h.kind}:${Math.round(h.x / 20)},${Math.round(h.y / 20)}`).join(' ') : '');
  // Drag the region by its name onto the beam and hold it there.
  await page.mouse.move(plan!.label.x, plan!.label.y);
  await page.mouse.down();
  for (let i = 1; i <= 4; i++) await page.mouse.move(plan!.label.x + (plan!.dx * i) / 4, plan!.label.y + (plan!.dy * i) / 4);
  await expect.poll(async () => signature(await hook(page, (s) => s.mirrors().ray)), { timeout: 30_000 }).not.toBe(signature(before));
  // It now strikes a rim before the end of its first stretch: the dragged land, where it lies now. The land glides
  // after the pointer, so a slow computer first traces it on its way there; the end is what counts.
  await expect.poll(async () => (await hook(page, (s) => s.mirrors().ray))?.hits[0]?.kind, { timeout: 30_000 }).toBe('rim');
  await page.mouse.up();
  expect(errors).toEqual([]);
});

test('a still glass is not redrawn; a click on empty glass gets a small glint that redraws it for about a second', async ({ page }) => {
  await mirrors(page, '/graph', 'gpu', 'low');
  await running(page);
  await expect.poll(async () => { const a = (await stats(page)).scene; await page.waitForTimeout(700); return (await stats(page)).scene - a; }, { timeout: 20_000 }).toBe(0);
  // Empty glass: outside every cluster and clear of every name.
  const spot = await page.evaluate(() => {
    const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
    const nodes = map.nodes();
    const n0 = nodes[0]!, s0 = map.screenOf(n0.id), k = map.scale();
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
  const before = await stats(page);
  await page.mouse.click(spot!.x, spot!.y);
  await expect.poll(async () => (await state(page))!.taps).toBe(1);
  await expect.poll(async () => (await stats(page)).scene - before.scene).toBeGreaterThan(2);
  // Over within a second or so: still again.
  await expect.poll(async () => { const a = (await stats(page)).scene; await page.waitForTimeout(500); return (await stats(page)).scene - a; }, { timeout: 10_000 }).toBe(0);
});

test('a standing ray lives in map units: zoomed in 6x and back out it keeps its whole way, bounce for bounce', async ({ page }) => {
  const errors = await mirrors(page, '/graph');
  await running(page);
  type Way = { hits: string; at: { x: number; y: number } | null };
  // Its bounces (map units, to a hundredth of a unit) and where the first one is on screen.
  const way = () =>
    page.evaluate((): Way | null => {
      const ray = (window as unknown as { __brainScene: Hook }).__brainScene.mirrors().ray;
      if (!ray) return null;
      const map = (window as unknown as { __brainMap: MapHook }).__brainMap;
      const n0 = map.nodes()[0]!, s0 = map.screenOf(n0.id), k = map.scale(), h = ray.hits[0];
      return { hits: ray.hits.map((q) => `${q.kind}:${q.x.toFixed(2)},${q.y.toFixed(2)}`).join(' '), at: h ? { x: s0.x + (h.x - n0.x) * k, y: s0.y + (h.y - n0.y) * k } : null };
    });
  // A standing ray that strikes only rims,
  // with its first bounce well inside the view; its clock held, so only the view changes.
  const vw = page.viewportSize()!;
  let before: Way | null = null;
  for (let i = 0; i < 8 && !before; i++) {
    await hook(page, (s) => { s.freeze(false); s.warm(); s.fly(0.5); });
    // The ray settles in scene seconds; a slow runner's frames stretch them.
    await expect.poll(async () => (await hook(page, (s) => s.mirrors().ray?.standing)) ?? false, { timeout: 30_000 }).toBe(true);
    await hook(page, (s) => s.freeze(true));
    const w = await way();
    if (w?.at && /^rim/.test(w.hits) && !/pane/.test(w.hits) && w.at.x > 150 && w.at.x < vw.width - 150 && w.at.y > 150 && w.at.y < vw.height - 150) before = w;
  }
  expect(before).not.toBeNull();
  await zoomInAndOut(page, { at: before!.at!, factor: 6, deep: async () => expect((await way())?.hits).toBe(before!.hits) });
  expect((await way())?.hits).toBe(before!.hits);
  expect(errors).toEqual([]);
});

test('the panes are part of the map: zoomed in, out and panned, the same panes stand, none comes or goes', async ({ page }) => {
  const errors = await mirrors(page, '/graph');
  await running(page);
  await expect.poll(() => hook(page, (s) => s.mirrors().named), { timeout: 15_000 }).toBe(true);
  const before = await hook(page, (s) => s.mirrors().standing);
  expect(before).toMatch(/1/);
  const seen = new Set<string>([before]);
  const look = async () => {
    // Still for longer than a pane decision waits (0.35 s), then as each frame of the next move goes by.
    await page.waitForTimeout(700);
    seen.add(await hook(page, (s) => s.mirrors().standing));
  };
  await zoomInAndOut(page, { factor: 4, deep: look });
  await look();
  const vw = page.viewportSize()!;
  // Zoomed out, then a pan across empty sheet.
  await page.mouse.move(vw.width / 2, vw.height / 2);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
  await look();
  await page.mouse.move(40, vw.height - 40);
  await page.mouse.down();
  await page.mouse.move(260, vw.height - 160, { steps: 12 });
  await page.mouse.up();
  await look();
  expect([...seen]).toEqual([before]);
  expect(errors).toEqual([]);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await mirrors(page, '/graph');
  await running(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('reduced motion shows Black, still: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mirrors(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'graphite');
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL the mirrors step aside and the map is Black on the 2D relief', async ({ page }) => {
  const errors = await mirrors(page, '/graph', 'off');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'mirrors');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  await hook(page, (s) => s.fly(0.5));
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
