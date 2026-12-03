import { expect, test, type Page } from '@playwright/test';

// S-258: a domain dropped onto another slides apart. Runs near the end (file name): it moves Mathematics, the
// middle of the map, which other tests' clicks on the map expect where it was.

type Dot = { id: string; x: number; y: number; clusterId: string; domainId: string };
type Area = { id: string; x: number; y: number; r: number; domainId: string };
type Hooks = { nodes(): Dot[]; regions(): Area[]; scale(): number; labelOf(kind: 'domain' | 'region', id: string): { x: number; y: number } | null };
const hooks = (page: Page) => page.evaluate(() => Boolean((window as never as { __brainMap?: Hooks }).__brainMap));
const nodes = (page: Page) => page.evaluate(() => (window as never as { __brainMap: Hooks }).__brainMap.nodes());
const regions = (page: Page) => page.evaluate(() => (window as never as { __brainMap: Hooks }).__brainMap.regions());

/** Waits until no topic has moved for most of a second, and returns where they all are. */
async function still(page: Page): Promise<Dot[]> {
  let last = JSON.stringify(await nodes(page));
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(800);
    const now = JSON.stringify(await nodes(page));
    if (now === last) return JSON.parse(now) as Dot[];
    last = now;
  }
  throw new Error('the map never came to rest');
}
/** Whether the server has every topic's place (and, given a cluster, that cluster where it is now). */
const saved = (page: Page, area?: Area) => async () => {
  const graph = (await (await page.request.get('/api/graph')).json()) as { topics: unknown[]; layout: Record<string, unknown>; regions: Record<string, { x: number; y: number }> };
  const at = area && graph.regions[area.id];
  return Object.keys(graph.layout).length >= graph.topics.length && (!area || (!!at && Math.hypot(at.x - area.x, at.y - area.y) < 0.1));
};
const centre = (list: Area[], domain: string) => {
  const own = list.filter((r) => r.domainId === domain);
  return { x: own.reduce((s, r) => s + r.x, 0) / own.length, y: own.reduce((s, r) => s + r.y, 0) / own.length };
};

test('Mathematics dropped onto Computer Science slides apart: no overlap, far topics stay exactly still, a reload keeps it', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect.poll(() => hooks(page)).toBe(true);
  // A first visit lays a fresh map out and saves it; one reload settles that, so what follows starts from rest.
  await expect.poll(saved(page), { timeout: 20_000 }).toBe(true);
  await page.reload();
  await expect.poll(() => hooks(page)).toBe(true);
  const before = await still(page);
  const areas = await regions(page);
  const label = await page.evaluate(() => (window as never as { __brainMap: Hooks }).__brainMap.labelOf('domain', 'math'));
  expect(label).not.toBeNull();
  const k = await page.evaluate(() => (window as never as { __brainMap: Hooks }).__brainMap.scale());
  const math = centre(areas, 'math');
  const cs = centre(areas, 'cs');
  const to = { x: label!.x + (cs.x - math.x) * k, y: label!.y + (cs.y - math.y) * k };

  // Carry Mathematics by its name right onto the middle of Computer Science, and let go.
  await page.mouse.move(label!.x, label!.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(label!.x + ((to.x - label!.x) * i) / 30, label!.y + ((to.y - label!.y) * i) / 30);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const after = await still(page);
  const placed = await regions(page);

  // It landed: Mathematics is far from where it was, near Computer Science.
  expect(Math.hypot(centre(placed, 'math').x - math.x, centre(placed, 'math').y - math.y)).toBeGreaterThan(200);
  // No two clusters of different domains overlap, and Mathematics keeps the gap between domains from everything.
  for (const a of placed)
    for (const b of placed) {
      if (a.id >= b.id || a.domainId === b.domainId) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      expect(d, `${a.id} on ${b.id}`).toBeGreaterThanOrEqual(a.r + b.r);
      if (a.domainId === 'math' || b.domainId === 'math') expect(d, `${a.id} near ${b.id}`).toBeGreaterThanOrEqual(a.r + b.r + 89);
    }
  // Life, on the far side of the map, did not move at all.
  const was = new Map(before.map((n) => [n.id, n]));
  const life = after.filter((n) => n.domainId === 'life');
  expect(life.length).toBeGreaterThan(10);
  for (const n of life) expect([n.x, n.y], n.id).toEqual([was.get(n.id)!.x, was.get(n.id)!.y]);

  // The layout saved is the one it came to rest in: a reload shows the same, and nothing moves.
  await expect.poll(saved(page, placed.find((r) => r.domainId === 'math')!), { timeout: 10_000 }).toBe(true);
  await page.reload();
  await expect.poll(() => hooks(page)).toBe(true);
  const reloaded = await still(page);
  const rest = new Map(after.map((n) => [n.id, n]));
  // Positions are saved to a tenth of a unit, and a load tidies clusters a hair too close by a few hundredths more.
  for (const n of reloaded) {
    const m = rest.get(n.id)!;
    expect(Math.hypot(n.x - m.x, n.y - m.y), n.id).toBeLessThan(0.15);
  }
});
