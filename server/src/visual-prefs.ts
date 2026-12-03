import {
  VISUAL_KINDS,
  pickExploration,
  useValue,
  rankVisuals,
  visualGuidance,
  type VisualKind,
  type VisualOverride,
  type VisualRanking,
  type VisualUse,
  type VisualVerdict,
} from '@brain/core';
import { desc, eq, sql } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';
import type { Tutor } from './tutor';

/**
 * A3: the learner's verdicts on visuals and their overrides, and what the
 * tutor reads from them. Verdicts live in `visual_feedback`; overrides in the
 * profile's preferences (`visuals.overrides`), next to the AI settings.
 */
export class VisualPrefs {
  constructor(
    private store: Store,
    private tutor: Tutor,
  ) {}

  private get db() {
    return this.store.db;
  }

  /** Saves (or, with verdict null, clears) one verdict. The key names the visual so a changed mind replaces it. */
  record(input: { kind: VisualKind; verdict: VisualVerdict | null; key?: string; topicId?: string; threadId?: string }): { key: string } {
    const key = input.key ?? `said_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    if (input.verdict === null) {
      this.db.delete(t.visualFeedback).where(eq(t.visualFeedback.key, key)).run();
      return { key };
    }
    const topicId = input.topicId && this.store.index().topicById.has(input.topicId) ? input.topicId : null;
    const domainId = topicId ? (this.store.index().domainOf.get(topicId) ?? null) : null;
    const row = { key, kind: input.kind, verdict: input.verdict, topicId, domainId, threadId: input.threadId ?? null, at: new Date().toISOString() };
    this.db.insert(t.visualFeedback).values(row).onConflictDoUpdate({ target: t.visualFeedback.key, set: row }).run();
    return { key };
  }

  /** Verdicts in one thread, by key, so the app can show what was already said. */
  forThread(threadId: string): Record<string, VisualVerdict> {
    const rows = this.db.select({ key: t.visualFeedback.key, verdict: t.visualFeedback.verdict }).from(t.visualFeedback).where(eq(t.visualFeedback.threadId, threadId)).all();
    return Object.fromEntries(rows.map((r) => [r.key, r.verdict as VisualVerdict]));
  }

  overrides(): Partial<Record<VisualKind, VisualOverride>> {
    const raw = (this.tutor.profile().preferences as { visuals?: { overrides?: Record<string, unknown> } }).visuals?.overrides ?? {};
    const out: Partial<Record<VisualKind, VisualOverride>> = {};
    for (const k of VISUAL_KINDS) if (raw[k] === 'prefer' || raw[k] === 'avoid') out[k] = raw[k];
    return out;
  }

  setOverride(kind: VisualKind, value: VisualOverride | null): Partial<Record<VisualKind, VisualOverride>> {
    const next = { ...this.overrides() };
    if (value) next[kind] = value;
    else delete next[kind];
    this.tutor.updateSettings({ visuals: { overrides: next } } as never);
    return this.overrides();
  }

  private ratings() {
    return this.db.select().from(t.visualFeedback).orderBy(desc(t.visualFeedback.at)).all();
  }

  // ----- A23: what use says, without ratings -----

  /**
   * Adds to one visual's use: `interactions` and `viewMs` are added up (the app
   * reports what happened since its last report); the flags and the answer
   * replace what was there when given.
   */
  signal(input: { key: string; kind: string; topicId?: string | null; threadId?: string | null; messageId?: number | null; interactions?: number; viewMs?: number; followup?: boolean; skipped?: boolean; nextAnswer?: 'right' | 'wrong' }): void {
    const topicId = input.topicId && this.store.index().topicById.has(input.topicId) ? input.topicId : null;
    const domainId = topicId ? (this.store.index().domainOf.get(topicId) ?? null) : null;
    const messageId = input.messageId ?? (Number(input.key.split(':')[0]) || null);
    const at = new Date().toISOString();
    const add = { interactions: Math.max(0, Math.round(input.interactions ?? 0)), viewMs: Math.max(0, Math.round(input.viewMs ?? 0)) };
    this.db
      .insert(t.visualSignals)
      .values({ key: input.key, kind: input.kind, topicId, domainId, threadId: input.threadId ?? null, messageId, ...add, followup: input.followup ?? false, skipped: input.skipped ?? false, nextAnswer: input.nextAnswer ?? null, at })
      .onConflictDoUpdate({
        target: t.visualSignals.key,
        set: {
          interactions: sql`${t.visualSignals.interactions} + ${add.interactions}`,
          viewMs: sql`${t.visualSignals.viewMs} + ${add.viewMs}`,
          ...(input.followup !== undefined ? { followup: input.followup } : {}),
          ...(input.skipped !== undefined ? { skipped: input.skipped } : {}),
          ...(input.nextAnswer ? { nextAnswer: input.nextAnswer } : {}),
          at,
        },
      })
      .run();
  }

  /** One visual's use so far, if any was reported. */
  useOf(key: string) {
    return this.db.select().from(t.visualSignals).where(eq(t.visualSignals.key, key)).get() ?? null;
  }

  private uses(): VisualUse[] {
    return this.db
      .select()
      .from(t.visualSignals)
      .all()
      .map((r) => ({ kind: r.kind, domainId: r.domainId, key: r.key, interactions: r.interactions, viewMs: r.viewMs, followup: r.followup, nextAnswer: (r.nextAnswer as VisualUse['nextAnswer']) ?? null, skipped: r.skipped }));
  }

  ranking(domainId: string | null): VisualRanking {
    return rankVisuals(this.ratings() as Array<{ kind: string; verdict: VisualVerdict; domainId: string | null; key: string }>, { domainId, overrides: this.overrides(), uses: this.uses() });
  }

  /** Domains with ratings or counted use, for Settings. */
  domains(): Array<{ id: string; label: string; rated: number }> {
    const counts = new Map<string, number>();
    for (const r of this.ratings()) if (r.domainId) counts.set(r.domainId, (counts.get(r.domainId) ?? 0) + 1);
    for (const u of this.uses()) if (u.domainId && !counts.has(u.domainId) && useValue(u) !== null) counts.set(u.domainId, 0);
    const byId = this.store.index().domainById;
    return [...counts].map(([id, rated]) => ({ id, label: byId.get(id)?.name ?? id, rated })).sort((a, b) => b.rated - a.rated);
  }

  /** What the tutor reads for a topic: the ranking for its domain in words (empty when nothing is known). */
  guidance(topicId: string): string {
    const domainId = this.store.index().domainOf.get(topicId) ?? null;
    const label = domainId ? this.store.index().domainById.get(domainId)?.name : undefined;
    return visualGuidance(this.ranking(domainId), label);
  }

  /** About one turn in five: a kind to try this time, if one fits the concept. */
  exploration(topicId: string, roll = Math.random()): VisualKind | null {
    const domainId = this.store.index().domainOf.get(topicId) ?? null;
    return pickExploration(this.ranking(domainId), roll);
  }
}
