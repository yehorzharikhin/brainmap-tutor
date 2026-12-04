import { expect, test, type Page } from '@playwright/test';

// S-320: the chat list finds a chat by what was said and groups chats by course or domain; Start fresh folds a conversation.

async function ask(page: Page, topic: string, text: string) {
  await page.goto(`/learn?topic=${topic}`);
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill(text);
  await message.press('Enter');
  await expect(page.locator('.msg-user').last()).toContainText(text);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 });
}

test('Learn: chats are grouped, searchable, and a chat can start fresh', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('brain.learn.left', 'on'));
  // Groups are headed once the list is longer than six: a few more chats on other topics first.
  const graph = (await (await request.get('/api/graph')).json()) as { topics: { id: string }[] };
  const others = graph.topics.map((t) => t.id).filter((id) => !['binary-search-technique', 'limits-continuity', 'shortest-paths'].includes(id)).slice(0, 5);
  for (const topicId of others) {
    const { id } = (await (await request.post('/api/threads', { data: { topicId } })).json()) as { id: string };
    await request.post(`/api/threads/${id}/turn`, { data: { text: 'A short question' } });
  }
  await ask(page, 'binary-search-technique', 'Why must the predicate be monotone here?');
  await ask(page, 'limits-continuity', 'What makes a limit fail to exist?');

  const list = page.getByRole('navigation', { name: 'Chats' });
  // Other tests leave chats and courses behind: only what these two chats show is checked.
  // A group per domain; a group folds.
  const cs = list.getByRole('region', { name: 'Computer Science' });
  const head = cs.locator('.thread-group-h');
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await expect(cs.locator('.thread-row')).toHaveCount(0);
  await head.click();
  await expect(cs.locator('.thread-row').first()).toBeVisible();

  // Search finds the chat by what was said in it.
  const search = list.getByRole('searchbox', { name: 'Search chats' });
  await search.fill('predicate be monotone');
  await expect(list.locator('.thread-row')).toHaveCount(1);
  await expect(list.locator('.thread-title')).toHaveText(/binary search/i);
  await search.fill('');
  await expect(list.locator('.thread-row').filter({ hasText: /limits/i })).toHaveCount(1);

  // Start fresh: the conversation folds behind one line and comes back on demand.
  await page.getByRole('button', { name: 'Start fresh' }).click();
  await expect(page.locator('.msg-user')).toHaveCount(0);
  const earlier = page.getByRole('button', { name: 'Earlier conversation' });
  await earlier.click();
  await expect(page.locator('.msg-user')).toContainText('What makes a limit fail to exist?');
});
