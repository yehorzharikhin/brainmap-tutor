import { isCalendarDay, keepExams } from '@brain/core';
import { z } from 'zod';
import type { ChatTutor } from './chat';

/**
 * S-183: the exams a course's material names (a syllabus, a Canvas export, a
 * schedule), each with the course topics it covers and a date when given.
 * One light request; the learner's exams are merged by name, never removed.
 */

export const EXAM_FINDER = `You find the exams in a course's material.
Answer with JSON only: {"exams": [{"title": "Midterm", "date": "YYYY-MM-DD", "scope": "the material's own words, e.g. weeks 1-6", "covers": ["<topic id>"]}]}.
- Every exam, test, midterm or final the material names, in date order; at most 8, and when there are more, the ones that count most. Graded homework and labs are not exams.
- "covers": the ids of the listed course topics that exam covers, from its scope (weeks, units, chapters, "cumulative" = all). Empty when the material does not say.
- "date" only when the material gives the day; leave it out otherwise.
- No exam named: {"exams": []}.`;

/** One exam of the list. A title or a scope that runs long is cut, and an entry that cannot be read is left out: either used to fail the whole list. */
const FoundOne = z.object({
  title: z.string().trim().min(1).transform((title) => title.slice(0, 120)),
  // A day that is not on the calendar (2027-02-30) is no date.
  date: z.string().refine(isCalendarDay).optional().catch(undefined),
  scope: z.string().optional().catch(undefined),
  // Ids or titles; anything else in the list is passed over (one number emptied it, and the exam then covered the whole course).
  covers: z
    .array(z.unknown())
    .catch([])
    .transform((list) => list.filter((c): c is string => typeof c === 'string')),
});
export type FoundExam = { title: string; date: string | null; scope: string; topicIds: string[] };

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** After a day's number "may" is the month only where a date can end ("2 May", "2 May at 9"): "the final 2 may be skipped" names none. */
const MONTH_AFTER_DAY = `(?:${MONTH.replace('|may|', '|')}\\b|may\\b(?=[ \\t]*(?:$|[^a-z \\t\\n]|(?:at|in|from|to|on|and|or|until)\\b)))`;
/**
 * A day as a syllabus writes it: an ISO date, a weekday, a month with a day ("May 15th" too), a day with a month, a
 * day in numbers ("15/05", "15.05.2027"; dotted only as a real day and a two-digit month, so "0.05" and "1.5 seconds"
 * are no days), a week by its number.
 */
const WHEN = `(?:\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)days?\\b|\\b${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH_AFTER_DAY}|\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b|\\b(?:0?[1-9]|[12]\\d|3[01])\\.(?:0[1-9]|1[0-2])(?:\\.\\d{2,4})?\\b|\\bweeks? \\d{1,2}\\b)`;
/** The words that may stand between "test" or "final" and its day: "The final is on May 10", "Test 2: Friday", "Final (cumulative), week 14". */
const LEADS_TO_DAY = '(?:is|are|will|be|held|takes?|place|falls?|scheduled|set|due|on|in|at|for|during|next|this|the|of)';

/**
 * Words that name an exam. "Test" and "final" count only where they read as one ("Test 2", "Unit 3 test", "Final
 * exam", a line that begins "Final", "final 60%", "| Final | 30% |", "a test in week 6", "the final is on May 10"):
 * on their own they are in every handout ("examples", "testing", "the final step", "the final version is due
 * Friday"), and every document added to a course went to the model, about ten thousand tokens each, to answer "none".
 */
const NAMES_EXAM = new RegExp(
  [
    // The usual words in other languages too (examen, exámenes, exame, esame, Prüfung, Klausur, tentamen, egzamin):
    // a syllabus in Spanish or German never reached the finder. "Unit tests" and "module test" are code, not exams:
    // those four count only with their number ("Unit 3 test").
    '\\b(?:exam(?:ination)?s?|ex[aá]m[eé]n(?:es|s)?|exames?|esam[ei]|prüfung(?:en)?|klausur(?:en)?|tentamens?|egzamin\\w*|mid-? ?terms?|finals|quiz(?:zes)?|final (?:exam|test|assessment|paper|retake)|(?:unit|chapter|topic|module) ?\\d{1,2} tests?|(?:class|written|term|practice|mock|oral) ?\\d{0,2} tests?|tests? \\d+)\\b',
    // `[ \t]`, not `\s`: across lines a run of blank ones cost quadratic time (40,000 of them, over a second). A dash
    // only before a space or the line's end: "Test-driven development" names no test.
    '^[ \\t]*(?:[-*•|][ \\t]*)?(?:finals?|tests?)\\b[ \\t]*(?:[:(|–—]|-(?=[ \\t]|$))',
    // A line of a schedule that begins with its day and then names the test: "Week 6: Test", "May 15 - Final", with a
    // weekday before the day or a year, a time or a short note after it ("Thu 5/14: Final", "Dec 12, 9am: Final",
    // "Week 6 (Oct 10): Test").
    `^[ \\t]*(?:[-*•|][ \\t]*)?(?:(?:mon|tue|wed|thu|fri|sat|sun)\\w*\\.?,?[ \\t]+)?${WHEN}(?:,?[ \\t]*\\d{4})?(?:,?[ \\t]*\\d{1,2}(?::\\d{2})?[ \\t]*(?:am|pm))?(?:[ \\t]*\\([^)\\n]{0,20}\\))?[ \\t:,|–—-]+(?:the )?(?:tests?|finals?)\\b`,
    // The day first in a sentence: "May 10 is the final", "On Friday we have a test" (not "the final version").
    `${WHEN}[ \\t,]+(?:is|we have|will be)[ \\t]+(?:the|our|a)[ \\t]+(?:tests?|finals?)\\b(?![ -](?:version|step|grade|draft|project))`,
    // A weight beside the word, on one line: "final 60%", "30% final", "the final is worth 40%", "tests count for 25%".
    '\\b(?:tests?|final)\\b[ \\t:(|–—-]{1,3}\\d{1,3} ?%',
    // Not "a 5% test" (a significance level).
    '(?<!\\ban? )\\b\\d{1,3} ?%[ \\t]+(?:(?:for|on) (?:the )?)?(?:tests?|final)\\b',
    '\\b(?:tests?|final)\\b[ \\t]+(?:(?:is|are) )?(?:worth|counts? for)[ \\t]+\\d{1,3} ?%',
    // The day follows at once or after a few joining words: any forty characters between them opened the gate on
    // "the final version of your essay is due Friday".
    `\\b(?:tests?|final)\\b(?:[ \\t]*\\([^)\\n]{0,30}\\))?(?:[ \\t:,|–—-]+${LEADS_TO_DAY}\\b)*[ \\t:,|–—-]+${WHEN}`,
  ].join('|'),
  'gim',
);
/** The word for an exam in Ukrainian and Russian (екзамен, экзамен, іспит): `\b` knows only ASCII letters, so they are matched apart. */
const NAMES_EXAM_CYRILLIC = /(?<![\p{L}\p{N}_])(?:[еэ]кзамен\p{L}*|іспит\p{L}*)/giu;
/** Every place a material names an exam, in order. */
const examMentions = (material: string) => [...material.matchAll(NAMES_EXAM), ...material.matchAll(NAMES_EXAM_CYRILLIC)].sort((a, b) => a.index - b.index);

/** A line of a schedule: "Week 3: The z-transform", "Unit 2 - Limits", "| Chapter 5 | ...". An exam's scope is read against these. */
const SCHEDULE_LINE = /^[ \t]*(?:[-*•|][ \t]*)?(?:week|wk|lecture|unit|chapter|module|session|class|day)[ \t]*\d{1,2}\b[^\n]{0,200}/gim;
/** A material up to this size is read whole (as it always was): its schedule and its assessment part may be far apart. */
const READ_WHOLE = 40_000;

/**
 * The start and the end of the line a place is in, when they are near (text read from a PDF can be one long line).
 * Only the 200 characters on that side are searched: in a long text without line breaks each search went to its end,
 * 870 ms for 400,000 characters that name a test every 30.
 */
const lineStart = (text: string, at: number) => {
  const from = Math.max(0, at - 200);
  const nl = text.slice(from, at).lastIndexOf('\n');
  return nl >= 0 ? from + nl + 1 : from === 0 ? 0 : at;
};
const lineEnd = (text: string, at: number) => {
  const nl = text.slice(at, at + 201).indexOf('\n');
  return nl >= 0 ? at + nl : text.length - at <= 200 ? text.length : at;
};

/**
 * The parts of a material that may name an exam: each mention with the lines around it, in order, joined where they
 * overlap. `null` when nothing names one, so no model is asked. An exam named late in a long syllabus is found too
 * (the first 40,000 characters used to be sent, whatever they held): when the mentions with their surroundings do not
 * fit in `most`, each keeps less around it (down to about a line) instead of the last ones being left out (a weekly
 * quiz in fourteen weeks filled the room, and the final named at the end was never read).
 */
export function examPassages(material: string, around = 800, most = 12_000): string | null {
  const mentions = examMentions(material);
  if (!mentions.length) return null;
  const spansAround = (reach: number) => {
    const spans: [number, number][] = [];
    for (const m of mentions) {
      const from = lineStart(material, Math.max(0, m.index - reach));
      const to = lineEnd(material, Math.min(material.length, m.index + m[0].length + reach));
      const last = spans.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else spans.push([from, to]);
    }
    return spans;
  };
  let spans = spansAround(around);
  for (let reach = around; reach > 100 && spans.reduce((sum, [from, to]) => sum + to - from, 0) > most; ) {
    reach = Math.floor(reach / 2);
    spans = spansAround(reach);
  }
  const pieces: string[] = [];
  let room = most;
  for (const [from, to] of spans) {
    if (room <= 0) break;
    const piece = material.slice(from, to).trim().slice(0, room);
    pieces.push(piece);
    room -= piece.length;
  }
  return pieces.join('\n[…]\n');
}

/**
 * What of a material the exam finder reads, or `null` when it names no exam (no model is asked). A short one goes
 * whole. Of a long one: the passages that name an exam, then its schedule lines, since "weeks 1-6" means nothing
 * without the list of weeks.
 */
export function examReading(material: string): string | null {
  const passages = examPassages(material);
  if (passages === null) return null;
  if (material.length <= READ_WHOLE) return material.trim();
  // Its title and term come first: a day without a year is read against them.
  const head = material.slice(0, lineEnd(material, 300)).trim().slice(0, 400);
  const top = head && !passages.startsWith(head) ? `${head}\n[…]\n` : '';
  const lines: string[] = [];
  let room = 12_000;
  for (const m of material.matchAll(SCHEDULE_LINE)) {
    const line = m[0].trim();
    if (passages.includes(line) || top.includes(line)) continue;
    if (line.length > room) break;
    lines.push(line);
    room -= line.length + 1;
  }
  return `${top}${lines.length ? `${passages}\n[…]\nThe schedule:\n${lines.join('\n')}` : passages}`;
}

/**
 * The first JSON value in an answer, from a `{` or a `[`, that reads whole and is what `wanted` asks: words around it,
 * a bracket in them, or a second object no longer make the whole answer unreadable (the exams were then silently not
 * added).
 */
function firstJson(text: string, wanted: (value: unknown) => boolean): unknown {
  for (let start = text.search(/[[{]/); start >= 0; ) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i]!;
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{' || c === '[') depth++;
      else if ((c === '}' || c === ']') && --depth === 0) {
        try {
          const value: unknown = JSON.parse(text.slice(start, i + 1).replace(/,\s*([}\]])/g, '$1'));
          if (wanted(value)) return value;
        } catch {
          // not this one
        }
        break;
      }
    }
    const next = text.slice(start + 1).search(/[[{]/);
    start = next < 0 ? -1 : start + 1 + next;
  }
  return null;
}

/** What places a day written without a year (the finder and a course draft are told it). */
export const yearLine = (today: string) => `Today is ${today}. A day written without a year falls in the term the material names; if it names none, take the one nearest today.`;

/** `reading`: what `examReading` kept of the material. `today`: the learner's day, YYYY-MM-DD. */
export async function findExams(chat: ChatTutor, reading: string, topics: { id: string; title: string }[], signal: AbortSignal, today = new Date().toLocaleDateString('en-CA')): Promise<FoundExam[]> {
  const user = `${yearLine(today)}\n\nCourse topics, in order:\n${topics.map((t, i) => `${i + 1}. ${t.title} (${t.id})`).join('\n')}\n\nMaterial:\n${reading}`;
  const { text } = await chat.complete({ system: EXAM_FINDER, user, tier: 'light', purpose: 'exams', signal });
  // {"exams": [...]}, or the bare list of exams (a list of one exam read as no exams).
  const examsOf = (v: unknown): unknown[] | null => (Array.isArray(v) ? (v.some((x) => x && typeof x === 'object') ? v : null) : v && typeof v === 'object' && Array.isArray((v as { exams?: unknown }).exams) ? (v as { exams: unknown[] }).exams : null);
  const list = examsOf(firstJson(text, (v) => examsOf(v) !== null)) ?? [];
  const exams: Array<z.infer<typeof FoundOne>> = [];
  for (const raw of list) {
    const one = FoundOne.safeParse(raw);
    if (!one.success) continue;
    // An exam named twice (in the schedule and again under grading) is one: the same title, and the same day or one
    // of the two undated. Quizzes that share a title on different days stay apart.
    const e = one.data;
    const same = exams.find((x) => x.title.toLowerCase() === e.title.toLowerCase() && (x.date === e.date || !x.date || !e.date));
    if (!same) exams.push(e);
    else Object.assign(same, { date: same.date ?? e.date, scope: same.scope?.trim() ? same.scope : e.scope, covers: [...same.covers, ...e.covers] });
  }
  // More than the most (eight): those that count most are kept, in the order given.
  const kept = keepExams(exams);
  const byTitle = new Map(topics.map((t) => [t.title.toLowerCase(), t.id]));
  const ids = new Set(topics.map((t) => t.id));
  return kept.map((e) => ({
    title: e.title,
    date: e.date ?? null,
    scope: (e.scope?.trim() ?? '').slice(0, 240),
    topicIds: [...new Set(e.covers.slice(0, 400).map((c) => (ids.has(c) ? c : byTitle.get(c.toLowerCase()))).filter((id): id is string => Boolean(id)))],
  }));
}
