import { expect, test, type Page } from '@playwright/test';

/** S-252, ADR 0025: without WebGL, or when it fails, the map's relief is drawn in 2D, with no blank map and no error. */

type Mode = 'off' | 'throws' | 'gpu';
type Stats = { gpu: boolean; renders: number };

/** Opens the map with WebGL off, throwing, or let through on the headless browser's software GL (as if it were a real GPU). */
async function atlas(page: Page, mode: Mode): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript((mode: Mode) => {
    const original = HTMLCanvasElement.prototype.getContext;
    const webgl = ['webgl', 'webgl2', 'experimental-webgl'];
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: Record<string, unknown>) {
      if (webgl.includes(kind) && mode === 'off') return null;
      if (kind === 'webgl2' && mode === 'throws') throw new Error('no WebGL here');
      if (kind !== 'webgl2' || mode !== 'gpu') return original.call(this, kind, options);
      const { failIfMajorPerformanceCaveat: _, ...rest } = options ?? {};
      const gl = original.call(this, kind, rest) as WebGL2RenderingContext | null;
      if (gl && !(gl as unknown as { masked?: boolean }).masked) {
        const read = gl.getParameter.bind(gl);
        gl.getParameter = (p: number) => { const v = read(p); return typeof v === 'string' && /swiftshader|llvmpipe|software/i.test(v) ? 'Test GPU' : v; };
        (gl as unknown as { masked?: boolean }).masked = true;
      }
      return gl;
    } as typeof original;
  }, mode);
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  return errors;
}

const stats = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { __reliefStats: Stats }).__reliefStats }));

/** How many pixels of the map's own (transparent) canvas are painted: the relief's glow covers the known ground. */
const painted = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.map .force-graph-container canvas')!;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n++;
    return n / (canvas.width * canvas.height);
  });

/** The relief is drawn in 2D: the GPU's canvas is hidden, the 2D renderer is live and draws, and it shows. */
async function drawnIn2d(page: Page, errors: string[], floor = 0.08) {
  await expect(page.locator('.map-relief')).toBeHidden();
  await expect.poll(async () => (await stats(page)).gpu).toBe(false);
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(0);
  await expect.poll(() => painted(page)).toBeGreaterThan(floor);
  expect(errors).toEqual([]);
}

/** The GPU path is live on the headless browser's software GL, or the case is skipped. */
async function onGpu(page: Page) {
  const errors = await atlas(page, 'gpu');
  const webgl2 = await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')));
  test.skip(!webgl2, 'this browser hands out no WebGL2 context at all, so there is no GPU path to fail');
  await expect.poll(async () => (await stats(page)).gpu).toBe(true);
  await expect(page.locator('.map-relief')).toBeVisible();
  return errors;
}

test('with WebGL turned off the relief is drawn in 2D', { tag: '@key' }, async ({ page }) => {
  const errors = await atlas(page, 'off');
  await drawnIn2d(page, errors);
});

test('when asking for WebGL2 throws the relief is drawn in 2D', async ({ page }) => {
  const errors = await atlas(page, 'throws');
  await drawnIn2d(page, errors);
});

test('when the GPU takes its context back the relief carries on in 2D', async ({ page }) => {
  const errors = await onGpu(page);
  // Without the relief on it, the map's own canvas holds only the points and names.
  const bare = await painted(page);
  await page.evaluate(() => document.querySelector<HTMLCanvasElement>('.map-relief')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await drawnIn2d(page, errors, bare + 0.05);
  const { renders } = await stats(page);
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await stats(page)).renders).toBeGreaterThan(renders);
});

test('when a GPU draw throws the relief carries on in 2D', async ({ page }) => {
  const errors = await onGpu(page);
  const bare = await painted(page);
  await page.evaluate(() => {
    WebGL2RenderingContext.prototype.drawArrays = () => { throw new Error('driver error'); };
  });
  // A new view makes the GPU draw again.
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -400);
  await drawnIn2d(page, errors, bare + 0.05);
});
