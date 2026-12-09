import { expect, test, type Page } from '@playwright/test';

type MapHandle = {
  screenOf(id: string): { x: number; y: number } | null;
  labelOf(kind: 'domain' | 'region', id: string): { x: number; y: number } | null;
  regionOf(id: string): { x: number; y: number } | null;
  scale(): number;
  routes(): { before: number; after: number } | null;
  scoped(): string[] | null;
  labels(): Array<{ kind: string; id: string; text: string; box: [number, number, number, number]; leader: boolean }>;
};

/** Pairs of names on the map whose boxes overlap (S-187 review: none may). */
const overlaps = (page: Page) =>
  map(page, (m) => {
    const all = m.labels();
    const out: string[] = [];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i]!.box;
        const b = all[j]!.box;
        if (a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]) out.push(`${all[i]!.text} | ${all[j]!.text}`);
      }
    return out;
  });
const map = <T,>(page: Page, fn: (m: MapHandle) => T) =>
  page.evaluate(`(${fn.toString()})(window.__brainMap)`) as Promise<T>;

/** Waits until the map has been laid out and its positions saved. */
async function mapReady(page: Page) {
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await expect
    .poll(async () => Object.keys((await (await page.request.get('/api/graph')).json()).layout).length, { timeout: 25_000 })
    .toBeGreaterThan(600);
}

test('today leads with one pick, lists more, and shows an overview', { tag: '@key' }, async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tdy-title')).not.toBeEmpty();
  await expect(page.locator('.tdy-lead').getByRole('button', { name: /^Start/ })).toBeVisible();
  await expect(page.locator('.tdy-why')).not.toBeEmpty();
  // S-208: about ten picks in all, and no search box here (the top bar's search finds the rest).
  await expect(page.locator('.tdy-card .tdy-row')).toHaveCount(9);
  await expect(page.getByLabel('Find something else to learn')).toHaveCount(0);
  // Times read as people say them: quarters under an hour, half hours above; never a fraction sign.
  for (const time of await page.locator('.tdy-row-time').allTextContents()) expect(time).toMatch(/^(5|15|30|45) min$|^\d+(\.5)? h$/);
  await expect(page.locator('.tdy-facts')).not.toContainText(/[¼½¾]/);
  // The five regions known best, each a bar and no number; the rest unfold.
  await expect(page.locator('.tdy-regions li')).toHaveCount(5);
  await expect(page.locator('.tdy-regions')).not.toContainText('%');
  await page.getByRole('button', { name: 'All 9' }).click();
  await expect(page.locator('.tdy-regions li')).toHaveCount(9);
  // S-144: today against the daily goal, the week, the streak; nothing says "verified" or "fading".
  await expect(page.locator('.tdy-goal')).toContainText('/ 30 min');
  await expect(page.locator('.tdy-goal')).toContainText('in a row');
  // S-208: the streak's calendar lies over the page with a legend; a click keeps it, Escape lets it go.
  await page.locator('.tdy-goal-streak').click();
  await expect(page.locator('.tdy-cal-card')).toContainText('goal met');
  await page.keyboard.press('Escape');
  await page.mouse.move(300, 600);
  await expect(page.locator('.tdy-cal-card')).toHaveCount(0);
  await expect(page.locator('.tdy-week span')).toHaveCount(7);
  await expect(page.locator('main.tdy')).not.toContainText(/verified|fading|guess/i);
});

test('number keys start a card item, in the app by default and in a terminal when chosen', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tdy-card .tdy-row')).toHaveCount(9);
  await page.keyboard.press('2');
  await expect(page).toHaveURL(/\/learn\?topic=/);
  await expect(page.locator('.msg-tutor').first()).toContainText('breadth-first search');
  await page.evaluate(() => localStorage.setItem('brain.sessions', 'terminal'));
  await page.goto('/');
  await expect(page.locator('.tdy-card .tdy-row')).toHaveCount(9);
  await page.keyboard.press('2');
  await expect(page.locator('.toast')).toContainText('claude --model opus "/learn');
});

test('"I know this" records the level and can be undone', { tag: '@key' }, async ({ page }) => {
  await page.goto('/');
  const first = await page.locator('.tdy-title').innerText();
  await page.locator('.tdy-lead').getByRole('button', { name: 'I know this' }).click();
  await expect(page.locator('.toast')).toContainText('set to');
  await expect(page.locator('.tdy-title')).not.toHaveText(first);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.tdy-title')).toHaveText(first);
});

test('search opens a topic; its level is set with one click and undone', { tag: '@key' }, async ({ page }) => {
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await page.keyboard.press('/');
  // S-137: the search forgives typos.
  await page.getByPlaceholder('Find…').fill('virtul memroy');
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Virtual memory and paging');
  await expect(page).toHaveURL(/topic=virtual-memory/);
  // S-136: the card shows the level, the steps of about half an hour, one button; the rest is in the entry.
  await expect(panel.locator('.card-steps li').first()).toContainText('min');
  await expect(panel.locator('.rung')).toHaveCount(0);
  await panel.getByRole('button', { name: /^Expand/ }).click();
  // S-322: the levels wait folded in the entry.
  await expect(panel.locator('.rung')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Levels' }).click();
  await expect(panel.locator('.rung')).toHaveCount(3);
  await panel.getByRole('button', { name: /^Smaller/ }).click();
  await expect(panel.locator('.rung')).toHaveCount(0);

  // S-129: only the level you have is shown; a click opens the four. S-321: it says it can be changed.
  const current = panel.locator('.level-name');
  await expect(panel.locator('.level-now')).toHaveAccessibleName(/^Level: Basics.*\. Change$/);
  await expect(current).toHaveText('Basics');
  await panel.locator('.level-now').click();
  await panel.getByRole('radio', { name: 'Mastered' }).click();
  await expect(current).toHaveText('Mastered');
  await expect(panel).not.toContainText(/Self-rated|Estimated|guess/i);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(current).toHaveText('Basics');

  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('a blocked topic says what it needs first', async ({ page }) => {
  await page.goto('/graph?topic=memory-reclamation');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await expect(panel.locator('.panel-foot-note')).toContainText('Not ready');
  await panel.getByRole('button', { name: /^Expand/ }).click(); // the card shows the essentials; the entry has the rest
  await expect(panel.locator('.ref[data-missing]').first()).toBeVisible();
});

test('checking a level runs in the app, never in a terminal', async ({ page, request }) => {
  await page.goto('/graph?topic=binary-search-technique');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await panel.getByRole('button', { name: /^Expand/ }).click();
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Check my level with the tutor' }).click();
  await expect(page).toHaveURL(/\/learn\?topic=binary-search-technique/);
  await expect(page.locator('.msg-tutor').first()).toBeVisible();
  await expect(page.locator('.toast')).not.toContainText(/terminal|claude --model/);
  // The tests after this one start with no session open.
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });
  await request.post('/api/sessions/close', { data: {} });
});

test('topics can be renamed, rewired, added and split from the panel', async ({ page }) => {
  await page.goto('/graph?topic=binary-search-technique');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Binary search and parametric search');
  await panel.getByRole('button', { name: /^Expand/ }).click();
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();

  await panel.getByLabel('Topic name').fill('Binary search, properly');
  await panel.getByRole('button', { name: 'Rename' }).click();
  await expect(page.locator('.toast')).toContainText('Renamed');

  // Add a prerequisite, then refuse one that would make a loop.
  await panel.getByPlaceholder('Add something this builds on…').fill('arrays, hashing');
  await panel.locator('.finder li button').first().click();
  await expect(panel.locator('.ref-title', { hasText: 'Arrays, hashing and hash tables' })).toBeVisible();
  await panel.getByPlaceholder('Add something this builds on…').fill('balanced search');
  await panel.locator('.finder li button').first().click();
  await expect(page.locator('.toast')).toContainText('loop');

  await panel.locator('.ref-row', { hasText: 'Arrays, hashing' }).getByRole('button', { name: /Remove/ }).click();
  await expect(panel.locator('.ref-title', { hasText: 'Arrays, hashing and hash tables' })).toHaveCount(0);

  // Add a topic that builds on this one.
  await panel.getByRole('button', { name: 'Add a topic that builds on this' }).click();
  const dialog = page.getByRole('dialog', { name: 'New topic' });
  await dialog.getByPlaceholder('Warp shuffle intrinsics').fill('Fractional cascading');
  await dialog.getByRole('button', { name: 'Add topic' }).click();
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Fractional cascading');
  await panel.getByRole('button', { name: /^Expand/ }).click(); // the card shows the essentials; the entry has the rest
  await expect(panel.locator('.ref-title', { hasText: 'Binary search, properly' })).toBeVisible();

  // Split it, then undo the split.
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await panel.locator('.panel-split textarea').fill('Fractional cascading: idea\nFractional cascading: in practice');
  await panel.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Fractional cascading: idea');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Fractional cascading');
});

test('search finds domains and clusters too, typos forgiven, and focuses them on the map', async ({ page }) => {
  await page.goto('/graph');
  await mapReady(page);
  // S-190: a domain, misspelt.
  await page.keyboard.press('/');
  await page.getByPlaceholder('Find…').fill('mathematcs');
  await expect(page.locator('.palette-item[data-selected="true"]')).toContainText('Mathematics');
  await page.keyboard.press('Enter');
  await expect.poll(() => map(page, (m) => m.scoped()?.length ?? 0)).toBeGreaterThan(3);
  // A cluster, misspelt: only that cluster is in focus.
  await page.keyboard.press('/');
  await page.getByPlaceholder('Find…').fill('probablity');
  await expect(page.locator('.palette-group', { hasText: 'Clusters' }).locator('.palette-item').first()).toContainText('Probability');
  await page.locator('.palette-group', { hasText: 'Clusters' }).locator('.palette-item').first().click();
  await expect.poll(() => map(page, (m) => m.scoped()?.length ?? 0)).toBe(1);
});

test('three views, a key that unfolds when pointed at; theme and keyboard navigation work', { tag: '@key' }, async ({ page }) => {
  await page.goto('/graph');
  // S-130: three views; what each means is on hover, not written over the map.
  await expect(page.getByRole('tablist', { name: 'View' }).getByRole('tab')).toHaveText([/^Known/, /^Next/, /^Foundations/]);
  await page.getByRole('tab', { name: /^Next/ }).click();
  await expect(page.getByRole('tab', { name: /^Next/ })).toHaveAttribute('aria-selected', 'true');
  // S-187: each view answers one question (on hover) and lights only a handful, so only Known keeps a count.
  await expect(page.getByRole('tab', { name: /^Next/ })).toHaveAttribute('title', /What should I learn next\?/);
  await expect(page.getByRole('tab', { name: /^Next/ })).not.toContainText(/[0-9]/);
  await page.waitForTimeout(800);
  expect(await overlaps(page)).toEqual([]);
  await page.getByRole('tab', { name: /^Foundations/ }).click();
  await expect(page.getByRole('tab', { name: /^Foundations/ })).toHaveAttribute('title', /basics/);
  await page.waitForTimeout(800);
  expect(await overlaps(page)).toEqual([]);
  await page.getByRole('tab', { name: /^Known/ }).click();
  // S-211: no count on any view.
  await expect(page.getByRole('tab', { name: /^Known/ })).not.toContainText(/[0-9]/);

  // S-132: the key unfolds while pointed at and folds when the pointer leaves; the zoom control too.
  await expect(page.locator('.mapkey-body')).toHaveCount(0);
  await page.locator('.mapkey').hover();
  await expect(page.locator('.mapkey-body')).toContainText('Unexplored');
  await expect(page.locator('.mapkey-body')).toContainText('Mastered');
  await expect(page.locator('.mapkey-body')).not.toContainText(/guess|verified|fading/i);
  await page.mouse.move(700, 450);
  await expect(page.locator('.mapkey-body')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Whole map' })).toBeHidden();
  await page.locator('.zoomer').hover();
  await expect(page.getByRole('button', { name: 'Whole map' })).toBeVisible();
  await page.mouse.move(700, 450);

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Switch to the light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/$/);
  await page.keyboard.press('g');
  await expect(page).toHaveURL(/\/graph/);
});

test('Foundations shows the weak layers under its basics, quieter the deeper they lie (S-225)', async ({ page }) => {
  type Lit = { id: string; depth: number; supports: string | null; emphasis: number | null };
  const lit = () => page.evaluate(() => (window as unknown as { __brainMap: { foundations(): Lit[] } }).__brainMap.foundations());
  await page.goto('/graph');
  await mapReady(page);
  await page.getByRole('tab', { name: /^Foundations/ }).click();
  await expect.poll(async () => (await lit()).filter((n) => n.depth > 0).length).toBeGreaterThan(0);
  const all = await lit();
  const basics = all.filter((n) => n.depth === 0);
  // The basics stay few and in full; more is lit than the basics alone, each layer fainter than the one above.
  expect(basics.length).toBeLessThanOrEqual(6);
  expect(all.length).toBeGreaterThan(basics.length);
  for (const n of basics) expect(n.emphasis).toBe(1);
  const byId = new Map(all.map((n) => [n.id, n]));
  for (const n of all.filter((x) => x.depth > 0)) {
    expect(n.depth).toBeLessThanOrEqual(3);
    expect(byId.get(n.supports!)?.depth).toBe(n.depth - 1);
    expect(n.emphasis!).toBeLessThan(byId.get(n.supports!)!.emphasis!);
  }
  // Close up the deeper names come in, and still no two names overlap.
  await page.waitForTimeout(800);
  expect(await overlaps(page)).toEqual([]);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(1200);
  expect(await overlaps(page)).toEqual([]);
});

test('double-click pins a topic and double-click frees it again', async ({ page }) => {
  await page.goto('/graph?topic=cpu-caches');
  await mapReady(page);
  await page.waitForTimeout(1200);
  const pinned = async () => (await (await page.request.get('/api/graph')).json()).layout['cpu-caches']?.pinned;
  const at = await map(page, (m) => m.screenOf('cpu-caches'));
  expect(at).not.toBeNull();

  await page.mouse.dblclick(at!.x, at!.y);
  await expect(page.locator('.toast')).toContainText('Pinned');
  await expect.poll(pinned, { timeout: 8000 }).toBe(true);

  await page.waitForTimeout(500);
  const again = await map(page, (m) => m.screenOf('cpu-caches'));
  await page.mouse.dblclick(again!.x, again!.y);
  await expect(page.locator('.toast')).toContainText('Unpinned');
  await expect.poll(pinned, { timeout: 8000 }).toBe(false);
});

test('a cluster can be dragged by its name and stays where it was put', async ({ page }) => {
  await page.goto('/graph');
  await mapReady(page);
  await page.waitForTimeout(1500);
  const handle = await map(page, (m) => m.labelOf('region', 'calculus') ?? m.labelOf('region', 'linear-algebra'));
  expect(handle).not.toBeNull();
  const id = (await map(page, (m) => (m.labelOf('region', 'calculus') ? 'calculus' : 'linear-algebra'))) as string;
  const before = await page.evaluate((region) => (window as unknown as { __brainMap: MapHandle }).__brainMap.regionOf(region), id);

  await page.mouse.move(handle!.x, handle!.y);
  await page.mouse.down();
  await page.mouse.move(handle!.x + 60, handle!.y + 40, { steps: 6 });
  await page.mouse.up();
  // S-211: a group has weight: it glides the last of the way after it is let go.
  await page.waitForTimeout(1200);

  const after = await page.evaluate((region) => (window as unknown as { __brainMap: MapHandle }).__brainMap.regionOf(region), id);
  expect(after!.x).toBeGreaterThan(before!.x + 20);
  expect(after!.y).toBeGreaterThan(before!.y + 10);
  await expect
    .poll(async () => (await (await page.request.get('/api/graph')).json()).regions[id]?.x, { timeout: 8000 })
    .toBeCloseTo(after!.x, 0);
});

test('a cluster dropped into another domain springs back to its own', async ({ page }) => {
  await page.goto('/graph');
  await mapReady(page);
  await page.waitForTimeout(1500);
  const id = (await map(page, (m) => (m.labelOf('region', 'calculus') ? 'calculus' : 'linear-algebra'))) as string;
  const handle = await page.evaluate((region) => (window as unknown as { __brainMap: MapHandle }).__brainMap.labelOf('region', region), id);
  const before = await page.evaluate((region) => (window as unknown as { __brainMap: MapHandle }).__brainMap.regionOf(region), id);
  // Drop it on a Computer Science topic.
  const target = await map(page, (m) => m.screenOf('cpu-caches'));
  expect(handle && target).toBeTruthy();
  await page.mouse.move(handle!.x, handle!.y);
  await page.mouse.down();
  await page.mouse.move(target!.x, target!.y, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('.toast')).toContainText('so it went back');
  await expect
    .poll(async () => {
      const now = await page.evaluate((region) => (window as unknown as { __brainMap: MapHandle }).__brainMap.regionOf(region), id);
      return Math.hypot(now!.x - before!.x, now!.y - before!.y);
    }, { timeout: 5000 })
    .toBeLessThan(1);
});

test('clicking a domain or a cluster name focuses there; Esc lets the whole map back', async ({ page }) => {
  await page.goto('/graph');
  await mapReady(page);
  await page.waitForTimeout(1500);
  const domain = await map(page, (m) => m.labelOf('domain', 'math'));
  expect(domain).not.toBeNull();
  await page.mouse.click(domain!.x, domain!.y);
  await expect.poll(() => map(page, (m) => m.scoped()?.length ?? 0)).toBeGreaterThan(3);
  // The focused domain is named on the map, not again in a caption by the zoom (S-187 review).
  await expect(page.locator('.map-scope')).toHaveCount(0);

  await page.waitForTimeout(900);
  const cluster = await map(page, (m) => m.labelOf('region', 'calculus') ?? m.labelOf('region', 'linear-algebra'));
  expect(cluster).not.toBeNull();
  await page.mouse.click(cluster!.x, cluster!.y);
  await expect.poll(() => map(page, (m) => m.scoped())).toHaveLength(1);

  await page.keyboard.press('Escape');
  await expect.poll(() => map(page, (m) => m.scoped())).toBeNull();
  await expect(page.locator('.map-scope')).toHaveCount(0);
});

test('pointing at a topic draws at most five lines each way; selecting it shows all', async ({ page }) => {
  // Vectors and matrices opens more than five topics.
  await page.goto('/graph?topic=vectors-matrices');
  await mapReady(page);
  await page.waitForTimeout(1200);
  await expect.poll(() => map(page, (m) => m.routes()?.after ?? 0)).toBeGreaterThan(5);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  const at = await map(page, (m) => m.screenOf('vectors-matrices'));
  await page.mouse.move(at!.x, at!.y);
  await expect.poll(() => map(page, (m) => m.routes())).toEqual({ before: expect.any(Number), after: 5 });
  const drawn = await map(page, (m) => m.routes());
  expect(drawn!.before + drawn!.after).toBeLessThanOrEqual(10);
  // The tooltip is the name, the place and the level, nothing to read through.
  await expect(page.locator('.map-tip-level')).toBeVisible();
  await expect(page.locator('.map-tip')).not.toContainText(/estimate|Drag to move/);
});

test('a recorded session updates the open app by itself, with Undo', { tag: '@key' }, async ({ page, request }) => {
  await page.goto('/graph?topic=virtual-memory');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText('Virtual memory and paging');
  const before = await panel.locator('.level-name').innerText();
  await panel.getByRole('button', { name: /^Expand/ }).click();

  // The tutor starts a session: the bar and the panel say so.
  await request.post('/api/sessions/start', { data: { topicId: 'virtual-memory', type: 'learn', targetLevel: 3 } });
  await expect(page.locator('.bar-session')).toContainText('Virtual memory and paging');
  await expect(panel.locator('.panel-foot')).toContainText('In session');

  // The tutor records the result and a note; nothing is clicked in the app.
  await request.post('/api/sessions/record', {
    data: { topicId: 'virtual-memory', type: 'learn', minutes: 35, levelAfter: 3, fsrsRating: 'good', misconceptions: ['Confused TLB reach with page size'], summary: 'Walked a four-level page table by hand.' },
  });
  await request.put('/api/topics/virtual-memory/note', { data: { markdown: '## Key ideas\n\n- The TLB caches translations.\n\n<script>window.__xss = 1</script>' } });

  await expect(panel.locator('.level-name')).toHaveText('Mastered');
  await expect(page.locator('.bar-session')).toHaveCount(0);
  await expect(panel.locator('.prose')).toContainText('The TLB caches translations');
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await expect(panel.locator('.troubles')).toContainText('TLB reach');
  await expect(panel.locator('.card-spent')).toContainText('on this topic');
  await panel.getByRole('button', { name: 'History' }).click();
  await expect(panel.locator('.history')).toContainText('35 min');

  // Take the note back, then the session.
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(panel.locator('.prose')).toHaveCount(0);
  const undoId = (await (await request.post('/api/sessions/record', { data: { topicId: 'virtual-memory', type: 'quiz', levelAfter: 3 } })).json()).undoId;
  await request.post(`/api/undo/${undoId}`);
  await expect(panel.locator('.level-name')).toHaveText('Mastered');
  await request.post('/api/topics/virtual-memory/mastery', { data: { level: ['New', 'Basics', 'Solid', 'Mastered'].indexOf(before) } });
});

test('the panel launches sessions and offers a prompt for other chats', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => localStorage.setItem('brain.sessions', 'terminal'));
  await page.goto('/graph?topic=virtual-memory');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await panel.getByRole('button', { name: 'Quiz me' }).click();
  await expect(page.locator('.toast')).toContainText('claude --model opus "/quiz virtual-memory"');
  await panel.getByRole('button', { name: /^Expand/ }).click(); // the card shows the essentials; the entry has the rest
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /^Copy a prompt/ }).click();
  await expect(page.locator('.toast')).toContainText('Prompt copied');
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain('Virtual memory and paging');
  expect(prompt).toContain('"topicId": "virtual-memory"');
});

test('a pasted result is previewed, applied and can be undone', { tag: '@key' }, async ({ page }) => {
  await page.goto('/settings');
  // S-196: in the main list, not behind Advanced.
  await page.getByRole('button', { name: 'Add a session result' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a session result' });
  await dialog.locator('textarea').fill('not a result');
  // Plain words are not an error: the AI reads them on Read, once there is enough to read.
  await expect(dialog.locator('.dialog-problem')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Read' })).toBeDisabled();
  await dialog.locator('textarea').fill('```json\n{"topicId":"asymptotic-notation","type":"learn","minutes":20,"levelAfter":3,"summary":"Solid."}\n```');
  await expect(dialog.locator('.paste-title')).not.toBeEmpty();
  await expect(dialog.locator('.paste-change')).toContainText('Mastered');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/topic=asymptotic-notation/);
  await expect(page.locator('.level-name')).toHaveText('Mastered');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.level-name')).not.toHaveText('Mastered');
});

test('a result from another AI in its own words is read by the AI, previewed and applied (S-196)', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Add a session result' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a session result' });
  await dialog.locator('textarea').fill('ChatGPT: today we practised graph traversal. You ran BFS and DFS by hand on three small graphs.');
  await dialog.getByRole('button', { name: 'Read' }).click();
  await expect(dialog.locator('.paste-title')).toContainText('Graph traversal');
  await expect(dialog.locator('.paste-title')).toHaveAttribute('title', /Read by your AI/);
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/topic=graph-traversal/);
  await expect(page.locator('.toast').getByRole('button', { name: 'Undo' })).toBeVisible();
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
});

test('Settings shows usage so far: today, this week, this month, details on click (S-195)', async ({ page }) => {
  // One call to the scripted AI, so there is use to show whatever ran before.
  await page.request.post('/api/sessions/read', { data: { text: 'Claude: we went over graph traversal, BFS and DFS, on small graphs.' } });
  await page.goto('/settings');
  const usage = page.locator('.usage');
  await expect(usage.locator('.usage-line')).toHaveText(/^Today \S+ · This week \S+ · This month \S+/);
  await usage.locator('.usage-line').click();
  await expect(usage.locator('.usage-table tbody tr')).toHaveCount(3);
  await expect(usage.locator('.usage-models li').first()).toBeVisible();
});

test('settings keep what the tutor learned: add, edit, switch off, delete', async ({ page, request }) => {
  await page.goto('/settings');
  // The simple page first; the tutor's instructions, key bindings and models are behind Advanced (S-118).
  await expect(page.getByRole('heading', { name: 'How the tutor teaches you' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Advanced' }).click();
  await expect(page.getByRole('heading', { name: 'How the tutor teaches you' })).toBeVisible();
  // Said during a session, saved by the tutor: it appears without a reload.
  await request.post('/api/profile/preferences', { data: { text: 'Shorter explanations' } });
  const row = page.locator('.pref').first();
  await expect(row.locator('.pref-text')).toHaveValue('Shorter explanations');
  await row.locator('.pref-text').fill('Shorter explanations, then a problem');
  await row.locator('.pref-text').blur();
  const context = async () => (await (await request.get('/api/topics/virtual-memory/context')).json()).learner.preferences as string[];
  await expect.poll(context).toContain('Shorter explanations, then a problem');
  await row.getByRole('switch').click();
  await expect.poll(context).not.toContain('Shorter explanations, then a problem');
  await row.getByRole('button', { name: /^Delete/ }).click();
  await expect(page.locator('.pref')).toHaveCount(0);

  // The terminal's model shows only when sessions run in a terminal.
  await expect(page.getByRole('radiogroup', { name: 'Session model' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'In a terminal' }).click();
  await page.getByRole('radio', { name: 'Sonnet', exact: true }).click();
  await expect.poll(async () => (await (await request.post('/api/launch', { data: { action: 'review' } })).json()).command).toContain('--model sonnet');
  await page.getByRole('radio', { name: 'Opus', exact: true }).click();
  await page.getByRole('radio', { name: 'In the app' }).click();
});

test('a cluster is rated from one sheet with the keyboard, and undone in one step', async ({ page, request }) => {
  await page.goto('/graph?topic=cpu-scheduling');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await expect(panel.getByRole('heading', { level: 1 })).not.toBeEmpty();
  const title = await panel.getByRole('heading', { level: 1 }).innerText();
  await panel.getByRole('button', { name: /^Expand/ }).click();
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Rate this cluster/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Rate what you know' });
  await expect(sheet.locator('.sheet-row')).not.toHaveCount(0);
  // The sheet opens on the topic that was open; 3 rates it Solid and moves on.
  await expect(sheet.locator('.sheet-row[data-current]')).toContainText(title);
  await page.keyboard.press('3');
  await page.keyboard.press('1');
  await expect(sheet.locator('.sheet-count')).toHaveText('2 rated');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.toast')).toContainText('Rated 2 topics in');
  const vm = async () => (await (await request.get('/api/topics/cpu-scheduling')).json()).mastery;
  await expect.poll(async () => (await vm()).evidence).toBe('self');
  expect((await vm()).level).toBe(2);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await vm()).evidence).toBe('estimated');
});

test('slipping memory shows on Today, on the map and in the panel', async ({ page, request }) => {
  // A topic last reviewed long ago: rusty now.
  const longAgo = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const res = await request.post('/api/topics/virtual-memory/mastery', { data: { level: 2 } });
  expect(res.ok()).toBe(true);
  // Age the card through the test-only path: record the level, then move its review date back.
  expect((await request.post('/api/test/age', { data: { topicId: 'virtual-memory', lastReview: longAgo } })).ok()).toBe(true);
  await page.goto('/');
  // S-146: reviews wait behind one button; the list opens as a sheet, or lit on the map.
  await expect(page.locator('.tdy-title')).not.toHaveText('Virtual memory and paging');
  await page.getByRole('button', { name: /Review topics/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Review topics' });
  await expect(sheet.locator('.review-list li')).toContainText(['Virtual memory and paging']);
  await sheet.getByRole('button', { name: 'Show on the map' }).click();
  await expect(page).toHaveURL(/\/graph/);
  await expect(page.locator('.map-scope')).toContainText('Due for review');
  await page.keyboard.press('Escape');
  await expect(page.locator('.map-scope')).toHaveCount(0);
  await page.goto('/graph?topic=virtual-memory');
  await expect(page.locator('.card-due')).toContainText('review is due');
  await expect(page.getByRole('complementary', { name: 'Topic' }).getByRole('button', { name: 'Review', exact: true })).toBeVisible();
});

// In-app tutor (A18), last: these sessions verify levels, which changes captions other tests read.
test('a whole session runs in the app: math, a drawn visual, an answer, and the result with Undo', { tag: '@key' }, async ({ page }) => {
  const sessions = async () => (await (await page.request.get('/api/topics/graph-traversal/context')).json()).recentSessions as { rating: string | null; summary: string | null }[];
  const before = await sessions();
  await page.goto('/learn?topic=graph-traversal');
  await expect(page.getByRole('heading', { name: /Graph traversal/ })).toBeVisible();
  await page.getByRole('button', { name: /^Learn to / }).click();
  const reply = page.locator('.msg-tutor').first();
  await expect(reply.locator('.katex').first()).toBeVisible();
  await expect(reply.locator('figure.vz svg .vz-node')).toHaveCount(4);
  // The reply has finished (it is redrawn from the thread once done, S-246).
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await reply.getByRole('button', { name: 'Step through' }).click();
  await expect(reply.locator('.vz-caption')).toContainText('A is visited first');
  // S-73: the app opens the session itself; the model's reply carries no tool steps.
  await expect.poll(async () => (await (await page.request.get('/api/sessions/open')).json()).session?.topicId).toBe('graph-traversal');

  await page.getByLabel('Your message').fill('D is last, it is two hops away');
  await page.getByLabel('Your message').press('Enter');
  await expect(page.locator('.msg-user')).toContainText('two hops away');
  await expect(page.locator('.msg-tutor').nth(1)).toContainText('D is last');

  // A session paused by half an hour of silence is not lost: End session is still offered, and saves it as the one
  // session it was. (The stop button is final: the next test.)
  await page.request.post('/api/sessions/close', { data: {} });
  await expect.poll(async () => (await (await page.request.get('/api/sessions/open')).json()).session).toBeNull();
  await expect(page.locator('.bar-session')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start fresh' })).toHaveCount(0);
  await page.getByRole('button', { name: 'End session' }).click();
  await expect(page.locator('.toast')).toContainText('Undo');
  await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
  const after = await sessions();
  expect(after[0]).toMatchObject({ rating: 'good', summary: expect.stringMatching(/^Scripted session/) });
  expect(after.slice(1)).toEqual(before.slice(0, 4));
  // S-210: housekeeping is not narrated.
  await expect(page.locator('.learn-column')).not.toContainText(/result saved|note saved|session started|steps planned/i);
  await expect.poll(async () => (await (await page.request.get('/api/topics/graph-traversal')).json()).mastery.evidence).toBe('verified');
  // S-150: the conversation is the focus; each side panel opens and closes with its own button.
  await expect(page.locator('.learn-notes')).toBeHidden();
  await expect(page.locator('.learn-threads')).toBeHidden();
  await page.getByRole('button', { name: 'Show the chats' }).click();
  await expect(page.locator('.thread-row[aria-current="true"]')).toContainText('Graph traversal');
  await expect(page.locator('.learn-notes')).toBeHidden();
  await page.getByRole('button', { name: /^Show where this topic/ }).click();
  await expect(page.locator('.learn-notes')).toBeVisible();
  // S-154: the note exports as a Markdown file (S-228: from the one download menu).
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save the notes' }).click();
  await page.getByRole('menuitem', { name: 'Markdown' }).click();
  expect((await download).suggestedFilename()).toBe('graph-traversal.md');
  await page.getByRole('button', { name: 'Hide the chats' }).click();
  await page.getByRole('button', { name: 'Hide this panel' }).click();
  await expect(page.locator('.learn-notes')).toBeHidden();
  // S-153: code comes highlighted, with its language and Copy; the composer inserts a fence.
  await page.getByLabel('Your message').fill('show me code');
  await page.getByLabel('Your message').press('Enter');
  const code = page.locator('.msg-tutor pre.code').last();
  await expect(code.locator('.code-lang')).toHaveText('C++');
  await expect(code.locator('.hljs-keyword').first()).toBeVisible();
  await expect(code.getByRole('button', { name: 'Copy' })).toBeVisible();
  await page.getByRole('button', { name: 'Insert code' }).click();
  await expect(page.getByLabel('Your message')).toHaveValue(/```\n\n```/);
  await page.getByLabel('Your message').fill('');
  // The next session can start in another mode, from the same thread.
  await expect(page.getByRole('button', { name: 'Practice' })).toBeVisible();
});

test('a known topic offers practice, then review and relearn behind More', async ({ page }) => {
  await page.goto('/graph?topic=virtual-memory');
  const panel = page.getByRole('complementary', { name: 'Topic' });
  await panel.locator('.level-now').click();
  await panel.getByRole('radio', { name: 'Mastered' }).click();
  await expect(page.locator('.toast')).toContainText('Undo');
  // S-322: one filled button and Quiz me; the rest in one menu (the level itself is lowered from the level control).
  for (const name of ['Practice', 'Quiz me']) await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
  await panel.locator('.panel-foot').getByRole('button', { name: 'More' }).click();
  for (const name of ['Review', 'Relearn from Solid', 'Relearn from Mastered']) await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Relearn from Basics', exact: true }).click();
  await expect(page).toHaveURL(/\/learn\?topic=virtual-memory/);
  await expect(page.locator('.msg-event').first()).toHaveAttribute('title', /Relearn/);

  // A paused session (half an hour of silence closes it) is taken up again, the same one, when the learner goes on in its chat.
  const open = async () => (await (await page.request.get('/api/sessions/open')).json()).session as { id: string; topicId: string } | null;
  await expect(page.locator('.msg-tutor').first()).toContainText('visited last');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await open())?.topicId).toBe('virtual-memory');
  const session = (await open())!.id;
  const message = page.getByLabel('Your message');
  await message.fill('A page table maps pages to frames');
  await message.press('Enter');
  await expect(page.locator('.msg-tutor').nth(1)).toContainText('You said');
  await page.request.post('/api/sessions/close', { data: {} });
  await expect.poll(open).toBeNull();
  await expect(page.locator('.bar-session')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'End session' })).toBeVisible();
  // The starters stand beside End now: they say what a new session would do to the answers above.
  await expect(page.locator('.starters-warning')).toContainText('not saved yet');
  await message.fill('and a miss raises a page fault');
  await message.press('Enter');
  await expect.poll(async () => (await open())?.id).toBe(session);
  await expect(page.getByRole('button', { name: 'Stop this session without saving' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });
  // The stop button is final: the chat marks it, End is no longer offered, and going on begins no session.
  await page.getByRole('button', { name: 'Stop this session without saving' }).click();
  await expect.poll(open).toBeNull();
  await expect(page.locator('.bar-session')).toHaveCount(0);
  await expect(page.locator('.msg-event').last()).toHaveAttribute('title', 'Stopped, not saved');
  await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
  await expect(page.locator('.starters-warning')).toHaveCount(0);
  await message.fill('one more question about the TLB');
  await message.press('Enter');
  await expect(page.locator('.msg-user').last()).toContainText('one more question');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect(await open()).toBeNull();
  await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
});

test('S-211: Next lights the very topics Today suggests, and search offers to add what it cannot find', { tag: '@key' }, async ({ page, request }) => {
  const today = await (await request.get('/api/today')).json();
  const picks = [...today.items.filter((i: { kind: string }) => i.kind !== 'review'), ...today.more].map((i: { topicId: string }) => i.topicId).slice(0, 10);
  const graph = await (await request.get('/api/graph')).json();
  expect(graph.picks).toEqual(picks);
  await page.goto('/graph');
  await mapReady(page);
  await page.getByRole('tab', { name: /^Next/ }).click();
  // The numbered names on the map are Today's picks, in its order.
  await expect
    .poll(async () => (await map(page, (m) => m.labels())).filter((l: { kind: string; leader?: boolean }) => l.kind === 'topic').length, { timeout: 8000 })
    .toBeGreaterThanOrEqual(5);
  // Nothing matches: the one answer is Add, which opens Add with the words filled in.
  await page.keyboard.press('/');
  await page.getByPlaceholder('Find…').fill('underwater basket weaving');
  const add = page.getByRole('option', { name: /Add “underwater basket weaving”/ });
  await expect(add).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Add', exact: true }).locator('textarea')).toHaveValue(/underwater basket weaving/);
});
