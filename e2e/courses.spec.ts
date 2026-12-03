import { expect, test } from '@playwright/test';

/** Phase 5C: a course from its materials (A25), previewed, applied, viewed on its own, undone. */

test('a course from a syllabus: preview, Apply, its view on the Map, listed on Today, undone in one step', async ({ page, request }) => {
  await page.goto('/');
  // S-186: one Add; a course is its switch.
  await page.locator('.bar-add').click();
  const composer = page.getByRole('dialog', { name: 'Add' });
  // S-212: no switch: a name in the Course name field makes it a course.
  await expect(composer.getByRole('switch')).toHaveCount(0);
  await composer.getByRole('textbox', { name: 'Course name' }).fill('Signals and Systems');
  await expect(composer.getByRole('button', { name: 'Draft course', exact: true })).toBeDisabled();
  await expect(composer).toContainText('A course needs its syllabus');
  await page.getByTestId('attach-input').setInputFiles({
    name: 'syllabus.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Signals and Systems, spring term\n\nWeek 1: Fourier series\nWeek 2: The z-transform\nWeek 3: Filter design with poles and zeros\nWeek 4: Multirate signal processing\n\nMidterm (weeks 1-2), 2027-03-04'),
  });
  await expect(composer.locator('.attachments li[data-status="ready"]')).toHaveCount(1);
  await composer.getByRole('button', { name: 'Draft course', exact: true }).click();

  await expect(page).toHaveURL(/\/graph/);
  const card = page.getByRole('complementary', { name: 'Proposed change' });
  await expect(card.locator('.proposal-course')).toHaveText('Course · Signals and Systems');
  await expect(card.locator('.panel-title')).toHaveText('4 topics: 2 new, 2 already on your map');
  await expect(card).toContainText('Already on your map, now in the course');
  // S-183: the exam the syllabus names, with what it covers.
  await expect(card.locator('.proposal-exams li')).toHaveText([/Midterm\s*4 Mar\s*2 topics/]);
  const proposalId = (await (await request.get('/api/map/state')).json()).proposal.id as string;
  await card.getByRole('button', { name: 'Apply', exact: true }).click();

  const start = page.getByRole('complementary', { name: 'Where to start' });
  await expect(start).toBeVisible();
  await start.getByRole('button', { name: 'Show the course' }).click();
  // A pinned course is named in My courses, with its topics at Solid out of all.
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toHaveText(/^Signals and Systems\s*\d\/4$/);
  const scoped = await page.evaluate(() => (window as unknown as { __brainMap: { scoped(): string[] | null } }).__brainMap.scoped());
  expect(scoped?.length).toBeGreaterThan(0);

  const list = (await (await request.get('/api/courses')).json()) as { title: string; topicIds: string[] }[];
  expect(list.map((c) => c.title)).toEqual(['Signals and Systems']);
  expect(list[0]!.topicIds).toHaveLength(4);
  await page.locator('.zoomer').hover();
  await page.getByRole('button', { name: 'Whole map', exact: true }).click();
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toHaveCount(0);

  // S-138: My courses on the map. Pointing at a course lights its topics; a click pins it, again unpins.
  const scopedNow = () => page.evaluate(() => (window as unknown as { __brainMap: { scoped(): string[] | null } }).__brainMap.scoped()?.length ?? 0);
  const mine = page.locator('.courses');
  await mine.hover();
  const row = mine.getByRole('button', { name: /Signals and Systems/ });
  await expect(row).toBeVisible();
  await row.hover();
  await expect.poll(scopedNow).toBeGreaterThan(0);
  await page.mouse.move(800, 500);
  await expect.poll(scopedNow).toBe(0);
  await mine.hover();
  await row.click();
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toContainText('Signals and Systems');
  await expect(mine.locator('.course-topics li')).toHaveCount(4);

  // S-139: an exam inside the course; pointing at it lights what it covers, and its topics can be chosen.
  await mine.getByRole('button', { name: 'Add an exam', exact: true }).click();
  // The Midterm came from the syllabus (S-183); a Final is added by hand. S-226: each shows how ready it is.
  await expect(mine.locator('.exam-list .course-row', { hasText: 'Midterm' })).toContainText(/\d+%/);
  await expect(mine.locator('.exam-list .course-row', { hasText: 'Midterm' }).locator('.exam-when')).toContainText(/4 Mar .* · in \d+ days/);
  await mine.getByLabel('Exam name').fill('Final');
  await mine.getByLabel('Exam name').press('Enter');
  const exam = mine.locator('.exam-list .course-row', { hasText: 'Final' });
  await expect(exam).toContainText(/\d+%/);
  await expect(exam).toHaveAttribute('aria-pressed', 'true');
  await expect(mine.locator('.course-h').last()).toContainText('In Final');
  await expect(mine.locator('.course-h').last()).toContainText('4/4');
  await mine.locator('.course-topics').getByRole('checkbox').first().click();
  await expect(mine.locator('.course-h').last()).toContainText('3/4');
  const final = ((await (await request.get('/api/courses')).json()) as { exams: { title: string; topicIds: string[] }[] }[])[0]!.exams.find((e) => e.title === 'Final');
  expect(final!.topicIds).toHaveLength(3);
  await row.click();
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toHaveCount(0);

  await page.goto('/');
  const courses = page.locator('.tdy-block', { has: page.getByRole('heading', { name: 'Courses' }) });
  await expect(courses.getByRole('button', { name: 'Signals and Systems' })).toBeVisible();
  await courses.getByRole('button', { name: 'Signals and Systems' }).click();
  await expect(page).toHaveURL(/\/graph/);
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toContainText('Signals and Systems');

  // One Undo takes the course and its new topics away.
  const { undoId } = await (await request.get(`/api/map/proposals/${proposalId}`)).json();
  expect((await (await request.post(`/api/undo/${undoId}`)).json()).ok).toBe(true);
  expect(await (await request.get('/api/courses')).json()).toEqual([]);
  expect((await (await request.get('/api/topics/multirate-signal-processing')).status())).toBe(404);
  await request.post(`/api/map/proposals/${proposalId}/drop`);
});
