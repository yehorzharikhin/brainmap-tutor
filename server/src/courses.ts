import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';

/** A25: a course as the app and the tutor see it. */
export interface CourseView {
  id: string;
  title: string;
  summary: string;
  topicIds: string[];
  materials: MaterialView[];
  /** S-79: the course's exams, soonest first (undated ones last). */
  exams: ExamView[];
  createdAt: string;
}

/** A document of a course; `examId` when it was added for one exam only. */
export interface MaterialView {
  id: number;
  name: string;
  chars: number;
  examId: string | null;
}

/** An exam inside a course: the course topics it covers, in the order to learn them. */
export interface ExamView {
  id: string;
  title: string;
  /** ISO date (YYYY-MM-DD), when known. */
  date: string | null;
  topicIds: string[];
  /** The scope in the syllabus's own words, when given. */
  scope: string;
  /** How it went, once sat: the learner's words or the grade. */
  result: string | null;
  /** Whether a cheat sheet has been written for it. */
  hasCheatsheet: boolean;
}

export interface ExamInput {
  title: string;
  date?: string | null;
  scope?: string;
  /** Left out: every topic of the course. */
  topicIds?: string[];
  result?: string | null;
}

export interface MaterialExcerpt {
  course: string;
  name: string;
  text: string;
}

/** Characters of material handed to the tutor in one read. */
const READ_CHARS = 6000;
const CHUNK = 1200;

/** Prerequisites first (S-213): a topic comes after the listed topics it builds on; ties keep the given order. */
export function learningOrder(edges: { from: string; to: string; type?: string }[], ids: string[]): string[] {
  const set = new Set(ids);
  const needs = new Map<string, string[]>();
  for (const e of edges) {
    if ((e.type ?? 'prereq') !== 'prereq' || !set.has(e.from) || !set.has(e.to)) continue;
    needs.set(e.to, [...(needs.get(e.to) ?? []), e.from]);
  }
  const out: string[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    if (state.has(id)) return;
    state.set(id, 1);
    for (const before of needs.get(id) ?? []) visit(before);
    state.set(id, 2);
    out.push(id);
  };
  for (const id of ids) visit(id);
  return out;
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#-]{2,}/gu) ?? []);

/** Paragraph-sized pieces of a document, about `CHUNK` characters each. */
function chunks(text: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const para of text.split(/\n\s*\n/)) {
    if (current && current.length + para.length > CHUNK) {
      out.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${para}` : para;
    while (current.length > CHUNK * 2) {
      out.push(current.slice(0, CHUNK));
      current = current.slice(CHUNK);
    }
  }
  if (current.trim()) out.push(current);
  return out;
}

/**
 * Courses (A25): made by applying a course proposal (`MapEditor.apply`),
 * read here. The tutor gets excerpts of a course's materials, the parts that
 * share the most words with what it asks about, never the whole text.
 */
export class Courses {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  list(): CourseView[] {
    const rows = this.db.select().from(t.courses).orderBy(asc(t.courses.createdAt)).all();
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const topics = this.db.select().from(t.courseTopics).where(inArray(t.courseTopics.courseId, ids)).all();
    const materials = this.db.select({ id: t.courseMaterials.id, courseId: t.courseMaterials.courseId, name: t.courseMaterials.name, text: t.courseMaterials.text, examId: t.courseMaterials.examId }).from(t.courseMaterials).where(inArray(t.courseMaterials.courseId, ids)).all();
    const known = new Set(this.store.graph().topics.map((x) => x.id));
    const exams = this.db.select().from(t.courseExams).where(inArray(t.courseExams.courseId, ids)).orderBy(asc(t.courseExams.createdAt)).all();
    const edges = this.store.graph().edges;
    const byDate = (a: { date: string | null }, b: { date: string | null }) => (a.date ?? '9999').localeCompare(b.date ?? '9999');
    return rows.map((r) => {
      const topicIds = topics.filter((x) => x.courseId === r.id && known.has(x.topicId)).map((x) => x.topicId);
      // An exam's topics: in the course's own order, then prerequisites first.
      const place = new Map(topicIds.map((id, i) => [id, i]));
      const ordered = (ids: string[]) => learningOrder(edges, ids.filter((id) => known.has(id)).sort((x, y) => (place.get(x) ?? 1e9) - (place.get(y) ?? 1e9)));
      return {
      id: r.id,
      title: r.title,
      summary: r.summary,
      topicIds,
      materials: materials.filter((m) => m.courseId === r.id).map((m) => ({ id: m.id, name: m.name, chars: m.text.length, examId: m.examId })),
      exams: exams
        .filter((e) => e.courseId === r.id)
        .map((e) => ({ id: e.id, title: e.title, date: e.date, topicIds: ordered(e.topicIds), scope: e.scope, result: e.result ?? null, hasCheatsheet: Boolean(e.cheatsheet) }))
        .sort(byDate),
      createdAt: r.createdAt,
      };
    });
  }

  /** Adds an exam to a course; without topics it covers the whole course. Null when there is no such course. */
  addExam(courseId: string, input: ExamInput): ExamView | null {
    const course = this.list().find((c) => c.id === courseId);
    if (!course) return null;
    const inCourse = new Set(course.topicIds);
    const topicIds = input.topicIds ? input.topicIds.filter((id) => inCourse.has(id)) : course.topicIds;
    const row = { id: randomUUID().slice(0, 8), courseId, title: input.title, date: input.date ?? null, topicIds, scope: input.scope ?? '', createdAt: new Date().toISOString() };
    this.db.insert(t.courseExams).values(row).run();
    return { id: row.id, title: row.title, date: row.date, topicIds, scope: row.scope, result: null, hasCheatsheet: false };
  }

  /**
   * S-183: exams found in new material join the course: a new name is added;
   * a known one gains a date it lacked, and topics when it had none chosen
   * (it covered the whole course). Returns the names added and updated.
   */
  mergeExams(courseId: string, found: { title: string; date: string | null; scope: string; topicIds: string[] }[]): { added: string[]; updated: string[] } {
    const course = this.list().find((c) => c.id === courseId);
    const out = { added: [] as string[], updated: [] as string[] };
    if (!course) return out;
    for (const f of found) {
      const same = course.exams.find((e) => e.title.toLowerCase() === f.title.toLowerCase());
      if (!same) {
        this.addExam(courseId, { title: f.title, date: f.date, scope: f.scope, ...(f.topicIds.length ? { topicIds: f.topicIds } : {}) });
        out.added.push(f.title);
        continue;
      }
      const wholeCourse = same.topicIds.length === course.topicIds.length;
      const patch = { ...(!same.date && f.date ? { date: f.date } : {}), ...(wholeCourse && f.topicIds.length && f.topicIds.length < course.topicIds.length ? { topicIds: f.topicIds } : {}), ...(!same.scope && f.scope ? { scope: f.scope } : {}) };
      if (Object.keys(patch).length && this.updateExam(same.id, patch)) out.updated.push(same.title);
    }
    return out;
  }

  /** Changes an exam's title, date, scope or topics. False when there is no such exam. */
  updateExam(id: string, patch: Partial<ExamInput>): boolean {
    const row = this.db.select().from(t.courseExams).where(eq(t.courseExams.id, id)).get();
    if (!row) return false;
    const inCourse = new Set(this.list().find((c) => c.id === row.courseId)?.topicIds ?? []);
    this.db
      .update(t.courseExams)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.date !== undefined ? { date: patch.date } : {}),
        ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
        ...(patch.result !== undefined ? { result: patch.result?.trim() || null } : {}),
        ...(patch.topicIds ? { topicIds: patch.topicIds.filter((x) => inCourse.has(x)) } : {}),
      })
      .where(eq(t.courseExams.id, id))
      .run();
    return true;
  }

  removeExam(id: string): boolean {
    return this.db.delete(t.courseExams).where(eq(t.courseExams.id, id)).run().changes > 0;
  }

  /** S-141: more material for a course, anytime. Null when there is no such course. */
  addMaterial(courseId: string, name: string, text: string, examId: string | null = null): { name: string; chars: number } | null {
    if (!this.db.select({ id: t.courses.id }).from(t.courses).where(eq(t.courses.id, courseId)).get()) return null;
    const exam = examId && this.db.select({ id: t.courseExams.id }).from(t.courseExams).where(eq(t.courseExams.id, examId)).get() ? examId : null;
    this.db.insert(t.courseMaterials).values({ courseId, name, text, examId: exam, createdAt: new Date().toISOString() }).run();
    return { name, chars: text.length };
  }

  /** S-213: a document taken out of its course. False when there is no such document. */
  removeMaterial(id: number): boolean {
    return this.db.delete(t.courseMaterials).where(eq(t.courseMaterials.id, id)).run().changes > 0;
  }

  /** An exam with its course, or null. */
  exam(id: string): { course: CourseView; exam: ExamView } | null {
    for (const course of this.list()) {
      const exam = course.exams.find((e) => e.id === id);
      if (exam) return { course, exam };
    }
    return null;
  }

  cheatsheet(examId: string): string | null {
    return this.db.select({ text: t.courseExams.cheatsheet }).from(t.courseExams).where(eq(t.courseExams.id, examId)).get()?.text ?? null;
  }

  setCheatsheet(examId: string, text: string): void {
    this.db.update(t.courseExams).set({ cheatsheet: text }).where(eq(t.courseExams.id, examId)).run();
  }

  /** The text of the documents added for one exam (practice papers, a study guide), up to `limit` characters. */
  examMaterials(examId: string, limit = 12_000): string {
    const rows = this.db.select({ name: t.courseMaterials.name, text: t.courseMaterials.text }).from(t.courseMaterials).where(eq(t.courseMaterials.examId, examId)).all();
    let out = '';
    for (const r of rows) {
      if (out.length >= limit) break;
      out += `\n\n## ${r.name}\n${r.text.slice(0, limit - out.length)}`;
    }
    return out.trim();
  }

  /** The courses a topic belongs to. */
  ofTopic(topicId: string): CourseView[] {
    const ids = new Set(this.db.select({ id: t.courseTopics.courseId }).from(t.courseTopics).where(eq(t.courseTopics.topicId, topicId)).all().map((r) => r.id));
    return ids.size ? this.list().filter((c) => ids.has(c.id)) : [];
  }

  /**
   * The parts of the materials that fit `query` best (or the topic's title
   * and summary), up to about 6000 characters, in document order.
   */
  read(input: { courseId?: string; topicId?: string; query?: string }): { courses: { id: string; title: string }[]; excerpts: MaterialExcerpt[] } {
    const courses = input.courseId ? this.list().filter((c) => c.id === input.courseId) : input.topicId ? this.ofTopic(input.topicId) : [];
    if (courses.length === 0) return { courses: [], excerpts: [] };
    const topic = input.topicId ? this.store.graph().topics.find((x) => x.id === input.topicId) : undefined;
    const asked = words([input.query ?? '', topic?.title ?? '', input.query ? '' : (topic?.summary ?? '')].join(' '));
    const pieces: (MaterialExcerpt & { order: number; score: number })[] = [];
    const rows = this.db.select().from(t.courseMaterials).where(inArray(t.courseMaterials.courseId, courses.map((c) => c.id))).orderBy(asc(t.courseMaterials.id)).all();
    let order = 0;
    for (const row of rows) {
      const course = courses.find((c) => c.id === row.courseId)!.title;
      for (const text of chunks(row.text)) {
        let score = 0;
        for (const w of words(text)) if (asked.has(w)) score++;
        pieces.push({ course, name: row.name, text, order: order++, score });
      }
    }
    // Best matches first; with no match at all, the start of each document (the syllabus overview).
    const ranked = pieces.some((p) => p.score > 0) ? [...pieces].sort((a, b) => b.score - a.score || a.order - b.order) : pieces;
    const picked: typeof pieces = [];
    let room = READ_CHARS;
    for (const p of ranked) {
      if (room <= 0) break;
      if (p.score === 0 && picked.length && pieces.some((x) => x.score > 0)) break;
      picked.push({ ...p, text: p.text.slice(0, room) });
      room -= p.text.length;
    }
    picked.sort((a, b) => a.order - b.order);
    return { courses: courses.map((c) => ({ id: c.id, title: c.title })), excerpts: picked.map(({ course, name, text }) => ({ course, name, text })) };
  }
}
