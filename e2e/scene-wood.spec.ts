import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom } from './zoom';

/**
 * ADR 0029: Wood, Brown's animated twin, on the map. As in scene.spec.ts, the headless browser's CPU WebGL is let
 * through as a GPU (`gpu`), or WebGL is turned off. `window.__brainScene` (and its `wood` part, Wood's own checks)
 * exists only on a demo server with test routes.
 */

type GL = 'gpu' | 'off';
type Scene = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  advance(s: number, h?: number): void;
  fixedStep(dt: number | null): void;
  motion(m: 'low' | 'high'): void;
  disturbAt(x: number, y: number): [number, number] | null;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; visit: [number, number]; taps: number; answerUntil: number; agents: Array<{ kind: string; main: boolean; t: number }>; layers: { under: boolean; top: boolean } };
  wood: {
    plane(): { runs: Array<[number, number]>; times: Array<[number, number]>; deep: Array<{ land: number; at: Array<[number, number]> }>; cuts: number[]; t: number; start: number; duration: number } | null;
    ants(): { mode: string; lead: number; speed: number; ants: Array<{ x: number; y: number; vis: number }>; screen: Array<[number, number]> } | null;
  };
};
type Stats = { gpu: boolean; renders: number; scene: number };
type W = Window & { __brainScene: Scene; __reliefStats: Stats; __brainMap: { scale(): number } };

/** Opens a page in Brown with its animation on (Wood), or off, with WebGL let through as a GPU or turned off. */
async function brown(page: Page, path: string, { gl = 'gpu', animated = true }: { gl?: GL; animated?: boolean } = {}): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, animated]) => {
    localStorage.setItem('brain.theme', 'dark');
    localStorage.setItem('brain.palette', 'earth');
    localStorage.setItem('brain.animated', animated ? '1' : '0');
    localStorage.setItem('brain.motion', 'high');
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
  }, [gl, animated] as const);
  await page.goto(path);
  return errors;
}

const state = (page: Page) => page.evaluate(() => (window as unknown as Partial<W>).__brainScene?.state() ?? null);
const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as W).__reliefStats }));
const plane = (page: Page) => page.evaluate(() => (window as unknown as W).__brainScene.wood.plane());
const ants = (page: Page) => page.evaluate(() => (window as unknown as W).__brainScene.wood.ants());

async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
}

/** The map has stopped moving (its opening glide is over): a topic stays put on screen for half a second. */
async function still(page: Page) {
  const where = () => page.evaluate(() => { const m = (window as unknown as { __brainMap: { nodes(): Array<{ id: string }>; screenOf(id: string): { x: number; y: number } } }).__brainMap; return m.screenOf(m.nodes()[0]!.id); });
  await expect.poll(async () => { const a = await where(); await page.waitForTimeout(500); const b = await where(); return Math.hypot(b.x - a.x, b.y - a.y); }, { timeout: 15_000 }).toBeLessThan(0.5);
}

type Sample = { time: number; level: number; answerUntil: number; redraws: number };
/**
 * As in scene.spec.ts: the scene's clock and the ground's redraw count, sampled once a frame in the page (after
 * running `start`), until `until` holds or `max` frames pass; frames and scene seconds, not wall-clock time.
 */
const frames = (page: Page, until: string, max: number, start = '') =>
  page.evaluate(([until, max, start]) => new Promise<Sample[]>((done) => {
    const w = window as unknown as W;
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
const redrawsOver = async (page: Page, n: number) => { const f = await frames(page, 'false', n); return f.at(-1)!.redraws - f[0]!.redraws; };

const painted = (page: Page, index: number) =>
  page.evaluate((index) => {
    const canvas = document.querySelectorAll<HTMLCanvasElement>('.map > .map-scene')[index]!;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n++;
    return n;
  }, index);

/** The agents' two layers hidden (or shown again), so a screenshot shows the ground, the points and the names only. */
const agentLayers = (page: Page, shown: boolean) =>
  page.evaluate((shown) => {
    const layers = document.querySelectorAll<HTMLElement>('.map > .map-scene');
    for (const i of [1, 2]) layers[i]!.style.visibility = shown ? '' : 'hidden';
  }, shown);

/** Map points on the page now (from two topics' places on screen, as the map draws them). */
const onPage = (page: Page, points: Array<[number, number]>) =>
  page.evaluate((points) => {
    type Map = { nodes(): Array<{ id: string; x: number; y: number }>; screenOf(id: string): { x: number; y: number } };
    const map = (window as unknown as { __brainMap: Map }).__brainMap;
    const nodes = map.nodes();
    const a = nodes[0]!, b = nodes.reduce((far, n) => (Math.abs(n.x - a.x) > Math.abs(far.x - a.x) ? n : far));
    const sa = map.screenOf(a.id), sb = map.screenOf(b.id), k = (sb.x - sa.x) / (b.x - a.x);
    return points.map(([x, y]) => [sa.x + (x - a.x) * k, sa.y + (y - a.y) * k] as [number, number]);
  }, points);

// The CI runner draws with software GL and its speed varies (one Sea frame took about 0.2 s here and more there); these
// tests follow scene time and frames, so they get room rather than a wall-clock race.
test.describe.configure({ timeout: 120_000 });
// Software GL draws every pixel on the CPU: a smaller window makes each frame several times cheaper; nothing here
// depends on the window's size.
test.use({ viewport: { width: 960, height: 600 } });

test('picking Wood in Settings runs it on the map, with its backdrop on the other screens', async ({ page }) => {
  const errors = await brown(page, '/settings', { animated: false });
  const html = page.locator('html');
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Wood', exact: true }).click();
  await expect(html).toHaveAttribute('data-scene', 'wood');
  await expect(html).toHaveAttribute('data-motion', 'high');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--scene-backdrop'))).toMatch(/^url\(blob:/);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'wood', failed: false, motion: 'high', level: 1 });
  expect(errors).toEqual([]);
});

test('a called fly-by: the plane above the names, its shadow under them, then gone', async ({ page }) => {
  const errors = await brown(page, '/graph');
  await running(page);
  await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.warm(); s.fly(0.45); s.freeze(true); });
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  expect((await state(page))!.agents[0]!.main).toBe(true);
  await expect.poll(() => painted(page, 2)).toBeGreaterThan(200);
  await expect.poll(() => painted(page, 1)).toBeGreaterThan(50);
  // Past its pass and its linger (the curls it dropped fading), it is gone, and nothing is left on the top layer (a
  // visit of the small agents may have begun by then, so the layers themselves may stay).
  await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.freeze(false); s.setClock(s.state().time + 32); });
  await expect.poll(async () => (await state(page))!.agents.filter((a) => a.main).length).toBe(0);
  await expect.poll(() => painted(page, 2)).toBe(0);
  expect(errors).toEqual([]);
});

// A main fly-by's marks are part of it: the same stripe at Calm as at Lively.
for (const motion of ['high', 'low'] as const) test(`the plane cuts a pale fresh stripe on more than one slab in one pass (${motion === 'high' ? 'Lively' : 'Calm'})`, async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await brown(page, '/graph');
  await running(page);
  if (motion === 'low') {
    await page.evaluate(() => { document.documentElement.dataset.motion = 'low'; });
    // The level eases down in scene seconds: run them at once.
    await expect.poll(async () => (await state(page))!.motion).toBe('low');
    await page.evaluate(() => (window as unknown as W).__brainScene.advance(4));
    expect((await state(page))!.level).toBe(0);
  }
  await still(page);
  // A pass across at least two slabs, well into each (most are; the heading is random).
  await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.warm(); s.fly(0); s.freeze(true); });
  const slabs = (p: Awaited<ReturnType<typeof plane>>) => p!.deep.flatMap((d, k) => (d.land > 0.5 ? [k] : []));
  let pass = await plane(page);
  for (let i = 0; i < 15 && slabs(pass).length < 2; i++) {
    await page.evaluate(() => (window as unknown as W).__brainScene.fly(0));
    pass = await plane(page);
  }
  const cut = slabs(pass).slice(0, 2);
  expect(cut).toHaveLength(2);
  const probes = cut.flatMap((k) => pass!.deep[k]!.at);
  // How freshly planed the wood is at the probes, as the ground's shader reads it (r: 0 old, 1 just cut): read from the
  // scene, not from a screenshot, so a name, a point or a visitor over a probe cannot change the answer.
  const fresh = () => page.evaluate((points) => points.map(([x, y]) => (window as unknown as W).__brainScene.disturbAt(x, y)?.[0] ?? 0), probes);
  const before = await fresh();
  // The pass over those two slabs, run at once in thirtieths of a scene second (a stamp a step, never a gap, however
  // slow the machine), the bench between them skipped.
  for (const k of cut) {
    const [t0, t1] = pass!.times[k]!;
    await page.evaluate(([from, to]) => { const s = (window as unknown as W).__brainScene; s.setClock(from!); s.advance(to! - from!); }, [pass!.start + t0 * pass!.duration - 0.4, pass!.start + (t1 + 0.003) * pass!.duration + 0.1]);
    expect((await plane(page))!.t).toBeGreaterThan(t1 + 0.003);
  }
  expect((await plane(page))!.cuts).toEqual(expect.arrayContaining(cut));
  // The wood under its line is freshly planed now (paler, as the shader draws it), on both slabs.
  const planed = (after: number[]) => [0, 1].filter((i) => [0, 1, 2].some((j) => after[i * 3 + j]! - before[i * 3 + j]! > 0.25));
  await expect.poll(async () => planed(await fresh()), { message: `before ${before.map((v) => v.toFixed(2))}` }).toEqual([0, 1]);
  expect(errors).toEqual([]);
});

test('the ants keep their place across a zoom: their line lives in map units', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await brown(page, '/graph');
  await running(page);
  await still(page);
  // A visit of the small agents now: the ants look for a burned ring near the middle and walk out along it. Now and
  // then they find none in view and stay away for that visit (as designed): then the next visit.
  const walking = async () => (await ants(page))?.ants.filter((a) => a.vis > 0.9).length ?? 0;
  for (let visit = 0; visit < 4; visit++) {
    await page.evaluate(() => {
      const s = (window as unknown as W).__brainScene;
      s.clear();
      // Past the current visit (if one is open), so the next is planned and the ants may come again.
      if (s.state().time >= s.state().visit[0]) s.setClock(s.state().visit[1] + 0.5);
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.setClock(s.state().visit[0] + 0.2); });
    try {
      await expect.poll(walking, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
      break;
    } catch {
      // No ring in view this time.
    }
  }
  expect(await walking()).toBeGreaterThanOrEqual(3);
  // The line, the clock and the scale in one reading: read one after the other, a slow browser moves the ants on
  // between the line and its time, and the distance walked comes out short (the macOS and Windows runners).
  const at = () => page.evaluate(() => {
    const w = window as unknown as W;
    return { line: w.__brainScene.wood.ants()!, time: w.__brainScene.state().time, scale: w.__brainMap.scale() };
  });
  const a = await at();
  expect(a.line.mode).toBe('line');
  // Wheel in on the line.
  const box = (await page.locator('.map').boundingBox())!;
  const lead = a.line.screen[a.line.ants.findIndex((t) => t.vis > 0.9)]!;
  await page.mouse.move(box.x + lead[0], box.y + lead[1]);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(500);
  const b = await at();
  expect(b.scale).toBeGreaterThan(a.scale * 1.3);
  // Still one line, walking on from where it was: each ant moved only as far as it walked in the meantime.
  expect(b.line.mode).toBe('line');
  const walked = a.line.speed * (b.time - a.time);
  expect(b.line.lead).toBeGreaterThanOrEqual(a.line.lead);
  expect(b.line.lead - a.line.lead).toBeLessThanOrEqual(walked * 1.05 + 1e-6);
  a.line.ants.forEach((t, i) => {
    const u = b.line.ants[i]!;
    if (t.vis < 0.9 || u.vis < 0.9) return;
    expect(Math.hypot(u.x - t.x, u.y - t.y)).toBeLessThanOrEqual(walked * 1.1 + a.line.speed * 0.05);
  });
  expect(errors).toEqual([]);
});

test('a click on the bench: a shaving curl that redraws the ground for about a second, then still again', async ({ page }) => {
  await brown(page, '/graph');
  await running(page);
  await still(page);
  // Settled: nothing moves, so the ground is not drawn again over many frames.
  await expect.poll(() => redrawsOver(page, 30), { timeout: 30_000 }).toBe(0);
  // The bench: outside every cluster (a click inside one goes into it) and clear of every name.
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
  await page.evaluate(() => (window as unknown as W).__brainScene.freeze(true));
  await page.mouse.click(spot!.x, spot!.y);
  await expect.poll(async () => (await state(page))!.taps).toBe(1);
  // The curl lasts about a second of scene time (1.1 s); every frame inside it redraws the ground, and then it stops.
  // The clock is held, so the tap's moment is now.
  const tapped = (await state(page))!.time;
  // A tenth of a scene second a frame: the answer lasts a dozen frames on any machine.
  const answer = await frames(page, 's.time > s.answerUntil + 0.2', 2000, '(window).__brainScene.fixedStep(0.1); (window).__brainScene.freeze(false)');
  await page.evaluate(() => (window as unknown as { __brainScene: { fixedStep(dt: number | null): void } }).__brainScene.fixedStep(null));
  const end = answer[0]!.answerUntil;
  expect(end - tapped).toBeGreaterThan(1);
  expect(end - tapped).toBeLessThanOrEqual(1.101);
  const inside = answer.filter((s) => s.time < end - 0.1);
  expect(inside.length).toBeGreaterThan(2);
  expect(answer.findLast((s) => s.time < end - 0.1)!.redraws - answer[0]!.redraws).toBeGreaterThanOrEqual(inside.length - 2);
  // Still again.
  expect(await redrawsOver(page, 30)).toBe(0);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await brown(page, '/graph');
  await running(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('reduced motion shows Brown, the still twin: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await brown(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL Wood steps aside and the map is Brown on the 2D relief', async ({ page }) => {
  const errors = await brown(page, '/graph', { gl: 'off' });
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'wood');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  await page.evaluate(() => (window as unknown as W).__brainScene.fly(0.5));
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
