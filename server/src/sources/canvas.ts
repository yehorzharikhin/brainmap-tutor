import { pageText } from './web';
import { MAX_SOURCE_CHARS, SourceError } from './index';
import type { PageSource } from './web';

/**
 * S-182: a Canvas course site. Its pages need the learner's sign-in, which
 * Brain never has; Canvas's own answer for this is a personal access token
 * (Account → Settings → New access token). With it Brain reads, through
 * Canvas's API, the syllabus, the modules' items and the assignments with
 * their due dates (where the exams are). Without one it tries the public
 * syllabus first, then asks for the token.
 */

/** The course a Canvas address points at, or null when it is not one. */
export function canvasCourse(address: string): { origin: string; host: string; courseId: string } | null {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  } catch {
    return null;
  }
  const m = /^\/courses\/(\d+)/.exec(url.pathname);
  if (!m) return null;
  // Canvas schools run on instructure.com or their own domain (canvas.<school>.edu, <school>.instructure.com, ...).
  if (!looksLikeCanvas(url.host)) return null;
  return { origin: url.origin, host: url.host, courseId: m[1]! };
}

const looksLikeCanvas = (host: string) => /instructure\.com$|(^|\.)canvas\./i.test(host) || /canvas/i.test(host);

/** S-212: a Canvas address that is not a course (the dashboard, the course list): the learner is told what to copy. */
export function canvasHome(address: string): string | null {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
    return looksLikeCanvas(url.host) && !/^\/courses\/\d+/.test(url.pathname) ? url.host : null;
  } catch {
    return null;
  }
}

/**
 * S-212: a school may run Canvas under a name that does not say so (learn.school.edu). An address of the
 * form /courses/<number> is asked, once, whether Canvas's API lives there: Canvas answers an anonymous
 * request with 401 and names itself.
 */
export async function canvasByProbe(address: string, doFetch: Fetch = fetch): Promise<{ origin: string; host: string; courseId: string } | null> {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  } catch {
    return null;
  }
  const m = /^\/courses\/(\d+)/.exec(url.pathname);
  if (!m || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  try {
    const res = await doFetch(`${url.origin}/api/v1/courses/${m[1]}`, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const says = `${res.headers.get('www-authenticate') ?? ''} ${res.status === 401 ? await res.text().catch(() => '') : ''}`;
    if (res.status === 401 && /canvas|unauthenticated|user authorization required/i.test(says)) return { origin: url.origin, host: url.host, courseId: m[1]! };
    // A course open to everyone answers 200 with its JSON.
    if (res.ok && (res.headers.get('content-type') ?? '').includes('json') && res.headers.get('x-canvas-meta')) return { origin: url.origin, host: url.host, courseId: m[1]! };
  } catch {
    // Not reachable this way: it is read as an ordinary page.
  }
  return null;
}

/** The variable a school's token is kept under in the keys file. */
export const canvasTokenName = (host: string) => `CANVAS_TOKEN_${host.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;

/** Thrown when a token is needed: the app then asks for one, in place. */
export class CanvasTokenNeeded extends SourceError {
  constructor(
    readonly host: string,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

async function getJson<T>(doFetch: Fetch, url: string, token: string): Promise<T> {
  const res = await doFetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 401) throw new CanvasTokenNeeded(new URL(url).host, 'Canvas did not accept that token. Make a new one and paste it again.');
  if (res.status === 403) throw new SourceError('That token may not see this course. Make it from the account that is enrolled in the course.');
  if (res.status === 404) throw new SourceError('Canvas has no course at that address for this account. Open the course in Canvas and copy its address again.');
  if (!res.ok) throw new SourceError(`Canvas answered ${res.status} for that course. Try again in a moment.`);
  return (await res.json()) as T;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/**
 * The calendar day of a Canvas time on this computer. Canvas sends UTC, and the day cut from that put a deadline of
 * 23:59 on the next day for everyone west of Greenwich.
 */
const day = (iso: string | null | undefined) => {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString('en-CA');
};

/**
 * S-226: the assignments (Canvas lists its quizzes among them) that are plainly exams: the name says
 * midterm, final, exam or test, and Canvas has a due date for it. Practice papers, reviews, labs and
 * the like are left out; the model may still find exams in the rest.
 */
const EXAM_NAME = /\b(mid-?terms?|finals?|exams?|tests?)\b/i;
const NOT_EXAM = /\b(practice|review|study|prep|preparation|solutions?|answers?|key|retake|corrections?|reflection|wrapper|homework|hw|labs?|projects?|papers?|essays?|presentations?|test cases?|unit tests?|survey)\b/i;
export function canvasExams(assignments: { name: string; due_at?: string | null }[]): { title: string; date: string }[] {
  const out: { title: string; date: string }[] = [];
  for (const a of assignments) {
    const title = a.name.replace(/\s+/g, ' ').trim();
    const date = day(a.due_at);
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !EXAM_NAME.test(title) || NOT_EXAM.test(title)) continue;
    if (!out.some((e) => e.title.toLowerCase() === title.toLowerCase())) out.push({ title: title.slice(0, 120), date });
  }
  return out;
}

/** The heading of the exams section in a Canvas course's text; `canvasExamsIn` reads it back. */
const EXAMS_HEADING = '## Exams on Canvas';

/** S-226: the exams `fetchCanvasCourse` wrote into a course's text, read back without a model. */
export function canvasExamsIn(text: string): { title: string; date: string }[] {
  const at = text.indexOf(`${EXAMS_HEADING}\n`);
  if (at < 0) return [];
  const out: { title: string; date: string }[] = [];
  for (const line of text.slice(at + EXAMS_HEADING.length + 1).split('\n')) {
    const m = /^- (.+) · (\d{4}-\d{2}-\d{2})$/.exec(line.trim());
    if (!m) break;
    out.push({ title: m[1]!.trim(), date: m[2]! });
  }
  return out;
}

export async function fetchCanvasCourse(address: string, token: string | undefined, doFetch: Fetch = fetch): Promise<PageSource> {
  const course = canvasCourse(address);
  if (!course) throw new SourceError('That is not a Canvas course address.');
  const base = `${course.origin}/api/v1/courses/${course.courseId}`;

  if (!token) {
    // Some courses publish their syllabus; that needs no token.
    try {
      const res = await doFetch(`${course.origin}/courses/${course.courseId}/assignments/syllabus`, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
      const stayed = !res.url || (new URL(res.url).host === course.host && !/login|saml|sso|auth/i.test(new URL(res.url).pathname));
      const html = res.ok && stayed ? await res.text() : '';
      const page = html && !/type=["']?password/i.test(html) ? pageText(html) : { title: '', text: '' };
      if (page.text.length >= 400 && !/\b(log ?in|sign ?in)\b/i.test(page.text.slice(0, 300))) {
        const text = page.text.slice(0, MAX_SOURCE_CHARS);
        return { name: page.title || `Canvas course ${course.courseId}`, kind: 'web', text, truncated: page.text.length > text.length, url: address, note: `the public syllabus from ${course.host}` };
      }
    } catch {
      // Fall through to the token.
    }
    throw new CanvasTokenNeeded(course.host, 'This course is on Canvas, behind your sign-in. Brain reads it with an access token from your own account.');
  }

  const info = await getJson<{ name?: string; course_code?: string; syllabus_body?: string | null }>(doFetch, `${base}?include[]=syllabus_body`, token);
  const modules = await getJson<{ name: string; items?: { title: string; type: string }[] }[]>(doFetch, `${base}/modules?include[]=items&per_page=100`, token).catch(() => []);
  const assignments = await getJson<{ name: string; due_at?: string | null; description?: string | null; points_possible?: number | null }[]>(doFetch, `${base}/assignments?per_page=100&order_by=due_at`, token).catch(() => []);

  const parts: string[] = [];
  const title = [info.course_code, info.name].filter(Boolean).join(' ') || `Canvas course ${course.courseId}`;
  parts.push(`# ${title}`);
  // S-226: the exams among the assignments, first (a long syllabus is cut at the end), in a form read back without a model.
  const exams = canvasExams(assignments);
  if (exams.length) parts.push(`${EXAMS_HEADING}\n${exams.map((e) => `- ${e.title} · ${e.date}`).join('\n')}`);
  if (info.syllabus_body) parts.push(`## Syllabus\n${pageText(info.syllabus_body).text}`);
  if (modules.length) parts.push(`## Modules\n${modules.map((m) => `- ${m.name}${m.items?.length ? `\n${m.items.map((i) => `  - ${i.title}`).join('\n')}` : ''}`).join('\n')}`);
  if (assignments.length) {
    parts.push(
      `## Assignments and exams\n${assignments
        .map((a) => {
          const about = a.description ? pageText(a.description).text.replace(/\s+/g, ' ').slice(0, 400) : '';
          return `- ${a.name}${a.due_at ? ` (due ${day(a.due_at)})` : ''}${about ? `: ${about}` : ''}`;
        })
        .join('\n')}`,
    );
  }
  const full = parts.join('\n\n');
  if (full.length < 120) throw new SourceError('That Canvas course has no syllabus, modules or assignments Brain can see with this token.');
  const text = full.slice(0, MAX_SOURCE_CHARS);
  return { name: title, kind: 'web', text, truncated: full.length > text.length, url: address, note: `${count(modules.length, 'module')} and ${count(assignments.length, 'assignment')} from ${course.host}` };
}
