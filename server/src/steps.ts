import { deriveSteps, LEVEL_NAMES, type Level, type StepDraft } from '@brain/core';
import { and, asc, eq } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';

/**
 * Subtopics (S-126): the steps of about half an hour that a level of a topic
 * is walked in. Until a level has rows of its own, its steps are derived from
 * the level's objectives on the fly; rows are written when the tutor plans the
 * level in a session or a step is marked. A step counts as done when it was
 * marked, or when the topic already stands at that level.
 */

export interface StepView {
  position: number;
  title: string;
  note: string;
  minutes: number;
  done: boolean;
}

export interface LevelSteps {
  level: Level;
  name: string;
  /** derived from the objectives, or planned by the tutor. */
  origin: 'derived' | 'tutor';
  steps: StepView[];
  done: number;
}

export interface StepProgress {
  /** The level being worked toward (the next one), or null when the topic is Mastered. */
  level: Level | null;
  done: number;
  total: number;
  minutesLeft: number;
  /** The step to do next (1-based), when there is one. */
  next: { position: number; title: string } | null;
}

type StepRow = typeof t.topicSteps.$inferSelect;

export class Steps {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  private rows(topicId: string, level: Level) {
    return this.db.select().from(t.topicSteps).where(and(eq(t.topicSteps.topicId, topicId), eq(t.topicSteps.level, level))).orderBy(asc(t.topicSteps.position)).all();
  }

  private levelOf(topicId: string): number {
    return this.store.state().mastery.get(topicId)?.level ?? 0;
  }

  /** One level's steps, stored or derived. `known` are the level's rows when the caller has read them already. */
  level(topicId: string, level: Level, known?: StepRow[]): LevelSteps | null {
    const topic = this.store.index().topicById.get(topicId);
    if (!topic) return null;
    const reached = this.levelOf(topicId) >= level;
    const stored = known ?? this.rows(topicId, level);
    const steps: StepView[] = stored.length
      ? stored.map((r) => ({ position: r.position, title: r.title, note: r.note, minutes: r.minutes, done: reached || r.doneAt !== null }))
      : deriveSteps(topic, level).map((s, i) => ({ position: i + 1, title: s.title, note: s.note, minutes: s.minutes, done: reached }));
    return { level, name: LEVEL_NAMES[level], origin: stored.some((r) => r.origin === 'tutor') ? 'tutor' : 'derived', steps, done: steps.filter((s) => s.done).length };
  }

  /** All three levels of a topic. */
  list(topicId: string): LevelSteps[] | null {
    if (!this.store.index().topicById.has(topicId)) return null;
    return ([1, 2, 3] as const).map((level) => this.level(topicId, level)!);
  }

  /** Where the learner stands on the way to the next level. `known` are all the topic's rows, when already read. */
  progress(topicId: string, known?: StepRow[]): StepProgress | null {
    if (!this.store.index().topicById.has(topicId)) return null;
    const current = this.levelOf(topicId);
    if (current >= 3) return { level: null, done: 0, total: 0, minutesLeft: 0, next: null };
    const next = (current + 1) as Level;
    const toward = this.level(topicId, next, known?.filter((r) => r.level === next))!;
    const open = toward.steps.filter((s) => !s.done);
    return { level: toward.level, done: toward.done, total: toward.steps.length, minutesLeft: open.reduce((n, s) => n + s.minutes, 0), next: open[0] ? { position: open[0].position, title: open[0].title } : null };
  }

  /** Step progress for every topic that has rows (the map and Today show it; other topics have none yet). */
  progressOfStarted(): Record<string, { level: number; done: number; total: number }> {
    const out: Record<string, { level: number; done: number; total: number }> = {};
    // Every row in one read, grouped here: a query per topic made this the slowest part of the map's data.
    const byTopic = new Map<string, StepRow[]>();
    for (const row of this.db.select().from(t.topicSteps).orderBy(asc(t.topicSteps.position)).all()) {
      const rows = byTopic.get(row.topicId);
      if (rows) rows.push(row);
      else byTopic.set(row.topicId, [row]);
    }
    for (const [id, rows] of byTopic) {
      const p = this.progress(id, rows);
      if (p?.level && p.done > 0) out[id] = { level: p.level, done: p.done, total: p.total };
    }
    return out;
  }

  /** Writes a level's derived steps as rows, so marks have something to hold on to. */
  private materialize(topicId: string, level: Level): void {
    if (this.rows(topicId, level).length) return;
    const topic = this.store.index().topicById.get(topicId);
    if (!topic) return;
    const steps = deriveSteps(topic, level);
    this.db.transaction((tx) => {
      steps.forEach((s, i) => tx.insert(t.topicSteps).values({ topicId, level, position: i + 1, title: s.title, note: s.note, minutes: s.minutes, origin: 'derived' }).run());
    });
  }

  /** The tutor's plan for a level replaces the derived steps; steps already done stay done, by count. */
  plan(topicId: string, level: Level, steps: StepDraft[]): boolean {
    if (!this.store.index().topicById.has(topicId) || steps.length === 0) return false;
    const before = this.rows(topicId, level);
    if (before.some((r) => r.origin === 'tutor')) return false;
    const done = before.filter((r) => r.doneAt !== null).length;
    const at = new Date().toISOString();
    this.db.transaction((tx) => {
      tx.delete(t.topicSteps).where(and(eq(t.topicSteps.topicId, topicId), eq(t.topicSteps.level, level))).run();
      steps.forEach((s, i) => tx.insert(t.topicSteps).values({ topicId, level, position: i + 1, title: s.title, note: s.note, minutes: s.minutes, origin: 'tutor', doneAt: i < done ? at : null }).run());
    });
    return true;
  }

  /** Marks one step done or open again. False when there is no such step. */
  setDone(topicId: string, level: Level, position: number, done: boolean): boolean {
    this.materialize(topicId, level);
    const row = this.rows(topicId, level).find((r) => r.position === position);
    if (!row) return false;
    this.db.update(t.topicSteps).set({ doneAt: done ? new Date().toISOString() : null }).where(eq(t.topicSteps.id, row.id)).run();
    return true;
  }

  /** The tutor says the learner has shown step `position` of the level being learned: it and every step before it are done. */
  reached(topicId: string, position: number): StepProgress | null {
    const level = this.progress(topicId)?.level;
    if (!level) return null;
    this.materialize(topicId, level);
    const at = new Date().toISOString();
    for (const row of this.rows(topicId, level)) {
      if (row.position <= position && row.doneAt === null) this.db.update(t.topicSteps).set({ doneAt: at }).where(eq(t.topicSteps.id, row.id)).run();
    }
    return this.progress(topicId);
  }

  /** The lines the tutor reads: the steps toward the next level, with what is done and which one is now. */
  forTutor(topicId: string): string | null {
    const p = this.progress(topicId);
    if (!p?.level) return null;
    const toward = this.level(topicId, p.level)!;
    const lines = toward.steps.map((s) => `${s.position}. ${s.done ? '[done] ' : s.position === p.next?.position ? '[now] ' : ''}${s.title}${s.note ? `: ${s.note}` : ''} (${s.minutes} min)`);
    return `Steps to ${toward.name} (${toward.origin === 'tutor' ? 'your plan' : 'a rough plan from the objectives, not yet yours'}; ${p.done} of ${p.total} done):\n${lines.join('\n')}`;
  }
}
