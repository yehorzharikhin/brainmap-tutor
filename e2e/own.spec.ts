import { expect, test } from '@playwright/test';

/**
 * A first map on a brand-new learner's empty map. It needs its own server
 * (`BRAIN_MAP=own`), so it runs as a second pass (`E2E=own`): one Brain server
 * at a time keeps the test run light on memory.
 */
const OWN = `http://127.0.0.1:${process.env.E2E_PORT ?? 4848}`;

test('a newcomer is asked what they know and study first, and can look around an example map', { tag: '@key' }, async ({ page }) => {
  await page.goto(OWN);
  // Phase 9: no welcome tour and no preloaded map: Build your map is the first screen.
  await expect(page.getByRole('heading', { name: 'Build your map' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome to Brain' })).toHaveCount(0);
  await expect(page.getByText('What do you already know, and what are you studying?')).toBeVisible();
  await expect(page.getByLabel('What you know and study')).toBeVisible();
  // S-207: the word "map" shows an example map while it is pointed at.
  await page.locator('.example-word').hover();
  await expect(page.locator('.example-map')).toHaveAttribute('data-shown');
  await expect(page.locator('.example-map .force-graph-container canvas')).toBeVisible();
  await page.mouse.move(700, 800);
  await expect(page.locator('.example-map')).not.toHaveAttribute('data-shown');
  // "See an example map": the example takes the screen, to drag and zoom; nothing of it becomes the learner's.
  await page.getByRole('button', { name: 'See an example map' }).click();
  const bar = page.getByRole('region', { name: 'Example map' });
  await expect(bar).toContainText('An example map.');
  await expect(page.locator('.example-map')).toHaveAttribute('data-explore');
  await expect(page.getByLabel('What you know and study')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await page.getByRole('button', { name: 'See an example map' }).click();
  await bar.getByRole('button', { name: 'Build my map' }).click();
  await expect(page.getByLabel('What you know and study')).toBeVisible();
  expect((await (await page.request.get(`${OWN}/api/graph`)).json()).topics).toHaveLength(0);
  // Skip goes to Learn, where a map can still be built.
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page).toHaveURL(/\/learn/);
  await page.getByRole('button', { name: 'Build your map' }).click();
  await expect(page.getByRole('heading', { name: 'Build your map' })).toBeVisible();
});

test('a new learner builds a first map from a few words, previews it, and keeps it', { tag: '@key' }, async ({ page }) => {
  await page.goto(OWN);
  await expect(page.getByRole('heading', { name: 'Build your map' })).toBeVisible();
  await page.getByLabel('What you know and study').fill('I want to get into robotics. I write Python every day.');
  await page.getByRole('button', { name: 'Build my map' }).click();

  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card).toBeVisible();
  // Coming back to the start page before applying: the draft is not lost, and the page says so (R2 friction 2).
  await page.goto(OWN);
  await expect(page.getByRole('heading', { name: 'Your map draft is waiting' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the draft' }).click();
  await expect(card.locator('.panel-title')).toHaveText(/Your first map: 7 topics in 3 clusters/);
  await expect(card.getByRole('button', { name: /Python basics/ })).toContainText('Solid');
  // S-308: a first map estimates a level for every topic, and says that they are estimates.
  await expect(card.getByRole('button', { name: /Data structures/ })).toContainText('Basics');
  await expect(card.locator('.proposal-hint')).toContainText('The levels are estimates');
  await card.getByRole('button', { name: 'Apply', exact: true }).click();

  await expect(page.getByRole('complementary', { name: 'Where to start' })).toBeVisible();
  const graph = await (await page.request.get(`${OWN}/api/graph`)).json();
  expect(graph.topics).toHaveLength(7);
  expect(Object.values(graph.mastery).every((m) => (m as { evidence: string }).evidence === 'estimated')).toBe(true);
  // Today now leads with a pick from the new map.
  await page.goto(OWN);
  await expect(page.locator('.tdy-title')).not.toBeEmpty();
});
