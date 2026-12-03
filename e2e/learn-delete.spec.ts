import { expect, test } from '@playwright/test';

// S-295: a chat is deleted from Learn's thread list at once, with Undo for a few seconds; its messages only.

const TOPIC = 'shortest-paths';

test('Learn: a chat is deleted from the thread list, Undo brings it back, deleted again it stays gone', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('brain.learn.left', 'on'));
  await page.goto(`/learn?topic=${TOPIC}`);
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill('What is a shortest path?');
  await message.press('Enter');
  await expect(page.locator('.msg-user')).toContainText('What is a shortest path?');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });

  const item = page.locator('.thread-item').filter({ has: page.locator('.thread-row[aria-current="true"]') });
  await expect(item).toHaveCount(1);
  const name = (await item.locator('.thread-title').textContent())!;
  const trash = item.getByRole('button', { name: `Delete chat ${name}` });
  // Quiet until the row is pointed at or reached by keyboard; exams have no trash.
  await expect(trash).toHaveCSS('opacity', '0');
  await expect(page.locator('.prep-list').getByRole('button', { name: /^Delete chat/ })).toHaveCount(0);
  await item.locator('.thread-row').focus();
  await page.keyboard.press('Tab');
  await expect(trash).toBeFocused();
  await expect(trash).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await item.hover();
  await expect(trash).toHaveCSS('opacity', '1');

  await trash.click();
  const row = page.locator('.thread-item', { hasText: name });
  await expect(row).toHaveCount(0);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Chat deleted');
  // The open chat was the one deleted: Learn goes back to its start.
  await expect(page).toHaveURL(/\/learn$/);
  await expect(page.locator('.msg-user')).toHaveCount(0);

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`topic=${TOPIC}`));
  await expect(page.locator('.msg-user')).toContainText('What is a shortest path?');

  await row.hover();
  await row.getByRole('button', { name: `Delete chat ${name}` }).click();
  await expect(row).toHaveCount(0);
  await expect(toast).toContainText('Chat deleted');
  await page.reload();
  await expect(page.locator('.learn-threads')).toBeVisible();
  await expect(page.locator('.thread-item', { hasText: name })).toHaveCount(0);
  const threads = (await (await page.request.get('/api/threads')).json()) as { topicId: string }[];
  expect(threads.some((x) => x.topicId === TOPIC)).toBe(false);
  // The topic's level and notes are untouched; opening it again starts a fresh chat.
  expect((await page.request.get(`/api/topics/${TOPIC}`)).ok()).toBe(true);
});
