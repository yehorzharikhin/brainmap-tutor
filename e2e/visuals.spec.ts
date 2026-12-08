import { expect, test } from '@playwright/test';

/** Phase 5: every visual kind drawn in the Learn screen from the tutor's specs, rated, and the rating learned (A3). */

test('the tutor draws every kind; they respond to sliders, steps and layouts; a verdict is kept and learned', async ({ page, request }) => {
  // Other files chat on this topic too (in one unsharded run they come first): this test starts from an empty chat.
  const { id } = (await (await request.post('/api/threads', { data: { topicId: 'binary-search-technique' } })).json()) as { id: string };
  expect((await request.delete(`/api/threads/${id}`)).ok()).toBe(true);
  await page.goto('/learn?topic=binary-search-technique');
  await page.getByRole('button', { name: /^Learn to / }).click();
  await expect(page.locator('.msg-tutor').first()).toBeVisible();
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  // The kickoff reply has finished (a message sent while the tutor answers waits).
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  // The mic is visible in the composer (S-62).
  await expect(page.locator('.composer .mic')).toBeVisible();
  await message.fill('show me every visual');
  await message.press('Enter');

  await expect(page.locator('.msg-tutor')).toHaveCount(2, { timeout: 15_000 });
  const reply = page.locator('.msg-tutor').last();
  await expect(reply.locator('figure.vz')).toHaveCount(25, { timeout: 10_000 });
  await expect(reply.locator('.vz-broken')).toHaveCount(0);

  // Explorable: a slider moves the readout.
  const explorable = reply.locator('figure.vz[data-kind="explorable"]');
  const balance = explorable.locator('.vz-readout dd').first();
  const before = await balance.textContent();
  await explorable.getByRole('slider').nth(1).press('End');
  await expect(balance).not.toHaveText(before ?? '');

  // Stepper: the code line follows the steps.
  const stepper = reply.locator('figure.vz[data-kind="stepper"]').first();
  await stepper.getByRole('button', { name: 'Step through' }).click();
  await expect(stepper.locator('.vz-code li[data-on]')).toContainText('lo, hi = 0');
  await stepper.getByRole('button', { name: 'Next' }).click();
  await expect(stepper.locator('.vz-code li[data-on]')).toContainText('mid = (lo + hi) // 2');

  // System flow: names the limit, and a faster link moves it.
  const flow = reply.locator('figure.vz[data-kind="system-flow"]');
  await expect(flow.locator('.vz-neck-word')).toContainText('HBM → L2 cache');
  await flow.getByRole('slider').first().press('End');
  await expect(flow.locator('.vz-neck-word')).not.toContainText('HBM → L2 cache');

  // Memory layout: reordering shrinks the struct.
  const memory = reply.locator('figure.vz[data-kind="memory-layout"]');
  await expect(memory.locator('.vz-readline')).toContainText('32 bytes');
  await memory.getByRole('button', { name: /largest first/ }).click();
  await expect(memory.locator('.vz-readline')).toContainText('24 bytes');

  // Mini-lab (S-156): a point is moved with the keyboard, the readout follows, and the goal is reached.
  const lab = reply.locator('figure.vz[data-kind="mini-lab"]');
  const dot = lab.locator('.vz-readout dd').first();
  await expect(dot).toHaveText('11.00');
  await expect(lab.locator('.vz-lab-goal')).not.toHaveAttribute('data-done');
  const b = lab.getByRole('slider', { name: 'Point b' });
  await b.focus();
  // b starts at (2, 3); a is (4, 1). Move b to (-0.8, 3.2): a · b = 0.
  for (let i = 0; i < 14; i++) await b.press('ArrowLeft');
  await b.press('ArrowUp');
  await expect(dot).not.toHaveText('11.00');
  await expect(lab.locator('.vz-lab-goal')).toHaveAttribute('data-done', 'true');
  await lab.getByRole('button', { name: 'Reset' }).click();
  await expect(dot).toHaveText('11.00');

  // 3D scene and plot lab draw their marks.
  await expect(reply.locator('figure.vz[data-kind="scene-3d"] .vz-obj3').first()).toBeVisible();
  await expect(reply.locator('figure.vz[data-kind="plot-lab"] .vz-series').first()).toBeVisible();

  // A verdict under the stepper is kept across a reload.
  await stepper.getByRole('button', { name: 'Helped' }).click();
  await expect(stepper.getByRole('button', { name: 'Helped' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  const again = page.locator('.msg-tutor').last().locator('figure.vz[data-kind="stepper"]').first();
  await expect(again.getByRole('button', { name: 'Helped' })).toHaveAttribute('aria-pressed', 'true');

  // Settings shows what was learned, and an override wins.
  await page.addInitScript(() => localStorage.setItem('brain.settings.advanced', '1'));
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Visuals' });
  await expect(section.locator('.vs-summary')).toContainText('Stepper');
  const row = section.locator('.vs-kind', { hasText: 'Memory layout' });
  await row.hover();
  await row.getByRole('radio', { name: 'Prefer' }).click();
  await expect(section.locator('.vs-kind').first()).toContainText('Memory layout');
  await section.locator('.vs-kind').first().hover();
  await section.locator('.vs-kind').first().getByRole('radio', { name: 'Auto' }).click();
});

test('visuals learn from use without a rating: a moved slider and the next answer count (A23)', async ({ page, request }) => {
  await page.goto('/learn?topic=time-value-of-money');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  // S-246: the bubble a reply streams in is marked, to see below that the stored reply keeps it.
  await page.evaluate(() => {
    new MutationObserver(() => {
      const live = document.querySelector('.msg-tutor[data-live]');
      if (live && !live.hasAttribute('data-streamed')) live.setAttribute('data-streamed', 'yes');
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  await message.fill('show me every visual');
  await message.press('Enter');
  // The stored reply (with its verdict lines), not the one still streaming.
  await expect(page.locator('.msg-tutor .vz-verdict').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  // The same element, so a visual stepped while the reply was finishing keeps its place.
  await expect(page.locator('.msg-tutor').last()).toHaveAttribute('data-streamed', 'yes');
  const explorable = page.locator('.msg-tutor').last().locator('figure.vz[data-kind="explorable"]');
  await explorable.scrollIntoViewIfNeeded();
  await explorable.getByRole('slider').first().press('End');
  await explorable.getByRole('slider').first().press('Home');
  // Sending the next message reports what was done first.
  await message.fill('is it the rate?');
  await message.press('Enter');
  await expect(page.locator('.msg-tutor')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const topic = await (await request.get('/api/topics/time-value-of-money')).json();
  const domain = topic.domain.id as string;
  const prefs = await (await request.get(`/api/visuals/preferences?domain=${domain}`)).json();
  const kind = (prefs.ranking.kinds as { kind: string; used: number; source: string | null }[]).find((k) => k.kind === 'explorable')!;
  expect(kind.used).toBeGreaterThan(0);
  expect(kind.source).toBe('use');
});

test('Visuals II (A22): a composite steps its code and its memory together; one slider moves a plot and a model; the new kinds respond; sketch draws by hand', async ({ page }) => {
  await page.goto('/design');
  const sheet = page.locator('.ds-visuals .ds-sheet').first();
  const block = (name: string) => sheet.locator('.ds-visual', { has: page.locator('h3', { hasText: name }) }).first();

  // Code and memory step together from one player.
  const linked = block('Linked panels').locator('figure.vz');
  await linked.scrollIntoViewIfNeeded();
  await linked.locator('.vz-player').press('ArrowRight');
  await linked.locator('.vz-player').press('ArrowRight');
  await expect(linked.locator('.vz-player .vz-count')).toHaveText('2 of 4');
  await expect(linked.locator('.vz-panel[data-kind="stepper"] .vz-panel-caption')).toHaveText('Core 1 writes total: the line moves to core 1.');
  await expect(linked.locator('.vz-panel[data-kind="memory-layout"]')).toContainText('2 misses so far');

  // One slider feeds the plot and the model.
  const growth = block('Linked panels · a precise plot').locator('figure.vz');
  await growth.scrollIntoViewIfNeeded();
  const readout = growth.locator('.vz-panel[data-kind="explorable"] .vz-readout dd').first();
  const curve = growth.locator('.vz-panel[data-kind="plot-lab"] path.vz-series, .vz-panel[data-kind="plot-lab"] path').first();
  const [before, path] = [await readout.textContent(), await curve.getAttribute('d')];
  await growth.getByRole('slider', { name: /Rate/ }).press('End');
  await expect(readout).not.toHaveText(before ?? '');
  expect(await curve.getAttribute('d')).not.toBe(path);
  // A sketched panel next to a precise one.
  await expect(growth.locator('.vz-panel[data-kind="explorable"]')).toHaveAttribute('data-style', 'sketch');
  await expect(growth.locator('.vz-panel[data-kind="plot-lab"]')).not.toHaveAttribute('data-style', 'sketch');

  // The state machine reads its input and ends with a verdict.
  const machine = block('State machine').locator('figure.vz');
  await machine.scrollIntoViewIfNeeded();
  for (let i = 0; i < 5; i++) await machine.locator('.vz-player').press('ArrowRight');
  await expect(machine.locator('.vz-sm-verdict')).toHaveText('rejected');
  await expect(machine.locator('.vz-caption')).toHaveText('Read "1": rem 0 → rem 1.');

  // The timeline's cursor dims what has not happened yet.
  const timeline = block('Timeline').locator('figure.vz');
  await timeline.scrollIntoViewIfNeeded();
  await timeline.locator('.vz-player').press('ArrowRight');
  await expect(timeline.locator('.vz-tl-span[data-time="later"]')).not.toHaveCount(0);

  // The zoom stack opens the marked part.
  const zoom = block('Zoom stack').locator('figure.vz');
  await zoom.scrollIntoViewIfNeeded();
  await zoom.locator('li[data-focus] .vz-zoom-part').click();
  await expect(zoom.locator('.vz-zoom-name')).toHaveText('CPU');

  // The simulation moves, pauses and resets.
  const sim = block('Simulation').locator('figure.vz');
  await sim.scrollIntoViewIfNeeded();
  const body = sim.locator('.vz-sim-body').first();
  const x0 = await body.getAttribute('cx');
  await expect.poll(async () => body.getAttribute('cx')).not.toBe(x0);
  await sim.getByRole('button', { name: 'Pause' }).click();
  await sim.getByRole('button', { name: 'Reset' }).click();
  await expect(sim.locator('.vz-sim-controls .vz-count')).toHaveText('t = 0');

  // Sketch: the hand-drawn filter is defined and applied.
  await expect(block('Sketch · Graph').locator('figure.vz')).toHaveAttribute('data-style', 'sketch');
  await expect(page.locator('filter#vz-sketch').first()).toBeAttached();
});

test('S-215: a concept explorer walks a whole concept in stages, and its slider carries from stage to stage', async ({ page, request }) => {
  await page.goto('/learn?topic=gradient-descent');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill('show me the whole thing');
  await message.press('Enter');
  const explorer = page.locator('figure.vz[data-kind="explorer"]');
  await expect(explorer).toBeVisible({ timeout: 15_000 });
  // Four stages on the rail; the first is open, with its figure large and its words beside it.
  const stages = explorer.getByRole('tab');
  await expect(stages).toHaveCount(4);
  await expect(stages.first()).toHaveAttribute('aria-selected', 'true');
  await expect(explorer.locator('.vz-stage-words h4')).toHaveText('A hill to walk down');
  await expect(explorer.locator('.vz-stage-figure')).toHaveAttribute('data-kind', 'plot-lab');
  // Next goes on; the second stage is a lab whose numbers use the explorer's own slider.
  await explorer.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(explorer.locator('.vz-stage-words h4')).toHaveText('One step');
  const next = explorer.locator('.vz-readout dd').nth(1);
  await expect(next).toHaveText('2.80');
  const slider = explorer.getByRole('slider', { name: /Step size/ });
  await slider.focus();
  for (let i = 0; i < 10; i++) await slider.press('ArrowRight');
  // Step size 0.5: from w = 4 one step lands on the bottom, w = 2.
  await expect(next).toHaveText('2.00');
  // A stage with steps has its own player; the slider's value is still there at the last stage.
  await stages.nth(2).click();
  await expect(explorer.locator('.vz-stage-figure')).toHaveAttribute('data-kind', 'stepper');
  await explorer.getByRole('button', { name: 'Step through' }).click();
  await expect(explorer.locator('.vz-caption')).toContainText('the slope is 4');
  // The arrow keys walk the rail.
  await stages.nth(2).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(stages.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(explorer.locator('.vz-stage-words h4')).toHaveText('What the step size does');
  await expect(slider).toHaveValue('0.5');
  await expect(explorer.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await request.post('/api/sessions/close', { data: {} });
});

test('S-292: in every learning mode every kind draws, and a broken explorer is repaired, never shown as an error or raw JSON @writes', async ({ page, request }) => {
  const topics = { efficient: 'dynamic-programming', balanced: 'conditional-probability-bayes', max: 'eigenvalues-eigenvectors' } as const;
  try {
    for (const [mode, topic] of Object.entries(topics)) {
      await request.put('/api/app-settings', { data: { learningMode: mode } });
      await page.goto(`/learn?topic=${topic}`);
      const message = page.getByLabel('Your message');
      await expect(message).toBeEnabled();
      await message.fill('show me a broken explorer');
      await message.press('Enter');
      const reply = page.locator('.msg-tutor').last();
      await expect(reply.locator('figure.vz[data-kind="explorer"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      await expect(page.locator('.vz-broken')).toHaveCount(0);
      await expect(page.locator('.msg-tutor')).not.toContainText(['expected object', '"kind"']);
      await message.fill('show me every visual');
      await message.press('Enter');
      await expect(page.locator('.msg-tutor').last().locator('figure.vz')).toHaveCount(25, { timeout: 15_000 });
      await expect(page.locator('.vz-broken')).toHaveCount(0);
    }
  } finally {
    await request.put('/api/app-settings', { data: { learningMode: 'balanced' } });
    await request.post('/api/sessions/close', { data: {} });
  }
});
