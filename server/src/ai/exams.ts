import { z } from 'zod';
import type { ChatTutor } from './chat';

/**
 * S-183: the exams a course's material names (a syllabus, a Canvas export, a
 * schedule), each with the course topics it covers and a date when given.
 * One light request; the learner's exams are merged by name, never removed.
 */

export const EXAM_FINDER = `You find the exams in a course's material.
Answer with JSON only: {"exams": [{"title": "Midterm", "date": "YYYY-MM-DD", "scope": "the material's own words, e.g. weeks 1-6", "covers": ["<topic id>"]}]}.
- Every exam, test, midterm or final the material names, in date order. Graded homework and labs are not exams.
- "covers": the ids of the listed course topics that exam covers, from its scope (weeks, units, chapters, "cumulative" = all). Empty when the material does not say.
- "date" only when the material gives the day; leave it out otherwise.
- No exam named: {"exams": []}.`;

const Found = z.object({
  exams: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined),
        scope: z.string().max(240).optional().catch(undefined),
        covers: z.array(z.string()).max(400).default([]),
      }),
    )
    .max(8)
    .default([]),
});
export type FoundExam = { title: string; date: string | null; scope: string; topicIds: string[] };

/**
 * Words that name an exam. "Test" and "final" count only where they read as one ("Test 2", "unit test", "Final
 * exam", a line that begins "Final:"): on their own they are in every handout ("examples", "testing", "the final
 * step"), and every document added to a course went to the model, about ten thousand tokens each, to answer "none".
 */
const NAMES_EXAM = /\b(?:exam(?:ination)?s?|mid-?terms?|finals|quiz(?:zes)?|final (?:exam|test|assessment|paper|retake)|(?:unit|class|written|term|chapter) tests?|tests? \d+)\b|^\s*(?:[-*•]\s*)?(?:final|test)\b\s*[:(–—-]/gim;

/** The start and the end of the line a place is in, when they are near (text read from a PDF can be one long line). */
const lineStart = (text: string, at: number) => (at - text.lastIndexOf('\n', at - 1) <= 200 ? text.lastIndexOf('\n', at - 1) + 1 : at);
const lineEnd = (text: string, at: number) => {
  const end = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
  return end - at <= 200 ? end : at;
};

/**
 * The parts of a material that may name an exam: each mention with the lines around it, in order, joined where they
 * overlap. `null` when nothing names one, so no model is asked. An exam named late in a long syllabus is found too
 * (the first 40,000 characters used to be sent, whatever they held).
 */
export function examPassages(material: string, around = 800, most = 12_000): string | null {
  const spans: [number, number][] = [];
  for (const m of material.matchAll(NAMES_EXAM)) {
    const from = lineStart(material, Math.max(0, m.index - around));
    const to = lineEnd(material, Math.min(material.length, m.index + m[0].length + around));
    const last = spans.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else spans.push([from, to]);
  }
  if (!spans.length) return null;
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

/** `passages`: what `examPassages` kept of the material. */
export async function findExams(chat: ChatTutor, passages: string, topics: { id: string; title: string }[], signal: AbortSignal): Promise<FoundExam[]> {
  const user = `Course topics, in order:\n${topics.map((t, i) => `${i + 1}. ${t.title} (${t.id})`).join('\n')}\n\nMaterial:\n${passages}`;
  const { text } = await chat.complete({ system: EXAM_FINDER, user, tier: 'light', purpose: 'exams', signal });
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return [];
  const parsed = Found.safeParse(JSON.parse(json));
  if (!parsed.success) return [];
  const byTitle = new Map(topics.map((t) => [t.title.toLowerCase(), t.id]));
  const ids = new Set(topics.map((t) => t.id));
  return parsed.data.exams.map((e) => ({
    title: e.title,
    date: e.date ?? null,
    scope: e.scope?.trim() ?? '',
    topicIds: [...new Set(e.covers.map((c) => (ids.has(c) ? c : byTitle.get(c.toLowerCase()))).filter((id): id is string => Boolean(id)))],
  }));
}
