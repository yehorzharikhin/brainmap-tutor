import { expect, test } from '@playwright/test';

/** Phase 5B inputs: dictation in a browser without its own (S-62), attachments in Learn (S-63), topics from chat (S-72). */

// A fake microphone for the whole file.
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] });

test.describe('dictation without browser speech recognition', () => {
  // The browser's own recognition is switched off and a stand-in replaces the model.

  test('records, writes it down, and the words land in the field', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('brain.dictation', 'record');
      const w = window as unknown as { __brainTranscribe: (s: Float32Array, onPhase: (p: string, v?: number) => void) => Promise<string>; __heard: number; __next: () => void };
      // Each phase holds until the test lets it go (`__next`): a phase on a timer could pass between two of the
      // assertion's polls on a slow machine and never be seen.
      const held = () => new Promise<void>((r) => { w.__next = r; });
      w.__brainTranscribe = async (samples, onPhase) => {
        w.__heard = samples.length;
        onPhase('loading', 0.5);
        await held();
        onPhase('transcribing');
        await held();
        return 'add a cluster on GPU compilers';
      };
    });
    await page.goto('/graph');
    await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
    await page.keyboard.press('a');
    const composer = page.getByRole('dialog', { name: 'Add', exact: true });
    const mic = composer.locator('.mic');
    // The mic is an icon only (S-112): its state is its colour and its name.
    await expect(mic).toHaveText('');
    await expect(mic).toHaveAttribute('title', 'Speak instead of typing');
    await mic.click();
    await expect(mic).toHaveAttribute('title', 'Recording: press to stop');
    await expect(mic).toHaveAttribute('data-on');
    await page.waitForTimeout(1200);
    await mic.click();
    await expect(mic).toHaveText('50%');
    await expect(composer.locator('.mic-hint')).toContainText('First time only');
    const next = () => page.evaluate(() => (window as unknown as { __next: () => void }).__next());
    await next();
    await expect(mic).toHaveAttribute('title', 'Writing it down…');
    await next();
    await expect(composer.locator('textarea')).toHaveValue('add a cluster on GPU compilers');
    await expect(mic).toHaveAttribute('title', 'Speak instead of typing');
    // About a second of 16 kHz audio reached the transcriber.
    expect(await page.evaluate(() => (window as unknown as { __heard: number }).__heard)).toBeGreaterThan(8000);
  });
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('Learn takes a document, an image and a long paste with a message, and shows them again after a reload (S-63)', async ({ page }) => {
  await page.goto('/learn?topic=arrays-hashing');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await page.getByTestId('learn-attach').setInputFiles([
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Hashing\nOpen addressing probes the next free slot.') },
    { name: 'board.png', mimeType: 'image/png', buffer: PNG },
  ]);
  const chips = page.getByRole('list', { name: 'Attached to your next message' });
  await expect(chips.locator('li[data-status="ready"]')).toHaveCount(2);
  await expect(chips).toContainText('notes.md');
  await expect(chips.locator('img.attachment-thumb')).toHaveCount(1);
  // A long paste becomes an attachment instead of filling the field.
  await message.focus();
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, 'Linear probing. '.repeat(200));
  await expect(chips.locator('li')).toHaveCount(3);
  await expect(chips).toContainText('Pasted text (Linear probing. Linear');
  await expect(message).toHaveValue('');
  await chips.getByRole('button', { name: /Remove Pasted text/ }).click();
  await expect(chips.locator('li')).toHaveCount(2);

  await message.fill('what do these say?');
  await message.press('Enter');
  const reply = page.locator('.msg-tutor').last();
  await expect(reply).toContainText('I read notes.md ("# Hashing") and I see 1 image.');
  await expect(chips).toHaveCount(0);

  await page.reload();
  const mine = page.locator('.msg-user').last();
  await expect(mine.locator('.msg-user-text')).toHaveText('what do these say?');
  await expect(mine.locator('.msg-file')).toContainText('notes.md');
  await expect(mine.locator('.msg-file-image img')).toHaveAttribute('src', /^\/api\/attachments\/[0-9a-f-]+\.png$/);
  expect(await mine.locator('.msg-file-image img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
});

test('a draft is refined in words with its history shown, and marks decide the levels Apply writes (S-64)', async ({ page, request }) => {
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  await page.keyboard.press('a');
  const composer = page.getByRole('dialog', { name: 'Add', exact: true });
  await composer.locator('textarea').fill('add sales');
  await composer.getByRole('button', { name: 'Draft', exact: true }).click();
  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card.locator('.panel-title')).toHaveText(/3 topics/);
  await expect(card.locator('.proposal-hint')).toContainText('Know it or New to me');

  const prospecting = card.getByRole('group', { name: 'Mark Prospecting' });
  await card.locator('.change-row', { hasText: 'Prospecting' }).hover();
  await prospecting.getByRole('button', { name: 'Know it' }).click();
  await expect(card.locator('.change-row', { hasText: 'Prospecting' })).toContainText('you know it · Solid');
  await card.locator('.change-row', { hasText: 'Sales calls' }).hover();
  await card.getByRole('group', { name: 'Mark Sales calls' }).getByRole('button', { name: 'New to me' }).click();
  await expect(card.locator('.proposal-hint')).toContainText('2 marked');

  await card.getByRole('textbox', { name: 'What to change in the proposal' }).fill('fewer topics');
  await card.getByRole('button', { name: 'Redraft' }).click();
  const rounds = card.getByRole('list', { name: 'Changes asked for' });
  await expect(rounds).toContainText('fewer topics');
  await expect(rounds).toContainText('Add 3 topics');
  await expect(card.locator('.panel-title')).toHaveText(/2 topics/);
  // The marks come back with the topics they were on.
  await expect(card.locator('.change-row', { hasText: 'Prospecting' })).toContainText('you know it · Solid');

  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Where to start' })).toBeVisible();
  const topic = await (await request.get('/api/topics/prospecting')).json();
  expect(topic.mastery).toMatchObject({ level: 2, evidence: 'self' });
  const calls = await (await request.get('/api/topics/sales-calls')).json();
  expect(calls.mastery).toMatchObject({ level: 0, evidence: 'self' });
  await page.getByRole('complementary', { name: 'Where to start' }).getByRole('button', { name: 'Undo' }).click();
  await expect(card).toHaveCount(0);
});

test('a Learn reply naming an off-map topic offers it as a chip; the click opens Add prefilled, linked to this topic; it is offered once (S-72, S-152)', async ({ page, request }) => {
  // A thread of its own: smoke's whole-session test reads Graph traversal's thread from its start.
  await page.goto('/learn?topic=stacks-queues-deques');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill('which topics does this touch?');
  await message.press('Enter');
  await expect(page.locator('.msg-tutor').last()).toContainText('Bloom filter answers');
  await expect(page.locator('.msg-tutor').last().locator('.msg-chip')).toHaveCount(0);
  // The list itself never shows.
  await expect(page.locator('.msg-tutor').last()).not.toContainText('offmap');

  await message.fill('and a bloom filter?');
  await message.press('Enter');
  const chip = page.locator('.msg-tutor').last().locator('.msg-chip');
  await expect(chip).toContainText('Bloom filters');
  await expect(chip).not.toContainText('Graph traversal');
  const before = (await (await request.get('/api/graph')).json()).topics.length;
  // The chip opens Add with the name filled in; the learner can add a word, then drafts.
  await chip.click();
  const composer = page.getByRole('dialog', { name: 'Add', exact: true });
  await expect(composer.locator('textarea')).toHaveValue(/Add to my map: Bloom filters\./);
  await composer.getByRole('button', { name: 'Draft', exact: true }).click();

  await expect(page).toHaveURL(/\/graph/);
  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card).toContainText('Bloom filters');
  expect((await (await request.get('/api/graph')).json()).topics.length).toBe(before);
  const open = (await (await request.get('/api/map/state')).json()).proposal;
  expect(open.plan.edges).toContainEqual({ from: 'stacks-queues-deques', to: 'bloom-filters' });
  await card.getByRole('button', { name: 'Discard' }).click();
});
