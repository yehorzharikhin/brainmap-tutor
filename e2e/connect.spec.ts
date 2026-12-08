import { expect, test } from '@playwright/test';

/** "Connect your AI": first screen with no model, top-bar status, and AI actions that open it and then carry on. */

test.afterEach(async ({ request }) => {
  await request.put('/api/ai/settings', { data: { provider: 'scripted' } });
});

test('with no model connected the setup comes first, AI actions open it, and a passing test carries on', { tag: '@key' }, async ({ page, request }) => {
  await request.put('/api/ai/settings', { data: { provider: null } });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connect your AI' })).toBeVisible();
  await expect(page).toHaveURL(/\/connect$/);
  const status = page.locator('.bar-ai');
  await expect(status).toHaveAttribute('aria-label', 'No AI connected');
  // S-170: the red dot is never a riddle.
  await expect(status).toContainText('No AI');
  await expect(status).not.toHaveAttribute('data-ready');
  await expect(page.getByRole('radio', { name: /Claude Code/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Anthropic API key/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Codex CLI/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Cursor CLI/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /OpenAI key or compatible/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Gemini CLI/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Gemini API key/ })).toBeVisible();

  // S-232: Connect later sits on the Test connection row, its right edge under the subscriptions' right edge.
  const later = await page.getByRole('button', { name: 'Connect later' }).boundingBox();
  const testBox = await page.getByRole('button', { name: 'Test connection' }).boundingBox();
  // (Here the tests' scripted model comes first, so the right-most subscription is not always Cursor.)
  const plans = await Promise.all([/Claude Code/, /Codex CLI/, /Cursor CLI/, /Gemini CLI/].map((name) => page.getByRole('radio', { name }).boundingBox()));
  const right = Math.max(...plans.map((b) => b!.x + b!.width));
  expect(Math.abs(later!.y + later!.height / 2 - (testBox!.y + testBox!.height / 2))).toBeLessThan(6);
  expect(Math.abs(later!.x + later!.width - right)).toBeLessThan(2);

  // Put off, then an AI action brings it back with a reason.
  await page.getByRole('button', { name: 'Connect later' }).click();
  await expect(page.getByRole('heading', { name: 'Connect your AI' })).toHaveCount(0);
  // R2b: Add opens without an AI; Draft asks for one.
  await page.keyboard.press('a');
  const add = page.getByRole('dialog', { name: 'Add', exact: true });
  await add.locator('textarea').fill('statistics');
  await add.getByRole('button', { name: 'Draft', exact: true }).click();
  await expect(page.getByText('Add needs an AI.')).toBeVisible();

  // A subscription CLI that is not installed says how to get it on this OS, and how to sign in.
  await page.getByRole('radio', { name: /Codex CLI/ }).click();
  await expect(page.locator('.model[aria-checked="true"] .model-status')).toHaveText('not found here');
  await expect(page.locator('.connect-steps')).toContainText('codex login');
  await expect(page.locator('.connect-steps')).toContainText('chatgpt.com/codex/install');
  await page.getByRole('radio', { name: /Cursor CLI/ }).click();
  await expect(page.locator('.connect-steps')).toContainText('agent login');
  await page.getByRole('radio', { name: /Gemini CLI/ }).click();
  await expect(page.locator('.connect-steps')).toContainText('npm install -g @google/gemini-cli');
  // The Gemini key option asks for a Gemini key and links to Google AI Studio.
  await page.getByRole('radio', { name: /Gemini API key/ }).click();
  await expect(page.getByPlaceholder('Paste your Gemini key')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Get a key' })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');

  // The OpenAI option says what it still needs, and that a ChatGPT plan is the Codex option.
  await page.getByRole('radio', { name: /OpenAI key or compatible/ }).click();
  await expect(page.getByText('A ChatGPT subscription isn’t an API key; use the Codex CLI option, signed in with ChatGPT.')).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  // S-206: a failed test says Failed, and the button offers the test again.
  await expect(page.locator('.connect-result')).toHaveText(/^Failed\s*No OpenAI key/);
  await expect(page.getByRole('button', { name: 'Test again' })).toBeVisible();

  // The test model answers: Connected stands for a moment, then what was asked for opens by itself.
  await page.getByRole('radio', { name: /Scripted/ }).click();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.locator('.connect-result')).toHaveText('Connected');
  await expect(page.getByRole('button', { name: /Test/ })).toHaveCount(0);
  await expect(status).toHaveAttribute('aria-label', 'Tutor ready · Scripted (tests)');
  await expect(status).toHaveAttribute('data-ready');
  await expect(page.getByRole('dialog', { name: 'Add', exact: true })).toBeVisible();

  // The status opens the same setup, which is also the top of Settings.
  await page.keyboard.press('Escape');
  await status.click();
  await expect(page.getByRole('heading', { name: 'Connect your AI' })).toBeVisible();
  await page.goto('/settings');
  await expect(page.locator('.settings-block h2').first()).toHaveText('Your AI');
  // S-206: a connected AI is one line with no test; Change opens the choices and the one in use closes them.
  const yourAi = page.locator('.connect');
  await expect(yourAi.getByRole('button', { name: /Test/ })).toHaveCount(0);
  await yourAi.getByRole('button', { name: 'Change' }).click();
  await expect(yourAi.getByRole('radio', { name: /Claude Code/ })).toBeVisible();
  await expect(yourAi.getByRole('button', { name: /Test/ })).toHaveCount(0);
  await yourAi.getByRole('radio', { name: /Scripted/ }).click();
  await expect(yourAi.getByRole('radio')).toHaveCount(0);
  await expect(yourAi.getByRole('button', { name: 'Change' })).toBeVisible();
});
