import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** S-226: exams inside a course: pointing lights only their topics, a click pins that, Study reviews the weakest first. */

type BrainMap = { lit(): string[] | null; quietLit(): boolean; litStrong(): boolean; scoped(): string[] | null; scale(): number };
const lit = (page: Page) => page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.lit());
const quiet = (page: Page) => page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.quietLit());

async function courseWithExams(request: APIRequestContext) {
  const res = await request.post('/api/map/draft', {
    data: { kind: 'course', courseTitle: 'Signals and Systems', sources: [{ name: 'syllabus.md', text: 'Signals and Systems\n\nWeek 1: Fourier series\nWeek 2: The z-transform\nWeek 3: Filter design with poles and zeros\nWeek 4: Multirate signal processing' }] },
  });
  const events = (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as { type: string; id?: string; proposal?: { id: string } });
  const found = events.find((e) => e.type === 'proposal')!;
  const proposalId = found.proposal?.id ?? found.id!;
  const applied = await (await request.post(`/api/map/proposals/${proposalId}/apply`, { data: {} })).json();
  const [course] = (await (await request.get('/api/courses')).json()) as { id: string; topicIds: string[] }[];
  const [a, b, c] = course!.topicIds;
  // The midterm covers two topics: one at Solid, one at Basics (the weaker one); the final covers a third as well.
  // Their levels are put back at the end (walk.spec expects these topics at New).
  const levels = [(await (await request.post(`/api/topics/${a}/mastery`, { data: { level: 2 } })).json()).undoId as number, (await (await request.post(`/api/topics/${b}/mastery`, { data: { level: 1 } })).json()).undoId as number];
  await request.post(`/api/courses/${course!.id}/exams`, { data: { title: 'Midterm 1', date: '2027-01-20', topicIds: [a, b] } });
  await request.post(`/api/courses/${course!.id}/exams`, { data: { title: 'Final', date: '2027-03-10', topicIds: [a, b, c] } });
  return { undoIds: [applied.undoId as number, ...levels], proposalId, course: course!, midterm: [a!, b!].sort(), weakest: b! };
}

test('an exam lights only its topics while pointed at, a click keeps them lit, Study reviews the weakest first', async ({ page, request }) => {
  const made = await courseWithExams(request);
  await page.goto('/graph');
  await expect(page.locator('.map .force-graph-container canvas')).toBeVisible();
  // The map has laid itself out and made its first fit (its positions are saved by then).
  await expect.poll(async () => Object.keys((await (await page.request.get('/api/graph')).json()).layout).length, { timeout: 25_000 }).toBeGreaterThan(600);
  await page.waitForTimeout(800);
  const mine = page.locator('.courses');
  await mine.hover();
  await mine.getByRole('button', { name: /Signals and Systems/ }).click();
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toContainText('Signals and Systems');
  // With the course pinned, its topics are lit.
  await expect.poll(async () => (await lit(page))?.length).toBe(made.course.topicIds.length);

  const midterm = mine.locator('.exam-list .exam-row', { hasText: 'Midterm 1' });
  // Its date, how far off it is, and how ready (core's examReadiness, unit-tested there).
  await expect(midterm.locator('.exam-when')).toContainText(/Jan.* · in \d+ days/);
  await expect(midterm.locator('.exam-ready')).toHaveText(/^\d+%$/);

  // S-243: pointing marks only the midterm's topics, strongly; the rest stays dimmed (not quiet) and the camera stays.
  // S-244: the course's names come in by zoom and weight, and never over one another.
  const names = await page.evaluate(() => (window as unknown as { __brainMap: { labels(): Array<{ kind: string; box: [number, number, number, number] }> } }).__brainMap.labels().filter((l) => l.kind === 'topic').map((l) => l.box));
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const [a, b] = [names[i]!, names[j]!];
      expect(a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1], `names ${i} and ${j} overlap`).toBe(false);
    }
  // (The camera has finished framing the course first: the zoom holds still.)
  const scale = () => page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.scale());
  // The framing waits a moment before it starts, so the zoom must hold for longer than that.
  await page.waitForTimeout(500);
  await expect
    .poll(async () => {
      const a = await scale();
      await page.waitForTimeout(600);
      return Math.abs((await scale()) - a);
    })
    .toBeLessThan(1e-6);
  const scaleBefore = await page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.scale());
  await midterm.hover();
  await expect.poll(() => lit(page)).toEqual(made.midterm);
  expect(await quiet(page)).toBe(false);
  expect(await page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.litStrong())).toBe(true);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __brainMap: BrainMap }).__brainMap.scale())).toBeCloseTo(scaleBefore, 5);
  // From one exam to the next, the whole course never flashes in between.
  await page.evaluate(() => {
    const w = window as unknown as { __seen: number[]; __brainMap: BrainMap };
    w.__seen = [];
    const tick = () => {
      w.__seen.push(w.__brainMap.lit()?.length ?? 0);
      if (w.__seen.length < 90) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await mine.locator('.exam-list .exam-row', { hasText: 'Final' }).hover();
  await page.waitForTimeout(1600);
  const seen = await page.evaluate(() => (window as unknown as { __seen: number[] }).__seen);
  expect(seen).not.toContain(made.course.topicIds.length);
  expect(seen.at(-1)).toBe(3);
  await mine.locator('.course-h').first().hover();
  await expect.poll(async () => (await lit(page))?.length).toBe(made.course.topicIds.length);

  // A click pins it: it stays lit after the pointer has left the card altogether.
  await midterm.click();
  await expect(midterm).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(900, 600);
  await page.waitForTimeout(400);
  expect(await lit(page)).toEqual(made.midterm);
  expect(await quiet(page)).toBe(false);
  // Pointing at another exam shows it over the pinned one, and the pin comes back after.
  await mine.hover();
  await mine.locator('.exam-list .exam-row', { hasText: 'Final' }).hover();
  await expect.poll(async () => (await lit(page))?.length).toBe(3);
  await page.mouse.move(900, 600);
  await expect.poll(() => lit(page)).toEqual(made.midterm);
  // Clicked again it lets go; Escape does too.
  await mine.hover();
  await midterm.click();
  await expect(midterm).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await lit(page))?.length).toBe(made.course.topicIds.length);
  await midterm.click();
  await expect.poll(() => lit(page)).toEqual(made.midterm);
  await page.mouse.move(900, 600);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await lit(page))?.length).toBe(made.course.topicIds.length);
  await expect(page.locator('.courses .course-row[aria-pressed="true"]')).toHaveText(/Signals and Systems/);

  // The pinned exam is renamed and dated in place.
  await mine.hover();
  await midterm.click();
  const pinned = mine.locator('.exam-pinned');
  await pinned.getByLabel('Name of Midterm 1').fill('Midterm one');
  await pinned.getByLabel('Name of Midterm 1').press('Enter');
  await expect(mine.locator('.exam-list .exam-row', { hasText: 'Midterm one' })).toBeVisible();
  await pinned.getByLabel(/^Date of/).fill('2027-01-22');
  await expect.poll(async () => ((await (await request.get('/api/courses')).json()) as { exams: { title: string; date: string }[] }[])[0]!.exams.find((e) => e.title === 'Midterm one')?.date).toBe('2027-01-22');
  await expect(pinned).toContainText('1 of 2 at Solid');

  // Study for this exam: a round of reviews, the weakest topic first, as a review.
  const turn = page.waitForRequest((r) => /\/api\/threads\/[^/]+\/turn$/.test(r.url()) && r.method() === 'POST');
  await pinned.getByRole('button', { name: 'Study for this exam' }).click();
  await expect(page).toHaveURL(/\/learn\?topic=/);
  expect(new URL(page.url()).searchParams.get('topic')).toBe(made.weakest);
  expect((await turn).postDataJSON()).toMatchObject({ mode: 'review' });
  const bar = page.getByRole('group', { name: /^Studying for/ });
  await expect(bar).toBeVisible();
  await expect(bar.locator('.walk-dots li')).toHaveCount(2);
  await expect(bar.locator('.walk-dots li').first().locator('button')).toHaveAttribute('data-here', 'true');
  // Next goes on to the next weakest, again as a review.
  await expect(page.locator('.msg-tutor').first()).toBeVisible();
  await request.post('/api/sessions/close', { data: {} });
  await bar.getByRole('button', { name: 'Next topic: the next weakest' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).toBe(made.midterm.find((id) => id !== made.weakest));
  await expect(bar).toContainText('1/2');

  await request.post('/api/sessions/close', { data: {} });
  for (const id of [...made.undoIds].reverse()) await request.post(`/api/undo/${id}`);
  await request.post(`/api/map/proposals/${made.proposalId}/drop`);
});
