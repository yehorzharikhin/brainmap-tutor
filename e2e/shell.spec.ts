import { expect, test } from '@playwright/test';

/** 6B-1: the calmer shell: simple Settings, key bindings, the update line, and the same inputs everywhere. */

test('Settings is short by default; the daily goal, learning mode and bar setting are kept with the learner', { tag: '@key' }, async ({ page, request }) => {
  await page.goto('/settings');
  await expect(page.locator('.settings-block h2')).toHaveText(['Your AI', 'Daily goal', 'Daily budget', 'Usage', 'Learning mode', 'Theme', 'Top bar', 'Voice key', 'Your data', 'Other chats', 'Help']);
  await page.getByRole('radio', { name: '60 min' }).click();
  await page.getByRole('radio', { name: 'Max learning' }).click();
  await page.getByRole('radio', { name: 'Auto-hide' }).click();
  await expect.poll(async () => (await request.get('/api/app-settings')).json()).toMatchObject({ dailyGoalMin: 60, learningMode: 'max', barAutoHide: true });
  await page.reload();
  await expect(page.getByRole('radio', { name: '60 min' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.bar')).toHaveAttribute('data-autohide');
  await request.put('/api/app-settings', { data: { dailyGoalMin: 30, learningMode: 'balanced', barAutoHide: false } });
});

test('a shortcut can be changed; a key in use is refused; Reset brings the defaults back', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('brain.settings.advanced', '1'));
  await page.goto('/settings');
  const keys = page.getByRole('list', { name: 'Key bindings' });
  const today = keys.getByRole('button', { name: /^Go to Today/ });
  await expect(today).toHaveText('T');
  await today.click();
  await expect(today).toHaveText('press a key');
  await page.keyboard.press('g');
  await expect(page.getByText('Already used for “Go to the Map”.')).toBeVisible();
  await page.keyboard.press('y');
  await expect(today).toHaveText('Y');
  // The new key works, the old one no longer does.
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/settings$/);
  await page.keyboard.press('y');
  await expect(page).toHaveURL(/\/$/);
  expect((await (await request.get('/api/app-settings')).json()).keys).toEqual({ today: 'y' });
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(keys.getByRole('button', { name: /^Go to Today/ })).toHaveText('T');
});

test('a newer version shows one small line with Update; a waiting draft shows one too', async ({ page, request }) => {
  await request.post('/api/test/update', { data: { behind: 2 } });
  await page.goto('/');
  const line = page.locator('.update-banner', { hasText: 'A new version of Brain is ready.' });
  await expect(line.getByRole('button', { name: 'Update' })).toBeVisible();
  await line.getByRole('button', { name: 'Not now' }).click();
  await expect(line).toHaveCount(0);
  await request.post('/api/test/update', { data: { behind: 0 } });
});

test('Add takes a web page and a pasted picture, like Build my map', async ({ page, baseURL }) => {
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await page.keyboard.press('a');
  const composer = page.getByRole('dialog', { name: 'Add', exact: true });
  await expect(composer.getByRole('button', { name: 'Draft', exact: true })).toBeDisabled();
  // S-186: an empty Add offers Suggest what's next instead of a hint.
  await expect(composer.getByRole('button', { name: "Suggest what's next" })).toBeVisible();

  // A public page by its address, with a note of what was found.
  await composer.getByRole('button', { name: 'Read a web page' }).click();
  await composer.getByRole('textbox', { name: 'Web address' }).fill(`${baseURL}/api/test/page`);
  await composer.getByRole('textbox', { name: 'Web address' }).press('Enter');
  const items = composer.locator('.attachments li');
  await expect(items.first()).toHaveAttribute('data-status', 'ready');
  await expect(items.first()).toContainText('Signals 101');
  await expect(items.first()).toContainText(/about \d+ words/);
  // A page that is only an app shell says why it cannot be read.
  await composer.getByRole('button', { name: 'Read a web page' }).click();
  await composer.getByRole('textbox', { name: 'Web address' }).fill(`${baseURL}/`);
  await composer.getByRole('textbox', { name: 'Web address' }).press('Enter');
  await expect(items.nth(1)).toContainText('almost no text');
  await items.nth(1).getByRole('button', { name: /^Remove/ }).click();

  // Ctrl+V with a picture on the clipboard attaches it.
  await composer.getByRole('textbox', { name: 'What to add or change' }).evaluate((field) => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'syllabus-shot.png', { type: 'image/png' }));
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(items.nth(1)).toContainText('syllabus-shot.png');
  await expect(items.nth(1).locator('img')).toBeVisible();
  await expect(composer.getByRole('button', { name: 'Draft', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
});

test('S-214: a goal of one’s own, one theme picker, which export to import, and a top bar that hides and returns', async ({ page }) => {
  await page.goto('/settings');
  // A value that is not on the row.
  const goal = page.locator('.settings-row', { hasText: 'Daily goal' });
  await goal.getByRole('button', { name: 'Other' }).click();
  await goal.getByLabel('Your own value, min').fill('120');
  await goal.getByRole('button', { name: 'Set' }).click();
  await expect(goal.getByRole('radio', { name: '120 min' })).toHaveAttribute('aria-checked', 'true');
  await goal.getByRole('radio', { name: '30 min' }).click();
  // ADR 0026: the palette and the mode are one choice, a theme.
  const theme = page.getByRole('radiogroup', { name: 'Theme' });
  await expect(theme.getByRole('radio')).toHaveText(['Warm light', 'Warm dark', 'White', 'Black', 'Lime', 'Brown', 'Paper', 'Pencil space', 'Sea', 'Dark mirrors', 'Grass', 'Wood']);
  await expect(page.getByRole('radiogroup', { name: 'Colours' })).toHaveCount(0);
  await expect(page.locator('.settings-block h2', { hasText: 'Palette' })).toHaveCount(0);
  // Import says which file it wants.
  await page.getByRole('button', { name: 'Import learning history' }).click();
  await expect(page.locator('.import-steps')).toContainText('Export data');
  await expect(page.locator('.import-steps')).toContainText('Claude');
  // Auto-hide: the bar slides away once the pointer has left the top, and returns at the top edge.
  await page.locator('.settings-row', { hasText: 'Top bar' }).getByRole('radio', { name: 'Auto-hide' }).click();
  await page.mouse.move(600, 500);
  await expect(page.locator('.bar')).toHaveAttribute('data-away', 'true', { timeout: 5000 });
  await page.mouse.move(600, 3);
  await expect(page.locator('.bar')).not.toHaveAttribute('data-away', 'true');
  await page.locator('.settings-row', { hasText: 'Top bar' }).getByRole('radio', { name: 'Always visible' }).click();
});

test('ADR 0026: the theme picker; Lime survives a reload, the sun and moon go to Brown, arrows move the choice', { tag: '@key' }, async ({ page }) => {
  await page.goto('/settings');
  const html = page.locator('html');
  const picker = page.getByRole('radiogroup', { name: 'Theme' });
  const tile = (name: string) => picker.getByRole('radio', { name, exact: true });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(tile('Warm dark')).toHaveAttribute('aria-checked', 'true');
  // ADR 0029: six still themes, and the built twins under theirs (Paper, Pencil space, Sea, Dark mirrors, Grass, Wood); no Motion choice for a still theme.
  await expect(picker.getByRole('radio')).toHaveCount(12);
  await expect(page.getByRole('radiogroup', { name: 'Motion' })).toHaveCount(0);
  await tile('Lime').click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(html).toHaveAttribute('data-palette', 'earth');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(html).toHaveAttribute('data-palette', 'earth');
  await expect(tile('Lime')).toHaveAttribute('aria-checked', 'true');
  // Lime to Brown, inside the same palette.
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-palette', 'earth');
  await expect(tile('Brown')).toHaveAttribute('aria-checked', 'true');
  await expect(tile('Lime')).toHaveAttribute('aria-checked', 'false');
  // One tab stop; arrows move the choice along the row and wrap; down has no twin to go to.
  await expect(picker.locator('[tabindex="0"]')).toHaveCount(1);
  await tile('Brown').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tile('Lime')).toHaveAttribute('aria-checked', 'true');
  await expect(tile('Lime')).toBeFocused();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(tile('Warm light')).toHaveAttribute('aria-checked', 'true');
  await expect(html).toHaveAttribute('data-palette', 'chart');
  // No scene unless one is built and asked for.
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await expect(html).not.toHaveAttribute('data-motion', /.+/);
  // Down goes to Warm light's twin, Paper, which starts Lively; up goes back, without a reload.
  await page.keyboard.press('ArrowDown');
  await expect(tile('Paper')).toHaveAttribute('aria-checked', 'true');
  await expect(html).toHaveAttribute('data-scene', 'paper');
  await expect(html).toHaveAttribute('data-motion', 'high');
  const motion = page.getByRole('radiogroup', { name: 'Motion' });
  await expect(motion.getByRole('radio', { name: 'Lively' })).toHaveAttribute('aria-checked', 'true');
  await motion.getByRole('radio', { name: 'Calm' }).click();
  await expect(html).toHaveAttribute('data-motion', 'low');
  await tile('Paper').focus();
  await page.keyboard.press('ArrowUp');
  await expect(tile('Warm light')).toHaveAttribute('aria-checked', 'true');
  await expect(html).not.toHaveAttribute('data-scene', /.+/);
  await expect(motion).toHaveCount(0);
});

test('ADR 0026: on /design the picker with every scene built shows the twins under their themes and the Motion choice', async ({ page }) => {
  await page.goto('/design');
  const block = page.locator('.ds-themes .ds-sheet').first();
  const full = block.getByRole('radiogroup', { name: 'Theme' }).nth(1);
  const tile = (name: string) => full.getByRole('radio', { name, exact: true });
  await expect(full.getByRole('radio')).toHaveCount(12);
  await expect(tile('Grass')).toHaveAttribute('aria-checked', 'true');
  const motion = block.getByRole('radiogroup', { name: 'Motion' });
  await expect(motion.getByRole('radio', { name: 'Lively' })).toHaveAttribute('aria-checked', 'true');
  await motion.getByRole('radio', { name: 'Calm' }).click();
  await expect(motion.getByRole('radio', { name: 'Calm' })).toHaveAttribute('aria-checked', 'true');
  // Each twin sits under its theme.
  for (const [still, twin] of [['Warm light', 'Paper'], ['Black', 'Dark mirrors'], ['Brown', 'Wood']]) {
    const a = (await tile(still).boundingBox())!, b = (await tile(twin).boundingBox())!;
    expect(Math.abs(a.x - b.x)).toBeLessThan(1);
    expect(b.y).toBeGreaterThan(a.y + a.height);
  }
  // Up goes to the still theme, down back to the twin, and a still theme hides the Motion choice.
  await tile('Grass').focus();
  await page.keyboard.press('ArrowUp');
  await expect(tile('Lime')).toHaveAttribute('aria-checked', 'true');
  await expect(motion).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(tile('Grass')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(tile('Wood')).toHaveAttribute('aria-checked', 'true');
  // Trying it here leaves the app's theme alone.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).not.toHaveAttribute('data-palette', 'earth');
});
