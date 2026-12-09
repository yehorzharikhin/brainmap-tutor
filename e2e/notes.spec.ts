import { expect, test, type Page } from '@playwright/test';

/** S-227, S-228: the notes panel's one upload button (kinds, filters, a link, progress, drop) and its width (drag, widen, Esc, remembered). */

const TOPIC = 'arrays-hashing';

/** A one-page PDF with a line of text, written by hand. */
function tinyPdf(text: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function openPanel(page: Page) {
  await page.goto(`/learn?topic=${TOPIC}`);
  await page.getByRole('button', { name: /^Show where this topic/ }).click();
  return page.getByRole('region', { name: 'Notes' });
}

test.afterEach(async ({ request }) => {
  const { files } = (await (await request.get(`/api/topics/${TOPIC}/files`)).json()) as { files: { id: string }[] };
  for (const f of files) await request.delete(`/api/files/${f.id}`);
});

test('one upload button: a menu of kinds, the picker filtered to each, a link field, progress, then the file in the list; drop works too', { tag: '@key' }, async ({ page }) => {
  const notes = await openPanel(page);
  const upload = notes.getByRole('button', { name: /^Add a file or a link/ });
  await upload.click();
  const menu = page.getByRole('menu', { name: /^Add a file or a link/ });
  await expect(menu.getByRole('menuitem')).toHaveText(['PDF', 'Image or photo', 'Text or Markdown', 'Word (.docx)', 'Link']);
  // Esc closes the menu, not the topic.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`topic=${TOPIC}`));

  // Each kind opens the picker filtered to that kind.
  const filters: [string, RegExp][] = [
    ['Image or photo', /^image\/png,image\/jpeg,image\/gif,image\/webp/],
    ['Text or Markdown', /^\.txt,.*\.md,.*text\/markdown/],
    ['Word (.docx)', /^\.docx,application\/vnd\.openxmlformats/],
  ];
  for (const [kind, accept] of filters) {
    await upload.click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: kind }).click();
    const picked = await chooser;
    expect(await picked.element().getAttribute('accept')).toMatch(accept);
    expect(picked.isMultiple()).toBe(true);
    await picked.setFiles([]);
  }

  // A PDF: the upload shows its progress, then the file is in the list. The answer is held back a moment to see it.
  await page.route('**/api/topics/*/files', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await upload.click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  const picked = await chooser;
  expect(await picked.element().getAttribute('accept')).toBe('.pdf,application/pdf');
  await picked.setFiles({ name: 'Lecture 3.pdf', mimeType: 'application/pdf', buffer: tinyPdf('Open addressing probes the next slot') });
  await expect(notes.getByRole('progressbar', { name: 'Uploading Lecture 3.pdf' })).toBeVisible();
  const files = notes.getByRole('list', { name: 'Your files' });
  await expect(files.getByRole('button', { name: /^Lecture 3\.pdf/ })).toBeVisible();
  await expect(notes.getByRole('progressbar')).toHaveCount(0);
  await expect(files).toContainText('PDF · 1 page');
  await page.unroute('**/api/topics/*/files');

  // Opened in the panel: its own pages, or the text read from it in the reading face, in full ink.
  await files.getByRole('button', { name: /^Lecture 3\.pdf/ }).click();
  await expect(notes.locator('iframe.file-pages')).toHaveAttribute('src', /^\/api\/files\/[0-9a-f-]+#/);
  await notes.getByRole('button', { name: 'Text' }).click();
  const read = notes.locator('.file-read-plain');
  await expect(read).toContainText('Open addressing probes the next slot');
  const style = await read.evaluate((el) => ({ font: getComputedStyle(el).fontFamily, color: getComputedStyle(el).color }));
  expect(style.font).toMatch(/Newsreader/);
  // Full ink: no softened colour (an alpha below one) for long reading.
  expect(style.color).not.toMatch(/rgba|\/ 0\./);
  await notes.getByRole('button', { name: 'Back to the notes' }).click();

  // A link: a field for its address; it is kept even when the page cannot be read.
  await upload.click();
  await page.getByRole('menuitem', { name: 'Link' }).click();
  const field = notes.getByLabel('Link address');
  await expect(field).toBeFocused();
  await field.fill('http://127.0.0.1:9/lecture-notes');
  await notes.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(files.locator('.note-file-open', { hasText: /127\.0\.0\.1\/lecture-notes/ })).toBeVisible();
  await expect(field).toHaveCount(0);

  // Dropped on the notes: any kind it takes.
  const drop = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['# Hashing\n\nLinear probing walks to the next free slot.'], 'summary.md', { type: 'text/markdown' }));
    return data;
  });
  await notes.dispatchEvent('dragover', { dataTransfer: drop });
  await expect(notes).toHaveAttribute('data-drop', 'true');
  await notes.dispatchEvent('drop', { dataTransfer: drop });
  await expect(files.getByRole('button', { name: /^summary\.md/ })).toBeVisible();
  await files.getByRole('button', { name: /^summary\.md/ }).click();
  await expect(notes.locator('.file-read .rich-md h1')).toHaveText('Hashing');
  await notes.getByRole('button', { name: 'Back to the notes' }).click();

  // A kind it does not take says so, and goes on dismissal; a file is deleted from its row.
  const odd = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'slides.key', { type: 'application/x-iwork-keynote-sffkey' }));
    return data;
  });
  await notes.dispatchEvent('drop', { dataTransfer: odd });
  await expect(files).toContainText('Brain keeps PDFs, pictures, text and Markdown, and Word (.docx).');
  await files.getByRole('button', { name: 'Dismiss slides.key' }).click();
  await files.getByRole('listitem').filter({ hasText: 'summary.md' }).hover();
  await files.getByRole('button', { name: 'Delete summary.md' }).click();
  await expect(files.getByRole('button', { name: /^summary\.md/ })).toHaveCount(0);

  // After a reload the files are still there.
  await page.reload();
  await expect(page.getByRole('list', { name: 'Your files' }).getByRole('button', { name: /^Lecture 3\.pdf/ })).toBeVisible();
});

test('the composer’s upload is the same menu, opening upward, with the picker filtered and a link field', async ({ page }) => {
  await page.goto(`/learn?topic=${TOPIC}`);
  await expect(page.getByLabel('Your message')).toBeEnabled();
  const upload = page.getByRole('button', { name: /^Attach a file, a picture or a link/ });
  await upload.click();
  const menu = page.getByRole('menu', { name: /^Attach a file, a picture or a link/ });
  await expect(menu.getByRole('menuitem')).toHaveText(['PDF', 'Image or photo', 'Text or Markdown', 'Word (.docx)', 'Link']);
  const [menuBox, buttonBox] = [await menu.boundingBox(), await upload.boundingBox()];
  expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(buttonBox!.y);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'PDF' }).click();
  const picked = await chooser;
  expect(await picked.element().getAttribute('accept')).toBe('.pdf,application/pdf');
  await picked.setFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Hashing') });
  await expect(page.getByRole('list', { name: 'Attached to your next message' })).toContainText('notes.md');
  // The picker takes every kind again when no kind was chosen (a drop, a test setting files).
  await expect(page.getByTestId('learn-attach')).toHaveAttribute('accept', /\.pdf.*\.docx.*image\/png/);
  await upload.click();
  await page.getByRole('menuitem', { name: 'Link' }).click();
  await page.getByLabel('Link address').fill('http://127.0.0.1:9/page');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  // The composer needs the page's words; a page that cannot be read says so in place.
  await expect(page.locator('.composer .upload-link-error')).not.toBeEmpty();
  await page.getByLabel('Link address').press('Escape');
  await expect(page.getByLabel('Link address')).toHaveCount(0);
});

test('the panel widens by its edge and over the chat, opens to most of the screen and back with Esc, and keeps its width', async ({ page }) => {
  const notes = await openPanel(page);
  const aside = page.getByRole('complementary', { name: 'Context' });
  expect(Math.round((await aside.boundingBox())!.width)).toBe(320);
  const grip = page.getByRole('separator', { name: 'Resize the panel' });
  const drag = async (dx: number) => {
    const g = (await grip.boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + 300);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + dx, g.y + 300, { steps: 8 });
    await page.mouse.up();
  };
  await drag(-300);
  const wider = Math.round((await aside.boundingBox())!.width);
  expect(wider).toBeGreaterThanOrEqual(580);
  await expect(aside).not.toHaveAttribute('data-over');
  expect(Number(await page.evaluate(() => localStorage.getItem('brain.learn.rightWidth')))).toBe(wider);
  // Past the room beside the chat it lies over the chat.
  await drag(-600);
  await expect(aside).toHaveAttribute('data-over', 'true');
  const over = Math.round((await aside.boundingBox())!.width);
  expect(over).toBeGreaterThan(wider + 300);
  // The keyboard moves the edge too.
  await grip.focus();
  await page.keyboard.press('ArrowRight');
  expect(Math.round((await aside.boundingBox())!.width)).toBe(over - 32);

  // Widen: most of the screen; Esc (or the same button) goes back, and the topic stays open.
  await notes.getByRole('button', { name: 'Widen the panel' }).click();
  expect(Math.round((await aside.boundingBox())!.width)).toBe(Math.round(1440 * 0.86));
  await page.keyboard.press('Escape');
  expect(Math.round((await aside.boundingBox())!.width)).toBe(over - 32);
  await expect(page).toHaveURL(new RegExp(`topic=${TOPIC}`));
  await notes.getByRole('button', { name: 'Widen the panel' }).click();
  await notes.getByRole('button', { name: /^Back to the usual width/ }).click();
  expect(Math.round((await aside.boundingBox())!.width)).toBe(over - 32);

  // Remembered.
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Context' })).toBeVisible();
  expect(Math.round((await page.getByRole('complementary', { name: 'Context' }).boundingBox())!.width)).toBe(over - 32);
});

for (const size of [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
]) {
  test(`at ${size.width}x${size.height} the panel opens and scrolls to its end`, async ({ page, request }) => {
    // Enough in it to scroll: a few files under the note.
    for (let i = 1; i <= 14; i++) await request.post(`/api/topics/${TOPIC}/files`, { headers: { 'content-type': 'application/octet-stream', 'x-file-name': `chapter-${i}-${size.width}.md`, 'x-file-type': 'text/markdown' }, data: Buffer.from(`# Chapter ${i}\n\nText.`) });
    await page.setViewportSize(size);
    await openPanel(page);
    const aside = page.getByRole('complementary', { name: 'Context' });
    await expect(aside).toBeVisible();
    const box = (await aside.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
    const last = aside.getByRole('button', { name: new RegExp(`^chapter-14-${size.width}\\.md`) });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    // S-307: on a phone the strip of conversation beside the panel is veiled, and a tap there closes the panel; on a
    // wide screen the conversation beside the panel stays in use.
    const veil = page.locator('.learn-veil');
    if (size.width <= 640) {
      await expect(veil).toBeVisible();
      await page.mouse.click(Math.max(4, box.x / 2), size.height / 2);
      await expect(aside).toBeHidden();
      await expect(veil).toBeHidden();
    } else {
      await expect(veil).toBeHidden();
    }
  });
}
