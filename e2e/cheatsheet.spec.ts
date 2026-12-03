import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** S-229: the cheat sheet: what to write (instructions, pages), its window, Download in four formats, Rewrite, and a PDF that keeps to its pages. */

async function courseWithExam(request: APIRequestContext) {
  const res = await request.post('/api/map/draft', {
    data: { kind: 'course', courseTitle: 'Signals and Systems', sources: [{ name: 'syllabus.md', text: 'Signals and Systems\n\nWeek 1: Fourier series\nWeek 2: The z-transform\nWeek 3: Filter design with poles and zeros\nWeek 4: Multirate signal processing' }] },
  });
  const events = (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as { type: string; id?: string; proposal?: { id: string } });
  const found = events.find((e) => e.type === 'proposal')!;
  const proposalId = found.proposal?.id ?? found.id!;
  const applied = await (await request.post(`/api/map/proposals/${proposalId}/apply`, { data: {} })).json();
  const [course] = (await (await request.get('/api/courses')).json()) as { id: string; topicIds: string[] }[];
  await request.post(`/api/courses/${course!.id}/exams`, { data: { title: 'Midterm', date: '2027-01-20', topicIds: course!.topicIds.slice(0, 2) } });
  pending = { undoId: applied.undoId as number, proposalId };
  return pending;
}

/** The course a test made, taken away even when the test fails, so a failure never leaves a second copy for the next serial test. */
let pending: { undoId: number; proposalId: string } | null = null;
async function cleanUp(request: APIRequestContext) {
  if (!pending) return;
  const made = pending;
  pending = null;
  await request.post('/api/sessions/close', { data: {} });
  await request.post(`/api/undo/${made.undoId}`);
  await request.post(`/api/map/proposals/${made.proposalId}/drop`);
}
test.afterEach(({ request }) => cleanUp(request));

/** A long sheet: far more than two pages at the usual size, so the PDF has to be fitted. */
const LONG = Array.from({ length: 14 }, (_, i) => `## Topic ${i + 1}\n\n${Array.from({ length: 12 }, (_, j) => `- **Rule ${j + 1}**: a line of what matters, with $x_${j}^2 + y_${j}^2 = r^2$ and a short why`).join('\n')}`).join('\n\n');

async function openWorkspace(page: Page) {
  await page.goto('/');
  await page.locator('.tdy-courses').getByRole('button', { name: 'Prepare' }).click();
  await expect(page).toHaveURL(/\/learn\?topic=/);
  return page.getByRole('group', { name: 'Preparing for Signals and Systems midterm' });
}

test('Cheat sheet: instructions and pages, a window with Download (PDF fitted to its pages, Markdown, Word, text), Rewrite, reopened without a new call', async ({ page, request }) => {
  await courseWithExam(request);
  await page.setViewportSize({ width: 1280, height: 720 });
  const bar = await openWorkspace(page);
  // The left download button is gone; the section is named.
  await expect(bar.getByRole('button', { name: 'All notes for this exam, as one file' })).toHaveCount(0);
  // The saved options arrive only after the learner has typed and picked (a slow computer): they must not overwrite either.
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/api/exams/*/notes', async (route) => {
    await held;
    await route.continue();
  });
  await bar.getByRole('button', { name: 'Cheat sheet' }).click();
  const setup = page.getByRole('group', { name: 'Cheat sheet' });
  await expect(setup.getByRole('heading', { name: 'Cheat sheet' })).toBeVisible();
  await setup.getByLabel('Extra instructions (optional)').fill('focus on proofs');
  await setup.getByRole('radio', { name: '2' }).click();
  const late = page.waitForResponse((r) => /\/api\/exams\/[^/]+\/notes$/.test(r.url()));
  release();
  await late;
  await page.unroute('**/api/exams/*/notes');
  await expect(setup.getByLabel('Extra instructions (optional)')).toHaveValue('focus on proofs');
  await expect(setup.getByRole('radio', { name: '2' })).toHaveAttribute('aria-checked', 'true');

  let writes = 0;
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/cheatsheet') && writes++);
  const asked = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/cheatsheet'));
  await setup.getByRole('button', { name: 'Write it' }).click();
  expect((await asked).postDataJSON()).toEqual({ instructions: 'focus on proofs', pages: 2 });

  const sheet = page.getByRole('dialog', { name: 'Cheat sheet' });
  await expect(sheet.getByRole('heading', { name: 'Cheat sheet' })).toBeVisible();
  await expect(sheet.locator('.sheet-page')).not.toBeEmpty();
  await expect(sheet.locator('.sheet-for')).toContainText('Signals and Systems midterm · 2 pages');

  // Download: a menu of four formats; three save a file by name.
  await sheet.getByRole('button', { name: 'Download' }).click();
  await expect(page.getByRole('menu', { name: 'Download' }).getByRole('menuitem')).toHaveText(['PDF', 'Markdown', 'Word (.docx)', 'Plain text']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Download' })).toHaveCount(0);
  await expect(sheet).toBeVisible(); // Esc closed the menu, not the window
  const saved: Record<string, Buffer> = {};
  for (const [format, ext] of [
    ['Markdown', 'md'],
    ['Word (.docx)', 'docx'],
    ['Plain text', 'txt'],
  ]) {
    await sheet.getByRole('button', { name: 'Download' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: format }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`signals-and-systems-midterm-cheat-sheet.${ext}`);
    saved[ext!] = readFileSync((await file.path())!);
  }
  expect(saved.md!.toString()).toMatch(/^# Cheat sheet: Signals and Systems midterm\n/);
  expect(saved.txt!.toString()).toMatch(/^CHEAT SHEET: SIGNALS AND SYSTEMS MIDTERM\n/);
  expect(saved.txt!.toString()).not.toMatch(/\*\*|^#/m);
  // A Word file is a zip with word/document.xml in it.
  expect(saved.docx!.subarray(0, 2).toString()).toBe('PK');
  expect(saved.docx!.includes(Buffer.from('word/document.xml'))).toBe(true);

  // Rewrite asks again as before (the server keeps the instructions and pages); here it answers with a long sheet.
  await page.route('**/api/exams/*/cheatsheet', async (route) => {
    expect(route.request().postDataJSON()).toEqual({});
    await route.fulfill({ json: { ok: true, title: 'Signals and Systems: Midterm', markdown: LONG, options: { instructions: 'focus on proofs', pages: 2 } } });
  });
  await sheet.getByRole('button', { name: 'Rewrite' }).click();
  await expect(sheet.locator('.sheet-page h2')).toHaveCount(14);
  expect(writes).toBe(2);

  // The window never runs past the screen; the page inside scrolls to its end.
  const box = (await sheet.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(720);
  const lastRule = sheet.locator('.sheet-page li').last();
  await lastRule.scrollIntoViewIfNeeded();
  await expect(lastRule).toBeInViewport();

  // PDF: the print dialog (stubbed here), scaled so the sheet fills no more than its two pages.
  await page.evaluate(() => {
    const w = window as unknown as { __printed: number };
    w.__printed = 0;
    window.print = () => void w.__printed++;
  });
  await sheet.getByRole('button', { name: 'Download' }).click();
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
  await expect(page.locator('body')).toHaveAttribute('data-print', 'sheet');
  const zoom = Number(await page.evaluate(() => document.body.style.getPropertyValue('--sheet-zoom')));
  expect(zoom).toBeGreaterThan(0.3);
  expect(zoom).toBeLessThan(1);
  const pdf = await page.pdf({ format: 'A4', margin: { top: '11mm', right: '11mm', bottom: '11mm', left: '11mm' } });
  const pages = pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
  expect(pages).toBeGreaterThanOrEqual(1);
  expect(pages).toBeLessThanOrEqual(2);
  await page.evaluate(() => {
    delete document.body.dataset.print;
    document.body.style.removeProperty('--sheet-zoom');
  });
  await page.unroute('**/api/exams/*/cheatsheet');

  // Closed with Esc and opened again: the same sheet, no new call; the setup remembers what was asked.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await bar.getByRole('button', { name: 'Cheat sheet' }).click();
  await expect(setup.getByLabel('Extra instructions (optional)')).toHaveValue('focus on proofs');
  await expect(setup.getByRole('radio', { name: '2' })).toHaveAttribute('aria-checked', 'true');
  await setup.getByRole('button', { name: 'Open the last one' }).click();
  await expect(sheet.locator('.sheet-page h2')).toHaveCount(14);
  expect(writes).toBe(2);
  await sheet.getByRole('button', { name: 'Close' }).click();

  // After a reload the kept sheet opens from the server, still without a call.
  await page.reload();
  await bar.getByRole('button', { name: 'Cheat sheet' }).click();
  await setup.getByRole('button', { name: 'Open the last one' }).click();
  await expect(sheet.locator('.sheet-page')).not.toBeEmpty();
  expect(writes).toBe(2);

  // A phone: the window fits the screen and its page scrolls.
  await page.setViewportSize({ width: 390, height: 844 });
  const small = (await sheet.boundingBox())!;
  expect(small.x).toBeGreaterThanOrEqual(0);
  expect(small.x + small.width).toBeLessThanOrEqual(390);
  expect(small.y + small.height).toBeLessThanOrEqual(844);
  await sheet.locator('.sheet-page > *').last().scrollIntoViewIfNeeded();
  await expect(sheet.locator('.sheet-page > *').last()).toBeInViewport();

  await cleanUp(request);
});

/** S-242: a sheet with everything that can be too wide for a column: a long displayed formula, a long one in a line, a link, code, a table. */
const WIDE = [
  '## Transforms',
  '$$X(z) = \\sum_{n=-\\infty}^{\\infty} x[n] z^{-n} = x[0] + x[1]z^{-1} + x[2]z^{-2} + x[3]z^{-3} + x[4]z^{-4} + x[5]z^{-5} + x[6]z^{-6} + x[7]z^{-7}$$',
  '- In a line: $H(e^{j\\omega}) = \\frac{b_0 + b_1 e^{-j\\omega} + b_2 e^{-2j\\omega} + b_3 e^{-3j\\omega} + b_4 e^{-4j\\omega}}{1 + a_1 e^{-j\\omega} + a_2 e^{-2j\\omega} + a_3 e^{-3j\\omega}}$ and the words go on after it',
  '- A link: https://ocw.mit.edu/courses/6-003-signals-and-systems-fall-2011/resources/lecture-notes-on-the-z-transform-and-its-region-of-convergence-and-more/',
  '```c\ny[n] = b0*x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]; // a direct-form I biquad written on one very long line\n```',
  '| Property | Time domain | z domain | Region of convergence |\n|---|---|---|---|\n| Linearity | a x1[n] + b x2[n] | a X1(z) + b X2(z) | at least the intersection of both regions |',
  ...Array.from({ length: 6 }, (_, i) => `## Part ${i + 2}\n\n- Rule with $\\int_0^\\infty e^{-st} f(t)\\,dt$ and more words to fill the column ${i}`),
].join('\n\n');

/** Blocks of the sheet that run past their own column (none may). */
const spills = (page: Page) =>
  page.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>('.sheet-dialog .sheet-page')!;
    const box = sheet.getBoundingClientRect();
    const style = getComputedStyle(sheet);
    const z = parseFloat(style.zoom || '1') || 1;
    const left = box.left + parseFloat(style.paddingLeft) * z;
    const inner = box.width - (parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) * z;
    const gap = (parseFloat(style.columnGap) || 0) * z;
    const column = (inner - gap) / 2;
    const out: string[] = [];
    for (const el of sheet.querySelectorAll<HTMLElement>('h2, p, li, pre, table, .katex-display, .katex')) {
      const b = el.getBoundingClientRect();
      if (!b.width) continue;
      const c = b.left < left + column + gap / 2 ? 0 : 1;
      const right = left + c * (column + gap) + column;
      if (b.right > right + 1.5) out.push(`${el.tagName.toLowerCase()}.${el.className}: ${Math.round(b.right - right)}px over`);
    }
    return out;
  });

test('S-242: the cheat sheet keeps every formula, link, code line and table inside its column, in the window and in the PDF', async ({ page, request }) => {
  await courseWithExam(request);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route('**/api/exams/*/cheatsheet', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ json: { ok: true, title: 'Signals and Systems: Midterm', markdown: WIDE, options: { instructions: '', pages: 1 } } }) : route.continue(),
  );
  const bar = await openWorkspace(page);
  await bar.getByRole('button', { name: 'Cheat sheet' }).click();
  await page.getByRole('group', { name: 'Cheat sheet' }).getByRole('button', { name: 'Write it' }).click();
  const sheet = page.getByRole('dialog', { name: 'Cheat sheet' });
  await expect(sheet.locator('.sheet-page .katex-display')).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(await spills(page)).toEqual([]);
  // A narrower window: the columns narrow, and still nothing spills.
  await page.setViewportSize({ width: 900, height: 720 });
  await page.waitForTimeout(300);
  expect(await spills(page)).toEqual([]);

  // The PDF: laid out as it prints, fitted to its one page.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => (window.print = () => {}));
  await sheet.getByRole('button', { name: 'Download' }).click();
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  await page.emulateMedia({ media: 'print' });
  expect(await spills(page)).toEqual([]);
  const pdf = await page.pdf({ format: 'A4', margin: { top: '11mm', right: '11mm', bottom: '11mm', left: '11mm' } });
  expect(pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0).toBe(1);
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => {
    delete document.body.dataset.print;
    document.body.style.removeProperty('--sheet-zoom');
  });
  await cleanUp(request);
});
