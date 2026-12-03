import { expect, test, type Page } from '@playwright/test';

/**
 * ADR 0029: an agent lives in map units, so a zoom or a pan never ends, restarts or moves it. Shared by the scenes'
 * browser tests: a wheel zoom in and back out, waited for on the map's own scale, and a called fly-by followed through
 * it in scene seconds (never wall-clock windows).
 */

type Live = { id: number; kind: string; main: boolean; t: number; alpha: number };
type Hook = { fly(t?: number): number | null; warm(): void; freeze(on: boolean): void; fixedStep(dt: number | null): void; advance(s: number, h?: number): void; state(): { time: number; agents: Live[] } };
type W = Window & { __brainScene: Hook; __brainMap: { scale(): number } };

/** Polls a frame or two apart, not with Playwright's backing-off default (100 ms, then 250, 500, 1000). */
const FAST = [16, 32, 50, 100];

export const mapScale = (page: Page) => page.evaluate(() => (window as unknown as W).__brainMap.scale());
const sceneState = (page: Page) => page.evaluate(() => (window as unknown as W).__brainScene.state());

/**
 * Wheels the map in about (x, y) (CSS px in the map; its middle by default) until it is `factor` times closer, one
 * notch at a time (each waited for on the map's scale), calls `deep` there, then wheels back out to where it was.
 * steps: the scene's clock is held while each notch lands, runs on until it has ticked (the scene lives a frame or two
 * at every zoom on the way, each frame exactly 1/60 s) and is held again, so a slow software-rendered browser (the
 * 2-core Windows runner) does not age the agents meanwhile.
 */
export async function zoomInAndOut(page: Page, { at, factor = 4, deep, steps = false }: { at?: { x: number; y: number }; factor?: number; deep?: () => Promise<void>; steps?: boolean } = {}): Promise<{ from: number; to: number }> {
  const box = (await page.locator('.map').boundingBox())!;
  await page.mouse.move(box.x + (at?.x ?? box.width / 2), box.y + (at?.y ?? box.height / 2));
  const from = await mapScale(page);
  const freeze = (on: boolean) => page.evaluate((on) => (window as unknown as W).__brainScene.freeze(on), on);
  if (steps) await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.freeze(true); s.fixedStep(1 / 60); });
  const notch = async (dy: number) => {
    const before = await mapScale(page);
    if (steps) await freeze(true);
    await page.mouse.wheel(0, dy);
    if (dy < 0) await expect.poll(() => mapScale(page), { intervals: FAST }).toBeGreaterThan(before * 1.02);
    else await expect.poll(() => mapScale(page), { intervals: FAST }).toBeLessThan(before / 1.02);
    if (!steps) return;
    const t = (await sceneState(page)).time;
    await freeze(false);
    await expect.poll(async () => (await sceneState(page)).time, { intervals: FAST }).toBeGreaterThan(t);
    await freeze(true);
  };
  let notches = 0;
  while ((await mapScale(page)) < from * factor && notches < 16) {
    await notch(-200);
    notches++;
  }
  const to = await mapScale(page);
  await deep?.();
  for (let i = 0; i < notches; i++) await notch(200);
  await expect.poll(async () => Math.abs((await mapScale(page)) / from - 1), { intervals: FAST }).toBeLessThan(0.02);
  if (steps) await page.evaluate(() => { const s = (window as unknown as W).__brainScene; s.fixedStep(null); s.freeze(false); });
  return { from, to };
}

/**
 * A fly-by called `t` of the way along, followed through a zoom in and back out: afterwards it is the same one,
 * still alive at full strength and further along its way (in scene seconds). `deep` runs while zoomed in.
 */
export async function flybyThroughZoom(page: Page, { t = 0.3, factor = 4, deep }: { t?: number; factor?: number; deep?: () => Promise<void> } = {}): Promise<{ before: Live; after: Live }> {
  // Each notch is waited for in frames, and a software-rendered scene draws a few frames a second.
  test.info().setTimeout(test.info().timeout + 90_000);
  const id = await page.evaluate((t) => { const s = (window as unknown as W).__brainScene; s.warm(); return s.fly(t); }, t);
  expect(id).not.toBeNull();
  const main = async () => (await sceneState(page)).agents.find((a) => a.main && a.id === id) ?? null;
  const start = await sceneState(page);
  const before = (await main())!;
  expect(before).not.toBeNull();
  const zoom = await zoomInAndOut(page, { factor, deep, steps: true });
  expect(zoom.to).toBeGreaterThan(zoom.from * factor * 0.98);
  // Half a scene second more (run at once, not waited for), then: the same fly-by, at full strength, further along.
  await page.evaluate((t) => { const s = (window as unknown as W).__brainScene; s.advance(Math.max(0, t - s.state().time)); }, start.time + 0.6);
  const after = await main();
  expect(after).not.toBeNull();
  expect(after!.alpha).toBeGreaterThan(0.99);
  expect(after!.t).toBeGreaterThan(before.t);
  return { before, after: after! };
}
