import { z } from 'zod';
import { LEVEL_NAMES } from './schema';
import { normalizeTitle } from './offmap';
import type { GraphData } from './schema';

/**
 * What the in-app tutor writes back through its reply instead of tool calls
 * (S-73): every tool call is another full model request, so a normal turn is
 * one request and the writes ride along in small fenced blocks the server
 * applies through the same tool definitions (validation, Undo, live updates).
 *
 * - ```brain {"known":[{"topic":"…","level":2}],"remember":"…","next":"…"}```
 *   the learner says they know something (self-reported levels), a lasting
 *   preference about how they learn, the topic to go to next;
 * - ```brain {"step": 2}``` when the learner has shown the current step (S-126), and a ```steps plan
 *   for a level the first time it is taught (`steps.ts`);
 * - ```session {…SessionPayload…}``` and ```note …markdown…``` when a session ends.
 *
 * The learner never sees these blocks (`stripReplyBlocks`).
 */

const TopicRef = z.string().trim().min(1).max(120);

/**
 * A level as a model writes it: 0-3, as a number or a digit ("3 (Mastered)", "Level 2", "L2", "2.0" too), by its name
 * in any case, or by its name with its number as the session's opening writes levels ("Solid (2)", when the two
 * agree). A blank, "2.5", 4, "level 12" or anything else is no level (undefined): a blank used to read as New, a name
 * with its number as no level at all.
 */
export const levelOf = (v: unknown): 0 | 1 | 2 | 3 | undefined => {
  if (typeof v === 'number') return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const text = v.trim();
  const index = (name: string) => LEVEL_NAMES.findIndex((n) => n.toLowerCase() === name.toLowerCase());
  const named = index(text);
  if (named >= 0) return named as 0 | 1 | 2 | 3;
  const both = /^([a-z]+)\s*\(\s*([0-3])\s*\)$/i.exec(text);
  if (both) return index(both[1]!) === Number(both[2]) ? (Number(both[2]) as 0 | 1 | 2 | 3) : undefined;
  const digit = /^(?:level\s*|l)?([0-3])(?:\.0+)?(?![\d.])/i.exec(text);
  return digit ? (Number(digit[1]) as 0 | 1 | 2 | 3) : undefined;
};

/** A step number: a whole number 1-40, or its digits; anything else (true, "", 2.5) is none. */
const stepOf = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 40 ? n : undefined;
};

export const ReplyActionsSchema = z.object({
  // Entry by entry: one without a topic or a readable level is dropped alone (a blank, null or false level read as
  // New, and set the topic to New).
  known: z
    .array(z.unknown())
    .max(40)
    .default([])
    .transform((items) =>
      items.flatMap((item) => {
        const entry = (item && typeof item === 'object' ? item : {}) as { topic?: unknown; level?: unknown };
        const topic = TopicRef.safeParse(entry.topic);
        const level = levelOf(entry.level);
        return topic.success && level !== undefined ? [{ topic: topic.data, level }] : [];
      }),
    ),
  remember: z.string().trim().min(2).max(400).optional().catch(undefined),
  next: TopicRef.optional().catch(undefined),
  /** S-126: the step (1-based, of the level being learned) the learner has just shown they can do. */
  step: z.unknown().optional().transform(stepOf),
});
export type ReplyActions = z.infer<typeof ReplyActionsSchema>;

/** The opening line of a block meant for the app (the learner never sees these): its language, then anything to the line's end. */
const OPENER = /```(brain|session|note|offmap|steps)(?![\w-])[^\n]*\n/g;
/** The first opening line at or after `from`, or null. */
function openerAt(text: string, from: number): RegExpExecArray | null {
  const re = new RegExp(OPENER.source, 'g');
  re.lastIndex = from;
  return re.exec(text);
}
/** A line that is only a fence: three backticks and an optional language. */
const FENCE_LINE = /^[ \t]*```([^`\n]*?)\r?$/;

/**
 * Where a note block ends. A note is a cheat sheet in Markdown, and a worked example in it is a fenced block: a
 * fence with a language opens such an inner block and the next bare fence closes it; a bare fence outside one may
 * end the note. Of those bare fences, before the next block for the app (or the reply's end), an odd number means
 * the last ends the note (the others pair up as inner blocks without a language); none or an even number, that the
 * note runs to there. The note used to end at its first inner fence: the code and what followed were lost, and
 * printed under the reply.
 */
function noteEnd(text: string, from: number): { body: number; end: number } {
  const stop = openerAt(text, from)?.index ?? text.length;
  const bare: Array<{ start: number; end: number }> = [];
  let inner = false;
  // The first fence written at the end of a line of text ("- the last point```") outside an inner block.
  let tail = -1;
  for (let at = from; at < stop; ) {
    const nl = text.indexOf('\n', at);
    const lineEnd = nl < 0 || nl > stop ? stop : nl;
    const line = text.slice(at, lineEnd);
    const fence = FENCE_LINE.exec(line);
    if (fence) {
      if (fence[1]!.trim()) inner = true;
      else if (inner) inner = false;
      else bare.push({ start: at, end: lineEnd });
    } else if (!inner && tail < 0 && /```[ \t]*\r?$/.test(line)) tail = at + line.lastIndexOf('```');
    at = lineEnd + 1;
  }
  if (bare.length % 2 === 1) return { body: bare.at(-1)!.start, end: bare.at(-1)!.end };
  if (bare.length === 0 && tail >= 0) return { body: tail, end: tail + 3 };
  return { body: stop, end: stop };
}

/** The blocks of a reply meant for the app, in order: their language, where each stands, and its text. */
function machineBlocks(text: string): Array<{ lang: string; start: number; end: number; body: string }> {
  const out: Array<{ lang: string; start: number; end: number; body: string }> = [];
  for (let m = openerAt(text, 0); m; m = openerAt(text, out.at(-1)!.end)) {
    const lang = m[1]!;
    const from = m.index + m[0].length;
    let body: number;
    let end: number;
    if (lang === 'note') ({ body, end } = noteEnd(text, from));
    else {
      const close = text.indexOf('```', from);
      body = close < 0 ? text.length : close;
      end = close < 0 ? text.length : close + 3;
      // A block left open just before the next one ends where that one opens: the next block (a note, the session) is
      // still read, and none of its text is shown (an unclosed brain block lost the session, so End saved nothing).
      if (close >= 0 && openerAt(text, from)?.index === close) end = close;
    }
    out.push({ lang, start: m.index, end, body: text.slice(from, body).trim() });
  }
  return out;
}

const blocks = (text: string, lang: string): string[] => machineBlocks(text).filter((b) => b.lang === lang).map((b) => b.body);
const lastBlock = (text: string, lang: string): string | null => blocks(text, lang).at(-1) ?? null;

/**
 * LaTeX commands that begin with a letter JSON reads as an escape (`\n`, `\t`), followed by no further letter, outside
 * inline maths (inside `$…$` any such escape before a letter is LaTeX). `\ne` not before a dot: "\ne.g." is a line.
 */
const TEX_N = /^n(?:u|abla|eq|e(?![.])|eg|ot|otin|otag|leq|geq|mid|exists|ewline)(?![a-zA-Z])/;
const TEX_T = /^t(?:imes|heta|herefore|au|ext[a-z]*|frac|binom|o|op|ilde|riangle[a-z]*|an|anh|ag)(?![a-zA-Z])/;

/**
 * The inline maths of a JSON body's strings, as [opening `$`, closing `$`] places: a span opens at a single `$`
 * followed by neither a space nor a quote and closes at a single `$` that follows no space and precedes no digit; a
 * `$` that cannot close opens again (two prices around a word are no maths); a string's end drops an open span; `$$`
 * is left to the lists.
 */
function mathSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let inString = false;
  let open = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      open = -1;
      continue;
    }
    if (!inString || c !== '$') continue;
    if (body[i + 1] === '$') {
      i++;
      continue;
    }
    const next = body[i + 1] ?? '';
    if (open >= 0 && body[i - 1] !== ' ' && !/\d/.test(next)) {
      spans.push([open, i]);
      open = -1;
    } else open = next !== ' ' && next !== '"' ? i : -1;
  }
  return spans;
}

/**
 * JSON as a model writes it when its text holds LaTeX with one backslash. Before a letter JSON does not know
 * (`\sigma`) the parse fails, and a session's whole result went with it; before b, f, n, r or t (`\beta`, `\frac`,
 * `\theta`) it parses, silently, into a control character. Such a backslash is doubled: before b or f and a letter,
 * before r and a letter (a carriage return comes before a line feed), before n or t and a letter inside inline maths,
 * and outside it for the commands of the lists. `\'` (a quote escaped as in code) loses its backslash. Real escapes,
 * an escaped backslash among them, stay as they are.
 */
function mendJson(body: string): string {
  const spans = mathSpans(body);
  const inMaths = (at: number) => spans.some(([a, b]) => a < at && at < b);
  return body.replace(/\\(?:(["\\/]|u[0-9a-fA-F]{4})|([bfnrt])|('))?/g, (found: string, plain: string | undefined, control: string | undefined, quote: string | undefined, at: number) => {
    if (plain) return found;
    if (quote) return quote;
    if (!control) return '\\\\';
    const rest = body.slice(at + 1, at + 24);
    const letter = /^[a-zA-Z][a-zA-Z]/.test(rest);
    const tex = (control === 'b' || control === 'f' || control === 'r') && letter ? true : (control === 'n' || control === 't') && letter && inMaths(at) ? true : control === 'n' ? TEX_N.test(rest) : control === 't' ? TEX_T.test(rest) : false;
    return tex ? `\\\\${control}` : found;
  });
}

/**
 * The slips a model makes in JSON that a reader can mend without guessing: a comma before a closing bracket, and a
 * line break or tab typed inside a string. A result that could not be read is not saved, so each slip cost the
 * learner another End.
 */
function loosen(body: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (inString) {
      if (c === '\\') {
        out += c + (body[i + 1] ?? '');
        i++;
      } else if (c === '"') {
        inString = false;
        out += c;
      } else out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : c;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ',' && /^\s*[}\]]/.test(body.slice(i + 1, i + 200))) continue;
    out += c;
  }
  return out;
}

function json(body: string | null): unknown {
  if (!body) return null;
  const mended = mendJson(body);
  // Words around the object are passed over; the slips are mended in the object alone.
  const start = mended.indexOf('{');
  const end = mended.lastIndexOf('}');
  const object = start >= 0 && end > start ? mended.slice(start, end + 1) : null;
  for (const text of [mended, object, object && loosen(object)]) {
    if (!text) continue;
    try {
      return JSON.parse(text);
    } catch {
      // the next way, or none
    }
  }
  return null;
}

/**
 * The reply's ```brain blocks as one set of actions, or null when there is none that parses. A reply that marks a
 * step and takes a skip may write two blocks: every topic named is kept, and the last word wins for the rest (only
 * the last block was read, so one of the two was dropped without a word).
 */
export function parseReplyActions(text: string): ReplyActions | null {
  const all = blocks(text, 'brain').flatMap((body) => {
    const raw = json(body);
    const parsed = raw ? ReplyActionsSchema.safeParse(raw) : null;
    return parsed?.success ? [parsed.data] : [];
  });
  if (!all.length) return null;
  // A topic named twice is rated once, by its last word; every preference is kept; the step is the furthest one marked
  // (each mark covers those before it); the last word wins for the next topic.
  const known = [...new Map(all.flatMap((x) => x.known).map((k) => [k.topic.toLowerCase(), k])).values()];
  const remember = [...new Set(all.flatMap((x) => (x.remember ? [x.remember] : [])))].join(' ') || undefined;
  const steps = all.flatMap((x) => (x.step === undefined ? [] : [x.step]));
  const a: ReplyActions = { known, remember, next: all.findLast((x) => x.next !== undefined)?.next, step: steps.length ? Math.max(...steps) : undefined };
  return a.known.length || a.remember || a.next || a.step ? a : null;
}

/** The raw ```session object (validated by the caller against SessionPayloadSchema) and the ```note text. */
export function parseSessionBlocks(text: string): { session: unknown; note: string | null } {
  const note = lastBlock(text, 'note')?.replace(/\r\n?/g, '\n');
  // The last session block that reads: a second one cut off or empty no longer hides a whole first one.
  const session = blocks(text, 'session').map(json).findLast((x) => x !== null && typeof x === 'object') ?? null;
  return { session, note: note && note.length > 1 ? note : null };
}

/** A topic reference (id, title or slug-like words) resolved against the map, or null. */
export function resolveTopicRef(ref: string, graph: Pick<GraphData, 'topics'>): string | null {
  const byId = graph.topics.find((t) => t.id === ref);
  if (byId) return byId.id;
  const key = normalizeTitle(ref.replace(/-/g, ' '));
  const hit = graph.topics.find((t) => normalizeTitle(t.title) === key || normalizeTitle(t.id.replace(/-/g, ' ')) === key);
  return hit?.id ?? null;
}

/** A reply as the learner reads it: without the blocks meant for the app (a note whole, its inner code blocks too). */
export function stripReplyBlocks(text: string): string {
  let out = '';
  let at = 0;
  for (const b of machineBlocks(text)) {
    // The blank lines before a block go with it.
    let start = b.start;
    while (start > at && (text[start - 1] === '\n' || text[start - 1] === '\r')) start--;
    out += text.slice(at, start);
    at = b.end;
  }
  return (out + text.slice(at)).trimEnd();
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : typeof v === 'string' && v.trim() ? [v] : undefined);

/**
 * A ```session object made to fit SessionPayloadSchema: models write
 * `topic` for `topicId`, free text for an evidence kind, a string for a list.
 * Anything that cannot be mended is left out rather than failing the record.
 */
export function cleanSessionPayload(raw: unknown, resolve: (ref: string) => string | null): Record<string, unknown> {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  if (typeof s.type === 'string' && ['learn', 'review', 'quiz', 'calibrate', 'know'].includes(s.type)) out.type = s.type;
  const minutes = Number(s.minutes);
  if (Number.isFinite(minutes) && minutes >= 0) out.minutes = Math.min(720, minutes);
  const after = levelOf(s.levelAfter);
  if (after !== undefined) out.levelAfter = after;
  const target = levelOf(s.targetLevel);
  if (target) out.targetLevel = target;
  if (typeof s.fsrsRating === 'string' && ['again', 'hard', 'good', 'easy'].includes(s.fsrsRating)) out.fsrsRating = s.fsrsRating;
  for (const key of ['objectivesMet', 'struggles', 'misconceptions', 'resolvedMisconceptions', 'inbox', 'styleNotes', 'styleTags', 'nextSteps']) {
    const list = strings(s[key]);
    if (list?.length) out[key] = list;
  }
  if (typeof s.summary === 'string') out.summary = s.summary;
  if (typeof s.rating === 'string') out.rating = s.rating;
  if (Array.isArray(s.prereqCalibrations)) {
    const calibrations = s.prereqCalibrations.flatMap((c) => {
      const item = c && typeof c === 'object' ? (c as Record<string, unknown>) : {};
      const ref = typeof item.topicId === 'string' ? item.topicId : typeof item.topic === 'string' ? item.topic : null;
      const topicId = ref ? resolve(ref) : null;
      const level = levelOf(item.level);
      if (!topicId || level === undefined) return [];
      const evidence = item.evidence === 'self' || item.evidence === 'inferred' ? item.evidence : 'verified';
      return [{ topicId, level, evidence }];
    });
    if (calibrations.length) out.prereqCalibrations = calibrations;
  }
  return out;
}
