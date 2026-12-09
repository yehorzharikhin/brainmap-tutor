import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canvasByProbe, canvasCourse, canvasExams, canvasExamsIn, canvasHome, canvasTokenName, CanvasTokenNeeded, fetchCanvasCourse } from '../src/sources/canvas';
import { chatShare, fetchChatShare, shareData, unflatten } from '../src/sources/chatshare';
import { fetchYoutube, playlistVideos, youtubeTarget } from '../src/sources/youtube';

// Canvas sends its times in UTC and Brain shows the day on the learner's computer: one zone for every run.
beforeAll(() => vi.stubEnv('TZ', 'America/Chicago'));
afterAll(() => vi.unstubAllEnvs());

/** A Canvas that answers its API only with the right token, and has no public syllabus. */
function fakeCanvas(token = 'good-token-123'): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('authorization');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/assignments/syllabus')) return new Response('<html><form><input type="password"></form></html>', { status: 200 });
    if (auth !== `Bearer ${token}`) return json({ errors: [{ message: 'Invalid access token.' }] }, 401);
    if (/\/courses\/42\?/.test(url)) return json({ name: 'Marine Biology', course_code: 'BIO 210', syllabus_body: '<h2>Schedule</h2><ul><li>Week 1: Tides</li><li>Week 2: Plankton</li></ul>' });
    if (url.includes('/modules')) return json([{ name: 'Unit 1', items: [{ title: 'Coral reefs', type: 'Page' }] }]);
    if (url.includes('/assignments')) return json([{ name: 'Midterm', due_at: '2027-03-04T15:00:00Z', description: '<p>Weeks 1-6</p>' }, { name: 'Final', due_at: null }]);
    return json({}, 404);
  }) as typeof fetch;
}

describe('a Canvas course site (S-182)', () => {
  it('knows a Canvas course address and names its token per school', () => {
    expect(canvasCourse('https://school.instructure.com/courses/42/modules')).toEqual({ origin: 'https://school.instructure.com', host: 'school.instructure.com', courseId: '42' });
    expect(canvasCourse('canvas.school.edu/courses/7')?.courseId).toBe('7');
    expect(canvasCourse('https://example.com/courses/42')).toBeNull();
    expect(canvasTokenName('school.instructure.com')).toBe('CANVAS_TOKEN_SCHOOL_INSTRUCTURE_COM');
  });

  it('asks for a token when the syllabus is not public, and refuses a wrong one', async () => {
    await expect(fetchCanvasCourse('https://school.instructure.com/courses/42', undefined, fakeCanvas())).rejects.toBeInstanceOf(CanvasTokenNeeded);
    await expect(fetchCanvasCourse('https://school.instructure.com/courses/42', 'wrong-token', fakeCanvas())).rejects.toThrow(/did not accept/);
  });

  it('reads the syllabus, the modules and the assignments with their dates through the API', async () => {
    const page = await fetchCanvasCourse('https://school.instructure.com/courses/42', 'good-token-123', fakeCanvas());
    expect(page.name).toBe('BIO 210 Marine Biology');
    expect(page.text).toContain('Week 2: Plankton');
    expect(page.text).toContain('Coral reefs');
    expect(page.text).toContain('- Midterm (due 2027-03-04): Weeks 1-6');
    expect(page.text).toContain('- Final');
    expect(page.note).toBe('1 module and 2 assignments from school.instructure.com');
    // S-226: the dated exam is written out so it can be read back without a model; the undated Final is left to the model.
    expect(canvasExamsIn(page.text)).toEqual([{ title: 'Midterm', date: '2027-03-04' }]);
  });

  it('reads a Canvas time as the day it is here: a deadline late in the evening is not the next day', () => {
    // 23:59 on the 9th in Chicago is 05:59 on the 10th in UTC, which is what Canvas sends.
    expect(canvasExams([{ name: 'Midterm 2', due_at: '2027-03-10T05:59:00Z' }, { name: 'Final exam', due_at: '2027-05-10' }, { name: 'Test 3', due_at: 'soon' }])).toEqual([
      { title: 'Midterm 2', date: '2027-03-09' },
      { title: 'Final exam', date: '2027-05-10' },
    ]);
  });

  it('S-226: takes the assignments that are plainly exams, with their dates', () => {
    const found = canvasExams([
      { name: 'Midterm 1', due_at: '2027-02-10T15:00:00Z' },
      { name: 'Midterm 1 review sheet', due_at: '2027-02-08T15:00:00Z' },
      { name: 'Practice midterm', due_at: '2027-02-05T15:00:00Z' },
      { name: 'Homework 3', due_at: '2027-02-01T15:00:00Z' },
      { name: 'Lab 4: unit tests', due_at: '2027-02-02T15:00:00Z' },
      { name: 'Final project', due_at: '2027-05-01T15:00:00Z' },
      { name: 'Quiz 2', due_at: '2027-02-20T15:00:00Z' },
      { name: 'Unit Test 2', due_at: null },
      { name: 'Final  Exam', due_at: '2027-05-10T15:00:00Z' },
      { name: 'Test 2', due_at: '2027-03-12T15:00:00Z' },
      { name: 'midterm 1', due_at: '2027-02-10T15:00:00Z' },
    ]);
    expect(found).toEqual([
      { title: 'Midterm 1', date: '2027-02-10' },
      { title: 'Final Exam', date: '2027-05-10' },
      { title: 'Test 2', date: '2027-03-12' },
    ]);
    expect(canvasExamsIn('# BIO 210\n\n## Exams on Canvas\n- Midterm 1 · 2027-02-10\n- Final Exam · 2027-05-10\n\n## Syllabus\n- Final · 2027-06-01')).toEqual([
      { title: 'Midterm 1', date: '2027-02-10' },
      { title: 'Final Exam', date: '2027-05-10' },
    ]);
    expect(canvasExamsIn('Midterm on 2027-02-10')).toEqual([]);
  });
});

describe('Canvas under any name, and what is not a course (S-212)', () => {
  it('tells a Canvas home from a course, and finds Canvas on a host that does not say so', async () => {
    expect(canvasHome('https://canvas.school.edu/')).toBe('canvas.school.edu');
    expect(canvasHome('https://canvas.school.edu/courses/7/modules')).toBeNull();
    expect(canvasHome('https://example.com/')).toBeNull();
    const canvas: typeof fetch = async () => new Response('{"status":"unauthenticated","errors":[{"message":"user authorization required"}]}', { status: 401, headers: { 'www-authenticate': 'Bearer realm="canvas-lms"' } });
    expect(await canvasByProbe('https://learn.school.edu/courses/88/assignments', canvas)).toEqual({ origin: 'https://learn.school.edu', host: 'learn.school.edu', courseId: '88' });
    const other: typeof fetch = async () => new Response('<html>Not found</html>', { status: 404 });
    expect(await canvasByProbe('https://www.coursera.org/courses/88', other)).toBeNull();
    expect(await canvasByProbe('https://learn.school.edu/about', canvas)).toBeNull();
  });

  it('a public-syllabus request that lands on a sign-in page asks for the token instead of keeping the sign-in text', async () => {
    const sso: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/assignments/syllabus')) {
        const res = new Response(`<html><body><main>${'Sign in to continue to your school account. '.repeat(30)}</main></body></html>`, { status: 200 });
        Object.defineProperty(res, 'url', { value: 'https://login.school.edu/saml/login' });
        return res;
      }
      return new Response('{}', { status: 401 });
    };
    await expect(fetchCanvasCourse('https://canvas.school.edu/courses/7', undefined, sso)).rejects.toBeInstanceOf(CanvasTokenNeeded);
  });
});

describe('YouTube as a source (S-212)', () => {
  it('knows videos and playlists from their addresses', () => {
    expect(youtubeTarget('https://www.youtube.com/playlist?list=PLabc123')).toEqual({ list: 'PLabc123' });
    expect(youtubeTarget('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123&index=2')).toEqual({ list: 'PLabc123', video: 'dQw4w9WgXcQ' });
    expect(youtubeTarget('https://youtu.be/dQw4w9WgXcQ')).toMatchObject({ video: 'dQw4w9WgXcQ' });
    expect(youtubeTarget('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ')).toEqual({ video: 'dQw4w9WgXcQ' });
    expect(youtubeTarget('https://example.com/watch?v=x')).toBeNull();
  });

  it('reads every video of a playlist with its description, in both of the page layouts', async () => {
    const oldLayout = { contents: [{ playlistVideoRenderer: { videoId: 'aaa111', title: { runs: [{ text: 'Lecture 1: Agents' }] }, lengthText: { simpleText: '1:02:03' } } }] };
    const newLayout = { contents: [{ lockupViewModel: { contentId: 'bbb222', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: 'Lecture 2: Tools' } } }, contentImage: { overlay: { badge: { text: '48:10' } } } } }] };
    expect(playlistVideos(oldLayout)).toEqual([{ id: 'aaa111', title: 'Lecture 1: Agents', length: '1:02:03' }]);
    expect(playlistVideos(newLayout)).toEqual([{ id: 'bbb222', title: 'Lecture 2: Tools', length: '48:10' }]);

    const pages: Record<string, string> = {
      playlist: `<html><title>Agents course - YouTube</title><script>var ytInitialData = ${JSON.stringify({ a: [oldLayout, newLayout] })};</script></html>`,
      aaa111: `<script>var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { title: 'Lecture 1: Agents', lengthSeconds: '3723', shortDescription: 'What an agent is.\n0:00 Intro\n5:00 The loop {braces} "quoted"\nSubscribe to our channel today for more' } })};</script>`,
      bbb222: `<script>var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { title: 'Lecture 2: Tools', lengthSeconds: '2890', shortDescription: 'Tool use and function calling.' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=bbb222', languageCode: 'en' }] } } })};</script>`,
    };
    const yt: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('timedtext')) return new Response(JSON.stringify({ events: [{ segs: [{ utf8: 'Today we give the model ' }, { utf8: 'tools.' }] }] }));
      if (url.includes('/playlist')) return new Response(pages.playlist);
      const id = new URL(url).searchParams.get('v') ?? '';
      return pages[id] ? new Response(pages[id]) : new Response('', { status: 404 });
    };
    const out = await fetchYoutube('https://www.youtube.com/playlist?list=PLabc123', yt);
    expect(out.name).toBe('Agents course');
    expect(out.note).toBe('2 videos with their descriptions, subtitles for 1');
    expect(out.text).toContain('1. Lecture 1: Agents (1:02:03)');
    expect(out.text).toContain('5:00 The loop {braces} "quoted"');
    expect(out.text).not.toContain('Subscribe');
    expect(out.text).toContain('2. Lecture 2: Tools (48:10)');
    expect(out.text).toContain('Said in it: Today we give the model tools.');
    // One video: its whole description.
    const one = await fetchYoutube('https://youtu.be/aaa111', yt);
    expect(one.name).toBe('Lecture 1: Agents');
    expect(one.text).toContain('What an agent is.');
    await expect(fetchYoutube('https://www.youtube.com/watch?v=missing', yt)).rejects.toThrow(/could not be read/);
  });
});

describe('a chat shared by link (S-214)', () => {
  // The conversation as the page streams it: a flat list where objects map key indices to value indices.
  const flat = [
    { _1: 2 },
    'mapping',
    { _3: 4, _13: 14 },
    'node-a',
    { _5: 6 },
    'message',
    { _7: 8, _10: 11, _21: 22 },
    'author',
    { _9: 23 },
    'role',
    'content',
    { _12: 24 },
    'parts',
    'node-b',
    { _5: 15 },
    { _7: 16, _10: 17, _21: 26 },
    { _9: 18 },
    { _12: 19 },
    'assistant',
    [20],
    'A cache is fully associative when a block may go in any line. "Quotes" and \\ survive.',
    'create_time',
    1,
    'user',
    [25],
    'What is cache associativity?',
    2,
  ];

  it('knows a shared chat link and rebuilds the conversation from the page data', async () => {
    expect(chatShare('https://chatgpt.com/share/6741-abc')?.host).toBe('chatgpt.com');
    expect(chatShare('https://chatgpt.com/c/6741-abc')).toBeNull();
    expect(chatShare('https://example.com/share/1')).toBeNull();
    expect(unflatten(flat)).toMatchObject({ mapping: { 'node-a': { message: { author: { role: 'user' } } } } });
    const html = `<html><title>ChatGPT - Cache associativity</title><script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(JSON.stringify(flat))});</script></html>`;
    const data = shareData(html);
    expect(data.title).toBe('Cache associativity');
    expect(data.turns.map((x) => x.role)).toEqual(['user', 'assistant']);
    const page = await fetchChatShare('https://chatgpt.com/share/6741-abc', async () => new Response(html));
    expect(page.note).toBe('2 messages from a shared chat');
    expect(page.text).toContain('You: What is cache associativity?');
    expect(page.text).toContain('ChatGPT: A cache is fully associative');
    expect(page.text).toContain('"Quotes" and \\ survive.');
    // A page without the data says what to do instead.
    await expect(fetchChatShare('https://chatgpt.com/share/x', async () => new Response('<html><body>Loading</body></html>'))).rejects.toThrow(/select everything/);
    await expect(fetchChatShare('https://chatgpt.com/share/x', async () => new Response('', { status: 404 }))).rejects.toThrow(/no longer exists/);
  });
});
