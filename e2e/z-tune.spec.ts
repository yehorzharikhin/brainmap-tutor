import { expect, test } from '@playwright/test';

// Runs last (file name): it records sessions, which would move Today's picks under the other tests.
test('the tutor tunes itself after five sessions with feedback; Settings lists the change with Revert', async ({ page, request }) => {
  const topic = (await (await request.get('/api/graph')).json()).topics[0].id as string;
  for (let i = 0; i < 5; i++) {
    await request.post('/api/sessions/record', { data: { topicId: topic, type: 'review', levelAfter: 1, fsrsRating: 'good', rating: `more examples please ${i}` } });
  }
  await expect.poll(async () => (await (await request.get('/api/tune/log')).json()).log.length).toBe(2);
  await page.addInitScript(() => localStorage.setItem('brain.settings.advanced', '1'));
  await page.goto('/settings');
  const log = page.getByRole('list', { name: 'Changes the tutor made' });
  await expect(log.getByText('Give a worked example before the definition.')).toBeVisible();
  // The adjustment is on the list the tutor reads, marked as its own.
  // S-214: the list no longer says in words where a line came from; the row still knows.
  await expect(page.locator('.pref[data-source="tune"]')).toHaveCount(1);
  await log.getByRole('button', { name: 'Revert' }).click();
  await expect(page.locator('.pref[data-source="tune"]')).toHaveCount(0);
  await expect(log.getByText('Reverted')).toBeVisible();
  // A big change waits for a yes.
  await log.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.pref[data-source="tune"]')).toHaveCount(1);
});
