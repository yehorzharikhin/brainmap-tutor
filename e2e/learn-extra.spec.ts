import { expect, test } from '@playwright/test';

// S-230: the tutor's pages open sandboxed. S-231: materials for extra learning, real links only.

test("a tutor's page opens inside Brain sandboxed: it cannot read the app's data or reach its parent", { tag: '@key' }, async ({ page, context }) => {
  await page.addInitScript(() => localStorage.setItem('brain.learn.right', 'on'));
  await page.goto('/learn?topic=heaps-priority-queues');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await message.fill('Make me a page to practise on');
  await message.press('Enter');

  const card = page.locator('.msg-tutor .page-card').last();
  await expect(card).toContainText('A practice sheet', { timeout: 15_000 });
  await page.evaluate(() => {
    (window as unknown as { __probe: string[] }).__probe = [];
    window.addEventListener('message', (e) => {
      const what = (e.data as { brainPageProbe?: string } | null)?.brainPageProbe;
      if (what) (window as unknown as { __probe: string[] }).__probe.push(what);
    });
  });
  await card.getByRole('button', { name: 'Open', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'A practice sheet' });
  await expect(viewer).toBeVisible();
  const frame = page.frameLocator('.page-frame');
  await expect(frame.locator('h1')).toHaveText('A practice sheet');
  // Its script tried fetch('/api/graph') and parent.document: both were stopped.
  await expect(frame.locator('#out')).toHaveText('graph:blocked parent:blocked');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __probe: string[] }).__probe)).toEqual(['graph:blocked parent:blocked']);

  // Open in browser: the same sandboxed page in a tab of its own.
  const [tab] = await Promise.all([context.waitForEvent('page'), viewer.getByRole('link', { name: 'Open in browser' }).click()]);
  await tab.waitForLoadState();
  await expect(tab.locator('#out')).toHaveText('graph:blocked parent:none');
  await tab.close();

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  // Kept with the topic, to open again later.
  await expect(page.locator('.materials-pages .page-card')).toContainText('A practice sheet');
});

test('materials for extra learning show only real links, with source, kind, length and why; verdicts stick', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('brain.learn.right', 'on'));
  await page.goto('/learn?topic=binary-search-technique');
  const section = page.getByRole('region', { name: 'Materials for extra learning' });
  await expect(section).toBeVisible();
  await section.getByRole('button', { name: 'Find some' }).click();

  const items = section.locator('.material');
  await expect(items).toHaveCount(3, { timeout: 15_000 });
  // S-247: folded to one line per source until the heading opens it.
  await expect(section.locator('.material-meta')).toHaveCount(0);
  await section.getByRole('button', { name: /^Materials for extra learning/ }).click();
  await expect(section.locator('.material-meta')).toHaveCount(3);
  // The link the model made up and the one with no address were dropped.
  await expect(section).not.toContainText('A course that does not exist');
  await expect(section).not.toContainText('No link at all');
  for (const href of await section.locator('.material-title').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) {
    expect(href).toMatch(/^https:\/\/example\.(org|com)\//);
  }
  await expect(items.first()).toContainText('MIT OpenCourseWare');
  await expect(items.first().locator('.material-meta')).toContainText('lecture notes');
  await expect(items.first().locator('.material-meta')).toContainText('50 min');
  await expect(items.first().locator('.material-why')).not.toBeEmpty();
  await expect(items.first().locator('.material-title')).toHaveAttribute('rel', /noopener/);

  // The verdicts and the trash can are there only under the pointer.
  await expect(items.first().getByRole('button', { name: 'Useful', exact: true })).not.toBeVisible();
  await items.first().hover();
  await items.first().getByRole('button', { name: 'Useful', exact: true }).click();
  await expect(items.first().getByRole('button', { name: 'Useful', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await section.locator('.material').first().hover();
  await expect(section.locator('.material').first().getByRole('button', { name: 'Useful', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // The trash can takes a source away.
  await section.locator('.material').last().hover();
  await section.locator('.material').last().getByRole('button', { name: /^Remove / }).click();
  await expect(section.locator('.material')).toHaveCount(2);
});
