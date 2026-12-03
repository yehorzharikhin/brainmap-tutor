import { expect, test, type Page } from '@playwright/test';
import { flybyThroughZoom } from './zoom';

/**
 * ADR 0029: Pencil space, Warm dark's animated twin, on the map. As in scene.spec.ts (Paper), the headless
 * browser's software WebGL is let through as if it were a GPU (`gpu`), or WebGL is turned off; `window.__brainScene`
 * is the scene's test hook (a demo server with test routes only). Everything is followed in frames and scene
 * seconds through the hook, never in wall-clock windows: the CI runner draws with software GL and is slow.
 */

type GL = 'gpu' | 'off';
type AgentState = { id: number; kind: string; main: boolean; t: number; alpha: number; pos: { x: number; y: number } | null };
type Scene = {
  fly(t?: number): number | null;
  warm(): void;
  clear(): void;
  setClock(t: number): void;
  freeze(on: boolean): void;
  hold(on: boolean): void;
  state(): { id: string; live: boolean; failed: boolean; time: number; level: number; motion: string; nextFlyby: number; answerUntil: number; visit: [number, number]; taps: number; agents: AgentState[]; layers: { under: boolean; top: boolean } };
};
type Stats = { gpu: boolean; renders: number; scene: number };

/** Opens a page in Pencil space (Warm dark, animated) at the given motion, WebGL let through as a GPU or off. */
async function space(page: Page, path: string, gl: GL = 'gpu', motion: 'low' | 'high' = 'high', animated = true): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(([gl, motion, animated]) => {
    localStorage.setItem('brain.theme', 'dark');
    localStorage.removeItem('brain.palette');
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

/** The map is up and the scene runs on it. */
async function running(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(async () => (await state(page))?.live ?? false, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await stats(page)).scene).toBeGreaterThan(0);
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

/**
 * The clock held, the scene moved to each of `times` (scene seconds) in turn: where the agent `id` is at each and
 * how far along its walk, read two frames after the move so the map has stepped the scene on it.
 */
const walk = (page: Page, id: number, times: number[]) =>
  page.evaluate(([id, times]) => new Promise<Array<{ x: number; y: number; t: number } | null>>((done) => {
    const s = (window as unknown as { __brainScene: Scene }).__brainScene;
    const out: Array<{ x: number; y: number; t: number } | null> = [];
    s.freeze(true);
    let i = 0;
    const next = () => {
      if (i >= times.length) return done(out);
      s.setClock(times[i]!);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const a = s.state().agents.find((q) => q.id === id);
        out.push(a?.pos ? { ...a.pos, t: a.t } : null);
        i++;
        next();
      }));
    };
    next();
  }), [id, times] as const);

/** The change from one heading to the next, wrapped into -pi..pi. */
const turnBy = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

// The CI runner draws with software GL and its speed varies (one Sea frame took about 0.2 s here and more there); these
// tests follow scene time and frames, so they get room rather than a wall-clock race.
test.describe.configure({ timeout: 120_000 });
// Software GL draws every pixel on the CPU: a smaller window makes each frame several times cheaper; nothing here
// depends on the window's size.
test.use({ viewport: { width: 960, height: 600 } });

test('Pencil space: picked in Settings it runs on the map, Lively, and the other screens get its quiet stars', async ({ page }) => {
  const errors = await space(page, '/settings', 'gpu', 'high', false);
  const html = page.locator('html');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  // Warm dark, still; down goes to its twin.
  await expect(picker.getByRole('radio', { name: 'Warm dark', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await picker.getByRole('radio', { name: 'Pencil space', exact: true }).click();
  await expect(html).toHaveAttribute('data-scene', 'space');
  await expect(html).toHaveAttribute('data-motion', 'high');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage)).toMatch(/^url\("blob:/);
  await page.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: 'Map' }).click();
  await running(page);
  expect(await state(page)).toMatchObject({ id: 'space', failed: false, motion: 'high', level: 1 });
  // Back to the still theme without a reload: the scene goes.
  await page.locator('.bar-settings').click();
  await picker.getByRole('radio', { name: 'Warm dark', exact: true }).click();
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  expect(errors).toEqual([]);
});

test('a called fly-by: the satellite above the names, its light and trail under them, the ground lit while it flies, then still', async ({ page }) => {
  const errors = await space(page, '/graph');
  await running(page);
  await expect.poll(() => redrawsOver(page, 20), { timeout: 30_000 }).toBe(0);
  await scene(page, (s) => { s.warm(); s.fly(0.45); s.freeze(true); });
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: true, top: true });
  expect((await state(page))!.agents).toMatchObject([{ kind: 'flyby', main: true }]);
  // The body on the top layer; its glow and trail on the layer under the points.
  await expect.poll(() => painted(page, '.map > .map-scene', 2)).toBeGreaterThan(300);
  await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(300);
  // Its light moves over the chart: while it flies, the ground is drawn on (nearly) every frame.
  await scene(page, (s) => s.freeze(false));
  expect(await redrawsOver(page, 12)).toBeGreaterThanOrEqual(8);
  // Near the end of its walk (a fly-by called again replaces it), then past it: it is gone, the layers step aside
  // and the ground, drawn once more without its light, is still again. (All well before the first visit.)
  await scene(page, (s) => s.fly(0.97));
  await expect.poll(async () => (await state(page))!.agents.length, { timeout: 30_000 }).toBe(0);
  const after = (await state(page))!;
  expect(after.time).toBeLessThan(after.visit[0] - 2);
  await expect.poll(async () => (await state(page))!.layers).toEqual({ under: false, top: false });
  await expect.poll(() => redrawsOver(page, 20), { timeout: 30_000 }).toBe(0);
  expect(errors).toEqual([]);
});

test('a click on empty sky: a small chalk star that redraws the ground for about a second', async ({ page }) => {
  await space(page, '/graph');
  await running(page);
  await expect.poll(() => redrawsOver(page, 30), { timeout: 30_000 }).toBe(0);
  // Empty sky: outside every cluster (a click inside one goes into it) and clear of every name.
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
  expect(await redrawsOver(page, 30)).toBe(0);
});

test("a visit: the far rocket and a shooting star behind the topics; the rocket's heading is continuous through its turn", async ({ page }) => {
  test.setTimeout(240_000);
  // Its walk is followed only while it is on screen: a full-size window, as the threshold below assumes.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await space(page, '/graph');
  await running(page);
  // Nothing small before a visit; the schedule's satellite held back, so a visit only.
  await scene(page, (s) => s.hold(true));
  expect((await state(page))!.agents).toEqual([]);
  /** Into the next visit (its window moves on once the last is over): each small kind starts as it opens. */
  const visit = async () => {
    await scene(page, (s) => { s.clear(); s.freeze(false); });
    await frames(page, 'false', 3);
    await scene(page, (s) => s.setClock(s.state().visit[0] + 0.05));
    await expect.poll(async () => (await state(page))!.agents.some((a) => a.kind === 'rocket'), { timeout: 15_000 }).toBe(true);
    return (await state(page))!;
  };
  let turned = false;
  for (let attempt = 0; attempt < 5 && !turned; attempt++) {
    const st = await visit();
    if (attempt === 0) {
      expect(st.agents.map((a) => a.kind).sort()).toEqual(['meteor', 'rocket']);
      expect(st.agents.every((a) => !a.main)).toBe(true);
      expect(st.layers).toEqual({ under: true, top: true });
      // Drawn under the points and names; nothing small on the top layer.
      await expect.poll(() => painted(page, '.map > .map-scene', 1)).toBeGreaterThan(0);
      expect(await painted(page, '.map > .map-scene', 2)).toBe(0);
    }
    const rocket = st.agents.find((a) => a.kind === 'rocket')!;
    // The first 70 s of its walk (it takes 70-95 s; the turn is over by then), at half-second steps of scene time.
    const pts = (await walk(page, rocket.id, Array.from({ length: 140 }, (_, i) => st.time + i * 0.5))).filter((p): p is { x: number; y: number; t: number } => p !== null && p.t < 1);
    expect(pts.length).toBeGreaterThan(100);
    const heads: number[] = [], steps: number[] = [];
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i]!.x - pts[i - 1]!.x, dy = pts[i]!.y - pts[i - 1]!.y;
      heads.push(Math.atan2(dy, dx));
      steps.push(Math.hypot(dx, dy));
    }
    // Never a jump or a stop: each half second it moves about as far as the last (its speed eases).
    for (let i = 1; i < steps.length; i++) expect(Math.abs(steps[i]! - steps[i - 1]!)).toBeLessThan(steps[i - 1]! * 0.08);
    // One continuous curve: the heading turns by under 0.4 rad a half second (0.31 at the tightest), and how fast it
    // turns changes gently from step to step (no kink); right round is about half a turn.
    let total = 0, last = 0;
    for (let i = 1; i < heads.length; i++) {
      const d = turnBy(heads[i - 1]!, heads[i]!);
      expect(Math.abs(d)).toBeLessThan(0.4);
      if (i > 1) expect(Math.abs(d - last)).toBeLessThan(0.16);
      last = d;
      total += d;
    }
    turned = Math.abs(total) > Math.PI * 0.8;
    expect(Math.abs(total) < 0.6 || (turned && Math.abs(total) < Math.PI * 1.25)).toBe(true);
  }
  // Four in five turn right round.
  expect(turned).toBe(true);
  // At Calm the small ones leave, fading out.
  await visit();
  await page.evaluate(() => { document.documentElement.dataset.motion = 'low'; });
  await expect.poll(async () => (await state(page))!.agents.filter((a) => !a.main).length, { timeout: 30_000 }).toBe(0);
  expect((await state(page))!.motion).toBe('low');
  expect(errors).toEqual([]);
});

test('a called fly-by lives through a zoom in and back out: the same one, at full strength, further along its way', async ({ page }) => {
  const errors = await space(page, '/graph');
  await running(page);
  await flybyThroughZoom(page);
  expect(errors).toEqual([]);
});

test('reduced motion shows the still twin, Warm dark: no scene at all', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await space(page, '/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-scene', /.+/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await state(page)).toBeNull();
  expect((await stats(page)).scene).toBe(0);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
});

test('without WebGL the scene steps aside and the map is Warm dark on the 2D relief', async ({ page }) => {
  const errors = await space(page, '/graph', 'off');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-scene', 'space');
  await expect.poll(async () => (await state(page))?.failed ?? null, { timeout: 15_000 }).toBe(true);
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  expect((await stats(page)).gpu).toBe(false);
  expect((await stats(page)).scene).toBe(0);
  // No fly-by and no visit can start.
  await scene(page, (s) => { s.fly(0.5); s.setClock(s.state().visit[0] + 0.05); });
  await page.waitForTimeout(500);
  expect((await state(page))!.agents.filter((a) => !a.main)).toEqual([]);
  for (const layer of await page.locator('.map-scene').all()) await expect(layer).toBeHidden();
  expect(errors).toEqual([]);
});
