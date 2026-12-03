import { expect, test } from '@playwright/test';

/** S-284: Settings → Learning mode says what an hour takes from the plan the connected AI runs on. */

const shots = process.env.BRAIN_SHOTS;

test.afterEach(async ({ request }) => {
  await request.put('/api/ai/settings', { data: { provider: 'scripted' } });
  await request.put('/api/app-settings', { data: { learningMode: 'balanced' } });
});

test('the learning mode shows a share of the plan for a subscription, and nothing for other providers', { tag: '@key' }, async ({ page, request }) => {
  await request.put('/api/ai/settings', { data: { provider: 'claude-code' } });
  await page.goto('/settings');
  const share = page.getByTestId('mode-share');
  await expect(share).toHaveText(/^Balanced: about [\d.]+-[\d.]+% of your Claude Max 20x week per study hour \(estimate\)\.$/);
  await expect(page.getByRole('radio', { name: 'Max learning' })).toHaveAttribute('title', /Estimate: about .* Claude Max 20x week per study hour/);
  if (shots) {
    await page.getByRole('radio', { name: 'Warm light' }).click();
    await page.locator('.settings-row', { has: share }).screenshot({ path: `${shots}/settings-share-light.png` });
    await page.screenshot({ path: `${shots}/settings-light-full.png` });
  }

  await page.getByRole('radio', { name: 'Token-efficient' }).click();
  await expect(share).toHaveText(/^Token-efficient: about .*Claude Max 20x week/);
  if (shots) {
    await page.getByRole('radio', { name: 'Warm dark' }).click();
    await page.locator('.settings-row', { has: share }).screenshot({ path: `${shots}/settings-share-dark.png` });
    await page.screenshot({ path: `${shots}/settings-dark-full.png` });
  }

  await request.put('/api/ai/settings', { data: { provider: 'codex' } });
  await page.reload();
  await expect(share).toHaveText(/of your ChatGPT Plus \(Codex\) week per study hour/);
  await request.put('/api/ai/settings', { data: { provider: 'cursor' } });
  await page.reload();
  await expect(share).toHaveText(/of your Cursor Pro month per study hour/);

  await request.put('/api/ai/settings', { data: { provider: 'scripted' } });
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Balanced' })).toBeVisible();
  await expect(share).toHaveCount(0);
});
