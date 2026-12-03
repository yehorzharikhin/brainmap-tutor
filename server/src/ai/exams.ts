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

export async function findExams(chat: ChatTutor, material: string, topics: { id: string; title: string }[], signal: AbortSignal): Promise<FoundExam[]> {
  const user = `Course topics, in order:\n${topics.map((t, i) => `${i + 1}. ${t.title} (${t.id})`).join('\n')}\n\nMaterial:\n${material.slice(0, 40_000)}`;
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
