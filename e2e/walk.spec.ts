import { expect, test, type APIRequestContext } from '@playwright/test';

/** 6B-3: a walk through several topics with Next: "Prepare for exam" (S-142) and "I want to learn X for Y" (S-143). */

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
  return { undoId: applied.undoId as number, proposalId, course: course! };
}

test('Prepare opens the exam’s lasting workspace: its topics with Previous and Next, its notes and a cheat sheet', async ({ page, request }) => {
  const made = await courseWithExam(request);
  await page.goto('/');
  const courses = page.locator('.tdy-courses');
  await expect(courses.locator('.tdy-exam')).toContainText('Midterm');
  await expect(courses.locator('.tdy-exam')).toContainText('0/2');
  await courses.getByRole('button', { name: 'Prepare' }).click();

  // The first topic of the exam opens and the tutor starts; the walk says where you are.
  await expect(page).toHaveURL(/\/learn\?topic=/);
  const walk = page.getByRole('group', { name: 'Preparing for Signals and Systems midterm' });
  await expect(walk).toContainText('0/2');
  await expect(walk.locator('.walk-dots li')).toHaveCount(2);
  await expect(page.locator('.msg-tutor').first()).toBeVisible();
  const first = new URL(page.url()).searchParams.get('topic');
  expect(made.course.topicIds.slice(0, 2)).toContain(first);

  // S-210: Next and Previous step through the exam's topics; a dot goes straight to its topic.
  await expect(walk.getByRole('button', { name: /^Previous topic/ })).toBeDisabled();
  await walk.getByRole('button', { name: /^Next topic/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).not.toBe(first);
  await expect(walk.locator('.walk-dots button[data-here]')).toHaveCount(1);
  await expect(walk.getByRole('button', { name: /^Next topic/ })).toBeDisabled();
  await walk.getByRole('button', { name: /^Previous topic/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).toBe(first);
  await walk.locator('.walk-dots button').nth(1).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).not.toBe(first);
  const second = new URL(page.url()).searchParams.get('topic');
  // It cannot be stopped: it is a workspace, listed in Learn, and it opens where it was left.
  await expect(walk.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  // The cheat sheet: written by the AI from the notes, shown in its own window, kept with the exam (S-229: cheatsheet.spec.ts has the rest).
  await expect(walk.getByRole('button', { name: 'All notes for this exam, as one file' })).toHaveCount(0);
  await walk.getByRole('button', { name: 'Cheat sheet' }).click();
  await page.getByRole('group', { name: 'Cheat sheet' }).getByRole('button', { name: 'Write it' }).click();
  const sheet = page.getByRole('dialog', { name: 'Cheat sheet' });
  await expect(sheet.locator('.sheet-page')).not.toBeEmpty();
  await expect(sheet.getByRole('button', { name: 'Download' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);

  // Today shows it too (with no Stop), and it survives a reload.
  await page.goto('/');
  await expect(page.locator('.tdy-walk')).toContainText('Preparing for');
  await expect(page.locator('.tdy-walk').getByRole('button', { name: 'Stop' })).toHaveCount(0);
  // From Learn's list it opens at the topic last open in it; the topic keeps its one thread.
  await page.goto('/learn');
  await page.getByRole('button', { name: 'Show the chats' }).click();
  await page.locator('.prep-list .exam-row').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).toBe(second);
  const titles = await page.locator('.learn-threads .thread-row:not(.exam-row) .thread-title').allTextContents();
  expect(new Set(titles).size).toBe(titles.length);

  await request.post('/api/sessions/close', { data: {} });
  await request.post(`/api/undo/${made.undoId}`);
  await request.post(`/api/map/proposals/${made.proposalId}/drop`);
});

test('"I want to learn X for Y": Learn finds the topics, walks them, and offers what the map lacks', { tag: '@key' }, async ({ page, request }) => {
  await page.goto('/learn');
  await expect(page.getByRole('heading', { name: 'What do you want to learn?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose on the map' })).toBeVisible();
  // S-193: typing lists topics, typos forgiven; a name the map lacks can be added.
  await page.getByLabel('What you want to learn').fill('probablity');
  await expect(page.locator('.learn-start-found li').first()).toContainText(/Probability/i);
  await page.getByLabel('What you want to learn').fill('Basket weaving');
  await page.getByRole('button', { name: 'Add “Basket weaving” to my map' }).click();
  await expect(page.getByRole('dialog', { name: 'Add', exact: true }).locator('textarea')).toHaveValue(/Basket weaving/);
  await page.keyboard.press('Escape');
  await page.getByLabel('What you want to learn').fill('probability for quantum computing');
  await page.getByLabel('What you want to learn').press('Enter');

  await expect(page).toHaveURL(/\/learn\?topic=/);
  const walk = page.getByRole('group', { name: 'Your walk' });
  await expect(walk.locator('.walk-dots li')).not.toHaveCount(0);
  // What the map lacks is one click from Add, with the name filled in.
  await walk.getByRole('button', { name: /Quantum error correction/ }).click();
  await expect(page.getByRole('dialog', { name: 'Add', exact: true }).locator('textarea')).toHaveValue(/Quantum error correction/);
  await page.keyboard.press('Escape');

  // Next topic starts the next session, which closes this one: with an answer in it, it is saved first.
  const first = new URL(page.url()).searchParams.get('topic')!;
  await expect(page.locator('.msg-tutor').first()).toContainText('visited last');
  await expect(page.locator('.composer-actions').getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await page.getByLabel('Your message').fill('D is last');
  await page.getByLabel('Your message').press('Enter');
  await expect(page.locator('.msg-tutor').nth(1)).toContainText('You said');
  await expect(page.locator('.composer-actions').getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  // S-332: Today's walk line goes back to the session in progress; it does not start the topic over.
  await page.goto('/');
  await page.locator('.tdy-walk-go').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic')).toBe(first);
  await expect(page.locator('.msg-tutor').nth(1)).toContainText('You said');
  await expect(page.locator('.msg-event')).toHaveCount(1);
  await page.getByRole('button', { name: 'Next topic', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('topic'), { timeout: 15_000 }).not.toBe(first);
  expect((await (await request.get(`/api/topics/${first}`)).json()).mastery.evidence).toBe('verified');
  const left = (await (await request.get(`/api/topics/${first}/context`)).json()).recentSessions as { rating: string | null; summary: string | null }[];
  expect(left[0]).toMatchObject({ rating: 'good', summary: expect.stringMatching(/^Scripted session/) });

  await walk.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(walk).toHaveCount(0);
  await request.post('/api/sessions/close', { data: {} });
});
