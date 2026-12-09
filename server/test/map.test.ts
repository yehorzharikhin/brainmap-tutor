import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasErrors, validateGraph } from '@brain/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, loadInputs, readSeed, type BrainServer } from '../src';
import { examPassages, examReading, findExams } from '../src/ai/exams';
import { scriptedProvider } from '../src/ai/providers/scripted';
import { publicSeedParsed, resolveConfig } from '../src/config';
import { extractSource } from '../src/sources';

type Event = { type: string; [k: string]: unknown };
const repoRoot = join(import.meta.dirname, '..', '..');

async function draft(server: BrainServer, body: object): Promise<Event[]> {
  const res = await server.app.inject({ method: 'POST', url: '/api/map/draft', payload: body });
  expect(res.statusCode).toBe(200);
  return res.body.trim().split('\n').map((line) => JSON.parse(line));
}

async function proposalOf(server: BrainServer, body: object) {
  const events = await draft(server, body);
  const last = events.at(-1)!;
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'proposal' });
  return (last as unknown as { proposal: { id: string; plan: Record<string, any> } }).proposal;
}

async function post(server: BrainServer, url: string, payload: object = {}) {
  return server.app.inject({ method: 'POST', url, payload });
}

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

describe('map editing on the demo map', () => {
  let dir: string;
  let server: BrainServer;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'brain-map-'));
    server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  }, 60_000);
  afterAll(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a new area starts where the draft says, in teaching order, with its why (S-74)', async () => {
    const change = {
      domains: [{ name: 'Engineering' }],
      clusters: [{ name: 'Parametric design', domain: 'Engineering' }],
      topics: [
        { title: 'Engineering drawings', cluster: 'Parametric design', interest: true },
        { title: 'What engineering design is', cluster: 'Parametric design' },
        { title: 'Sketches and constraints', cluster: 'Parametric design', prereqs: ['What engineering design is'] },
      ],
      start: { topic: 'What engineering design is', why: 'It frames everything after it.' },
    };
    const proposal = (await post(server, '/api/map/proposals', { origin: 'add', change })).json();
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`, {})).json();
    expect(applied.start[0]).toMatchObject({ topicId: 'what-engineering-design-is', why: 'It frames everything after it.', reasons: ['It frames everything after it.', expect.anything()] });
    // The rest follow the order the draft listed, not the usual ranking.
    expect(applied.start.map((s: { topicId: string }) => s.topicId)).toEqual(['what-engineering-design-is', 'engineering-drawings']);
    await post(server, `/api/undo/${applied.undoId}`);
  });

  it('"add sales": previews a new domain, applies in one step, undoes in one step', async () => {
    const before = server.store.graph();
    const events = await draft(server, { kind: 'add', request: 'add sales' });
    expect(events[0]).toMatchObject({ type: 'start', provider: 'scripted', model: 'scripted-light' });
    expect(events.some((e) => e.type === 'progress')).toBe(true);
    const proposal = (events.at(-1) as any).proposal;
    expect(proposal.plan.domains.map((d: { name: string }) => d.name)).toEqual(['Commerce']);
    // "Customer discovery" is already on the map (as customer-discovery), so it is linked, not added.
    expect(proposal.plan.topics).toHaveLength(3);
    expect(proposal.plan.edges).toContainEqual({ from: 'customer-discovery', to: 'prospecting' });
    // Nothing changes until it is applied.
    expect(server.store.graph().topics.length).toBe(before.topics.length);
    expect((await server.app.inject({ url: '/api/map/state' })).json().proposal.id).toBe(proposal.id);

    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`)).json();
    expect(applied.ok).toBe(true);
    expect(applied.added).toBe(3);
    const after = server.store.graph();
    expect(after.domains.some((d) => d.name === 'Commerce')).toBe(true);
    expect(after.topics.length).toBe(before.topics.length + 3);
    for (const t of proposal.plan.topics) expect(server.store.state().mastery.get(t.id)?.evidence).toBe('estimated');
    // Where to start: the sales topics build on customer discovery, so that comes first, or what it needs.
    expect(applied.start.length).toBeGreaterThan(0);
    expect(applied.start[0].opens).toBeTruthy();
    expect(hasErrors(validateGraph(after))).toBe(false);

    expect((await post(server, `/api/undo/${applied.undoId}`)).json().ok).toBe(true);
    const undone = server.store.graph();
    expect(undone.domains.length).toBe(before.domains.length);
    expect(undone.clusters.length).toBe(before.clusters.length);
    expect(undone.topics.length).toBe(before.topics.length);
    // Undo goes back to the preview.
    expect(server.chat && (await server.app.inject({ url: `/api/map/proposals/${proposal.id}` })).json().status).toBe('open');
    expect((await post(server, `/api/map/proposals/${proposal.id}/drop`)).json().ok).toBe(true);
  });

  it('refines a draft in words with its history kept, and the learner\'s marks decide what Apply writes (S-64)', async () => {
    const first = await proposalOf(server, { kind: 'add', request: 'add sales' });
    expect(first.plan.topics).toHaveLength(3);
    const events = await draft(server, { kind: 'add', refine: { proposalId: first.id, feedback: 'fewer topics', marked: 'Already knows Prospecting.' } });
    const second = (events.at(-1) as any).proposal;
    expect(second.plan.topics).toHaveLength(2);
    expect(second.rounds).toEqual([{ feedback: 'fewer topics', before: 'Add 3 topics, 1 new cluster, 1 new domain.' }]);
    expect(second.request).toBe('add sales');
    const third = await proposalOf(server, { kind: 'add', refine: { proposalId: second.id, feedback: 'keep it like this, fewer please' } });
    // The scripted model redrafts from scratch each time; a real one carries the earlier asks (they are in its prompt).
    expect(third.plan.topics).toHaveLength(2);
    expect((third as any).rounds.map((r: { feedback: string }) => r.feedback)).toEqual(['fewer topics', 'keep it like this, fewer please']);

    const again = await proposalOf(server, { kind: 'add', request: 'add sales' });
    const [prospecting, calls, closing] = again.plan.topics as { id: string; title: string }[];
    const applied = (await post(server, `/api/map/proposals/${again.id}/apply`, { leaveOut: [`t:${closing!.id}`], marks: { [`t:${prospecting!.id}`]: 'know', [`t:${calls!.id}`]: 'new' } })).json();
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    expect(applied.added).toBe(2);
    const mastery = server.store.state().mastery;
    expect(mastery.get(prospecting!.id)).toMatchObject({ level: 2, evidence: 'self' });
    expect(mastery.get(prospecting!.id)?.fsrs).toBeTruthy();
    expect(mastery.get(calls!.id)).toMatchObject({ level: 0, evidence: 'self' });
    expect(server.store.graph().topics.some((t) => t.id === closing!.id)).toBe(false);
    expect((await post(server, `/api/undo/${applied.undoId}`)).json().ok).toBe(true);
    expect(mastery.has(prospecting!.id) && server.store.state().mastery.get(prospecting!.id)).toBeFalsy();
    expect((await post(server, `/api/map/proposals/${again.id}/drop`)).json().ok).toBe(true);
  });

  it('a course (A25): a syllabus PDF and a worksheet become a previewed course, applied and undone in one step; the tutor reads its materials', async () => {
    const pdf = tinyPdf('Week 1: Fourier series');
    const read = (await post(server, '/api/sources/extract', { name: 'syllabus.pdf', type: 'application/pdf', data: pdf.toString('base64') })).json();
    const worksheet = 'Week 2: The z-transform\nWeek 3: Filter design with poles and zeros\nWeek 4: Multirate signal processing\n\nProblem 4.2: downsample by M and explain the aliasing.';
    // A course needs its materials.
    expect((await post(server, '/api/map/draft', { kind: 'course', courseTitle: 'Signals and Systems' })).statusCode).toBe(400);
    const proposal = (await proposalOf(server, { kind: 'course', courseTitle: 'Signals and Systems', sources: [{ name: 'syllabus.pdf', text: read.text }, { name: 'worksheet-4.md', text: worksheet }] })) as any;
    expect(proposal.origin, JSON.stringify(proposal.plan).slice(0, 600)).toBe('course');
    expect(proposal.plan.course).toMatchObject({ title: 'Signals and Systems', existing: [{ topicId: 'fourier-series' }, { topicId: 'z-transform' }] });
    expect(proposal.plan.topics.map((t: { title: string }) => t.title)).toEqual(['Filter design with poles and zeros', 'Multirate signal processing']);
    expect(server.store.graph().topics.length).toBe(server.store.graph().topics.length);
    expect((await server.app.inject({ url: '/api/courses' })).json()).toEqual([]);

    // Leaving out one covered topic keeps it out of the course.
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`, { leaveOut: ['k:z-transform'] })).json();
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    expect(applied.label).toBe('Added the course Signals and Systems');
    const [course] = (await server.app.inject({ url: '/api/courses' })).json();
    expect(course.title).toBe('Signals and Systems');
    expect(course.topicIds.sort()).toEqual(['filter-design-with-poles-and-zeros', 'fourier-series', 'multirate-signal-processing']);
    expect(course.materials.map((m: { name: string }) => m.name)).toEqual(['syllabus.pdf', 'worksheet-4.md']);
    expect((await server.app.inject({ url: '/api/graph' })).json().courses[0].id).toBe(course.id);

    // The tutor reads the part of the materials that fits.
    const excerpt = (await server.app.inject({ url: '/api/topics/multirate-signal-processing/course-materials?query=downsample%20aliasing' })).json();
    expect(excerpt.courses[0].title).toBe('Signals and Systems');
    expect(excerpt.excerpts.map((e: { text: string }) => e.text).join(' ')).toContain('Problem 4.2');
    expect((await server.app.inject({ url: '/api/topics/fourier-transform/course-materials' })).json()).toEqual({ courses: [], excerpts: [] });
    const context = await server.chat.buildContext('multirate-signal-processing');
    expect(context).toContain('Part of the learner\'s course "Signals and Systems"');
    expect(context).toContain('get_course_materials');

    // S-79, S-139: exams inside the course; one without topics covers the whole course. S-141: more material anytime.
    const midterm = (await post(server, `/api/courses/${course.id}/exams`, { title: 'Midterm', date: '2027-01-20', scope: 'weeks 1-2', topicIds: ['fourier-series', 'not-in-the-course'] })).json();
    expect(midterm.exam).toMatchObject({ title: 'Midterm', topicIds: ['fourier-series'] });
    const final = (await post(server, `/api/courses/${course.id}/exams`, { title: 'Final' })).json();
    expect(final.exam.topicIds.sort()).toEqual(course.topicIds.sort());
    expect((await post(server, '/api/courses/nope/exams', { title: 'X' })).statusCode).toBe(404);
    // A date with the shape of one that is not on the calendar is refused.
    expect((await post(server, `/api/courses/${course.id}/exams`, { title: 'Quiz', date: '2027-02-30' })).statusCode).toBe(400);
    expect((await server.app.inject({ method: 'PATCH', url: `/api/exams/${final.exam.id}`, payload: { date: '2027-01-10' } })).json().ok).toBe(true);
    // Soonest first.
    expect((await server.app.inject({ url: '/api/courses' })).json()[0].exams.map((e: { title: string }) => e.title)).toEqual(['Final', 'Midterm']);
    expect((await server.app.inject({ method: 'DELETE', url: `/api/exams/${final.exam.id}` })).json().ok).toBe(true);
    expect((await post(server, `/api/courses/${course.id}/materials`, { name: 'week-5.md', text: 'Week 5: the Hilbert transform and analytic signals.' })).json().material).toEqual({ name: 'week-5.md', chars: 51 });
    expect((await server.app.inject({ url: '/api/courses' })).json()[0].materials).toHaveLength(3);

    // S-213: material for one exam, a document deleted, a past exam rated; S-210: its notes in one piece and a cheat sheet.
    expect((await post(server, `/api/courses/${course.id}/materials`, { name: 'midterm-practice.md', text: 'Practice: compute the Fourier series of a square wave.', examId: midterm.exam.id })).statusCode).toBe(200);
    let listed = (await server.app.inject({ url: '/api/courses' })).json()[0];
    const practice = listed.materials.find((m: { name: string }) => m.name === 'midterm-practice.md');
    expect(practice).toMatchObject({ examId: midterm.exam.id });
    const week5 = listed.materials.find((m: { name: string }) => m.name === 'week-5.md');
    expect(week5.examId).toBeNull();
    expect((await server.app.inject({ method: 'DELETE', url: `/api/materials/${week5.id}` })).json().ok).toBe(true);
    expect((await server.app.inject({ method: 'DELETE', url: `/api/materials/${week5.id}` })).statusCode).toBe(404);
    expect((await server.app.inject({ method: 'PATCH', url: `/api/exams/${midterm.exam.id}`, payload: { result: 'A-' } })).json().ok).toBe(true);
    listed = (await server.app.inject({ url: '/api/courses' })).json()[0];
    expect(listed.materials).toHaveLength(3);
    expect(listed.exams[0]).toMatchObject({ title: 'Midterm', result: 'A-', hasCheatsheet: false });
    const notes = (await server.app.inject({ url: `/api/exams/${midterm.exam.id}/notes` })).json();
    expect(notes.title).toBe('Signals and Systems: Midterm');
    expect(notes.markdown).toContain('## Fourier series');
    expect(notes.cheatsheet).toBeNull();
    expect((await server.app.inject({ url: '/api/exams/nope/notes' })).statusCode).toBe(404);
    const sheet = await post(server, `/api/exams/${midterm.exam.id}/cheatsheet`, {});
    expect(sheet.statusCode, sheet.body).toBe(200);
    expect(sheet.json().markdown.length).toBeGreaterThan(40);
    expect((await server.app.inject({ url: `/api/exams/${midterm.exam.id}/notes` })).json().cheatsheet).toBe(sheet.json().markdown);
    expect((await server.app.inject({ url: '/api/courses' })).json()[0].exams[0].hasCheatsheet).toBe(true);

    // In the state export, and gone with one Undo.
    const { exportState } = await import('../src/state-format');
    expect(exportState(server.store).courses).toHaveLength(1);
    expect((await post(server, `/api/undo/${applied.undoId}`)).json().ok).toBe(true);
    expect((await server.app.inject({ url: '/api/courses' })).json()).toEqual([]);
    expect(server.store.db.select().from((await import('../src/db/schema')).courseMaterials).all()).toEqual([]);
    expect(server.store.index().topicById.has('multirate-signal-processing')).toBe(false);
    expect((await post(server, `/api/map/proposals/${proposal.id}/drop`)).json().ok).toBe(true);
  });

  it('S-183: a syllabus that names its exams gives the course those exams, each with the topics it covers', async () => {
    const syllabus = 'Week 1: Fourier series\nWeek 2: The z-transform\nWeek 3: Filter design with poles and zeros\nWeek 4: Multirate signal processing\n\nMidterm (weeks 1-2), 2027-03-04\nFinal exam (weeks 1-4)';
    const proposal = (await proposalOf(server, { kind: 'course', courseTitle: 'Signals', sources: [{ name: 'syllabus.md', text: syllabus }] })) as any;
    expect(proposal.plan.course.exams).toEqual([
      { title: 'Midterm', date: '2027-03-04', scope: 'weeks 1-2', topicIds: ['fourier-series', 'z-transform'] },
      expect.objectContaining({ title: 'Final exam', date: null, scope: 'weeks 1-4' }),
    ]);
    expect(proposal.plan.course.exams[1].topicIds).toHaveLength(4);
    // A topic left out of the course leaves its exams too.
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`, { leaveOut: ['k:z-transform'] })).json();
    const [course] = (await server.app.inject({ url: '/api/courses' })).json();
    expect(course.exams.map((e: { title: string; date: string | null; topicIds: string[] }) => [e.title, e.date, e.topicIds.length])).toEqual([
      ['Midterm', '2027-03-04', 1],
      ['Final exam', null, 3],
    ]);
    // Material added later that names a new exam brings it in; a known one keeps what it has.
    const later = (await post(server, `/api/courses/${course.id}/materials`, { name: 'schedule.md', text: 'Quiz-free term.\nMidterm (weeks 1-1), 2027-03-05\nFinal retake (weeks 3-3)' })).json();
    expect(later.exams).toEqual({ added: ['Final retake'], updated: [] });
    const retake = (await server.app.inject({ url: '/api/courses' })).json()[0].exams.find((e: { title: string }) => e.title === 'Final retake');
    expect(retake.topicIds).toEqual([course.topicIds[2]]);
    expect((await post(server, `/api/undo/${applied.undoId}`)).json().ok).toBe(true);
    expect((await server.app.inject({ url: '/api/courses' })).json()).toEqual([]);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });

  it('S-183: only the passages of a material that name an exam go to the model, and a handout that names none goes nowhere', () => {
    const handout = `Worked examples for week 3.\n${'Testing the greatest common divisor on the shortest inputs; the final step of each example is checked by hand. '.repeat(40)}`;
    expect(examPassages(handout)).toBeNull();
    // An exam named after 60,000 characters of other text is still found, with the lines around it and not the whole document.
    const long = `${'Week by week: readings, examples and problem sets for the contests of ideas in this course.\n'.repeat(700)}Assessment\nMidterm (weeks 1-6), 2027-03-04\nFinal (weeks 1-12)\n${'Office hours are on Tuesdays.\n'.repeat(400)}`;
    const passages = examPassages(long)!;
    expect(long.indexOf('Midterm')).toBeGreaterThan(60_000);
    expect(passages).toContain('Midterm (weeks 1-6), 2027-03-04\nFinal (weeks 1-12)');
    expect(passages.length).toBeLessThan(2500);
    expect(passages.startsWith('Week by week')).toBe(true);
    // Mentions far apart come as separate passages, in order, within the limit.
    const two = `Quiz 1 is in week 2.\n${'x'.repeat(5000)}\nThe final exam is cumulative.`;
    const pieces = examPassages(two)!.split('\n[…]\n');
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.startsWith('Quiz 1 is in week 2.')).toBe(true);
    expect(pieces[1]!.endsWith('The final exam is cumulative.')).toBe(true);
    expect(pieces.join('').length).toBeLessThan(1800);
    expect(examPassages(`${'Unit test 3 covers chapter 2. '.repeat(2000)}`)!.length).toBeLessThanOrEqual(12_000);
    const named = ['Test 2 on Friday', 'Final: 12 May', '- Final — 2027-05-10', 'the written test', 'Finals week', 'Mid-term review', 'Examination rules', 'Unit 3 Test — 14 March', 'The final is on May 10.', 'First test: 3 October', 'Tests (30%): two during the term', '| Final | 30% | May 10 |', 'There will be a test in week 6.', 'Mid term: 4 March', 'Grading: homework 40%, final 60% on May 10.', 'Chapter 5 test on Friday', 'Practice test next Monday', 'Final retake (weeks 3-3)', 'Final May 10', 'Test Friday', 'Final, May 10', 'The final (cumulative) is on May 10', 'Final 2 May 2026', 'The final is on 2 May at 9:00', '| Assessment | Final | 30% |', 'The test will be held on Monday', 'Tests are on Fridays', 'Week 6: Test', 'Week 12: Final', 'The final is on May 15th at 9:00', 'The test on 15/05', 'Final: 15.05.2027', 'May 15 - Final', '30% final', 'The final is worth 40%', 'Tests count for 25%', '- Test - Friday'];
    for (const names of named) expect(examPassages(names), names).not.toBeNull();
    // In other languages too (a Spanish or German syllabus never reached the finder), and a day before the word.
    const elsewhere = ['Examen parcial: 15 de mayo', 'Exámenes finales', 'Examen final le 12 mai', 'Prüfung am 10. Mai', 'Klausur: 12.07.2027', 'Esame finale: 20 giugno', 'Exame final em junho', 'Tentamen week 8', 'Egzamin: 20 czerwca', 'Екзамен: 15 травня', 'Экзамен 20 июня', 'Іспит з математики'];
    const dayFirst = ['On May 10 we have the final.', 'May 10 is the final.', 'Friday, May 10 is the test.', 'Thu 5/14: Final', 'Tue Oct 14 – Test', 'Mon, Mar 3 - Test', '5/14 (Thu): Final', 'Week 6 (Oct 10): Test', 'Dec 12, 9am: Final', '12 Dec 2027 – Final', 'May 10, 2027: Final', 'Thursday 5/14: Final', 'Unit test 3 covers chapter 2.'];
    for (const names of [...elsewhere, ...dayFirst]) expect(examPassages(names), names).not.toBeNull();
    const none = ['the final step', 'we test the function', 'a contest of examples', 'finally, the latest result', 'The test is 99% accurate for a disease with a 1% base rate.', 'the final value on the stack', 'a t-test at the 5% level', 'Test whether the series converges.', 'The final version of your essay is due Friday', 'Use the latest tests from the repository by March 3', 'The final 2 may be skipped.', 'We test the hypothesis on Monday data', 'In the final step, week 3 material is reused', 'The final chapter, due May 10, covers waves', 'Test-driven development', 'the final\n30% of the group left'];
    // A run of blank lines costs no time (it was quadratic: 40,000 of them took over a second).
    const began = performance.now();
    expect(examPassages(`${'\n'.repeat(100_000)}nothing here`)).toBeNull();
    expect(performance.now() - began).toBeLessThan(500);
    for (const text of none) expect(examPassages(text), text).toBeNull();
    // Code and statistics handouts: unit tests, decimals and a significance level are no exam (each sent a document
    // to the model to answer "none").
    const handouts = ['Write unit tests for every function you add.', 'Each module test runs in CI.', 'Run a two-sided t-test at the 0.05 level.', 'We test at 0.01 significance.', 'Each unit test should finish in 1.5 seconds.', 'Perform a 5% test of the hypothesis.', 'Friday is the final step of the project', 'Monday is the final draft deadline', 'May 10 is the final version', "The examiner's report and the examples", 'Reexamen des notes'];
    for (const text of handouts) expect(examPassages(text), text).toBeNull();
    // Text read from a PDF can have no line breaks: a mention every 30 characters of 400,000 took 870 ms.
    const flat = 'See the unit 3 test, then go. '.repeat(13_400);
    const start = performance.now();
    expect(examPassages(flat)!.length).toBeLessThanOrEqual(12_000);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('S-183: a syllabus reaches the exam finder with its schedule, so "weeks 1-6" can be read against the weeks', () => {
    const weeks = ['Sampling', 'Aliasing', 'The z-transform', 'FIR filters', 'IIR filters', 'The DFT', 'Windowing', 'Spectral estimation', 'Multirate processing', 'Filter banks', 'Adaptive filters', 'Review'];
    const schedule = weeks.map((title, i) => `Week ${i + 1}: ${title} — reading: chapter ${i + 1}; problem set ${i + 1} due the Monday after.`).join('\n');
    const policies = (times: number) => `Course policies. ${'Late work loses ten percent a day; collaboration on problem sets is fine, copying is not. '.repeat(times)}`;
    const assessment = 'Midterm (weeks 1-6), 2027-03-04\nFinal exam (weeks 1-12), 2027-05-10';
    // A short one goes whole: the schedule and the assessment part are sections apart.
    const short = `# Signals 2\n\n## Schedule\n${schedule}\n\n## Policies\n${policies(25)}\n\n## Assessment\n${assessment}\n`;
    expect(short.length).toBeLessThan(40_000);
    expect(examReading(short)).toBe(short.trim());
    // A long one: the passages that name an exam, then every line of the schedule, and little else.
    const long = `# Signals 2\n\n## Schedule\n${schedule}\n\n## Policies\n${policies(600)}\n\n## Assessment\n${assessment}\n`;
    expect(long.length).toBeGreaterThan(50_000);
    const reading = examReading(long)!;
    expect(reading).toContain(assessment);
    for (let i = 0; i < weeks.length; i++) expect(reading).toContain(`Week ${i + 1}: ${weeks[i]}`);
    expect(reading.length).toBeLessThan(4000);
    // Its title and term come first, so a day without a year is read against them.
    expect(reading.startsWith('# Signals 2')).toBe(true);
    // Nothing names an exam: nothing is read, whatever the schedule.
    expect(examReading(`## Schedule\n${schedule}\n\n${policies(30)}`)).toBeNull();
    // A quiz every week fills the room no more: the final named at the end of a long syllabus is read too.
    const week = (i: number) => [`## Week ${i}`, 'There is a short quiz in class this week, on the reading of the week before.', ...Array.from({ length: 34 }, () => 'Read the chapter, work the problems at its end, and bring your questions to the lab.')].join('\n');
    const quizzes = `# Calculus 1, Spring 2027\n\n${Array.from({ length: 14 }, (_, i) => week(i + 1)).join('\n\n')}\n\n## The final\nThe final exam is on Monday, May 10, in the main hall.\n`;
    expect(quizzes.length).toBeGreaterThan(40_000);
    const late = examReading(quizzes)!;
    expect(late).toContain('The final exam is on Monday, May 10');
    expect(late.startsWith('# Calculus 1, Spring 2027')).toBe(true);
    expect(late.length).toBeLessThanOrEqual(12_000 + 1000);
  });

  it('S-183: the exam finder is told the day, so an exam dated without a year lands in the right one', async () => {
    let asked = '';
    const chat = { complete: async (input: { user: string }) => ((asked = input.user), { text: '{"exams": []}' }) } as never;
    await findExams(chat, 'Final exam: Monday, May 10', [{ id: 'limits', title: 'Limits' }], AbortSignal.timeout(5000), '2027-01-15');
    expect(asked.startsWith('Today is 2027-01-15. A day written without a year falls in the term the material names')).toBe(true);
  });

  it('S-183: a long list of exams is cut, not refused: a ninth exam, or one long title, used to lose them all', async () => {
    const answer = (exams: unknown[]) => ({ complete: async () => ({ text: `Here they are:\n${JSON.stringify({ exams })}` }) }) as never;
    const topics = [{ id: 'limits', title: 'Limits' }, { id: 'series', title: 'Series' }];
    const quizzes = Array.from({ length: 9 }, (_, i) => ({ title: `Quiz ${i + 1}`, date: `2027-02-0${i + 1}`, covers: ['limits'] }));
    const found = await findExams(answer(quizzes), 'Quiz 1 ...', topics, AbortSignal.timeout(5000));
    expect(found.map((e) => e.title)).toEqual(quizzes.slice(0, 8).map((q) => q.title));
    // A quiz every week, a midterm and a final: those that count most are kept, in date order (the first eight by
    // date were seven quizzes and the midterm, and the final was dropped).
    const term = [...quizzes.slice(0, 4), { title: 'Midterm', date: '2027-02-15' }, ...quizzes.slice(4).map((q, i) => ({ ...q, date: `2027-03-0${i + 1}` })), { title: 'Final exam', date: '2027-05-10' }];
    expect((await findExams(answer(term), 'Quiz 1 ...', topics, AbortSignal.timeout(5000))).map((e) => e.title)).toEqual(['Quiz 1', 'Quiz 2', 'Quiz 3', 'Quiz 4', 'Midterm', 'Quiz 5', 'Quiz 6', 'Final exam']);
    // An exam named twice is one, with the topics of both; quizzes of one name on different days stay apart; a day not
    // on the calendar is no date.
    const twice = await findExams(answer([{ title: 'Final', date: '2027-05-10', covers: ['limits'] }, { title: 'Quiz', date: '2027-02-01' }, { title: 'Quiz', date: '2027-02-08' }, { title: 'final', scope: 'all of it', covers: ['series', 3] }, { title: 'Retake', date: '2027-02-30' }]), 'Final ...', topics, AbortSignal.timeout(5000));
    expect(twice).toEqual([
      { title: 'Final', date: '2027-05-10', scope: 'all of it', topicIds: ['limits', 'series'] },
      { title: 'Quiz', date: '2027-02-01', scope: '', topicIds: [] },
      { title: 'Quiz', date: '2027-02-08', scope: '', topicIds: [] },
      { title: 'Retake', date: null, scope: '', topicIds: [] },
    ]);
    // Words after the answer, a bracket before it, a bare list of one exam: each read as no exams.
    const said = (text: string) => findExams({ complete: async () => ({ text }) } as never, 'Final ...', topics, AbortSignal.timeout(5000));
    expect(await said('{"exams": [{"title": "Final"}]}\nHope this helps {you}.')).toHaveLength(1);
    expect(await said('I found [1] exam: {"exams": [{"title": "Final"}]}')).toHaveLength(1);
    expect(await said('[{"title": "Final", "date": "2027-05-10"}]')).toEqual([{ title: 'Final', date: '2027-05-10', scope: '', topicIds: [] }]);
    expect(await said('No exams here.')).toEqual([]);
    // One entry that cannot be read is left out, a long title is cut, a topic is found by its title too.
    const mixed = await findExams(answer([{ title: 'Midterm', covers: ['limits', 'Series', 'nothing'] }, { date: '2027-05-10' }, { title: `Final ${'x'.repeat(200)}`, scope: 'weeks 1-12', covers: 'all' }]), 'Midterm ...', topics, AbortSignal.timeout(5000));
    expect(mixed).toHaveLength(2);
    expect(mixed[0]).toEqual({ title: 'Midterm', date: null, scope: '', topicIds: ['limits', 'series'] });
    expect(mixed[1]).toMatchObject({ scope: 'weeks 1-12', topicIds: [] });
    expect(mixed[1]!.title).toHaveLength(120);
  });

  it('S-226: Canvas material brings its dated exams in without a model, in a draft and added later', async () => {
    const canvas = '# ECE 210 Signals\n\n## Exams on Canvas\n- Midterm 1 · 2027-02-10\n\n## Modules\nWeek 1: Fourier series\nWeek 2: The z-transform';
    const proposal = (await proposalOf(server, { kind: 'course', courseTitle: 'Signals on Canvas', sources: [{ name: 'ECE 210 Signals', text: canvas }] })) as any;
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`)).json();
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    const course = (await server.app.inject({ url: '/api/courses' })).json().find((c: { title: string }) => c.title === 'Signals on Canvas');
    const midterm = course.exams.find((e: { title: string }) => e.title === 'Midterm 1');
    expect(midterm).toMatchObject({ date: '2027-02-10' });
    expect(midterm.topicIds).toHaveLength(course.topicIds.length);
    expect(course.exams.filter((e: { title: string }) => e.title === 'Midterm 1')).toHaveLength(1);
    // Later Canvas material: a new exam is added, a known one keeps what it has.
    const later = (await post(server, `/api/courses/${course.id}/materials`, { name: 'Canvas again', text: '## Exams on Canvas\n- Midterm 1 · 2027-02-11\n- Final Exam · 2027-05-10' })).json();
    expect(later.exams.added).toContain('Final Exam');
    expect(later.exams.added).not.toContain('Midterm 1');
    const exams = (await server.app.inject({ url: '/api/courses' })).json().find((c: { id: string }) => c.id === course.id).exams;
    expect(exams.map((e: { title: string; date: string }) => [e.title, e.date])).toEqual([
      ['Midterm 1', '2027-02-10'],
      ['Final Exam', '2027-05-10'],
    ]);
    expect((await post(server, `/api/undo/${applied.undoId}`)).json().ok).toBe(true);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });

  it('"split biology out of natural sciences": moves clusters into a new domain, and back on undo', async () => {
    const proposal = await proposalOf(server, { request: 'split biology out of natural sciences' });
    const moves = proposal.plan.moves as Array<{ id: string; from: string }>;
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.from === 'science')).toBe(true);
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`)).json();
    const biology = server.store.graph().domains.find((d) => d.name === 'Biology')!;
    for (const m of moves) expect(server.store.index().clusterById.get(m.id)?.domainId).toBe(biology.id);
    await post(server, `/api/undo/${applied.undoId}`);
    for (const m of moves) expect(server.store.index().clusterById.get(m.id)?.domainId).toBe('science');
    expect(server.store.graph().domains.some((d) => d.name === 'Biology')).toBe(false);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });

  it('"add a cluster on GPU compilers": a new cluster in an existing domain, trimmed before applying', async () => {
    const proposal = await proposalOf(server, { request: 'add a cluster on GPU compilers' });
    const cluster = proposal.plan.clusters[0];
    expect(cluster).toMatchObject({ name: 'GPU Compilers', domainId: 'cs' });
    // S-65: the draft stood alone, so one link round tied it to a topic already on the map.
    const known = server.store.index().topicById;
    expect(proposal.plan.edges.some((e: { from: string; to: string }) => known.has(e.from) && e.to === 'gpu-execution-model')).toBe(true);
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`, { leaveOut: ['t:triton-and-mlir'] })).json();
    expect(applied.added).toBe(proposal.plan.topics.length - 1);
    expect(server.store.index().topicById.has('triton-and-mlir')).toBe(false);
    expect(server.store.index().topicById.has('kernel-fusion')).toBe(true);
    await post(server, `/api/undo/${applied.undoId}`);
    expect(server.store.index().clusterById.has(cluster.id)).toBe(false);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });

  it('documents add to existing topics: objectives, interest and a guess, never over a checked level', async () => {
    const pdf = tinyPdf('Week 3: eigenvalues and eigenvectors');
    const read = await post(server, '/api/sources/extract', { name: 'syllabus.pdf', type: 'application/pdf', data: pdf.toString('base64') });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ kind: 'pdf', pages: 1 });
    expect(read.json().text).toContain('eigenvalues');

    const proposal = await proposalOf(server, { request: 'I am taking a course on linear algebra', sources: [{ name: 'syllabus.pdf', text: `${read.json().text} linear algebra matrices vectors` }] });
    const update = proposal.plan.updates[0];
    expect(update).toBeTruthy();
    const topicBefore = server.store.index().topicById.get(update.topicId)!;
    const applied = (await post(server, `/api/map/proposals/${proposal.id}/apply`)).json();
    const topicAfter = server.store.index().topicById.get(update.topicId)!;
    expect(topicAfter.levels[1]!.objectives).toContain('Work through the examples from your notes');
    expect(topicAfter.levels[1]!.objectives.length).toBeLessThanOrEqual(5);
    expect(topicAfter.interestWeight).toBeGreaterThanOrEqual(0.8);
    await post(server, `/api/undo/${applied.undoId}`);
    expect(server.store.index().topicById.get(update.topicId)!.levels).toEqual(topicBefore.levels);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });

  it('moves a cluster to another domain in one step, and a seed update keeps the move', async () => {
    const cluster = server.store.graph().clusters.find((c) => c.domainId === 'science')!;
    const moved = (await post(server, `/api/clusters/${cluster.id}/move`, { domainId: 'life' })).json();
    expect(moved.ok).toBe(true);
    server.store.setMeta('seed_hash', 'changed');
    server.store.syncSeed(readSeed(join(repoRoot, 'seed')), loadInputs(join(repoRoot, 'demo')));
    expect(server.store.index().clusterById.get(cluster.id)?.domainId).toBe('life');
    await post(server, `/api/undo/${moved.undoId}`);
    expect(server.store.index().clusterById.get(cluster.id)?.domainId).toBe('science');
    expect((await post(server, `/api/clusters/${cluster.id}/move`, { domainId: 'science' })).statusCode).toBe(400);
  });

  it('takes a ready-made change from the tutor and keeps only one open proposal', async () => {
    const res = await post(server, '/api/map/proposals', { change: { topics: [{ title: 'Tutor idea', cluster: server.store.graph().clusters[0]!.id }] } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ newTopics: ['Tutor idea'] });
    const second = await post(server, '/api/map/proposals', { change: { topics: [{ title: 'Second idea', cluster: server.store.graph().clusters[0]!.id }] } });
    expect((await server.app.inject({ url: `/api/map/proposals/${res.json().id}` })).json().status).toBe('dropped');
    expect((await server.app.inject({ url: '/api/map/state' })).json().proposal.id).toBe(second.json().id);
    expect((await post(server, '/api/map/proposals', { change: { topics: [{ title: 'Nowhere', cluster: 'no-such' }] } })).statusCode).toBe(400);
  });

  it('grows a nearly known cluster with next topics', async () => {
    const cluster = server.store.graph().clusters[0]!;
    const proposal = await proposalOf(server, { kind: 'grow', clusterId: cluster.id });
    expect(proposal.plan.topics.every((t: { clusterId: string }) => t.clusterId === cluster.id)).toBe(true);
    await post(server, `/api/map/proposals/${proposal.id}/drop`);
  });
});

describe('a first map of the learner’s own', () => {
  let dir: string;
  let server: BrainServer;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'brain-own-'));
    server = await buildServer({ demo: true, map: 'own', dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [scriptedProvider()] });
  }, 60_000);
  afterAll(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts empty and stays own across restarts', async () => {
    expect((await server.app.inject({ url: '/api/map/state' })).json()).toMatchObject({ origin: 'own', empty: true, proposal: null });
    expect((await server.app.inject({ url: '/api/graph' })).statusCode).toBe(200);
    expect((await server.app.inject({ url: '/api/today' })).statusCode).toBe(200);
  });

  it('builds a valid map from no input; an interview changes domains and starting levels', async () => {
    const plain = await proposalOf(server, { kind: 'build' });
    const told = await proposalOf(server, { kind: 'build', request: 'I want to get into robotics. I write Python every day.' });
    expect(plain.plan.domains.map((d: { name: string }) => d.name)).not.toEqual(told.plan.domains.map((d: { name: string }) => d.name));
    const python = told.plan.topics.find((t: { title: string }) => t.title === 'Python basics');
    expect(python.level).toBe(2);
    // S-308: a first map estimates a level for every topic, so even the starter map is not blank; what the learner
    // said moves the estimates.
    expect(plain.plan.topics.find((t: { title: string }) => t.title === 'Python basics').level).toBe(1);
    expect(plain.plan.topics.filter((t: { level: number }) => t.level > 0).length).toBeGreaterThan(1);
    expect(told.plan.topics.find((t: { title: string }) => t.title === 'Data structures').level).toBe(1);

    const applied = (await post(server, `/api/map/proposals/${told.id}/apply`)).json();
    expect(applied.label).toMatch(/^Built your map/);
    const graph = server.store.graph();
    expect(graph.topics.length).toBe(told.plan.topics.length);
    expect(hasErrors(validateGraph(graph))).toBe(false);
    // Every generated level is a guess until checked.
    expect([...server.store.state().mastery.values()].every((m) => m.evidence === 'estimated')).toBe(true);
    expect([...server.store.state().mastery.values()].filter((m) => m.level > 0).length).toBe(told.plan.topics.filter((t: { level: number }) => t.level > 0).length);
    expect(server.store.state().profile.about).toContain('robotics');
    expect(applied.start.length).toBeGreaterThan(0);

    await post(server, `/api/undo/${applied.undoId}`);
    expect(server.store.graph().topics).toHaveLength(0);
    expect(server.store.state().profile.about).toBe('');
  });
});

describe('sources', () => {
  it('reads notes, Markdown and HTML, and refuses what it cannot read', async () => {
    expect(await extractSource({ name: 'notes', text: '  I want   to learn\r\n\r\n\r\n\r\nrobotics ' })).toMatchObject({ kind: 'text', text: 'I want to learn\n\nrobotics', truncated: false });
    expect((await extractSource({ name: 'a.md', bytes: Buffer.from('# Course\n- vectors') })).kind).toBe('markdown');
    expect((await extractSource({ name: 'a.html', bytes: Buffer.from('<p>Hi <b>there</b></p><script>x()</script>') })).text).toBe('Hi there');
    await expect(extractSource({ name: 'photo.png', bytes: Buffer.from([1, 2, 3]) })).rejects.toThrow(/cannot read/);
    await expect(extractSource({ name: 'bad.pdf', bytes: Buffer.from('not a pdf') })).rejects.toThrow(/PDF/);
    const long = await extractSource({ name: 'long.txt', text: 'x'.repeat(70_000) });
    expect(long.truncated).toBe(true);
  });
});

describe('lean drafts (S-67)', () => {
  it('sends a compact outline for an edit: every domain and cluster, topics only where they matter', async () => {
    const { draftPrompt } = await import('../src/ai/mapper');
    const server = await buildServer({ demo: true, dbPath: join(mkdtempSync(join(tmpdir(), 'brain-lean-')), 'b.db'), vaultDir: join(tmpdir(), 'brain-lean-vault') });
    const p = draftPrompt({ kind: 'add', request: 'add a cluster on GPU compilers', sources: [] }, server.store, null);
    expect(p.tier).toBe('light');
    // About 2k tokens of map for 825 topics.
    expect(p.context.length).toBeLessThan(9_500);
    for (const c of server.store.graph().clusters) expect(p.context).toContain(`${c.id} "`);
    await server.close();
  }, 60_000);

  it('a first map follows the learner: only the atlas clusters their words touch go with it', async () => {
    const { draftPrompt } = await import('../src/ai/mapper');
    const d = mkdtempSync(join(tmpdir(), 'brain-first-'));
    const server = await buildServer({ demo: true, dbPath: join(d, 'b.db'), vaultDir: join(d, 'vault'), map: 'own' });
    const seed = readSeed(join(repoRoot, 'seed'));
    const two = ['I sing in a choir and want to read music and learn harmony', 'I write Rust services and want to learn databases and distributed systems'].map((request) => draftPrompt({ kind: 'build', request, sources: [] }, server.store, seed).context);
    expect(two[0]).toContain('Two different learners should get two clearly different maps');
    // Each sees a few clusters of its own, never the whole atlas, and not the other's.
    const shown = two.map((context) => seed.clusters.filter((c) => context.includes(`- ${c.name}:`)).map((c) => c.id));
    for (const ids of shown) expect(ids.length).toBeLessThanOrEqual(14);
    expect(shown[0]).not.toEqual(shown[1]);
    expect(draftPrompt({ kind: 'build', request: '', sources: [] }, server.store, seed).context).not.toContain('Reference topic titles');
    await server.close();
    rmSync(d, { recursive: true, force: true });
  }, 60_000);

  it('a map of the learner\'s own starts without reading the seed (and with a broken one); a seed map does not', async () => {
    const d = mkdtempSync(join(tmpdir(), 'brain-noseed-'));
    mkdirSync(join(d, 'seed', 'math'), { recursive: true });
    writeFileSync(join(d, 'seed', 'math', '_domain.yaml'), 'id: [unclosed');
    const options = { demo: true, seedDir: join(d, 'seed'), vaultDir: join(d, 'vault') };
    const server = await buildServer({ ...options, dbPath: join(d, 'own.db'), map: 'own', providers: [scriptedProvider()] });
    expect((await server.app.inject({ method: 'GET', url: '/api/health' })).json()).toMatchObject({ ok: true, map: 'own' });
    // A draft still works: the seed is only a reference for it, and there is none here.
    const proposal = await proposalOf(server, { kind: 'build', request: 'I want to learn sorting algorithms' });
    expect(proposal.plan.topics.length).toBeGreaterThan(0);
    await server.close();
    await expect(buildServer({ ...options, dbPath: join(d, 'seed.db'), map: 'seed' })).rejects.toThrow(/Seed files failed to load/);
    // The parsed seed is kept with the installed packages for the public seed only: another folder's is not kept.
    expect(resolveConfig({ demo: true }).seedParsed).toBe(publicSeedParsed(repoRoot));
    expect(resolveConfig(options).seedParsed).toBeNull();
    rmSync(d, { recursive: true, force: true });
  }, 60_000);
});
