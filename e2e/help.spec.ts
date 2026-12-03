import { expect, test } from '@playwright/test';

/** 6B-4: help that stays on this computer: the tour (S-124), feedback (S-122), what's new (S-123). */

test('the tour starts from Settings, shows where it presses before it changes screens, and can be skipped', async ({ page }) => {
  await page.goto('/');
  // S-205: no tour offer on Today any more.
  await expect(page.locator('.tdy-title')).not.toBeEmpty();
  await expect(page.getByText('New here?')).toHaveCount(0);

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Take the tour' }).click();
  await expect(page).toHaveURL(/\/$/);
  const tour = page.getByRole('dialog', { name: /^Tour/ });
  await expect(page.getByRole('dialog', { name: /^Tour, 1 of 6: Today/ })).toBeVisible();
  await expect(page.locator('.tour-ring')).toBeVisible();
  // To the Map: a pointer travels to the Map tab and presses it; then the screen changes.
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('.tour-pointer')).toBeVisible();
  await expect(page.locator('.tour-where')).toBeVisible();
  await expect(page).toHaveURL(/\/graph/);
  await expect(page.getByRole('dialog', { name: /^Tour, 2 of 6: Map/ })).toBeVisible();
  await expect(page.locator('.tour-pointer')).toHaveCount(0);
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('dialog', { name: /^Tour, 3 of 6: Add/ })).toBeVisible();
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/\/learn/);
  await expect(page.getByRole('dialog', { name: /^Tour, 4 of 6: Learn/ })).toBeVisible();
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole('dialog', { name: /^Tour, 5 of 6: Settings/ })).toBeVisible();
  await tour.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('dialog', { name: /^Tour, 6 of 6: Your AI/ }).getByRole('button', { name: 'Done' }).click();
  await expect(tour).toHaveCount(0);

  // Again, and Skip leaves it.
  await page.getByRole('button', { name: 'Take the tour' }).click();
  await page.getByRole('dialog', { name: /^Tour, 1 of 6/ }).getByRole('button', { name: 'Skip' }).click();
  await expect(tour).toHaveCount(0);
});

test('feedback is saved on this computer, with a picture and diagnostics the learner can read first', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Send feedback' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await dialog.getByLabel('Your feedback').fill('The map jumps when I zoom out.');
  await dialog.getByRole('button', { name: 'See them' }).click();
  await expect(dialog.locator('.feedback-diagnostics')).toContainText('Map: ');
  await expect(dialog.locator('.feedback-diagnostics')).toContainText('Browser: ');
  await page.getByTestId('feedback-picture').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
  await expect(dialog.locator('.feedback-picture')).toContainText('shot.png');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toContainText('Saved on this computer');
  await expect(dialog.locator('.feedback-path')).toContainText(/feedback.+\.md$/);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
});

test("what's new lists the last changes, from Settings whenever asked", async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: "What's new" }).click();
  const card = page.getByRole('complementary', { name: "What's new" });
  await expect(card.locator('li').first()).not.toBeEmpty();
  await card.getByRole('button', { name: 'Got it' }).click();
  await expect(card).toHaveCount(0);
});
