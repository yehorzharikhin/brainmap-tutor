import { expect, test, type Page } from '@playwright/test';

/** Map editing and a first map (A16, A17), with the scripted model standing in for the learner's own. */


async function atlas(page: Page) {
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
}

test('"add sales": draft from words, preview, leave a part out, apply, where to start, one Undo back to the map as it was', async ({ page }) => {
  await atlas(page);
  await page.keyboard.press('a');
  const composer = page.getByRole('dialog', { name: 'Add', exact: true });
  await composer.locator('textarea').fill('add sales');
  await composer.getByRole('button', { name: 'Draft', exact: true }).click();

  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card).toBeVisible();
  await expect(card.locator('.panel-title')).toHaveText(/3 topics.*1 new domain/);
  await card.getByRole('button', { name: /Sales calls/ }).click();
  await expect(card.getByRole('button', { name: /Sales calls/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(card.locator('.panel-title')).toHaveText(/Add 2 topics/);

  const before = (await (await page.request.get('/api/graph')).json()).topics.length;
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  const start = page.getByRole('complementary', { name: 'Where to start' });
  await expect(start).toBeVisible();
  await expect(start.locator('.start-item')).not.toHaveCount(0);
  const after = await (await page.request.get('/api/graph')).json();
  expect(after.topics.length).toBe(before + 2);
  expect(after.domains.some((d: { name: string }) => d.name === 'Commerce')).toBe(true);

  // Only what was added is offered, and there is one Undo: it gives the map back as it was, without the draft (R2 friction 6, 24).
  await expect(page.locator('.toast').getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await start.getByRole('button', { name: 'Undo' }).click();
  await expect(start).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get('/api/graph')).json()).topics.length).toBe(before);
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get('/api/map/state')).json()).proposal).toBeNull();
  await expect(card).toHaveCount(0);
});

test('a document adds to existing topics, and "where to start" opens a session in one click', async ({ page }) => {
  await atlas(page);
  await page.locator('.bar-add').click();
  const composer = page.getByRole('dialog', { name: 'Add', exact: true });
  await composer.locator('[data-testid=attach-input]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Linear algebra\nVectors, matrices, eigenvalues and eigenvectors.') });
  await expect(composer.locator('.attachments li')).toContainText('notes.md');
  await expect(composer.locator('.attachment-note')).toContainText('characters');
  await composer.getByRole('button', { name: 'Draft', exact: true }).click();

  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card.getByRole('heading', { name: 'Adds to what is there' })).toBeVisible();
  await expect(card.locator('.panel-place')).toContainText('notes.md');
  await card.getByRole('button', { name: 'Apply', exact: true }).click();

  const start = page.getByRole('complementary', { name: 'Where to start' });
  await expect(start).toBeVisible();
  await start.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/\/learn\?topic=/);
  await expect(page.locator('.msg-tutor').first()).toContainText('breadth-first search');
});

test('a focused cluster moves to another domain in one step, with Undo', async ({ page }) => {
  await atlas(page);
  const graph = await (await page.request.get('/api/graph')).json();
  const cluster = graph.clusters.find((c: { domainId: string }) => c.domainId === 'science');
  await expect.poll(() => page.evaluate(() => Boolean((window as never as { __brainMap?: unknown }).__brainMap))).toBe(true);
  // Focus the cluster through the store the map uses, as a click on its name does.
  await page.evaluate((id) => (window as never as { __brainMap: { focus(id: string): void } }).__brainMap.focus(id), cluster.id);
  await expect(page.locator('.move-to select')).toBeVisible();
  await page.locator('.move-to select').selectOption('life');
  await expect(page.locator('.toast')).toContainText(`Moved ${cluster.name} to Life`);
  expect((await (await page.request.get('/api/graph')).json()).clusters.find((c: { id: string }) => c.id === cluster.id).domainId).toBe('life');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await (await page.request.get('/api/graph')).json()).clusters.find((c: { id: string }) => c.id === cluster.id).domainId).toBe('science');
});
