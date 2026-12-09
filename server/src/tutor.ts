import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  cardAfterSession,
  dueReviews,
  calibrationOrder,
  foundationGaps,
  frontier,
  goalPath,
  retrievability,
  LEVEL_NAMES,
  LevelDefSchema,
  ProjectMetaSchema,
  SLUG_RE,
  type EvidenceEvent,
  type Level,
  type MasteryLevel,
  type Profile,
  type SessionPayload,
  type StylePreference,
} from '@brain/core';
import { and, asc, desc, eq, gte, isNull } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import type { BrainConfig } from './config';
import type { Db } from './db/open';
import * as t from './db/schema';
import { EditError, type EditResult, type Editor, type Tx, type UndoExtra } from './edits';
import { planLevels, writeLevels, type LevelSet } from './levels';
import type { Store } from './store';
import { topicView } from './views';

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
/**
 * The part of a note its last session added (from its last `## ` heading on), when the note has more than one part and
 * runs past the excerpt: a shorter one is whole in the excerpt, and its latest part went out twice.
 */
const latestPart = (body: string): { latest?: string } => {
  const at = body.lastIndexOf('\n## ');
  return at > 0 && body.length > 2400 ? { latest: body.slice(at + 1, at + 2401) } : {};
};
/**
 * The calendar day `back` days before `now`, on this computer. By the calendar, not by 24 hours: around a clock change
 * that count named one day twice and skipped the next, so a streak or the week's strip was a day off for an hour.
 */
export const dayBack = (now: Date, back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12).toLocaleDateString('en-CA');

/** Models a tutoring session may run on. Sessions default to Opus. */
export const TUTOR_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export type TutorModel = (typeof TUTOR_MODELS)[number];

export const NewTopicsSchema = z.object({
  topics: z
    .array(
      z.object({
        title: z.string().min(2).max(120),
        clusterId: z.string(),
        summary: z.string().optional(),
        kind: z.enum(['concept', 'skill', 'project']).default('concept'),
        tags: z.array(z.string()).default([]),
        levels: z.array(LevelDefSchema).length(3).optional(),
        prereqs: z.array(z.object({ id: z.string(), requiredLevel: z.number().int().min(1).max(3).optional() })).default([]),
        project: ProjectMetaSchema.optional(),
      }),
    )
    .min(1)
    .max(40),
});
export type NewTopics = z.infer<typeof NewTopicsSchema>;

export const TopicContentSchema = z.object({
  summary: z.string().min(1).optional(),
  tags: z.array(z.string()).optional(),
  levels: z.array(LevelDefSchema).length(3).optional(),
});

export interface SessionDiff {
  topicId: string;
  title: string;
  levelBefore: number;
  levelAfter: number;
  calibrated: Array<{ topicId: string; title: string; level: number }>;
  /** Prerequisites lifted because the verified level implies them. */
  inferred: Array<{ topicId: string; title: string; level: number }>;
  /** Topics that became ready to start because of this session. */
  unlocked: Array<{ topicId: string; title: string }>;
  newTopics: string[];
  misconceptions: number;
  inbox: number;
  preferences: number;
}

interface NoteFile {
  path: string;
  front: Record<string, unknown>;
  body: string;
}

/**
 * Everything the tutor does to learner state: sessions, notes, preferences,
 * inbox, evidence and new topics. Writes go through the editor, so each one
 * can be undone from the toast it produces.
 */
/** Two activity reports further apart than this count as a pause (S-66). */
export const ACTIVE_GAP_MS = 45_000;

/** The silent sessions are looked for every ten seconds; three times that between two looks means the computer slept. */
export const REAP_GAP_MS = 30_000;
/** Active milliseconds as minutes with one decimal, at least a tenth. */
const activeMinutes = (ms: number) => Math.max(0.1, Math.round(ms / 6000) / 10);

/** How long after its start a session left open is shown as in progress (and can be taken up again after a pause). */
export const SESSION_SHOWN_MS = 6 * 3600_000;

/** A session the learner stopped with the stop button: unlike a pause, it is not taken up again or saved later. */
export const stoppedRow = (payload: unknown): boolean => (payload as { stopped?: unknown } | null)?.stopped === true;

/**
 * Ends the sessions left open in a database (or just one), as abandoned; active time measured by the app still counts
 * toward the day. `stopped`: the learner stopped it (the stop button), so it stays unsaved for good (the owner,
 * 2026-12-09). Used by the tutor, at a start for the sessions Brain stopped under (S-331), and on a learner switch for
 * the database a learner comes back to. Returns them.
 */
export function endOpenSessions(db: Db, sessionId?: string, stopped = false): Array<{ id: string; topicId: string }> {
  const open = db
    .select({ id: t.sessions.id, topicId: t.sessions.topicId, activeMs: t.sessions.activeMs, minutes: t.sessions.minutes, payload: t.sessions.payload })
    .from(t.sessions)
    .where(isNull(t.sessions.endedAt))
    .all()
    .filter((r) => !sessionId || r.id === sessionId);
  for (const r of open) {
    db.update(t.sessions)
      .set({
        endedAt: new Date().toISOString(),
        result: 'abandoned',
        // A session taken up again keeps what it counted before its pause until more is measured.
        ...(r.activeMs > 0 ? { minutes: Math.max(r.minutes ?? 0, activeMinutes(r.activeMs)) } : {}),
        ...(stopped ? { payload: { ...(r.payload ?? {}), stopped: true } } : {}),
      })
      .where(eq(t.sessions.id, r.id))
      .run();
  }
  return open.map(({ id, topicId }) => ({ id, topicId }));
}

/** Sessions with the learner's feedback since the last /tune before it is suggested (S-84). */
export const TUNE_AFTER = 5;

export class Tutor {
  constructor(
    private readonly store: Store,
    private readonly editor: Editor,
    private readonly config: BrainConfig,
  ) {}

  private get db() {
    return this.store.db;
  }

  private readyIds(): Set<string> {
    return new Set(frontier(this.store.ctx()).map((i) => i.topicId));
  }

  private titleOf(id: string): string {
    return this.store.index().topicById.get(id)?.title ?? id;
  }

  // ----- profile and preferences -----

  profile(): Profile {
    return this.store.state().profile;
  }

  private writeProfile(tx: Tx, profile: Profile): void {
    tx.insert(t.profile).values({ id: 1, data: profile }).onConflictDoUpdate({ target: t.profile.id, set: { data: profile } }).run();
  }

  private withPreferences(profile: Profile, texts: string[], source: StylePreference['source']): { profile: Profile; added: number } {
    const known = new Set(profile.learnedPreferences.map((p) => p.text.trim().toLowerCase()));
    const fresh = texts
      .map((x) => x.trim())
      .filter((x) => x.length > 0 && !known.has(x.toLowerCase()))
      .map((text): StylePreference => ({ id: newId('pref'), text, source, createdAt: new Date().toISOString(), active: true }));
    return { profile: { ...profile, learnedPreferences: [...profile.learnedPreferences, ...fresh] }, added: fresh.length };
  }

  /** Saves something learned about how the learner learns; later sessions start with it. */
  addPreference(text: string, source: StylePreference['source'] = 'feedback'): StylePreference | null {
    const { profile, added } = this.withPreferences(this.profile(), [text], source);
    if (added === 0) return null;
    this.db.transaction((tx) => this.writeProfile(tx, profile));
    this.store.invalidate('state');
    return profile.learnedPreferences.at(-1)!;
  }

  updatePreference(id: string, patch: { text?: string; active?: boolean }): boolean {
    const profile = this.profile();
    if (!profile.learnedPreferences.some((p) => p.id === id)) return false;
    const next = {
      ...profile,
      learnedPreferences: profile.learnedPreferences.map((p) =>
        p.id === id ? { ...p, ...(patch.text?.trim() ? { text: patch.text.trim() } : {}), ...(patch.active !== undefined ? { active: patch.active } : {}) } : p,
      ),
    };
    this.db.transaction((tx) => this.writeProfile(tx, next));
    this.store.invalidate('state');
    return true;
  }

  removePreference(id: string): boolean {
    const profile = this.profile();
    const next = { ...profile, learnedPreferences: profile.learnedPreferences.filter((p) => p.id !== id) };
    if (next.learnedPreferences.length === profile.learnedPreferences.length) return false;
    this.db.transaction((tx) => this.writeProfile(tx, next));
    this.store.invalidate('state');
    return true;
  }

  /** Settings changed in the app: the model sessions run on and the terminal they open in. */
  settings(): { tutorModel: TutorModel; terminal: string } {
    const raw = this.profile().preferences as { tutorModel?: unknown; terminal?: unknown };
    const tutorModel = TUTOR_MODELS.find((m) => m === raw.tutorModel) ?? 'opus';
    return { tutorModel, terminal: typeof raw.terminal === 'string' ? raw.terminal : '' };
  }

  updateSettings(patch: { tutorModel?: TutorModel; terminal?: string }): void {
    const profile = this.profile();
    const next = { ...profile, preferences: { ...profile.preferences, ...patch } };
    this.db.transaction((tx) => this.writeProfile(tx, next));
    this.store.invalidate('state');
  }

  /** The daily goal in minutes of learning (the profile's own field; Today measures against it). */
  setDailyGoal(minutes: number): void {
    const next = { ...this.profile(), dailyXpGoal: minutes };
    this.db.transaction((tx) => this.writeProfile(tx, next));
    this.store.invalidate('state');
  }

  /** One named record of app settings kept with the learner (`profile.preferences.<key>`): it travels with exports and backups. */
  appSetting(key: string): unknown {
    return (this.profile().preferences as Record<string, unknown>)[key];
  }

  setAppSetting(key: string, value: unknown): void {
    const profile = this.profile();
    const next = { ...profile, preferences: { ...profile.preferences, [key]: value } };
    this.db.transaction((tx) => this.writeProfile(tx, next));
    this.store.invalidate('state');
  }

  // ----- inbox -----

  addInbox(text: string, topicGuess?: string, source: 'session' | 'capture' = 'capture'): string {
    const id = newId('inbox');
    this.db.insert(t.inboxItems).values({ id, text, source, topicGuess: topicGuess ?? null, createdAt: new Date().toISOString(), status: 'open' }).run();
    return id;
  }

  inbox() {
    return this.db.select().from(t.inboxItems).where(eq(t.inboxItems.status, 'open')).orderBy(desc(t.inboxItems.createdAt)).all();
  }

  // ----- notes -----

  private notePath(topicId: string): string {
    return join(this.config.vaultDir, 'topics', `${topicId}.md`);
  }

  readNote(topicId: string): NoteFile | null {
    // The id comes from the address: only a topic's own kind of name is looked up, so nothing leads out of the notes.
    if (!SLUG_RE.test(topicId)) return null;
    const path = this.notePath(topicId);
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, 'utf8');
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
    if (!match) return { path, front: {}, body: raw.trim() };
    let front: Record<string, unknown> = {};
    try {
      front = (parse(match[1]!) as Record<string, unknown>) ?? {};
    } catch {
      // A hand-edited frontmatter that no longer parses is kept as body text only.
    }
    return { path, front, body: match[2]!.trim() };
  }

  /**
   * Writes a topic's note in the vault. The frontmatter mirrors the topic's
   * key fields for Obsidian and carries `public: false` unless the learner
   * changed it.
   */
  saveNote(topicId: string, markdown: string, mode: 'append' | 'replace' = 'append'): EditResult {
    const topic = this.editor.topic(topicId);
    const path = this.notePath(topicId);
    const before = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const result = this.editor.run(`Note saved for ${topic.title}`, [], () => ({ topicIds: [topicId], extra: { notes: [{ path, before }] } }));
    this.writeNote(topicId, markdown, mode);
    return result;
  }

  /** Writes a topic's note file, its front matter from the topic as it is now (after an edit: the level it reached). */
  private writeNote(topicId: string, markdown: string, mode: 'append' | 'replace'): void {
    const topic = this.editor.topic(topicId);
    const path = this.notePath(topicId);
    const existing = this.readNote(topicId);
    const ctx = this.store.ctx();
    const cluster = ctx.index.clusterById.get(topic.clusterId);
    const mastery = ctx.state.mastery.get(topicId);
    const front = {
      ...existing?.front,
      id: topicId,
      title: topic.title,
      domain: cluster ? (ctx.index.domainById.get(cluster.domainId)?.name ?? '') : '',
      cluster: cluster?.name ?? '',
      level: mastery?.level ?? 0,
      evidence: mastery?.evidence ?? 'estimated',
      updated: new Date().toLocaleDateString('en-CA'),
      public: existing?.front.public === true,
    };
    const body = mode === 'replace' || !existing?.body ? markdown.trim() : `${existing.body}\n\n${markdown.trim()}`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `---\n${stringify(front)}---\n\n${body}\n`);
  }

  // ----- sessions -----

  /** When each open session last said it was alive (sent by the tutor's connection every few seconds). */
  private beats = new Map<string, number>();

  /** The tutor's connection reports that its session is still running. */
  beat(sessionId: string): boolean {
    const row = this.db.select({ id: t.sessions.id }).from(t.sessions).where(and(eq(t.sessions.id, sessionId), isNull(t.sessions.endedAt))).get();
    if (row) this.beats.set(sessionId, Date.now());
    return Boolean(row);
  }

  /** When the app last said the learner was active in each open session (S-66). */
  private lastActive = new Map<string, number>();

  /**
   * The app reports every few seconds whether the learner is there: the tab
   * visible and recent input, or the tutor answering. Only the time between
   * two "active" reports close together is counted; a gap or an idle report
   * counts nothing. Returns the active time so far.
   */
  activity(sessionId: string, active: boolean, now = Date.now()): { open: boolean; activeMs: number } {
    const row = this.db.select({ activeMs: t.sessions.activeMs }).from(t.sessions).where(and(eq(t.sessions.id, sessionId), isNull(t.sessions.endedAt))).get();
    if (!row) {
      this.lastActive.delete(sessionId);
      return { open: false, activeMs: 0 };
    }
    const prev = this.lastActive.get(sessionId);
    let activeMs = row.activeMs;
    if (active && prev !== undefined && now - prev <= ACTIVE_GAP_MS && now > prev) {
      activeMs += now - prev;
      this.db.update(t.sessions).set({ activeMs }).where(eq(t.sessions.id, sessionId)).run();
    }
    if (active) this.lastActive.set(sessionId, now);
    else this.lastActive.delete(sessionId);
    return { open: true, activeMs };
  }

  /**
   * Ends a session that will not be recorded now: the terminal was closed, the app's half hour passed, or the learner
   * stopped it (`stopped`: for good). Without an id, whatever is open is ended. Active time measured by the app still
   * counts toward the day. Returns the sessions ended.
   */
  closeSession(sessionId?: string, stopped = false): Array<{ id: string; topicId: string }> {
    const ended = endOpenSessions(this.db, sessionId, stopped);
    for (const { id } of ended) {
      this.beats.delete(id);
      this.lastActive.delete(id);
    }
    return ended;
  }

  /** When the silent sessions were last looked for. */
  private lastReap = 0;

  /**
   * Sessions that were reporting in and have gone silent: their terminal is gone. Ends them; returns how many.
   * Called every ten seconds. A much longer gap since the last call means the computer slept (or the process stood
   * still): nobody could report in meanwhile, so nobody is judged on waking and every session gets its time again.
   * (On waking, this and the sessions' own reports come due together; when this ran first, the session was ended.)
   */
  reapSilent(silentMs = 40_000, now = Date.now()): number {
    const slept = this.lastReap > 0 && now - this.lastReap > REAP_GAP_MS;
    this.lastReap = now;
    if (slept) {
      for (const id of this.beats.keys()) this.beats.set(id, now);
      return 0;
    }
    let ended = 0;
    for (const [id, at] of this.beats) {
      if (now - at > silentMs) ended += this.closeSession(id).length || (this.beats.delete(id), 0);
    }
    return ended;
  }

  /** The session in progress, if one was started in the last six hours and not finished. */
  openSession() {
    const since = new Date(Date.now() - SESSION_SHOWN_MS).toISOString();
    const row = this.db
      .select()
      .from(t.sessions)
      .where(and(isNull(t.sessions.endedAt), gte(t.sessions.startedAt, since)))
      .orderBy(desc(t.sessions.startedAt))
      .get();
    return row ? { id: row.id, topicId: row.topicId, title: this.titleOf(row.topicId), type: row.type, startedAt: row.startedAt, activeMs: row.activeMs } : null;
  }

  /**
   * The learner goes on in a topic's chat, or ends its session there. A session that was closed without a result (a
   * half-hour pause) is taken up again, so that End still lands on the session the learner was in, with the time the
   * app measured, instead of adding a second line beside it: the topic's newest session, begun at or after `since`
   * (when the chat's session began) and within the six hours a session is shown as in progress. Past that (the chat's
   * session began yesterday, or another session came in between) a learner's message begins a new session of the
   * chat's kind (`begin`), so the time they spend now counts toward today (S-329: it was lost, and End saved a line of
   * 0 minutes); End alone begins nothing. Nothing changes while a session is in progress; sessions left open longer
   * than six hours (shown nowhere) are closed first, with the time they counted. True when a session was taken up or
   * begun.
   */
  resumeSession(topicId: string, since: string, begin?: { type: string; targetLevel?: number }): boolean {
    const shown = Date.now() - SESSION_SHOWN_MS;
    const open = this.db.select({ id: t.sessions.id, startedAt: t.sessions.startedAt }).from(t.sessions).where(isNull(t.sessions.endedAt)).all();
    if (open.some((r) => Date.parse(r.startedAt) >= shown)) return false;
    const last = this.db.select().from(t.sessions).where(eq(t.sessions.topicId, topicId)).orderBy(desc(t.sessions.startedAt)).limit(1).get();
    // A stop is final (the owner, 2026-12-09): only a pause is taken up again.
    const paused = last && last.result === 'abandoned' && !stoppedRow(last.payload) && last.startedAt >= since && Date.parse(last.startedAt) >= shown;
    if (!paused && !begin) return false;
    for (const r of open) this.closeSession(r.id);
    if (!paused) {
      this.startSession(topicId, begin!.type, begin!.targetLevel);
      return true;
    }
    // Its counted minutes stay while it is open again (cleared, Today and the streak dropped until it closed); a
    // close or a record writes the larger total from the active time.
    this.db.update(t.sessions).set({ endedAt: null, result: null, minutes: last.minutes ?? 0 }).where(eq(t.sessions.id, last.id)).run();
    return true;
  }

  startSession(topicId: string, type: string, targetLevel?: number) {
    const topic = this.editor.topic(topicId);
    // One session at a time: starting another closes whatever was left open.
    this.closeSession();
    const id = newId('ses');
    const level = this.store.ctx().level(topicId);
    this.db
      .insert(t.sessions)
      .values({ id, topicId, type, startedAt: new Date().toISOString(), levelBefore: level, payload: targetLevel ? { targetLevel } : null })
      .run();
    return { sessionId: id, topicId, title: topic.title, type, levelBefore: level };
  }

  /**
   * Applies a finished session in one undoable step and says what changed. `note`: the part the session adds to the
   * topic's note, saved in the same step, so the result's one Undo takes back both (a note saved after it put its own
   * toast over the result's, and its Undo took back only the note).
   */
  record(payload: SessionPayload, note?: string): EditResult & { diff: SessionDiff } {
    const topic = this.editor.topic(payload.topicId);
    const notePath = note?.trim() ? this.notePath(payload.topicId) : null;
    const noteBefore = notePath && existsSync(notePath) ? readFileSync(notePath, 'utf8') : null;
    for (const c of payload.prereqCalibrations) this.editor.topic(c.topicId);
    const readyBefore = this.readyIds();
    const ctx = this.store.ctx();
    const levelBefore = ctx.level(payload.topicId);
    // A session that showed nothing leaves the level, how it is known and its memory card as they were: ending one
    // must not turn a guess into a checked level.
    const untested = payload.untested === true;
    const levelAfter = untested ? levelBefore : payload.levelAfter;
    const clusters = ctx.index.clusterById;
    const now = new Date();
    const diff: SessionDiff = {
      topicId: topic.id,
      title: topic.title,
      levelBefore,
      levelAfter,
      calibrated: [],
      inferred: [],
      unlocked: [],
      newTopics: [],
      misconceptions: payload.misconceptions.length,
      inbox: payload.inbox.length,
      preferences: 0,
    };

    const label =
      levelAfter !== levelBefore
        ? // A result below the level held says why (R2 friction 26): the session is what was shown, the earlier level was not.
          levelAfter < levelBefore
          ? `${topic.title}: ${LEVEL_NAMES[levelAfter]} for now. This session showed ${LEVEL_NAMES[levelAfter]}, not yet ${LEVEL_NAMES[levelBefore]}`
          : `${topic.title}: ${LEVEL_NAMES[levelBefore]} to ${LEVEL_NAMES[levelAfter]}`
        : `${topic.title}: session recorded`;
    // The session's own level is verified by the mastery gate; its memory card follows the rating.
    const own: LevelSet = {
      topicId: payload.topicId,
      level: levelAfter,
      evidence: 'verified',
      card: cardAfterSession({ levelBefore, levelAfter, card: ctx.state.mastery.get(payload.topicId)?.fsrs ?? null, rating: payload.fsrsRating }, now),
    };
    const sets: LevelSet[] = [...payload.prereqCalibrations.filter((c) => c.topicId !== payload.topicId).map((c) => ({ topicId: c.topicId, level: c.level, evidence: c.evidence })), ...(untested ? [] : [own])];
    const plan = planLevels(ctx, sets, now);
    const affected = plan.affected;
    diff.inferred = plan.inferred.map((c) => ({ topicId: c.topicId, title: this.titleOf(c.topicId), level: c.level }));

    const result = this.editor.run(label, affected, (tx) => {
      const extra: UndoExtra = { sessions: [], sessionsKept: [], misconceptions: [], resolved: [], inbox: [], profileBefore: this.profile(), ...(notePath ? { notes: [{ path: notePath, before: noteBefore }] } : {}) };
      const created: string[] = [];
      const iso = now.toISOString();

      // The session row: finish the open one for this topic, or add a complete one.
      const open = tx
        .select()
        .from(t.sessions)
        .where(and(eq(t.sessions.topicId, payload.topicId), isNull(t.sessions.endedAt)))
        .orderBy(desc(t.sessions.startedAt))
        .get();
      const elapsed = open ? Math.max(1, Math.round((now.getTime() - Date.parse(open.startedAt)) / 60000)) : 0;
      // Time the app saw the learner active wins (S-66); then the tutor's own count; then what the row already counted
      // (a session taken up again: the wall clock would add its pause); then the wall clock (terminal sessions).
      const minutes = open && open.activeMs > 0 ? activeMinutes(open.activeMs) : payload.minutes > 0 ? payload.minutes : (open?.minutes ?? elapsed);
      const fields = {
        type: payload.type,
        endedAt: iso,
        minutes,
        levelBefore,
        // No level was shown, so the session's line carries none.
        levelAfter: untested ? null : levelAfter,
        // Nor a rating: the tuning data reads it as how recall went.
        result: untested ? null : (payload.fsrsRating ?? null),
        summary: payload.summary,
        payload: payload as unknown as Record<string, unknown>,
      };
      if (open) {
        tx.update(t.sessions).set(fields).where(eq(t.sessions.id, open.id)).run();
        // Undoing the result takes back the level and the write-up, not the time studied (the owner, 2026-12-09: it
        // took the minutes out of the day and the streak): the session goes back to closed without a result, so End
        // can save it again. A line of its own (a pasted result, a terminal's) goes with its result, as before.
        extra.sessionsKept!.push({ id: open.id, type: open.type, levelBefore: open.levelBefore, payload: open.payload ?? null });
      } else {
        const id = newId('ses');
        tx.insert(t.sessions)
          .values({ id, topicId: payload.topicId, startedAt: new Date(now.getTime() - minutes * 60000).toISOString(), ...fields })
          .run();
        extra.sessions!.push(id);
      }

      writeLevels(tx, plan, iso);
      for (const c of payload.prereqCalibrations) {
        if (c.topicId !== payload.topicId) diff.calibrated.push({ topicId: c.topicId, title: this.titleOf(c.topicId), level: c.level });
      }

      for (const text of payload.misconceptions) {
        const id = newId('mis');
        tx.insert(t.misconceptions).values({ id, topicId: payload.topicId, text, createdAt: iso }).run();
        extra.misconceptions!.push(id);
      }
      if (payload.resolvedMisconceptions.length > 0) {
        // Word for word, but for the case, the spacing and a last full stop: a text copied without its "." stayed open for good.
        const same = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[\s.;]+$/, '');
        const wanted = new Set(payload.resolvedMisconceptions.map(same));
        const unresolved = tx
          .select()
          .from(t.misconceptions)
          .where(and(eq(t.misconceptions.topicId, payload.topicId), isNull(t.misconceptions.resolvedAt)))
          .all();
        for (const m of unresolved) {
          if (!wanted.has(same(m.text)) && !wanted.has(m.id)) continue;
          tx.update(t.misconceptions).set({ resolvedAt: iso }).where(eq(t.misconceptions.id, m.id)).run();
          extra.resolved!.push(m.id);
        }
      }

      const addInbox = (text: string) => {
        const id = newId('inbox');
        tx.insert(t.inboxItems).values({ id, text, source: 'session', topicGuess: payload.topicId, createdAt: iso, status: 'open' }).run();
        extra.inbox!.push(id);
      };
      payload.inbox.forEach(addInbox);

      // Topics the tutor suggests are added as drafts; an unknown cluster parks the idea in the inbox.
      const taken = new Set<string>();
      for (const suggestion of payload.newTopics) {
        const cluster = clusters.get(suggestion.cluster) ?? [...clusters.values()].find((c) => c.name.toLowerCase() === suggestion.cluster.toLowerCase());
        const prereqs = suggestion.prereqs.filter((p) => ctx.index.topicById.has(p.id));
        if (!cluster) {
          addInbox(`Suggested topic: ${suggestion.title} (in ${suggestion.cluster})`);
          continue;
        }
        const id = this.editor.uniqueId(tx, suggestion.title, taken);
        this.editor.insertTopic(tx, id, suggestion.title, { clusterId: cluster.id });
        tx.update(t.topics).set({ createdBy: 'tutor' }).where(eq(t.topics.id, id)).run();
        for (const p of prereqs) {
          const pairs: Array<[number, number]> = p.requiredLevel ? [[p.requiredLevel, 1]] : [[1, 1], [2, 2]];
          for (const [required, target] of pairs) {
            tx.insert(t.edges).values({ fromId: p.id, toId: id, type: 'prereq', requiredLevel: required, targetLevel: target, createdBy: 'tutor' }).onConflictDoNothing().run();
          }
        }
        tx.insert(t.mastery).values({ topicId: id, level: 0, evidence: 'estimated', confidence: 0.5, fsrs: null, updatedAt: iso }).run();
        created.push(id);
        diff.newTopics.push(suggestion.title);
      }

      // What was learned about the learner, and what they said worked.
      const notes = this.withPreferences(this.profile(), payload.styleNotes, 'session');
      const rated = this.withPreferences(notes.profile, payload.rating ? [payload.rating] : [], 'rating');
      diff.preferences = notes.added + rated.added;
      if (diff.preferences > 0) this.writeProfile(tx, rated.profile);

      return { created, topicIds: [...new Set([payload.topicId, ...payload.prereqCalibrations.map((c) => c.topicId), ...plan.inferred.map((c) => c.topicId)])], extra };
    });
    // After the levels are written, so the note's front matter shows the level the session reached.
    if (note?.trim()) this.writeNote(payload.topicId, note, 'append');

    const readyAfter = this.readyIds();
    diff.unlocked = [...readyAfter]
      .filter((id) => !readyBefore.has(id) && id !== payload.topicId)
      .map((id) => ({ topicId: id, title: this.titleOf(id) }));
    return { ...result, diff };
  }

  // ----- evidence from outside (A6) -----

  /**
   * Takes evidence events. Those that name topics and levels raise mastery as
   * verified (never lower it); the rest wait in the inbox to be mapped.
   */
  ingestEvidence(events: EvidenceEvent[]): EditResult & { applied: Array<{ topicId: string; title: string; from: number; to: number; url: string }>; parked: number } {
    const ctx = this.store.ctx();
    const applied: Array<{ topicId: string; title: string; from: number; to: number; url: string }> = [];
    const parked: EvidenceEvent[] = [];
    for (const event of events) {
      const known = event.levelsSuggested.filter((s) => ctx.index.topicById.has(s.topicId));
      if (known.length === 0) {
        parked.push(event);
        continue;
      }
      for (const s of known) {
        const from = ctx.level(s.topicId);
        if (s.level > from) applied.push({ topicId: s.topicId, title: this.titleOf(s.topicId), from, to: s.level, url: event.url });
      }
    }
    const best = new Map<string, number>();
    for (const a of applied) best.set(a.topicId, Math.max(best.get(a.topicId) ?? 0, a.to));

    const now = new Date();
    const plan = planLevels(
      ctx,
      [...best].map(([topicId, level]) => ({ topicId, level: level as MasteryLevel, evidence: 'verified' as const })),
      now,
    );
    const label = applied.length > 0 ? `Evidence applied to ${best.size} ${best.size === 1 ? 'topic' : 'topics'}` : 'Evidence received';
    const result = this.editor.run(label, plan.affected, (tx) => {
      const iso = now.toISOString();
      const extra: UndoExtra = { inbox: [] };
      writeLevels(tx, plan, iso);
      for (const event of parked) {
        const id = newId('inbox');
        tx.insert(t.inboxItems)
          .values({ id, text: `Evidence to map: ${event.title} (${event.kind}, ${event.repo || event.source}) ${event.url}`, source: 'capture', topicGuess: event.topics[0] ?? null, createdAt: iso, status: 'open' })
          .run();
        extra.inbox!.push(id);
      }
      return { topicIds: [...best.keys()], extra };
    });
    return { ...result, applied, parked: parked.length };
  }

  // ----- topics written by the tutor -----

  addTopics(input: NewTopics): EditResult {
    const index = this.store.index();
    for (const topic of input.topics) {
      if (!index.clusterById.has(topic.clusterId)) throw new EditError(`There is no cluster "${topic.clusterId}".`);
    }
    return this.editor.run(`Added ${input.topics.length} ${input.topics.length === 1 ? 'topic' : 'topics'}`, [], (tx) => {
      const taken = new Set<string>();
      const created: string[] = [];
      const titleToId = new Map<string, string>();
      const iso = new Date().toISOString();
      for (const topic of input.topics) {
        const id = this.editor.uniqueId(tx, topic.title, taken);
        titleToId.set(topic.title, id);
        this.editor.insertTopic(tx, id, topic.title, { clusterId: topic.clusterId, kind: topic.kind });
        tx.update(t.topics)
          .set({
            createdBy: 'expand',
            ...(topic.summary ? { summary: topic.summary } : {}),
            ...(topic.levels ? { levels: topic.levels, tags: topic.tags } : { tags: [...new Set([...topic.tags, 'draft'])] }),
            ...(topic.project ? { project: topic.project, kind: 'project' as const } : {}),
          })
          .where(eq(t.topics.id, id))
          .run();
        tx.insert(t.mastery).values({ topicId: id, level: 0, evidence: 'estimated', confidence: 0.5, fsrs: null, updatedAt: iso }).run();
        created.push(id);
      }
      // Prerequisites may point at existing topics or at others in the same batch, by id or title.
      input.topics.forEach((topic, i) => {
        for (const p of topic.prereqs) {
          const from = titleToId.get(p.id) ?? p.id;
          if (!index.topicById.has(from) && !created.includes(from)) throw new EditError(`"${topic.title}" builds on "${p.id}", which does not exist.`);
          const pairs: Array<[number, number]> = p.requiredLevel ? [[p.requiredLevel, 1]] : [[1, 1], [2, 2]];
          for (const [required, target] of pairs) {
            tx.insert(t.edges).values({ fromId: from, toId: created[i]!, type: 'prereq', requiredLevel: required, targetLevel: target, createdBy: 'expand' }).onConflictDoNothing().run();
          }
        }
      });
      return { created, topicIds: created };
    });
  }

  /** Replaces a topic's summary and level definitions, e.g. when the tutor fleshes out a draft. */
  updateTopicContent(topicId: string, content: z.infer<typeof TopicContentSchema>): EditResult {
    const topic = this.editor.topic(topicId);
    return this.editor.run(`${topic.title} updated`, [topicId], (tx) => {
      const tags = (content.tags ?? topic.tags).filter((tag) => !(content.levels && tag === 'draft'));
      tx.update(t.topics)
        .set({ ...(content.summary ? { summary: content.summary } : {}), ...(content.levels ? { levels: content.levels } : {}), tags, edited: true })
        .where(eq(t.topics.id, topicId))
        .run();
      return {};
    });
  }

  // ----- reading -----

  /** Everything the tutor needs to teach one topic. */
  context(topicId: string) {
    const view = topicView(this.store, topicId);
    if (!view) return null;
    const profile = this.profile();
    const note = this.readNote(topicId);
    const sessions = this.db.select().from(t.sessions).where(eq(t.sessions.topicId, topicId)).orderBy(desc(t.sessions.startedAt)).limit(5).all();
    const misconceptions = this.db.select().from(t.misconceptions).where(eq(t.misconceptions.topicId, topicId)).orderBy(asc(t.misconceptions.createdAt)).all();
    return {
      ...view,
      // Prerequisites whose level is only a guess: worth a quick retrieval check first.
      estimatedPrereqs: view.prereqs.filter((p) => this.store.state().mastery.get(p.topicId)?.evidence === 'estimated').map((p) => p.topicId),
      misconceptions: misconceptions.map((m) => ({ id: m.id, text: m.text, resolved: m.resolvedAt !== null })),
      timeSpentMin: this.timeSpentMin(topicId),
      recentSessions: sessions.map((s) => ({ type: s.type, date: dayOf(s.startedAt), minutes: s.minutes, levelAfter: s.levelAfter, rating: s.result, summary: s.summary })),
      // `latest`: the part the last session added (a note grows by one per session; the excerpt is its beginning).
      note: note ? { excerpt: note.body.slice(0, 2400), ...latestPart(note.body), path: note.path } : null,
      resources: this.db.select().from(t.resources).where(eq(t.resources.topicId, topicId)).all(),
      visuals: this.db.select({ id: t.visuals.id, type: t.visuals.type, title: t.visuals.title }).from(t.visuals).where(eq(t.visuals.topicId, topicId)).all(),
      learner: {
        learningStyle: profile.learningStyle,
        preferences: profile.learnedPreferences.filter((p) => p.active).map((p) => p.text),
        background: profile.preferences,
      },
    };
  }

  /** S-323: minutes spent on a topic in all: each session's minutes, an open one's active time so far; one decimal. */
  timeSpentMin(topicId: string): number {
    const rows = this.db.select({ minutes: t.sessions.minutes, activeMs: t.sessions.activeMs, endedAt: t.sessions.endedAt }).from(t.sessions).where(eq(t.sessions.topicId, topicId)).all();
    const total = rows.reduce((sum, r) => sum + (r.endedAt === null ? r.activeMs / 60000 : (r.minutes ?? 0)), 0);
    return Math.round(total * 10) / 10;
  }

  search(query: string, limit = 12) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const ctx = this.store.ctx();
    return ctx.index.graph.topics
      .map((topic) => {
        const title = topic.title.toLowerCase();
        const cluster = ctx.index.clusterById.get(topic.clusterId)?.name.toLowerCase() ?? '';
        let score = 0;
        for (const w of words) {
          if (topic.id === w || title === w) score += 6;
          else if (title.includes(w) || topic.id.includes(w)) score += 3;
          else if (topic.tags.some((tag) => tag.includes(w)) || cluster.includes(w)) score += 1.5;
          else if (topic.summary.toLowerCase().includes(w)) score += 0.5;
          else score -= 2;
        }
        return { topic, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ topic }) => ({
        id: topic.id,
        title: topic.title,
        cluster: ctx.index.clusterById.get(topic.clusterId)?.name ?? '',
        level: ctx.level(topic.id),
        summary: topic.summary,
      }));
  }

  goalPathView(goalId: string) {
    const ctx = this.store.ctx();
    const goal = ctx.state.goals.find((g) => g.id === goalId);
    if (!goal) return null;
    const path = goalPath(ctx, goal);
    return {
      goal: { id: goal.id, title: goal.title, priority: goal.priority },
      hoursRemaining: Number(path.hoursRemaining.toFixed(1)),
      progress: Number(path.progress.toFixed(3)),
      steps: path.steps.map((s) => ({ ...s, hours: Number(s.hours.toFixed(1)), title: this.titleOf(s.topicId) })),
    };
  }

  /** Topics whose memory has slipped, most forgotten first, with why each still matters. */
  reviews(limit = 50) {
    const ctx = this.store.ctx();
    const state = (r: number) => (r >= 0.75 ? 'due' : r >= 0.4 ? 'rusty' : 'faded');
    return dueReviews(ctx)
      .slice(0, limit)
      .map((item) => {
        const topic = ctx.index.topicById.get(item.topicId)!;
        const domainId = ctx.index.domainOf.get(item.topicId) ?? '';
        return {
          topicId: item.topicId,
          title: topic.title,
          clusterName: ctx.index.clusterById.get(topic.clusterId)?.name ?? '',
          domainId,
          level: ctx.level(item.topicId),
          recall: Number(item.retrievability.toFixed(3)),
          overdueDays: Math.round(item.overdueDays),
          state: state(item.retrievability),
          // Something that needs this level right now makes the review more urgent.
          holdsBack: (ctx.index.prereqsFrom.get(item.topicId) ?? []).filter((e) => ctx.eff(e.from) < (e.requiredLevel ?? 1) && ctx.level(e.from) >= (e.requiredLevel ?? 1)).length,
        };
      });
  }

  /** A cluster's topics in the order to check them, for the self-rating sheet and for `/calibrate`. */
  calibration(target: string, withQuestions = false) {
    const ctx = this.store.ctx();
    // A topic id stands for its cluster.
    const cluster = ctx.index.clusterById.get(target) ?? ctx.index.clusterById.get(ctx.index.topicById.get(target)?.clusterId ?? '');
    if (!cluster) return null;
    const rows = calibrationOrder(ctx, cluster.id).map((row) => {
      const topic = ctx.index.topicById.get(row.topicId)!;
      return {
        ...row,
        title: topic.title,
        summary: topic.summary,
        tier: topic.tier,
        ...(withQuestions ? { checkQuestions: topic.levels.map((l) => l.checkQuestions) } : {}),
      };
    });
    return {
      cluster: { id: cluster.id, name: cluster.name, domainId: cluster.domainId, domainName: ctx.index.domainById.get(cluster.domainId)?.name ?? '' },
      focus: ctx.index.topicById.has(target) ? target : null,
      unchecked: rows.filter((r) => r.evidence === 'estimated').length,
      topics: rows,
    };
  }

  /** Load-bearing gaps (A15): weak or fading topics that hold back the most. */
  foundations(limit = 10) {
    const ctx = this.store.ctx();
    return foundationGaps(ctx, limit).map((gap) => {
      const topic = ctx.index.topicById.get(gap.topicId)!;
      const mastery = ctx.state.mastery.get(gap.topicId);
      return {
        topicId: gap.topicId,
        title: topic.title,
        clusterName: ctx.index.clusterById.get(topic.clusterId)?.name ?? '',
        domainId: ctx.index.domainOf.get(gap.topicId) ?? '',
        kind: gap.kind,
        haveLevel: gap.haveLevel,
        // How the level is known: a gap that is only a guess is worth a quick check first (`/calibrate`).
        evidence: mastery?.evidence ?? 'estimated',
        neededLevel: gap.neededLevel,
        recall: Number(retrievability(mastery, ctx.now).toFixed(3)),
        holdsBack: gap.holdsBack.length,
        goalTopics: gap.goalTopics,
        examples: gap.holdsBack.slice(0, 3).map((id) => this.titleOf(id)),
        score: gap.score,
      };
    });
  }

  private meta(key: string): string | null {
    return this.db.select().from(t.meta).where(eq(t.meta.key, key)).get()?.value ?? null;
  }

  /**
   * Sessions since the last /tune, and how many of them carry the learner's
   * feedback (an answer to "what worked?", or a preference they gave during
   * the session). /tune is suggested at five sessions with feedback: before
   * that there is too little to tune from.
   */
  tuneStatus() {
    const since = this.meta('lastTuneAt') ?? '1970-01-01T00:00:00.000Z';
    const sessions = this.db.select({ startedAt: t.sessions.startedAt, endedAt: t.sessions.endedAt, payload: t.sessions.payload }).from(t.sessions).where(gte(t.sessions.startedAt, since)).all();
    const given = this.profile()
      .learnedPreferences.filter((p) => (p.source === 'feedback' || p.source === 'rating') && p.createdAt >= since)
      .map((p) => Date.parse(p.createdAt));
    // Each preference belongs to one session at most: the latest one whose time covers it.
    const windows = sessions.map((x, i) => {
      const from = Date.parse(x.startedAt);
      return { i, from, to: x.endedAt ? Date.parse(x.endedAt) + 5 * 60_000 : from + 3 * 3_600_000 };
    });
    const marked = new Set(sessions.flatMap((x, i) => (typeof x.payload?.rating === 'string' && x.payload.rating.trim() ? [i] : [])));
    for (const at of given) {
      const owner = windows.filter((w) => at >= w.from && at <= w.to).sort((a, b) => b.from - a.from || b.i - a.i)[0];
      if (owner) marked.add(owner.i);
    }
    const withFeedback = marked.size;
    return { lastTuneAt: this.meta('lastTuneAt'), sessionsSince: sessions.length, feedbackSessions: withFeedback, suggested: withFeedback >= TUNE_AFTER };
  }

  markTuned(): void {
    const value = new Date().toISOString();
    this.db.insert(t.meta).values({ key: 'lastTuneAt', value }).onConflictDoUpdate({ target: t.meta.key, set: { value } }).run();
  }

  /** What `/tune` reads: what the learner said, what the tutor noticed, and how sessions went. */
  tuningData() {
    const status = this.tuneStatus();
    const rows = this.db.select().from(t.sessions).orderBy(desc(t.sessions.startedAt)).limit(60).all();
    const sessions = rows
      .filter((r) => r.endedAt && r.result !== 'abandoned')
      .map((r) => {
        const p = (r.payload ?? {}) as Partial<SessionPayload>;
        return {
          date: dayOf(r.startedAt),
          topic: this.titleOf(r.topicId),
          type: r.type,
          minutes: r.minutes,
          levelBefore: r.levelBefore,
          levelAfter: r.levelAfter,
          targetLevel: p.targetLevel ?? null,
          rating: r.result,
          struggles: p.struggles ?? [],
          styleNotes: p.styleNotes ?? [],
          styleTags: p.styleTags ?? [],
          learnerSaid: p.rating ?? null,
          sinceLastTune: !status.lastTuneAt || r.startedAt >= status.lastTuneAt,
        };
      });
    const profile = this.profile();
    return {
      ...status,
      learningStyle: profile.learningStyle,
      preferences: profile.learnedPreferences.map((p) => ({ text: p.text, source: p.source, active: p.active, createdAt: p.createdAt.slice(0, 10) })),
      sessions,
    };
  }

  /** Focused minutes today and this week, and the current run of days with a session. */
  timeStats(now: Date = new Date()) {
    const since = new Date(now.getTime() - 400 * 86_400_000).toISOString();
    const rows = this.db.select({ startedAt: t.sessions.startedAt, minutes: t.sessions.minutes }).from(t.sessions).where(gte(t.sessions.startedAt, since)).all();
    const perDay = new Map<string, number>();
    for (const r of rows) {
      if (!r.minutes) continue;
      const day = dayOf(r.startedAt);
      perDay.set(day, (perDay.get(day) ?? 0) + r.minutes);
    }
    const today = dayBack(now, 0);
    let week = 0;
    for (let i = 0; i < 7; i++) week += perDay.get(dayBack(now, i)) ?? 0;
    // A streak survives until the end of the day after the last session.
    let streak = 0;
    for (let i = perDay.has(today) ? 0 : 1; ; i++) {
      if (!perDay.has(dayBack(now, i))) break;
      streak++;
    }
    // The last seven days, oldest first, for the week strip on Today (S-144).
    const days = Array.from({ length: 7 }, (_, i) => {
      const day = dayBack(now, 6 - i);
      return { date: day, minutes: Math.round(perDay.get(day) ?? 0) };
    });
    // S-174: six weeks, oldest first, for the streak calendar (which days met the goal).
    const history = Array.from({ length: 42 }, (_, i) => {
      const day = dayBack(now, 41 - i);
      return { date: day, minutes: Math.round(perDay.get(day) ?? 0) };
    });
    return { todayMinutes: Math.round(perDay.get(today) ?? 0), weekMinutes: Math.round(week), streak, days, history };
  }

  /**
   * A self-contained prompt for teaching a topic in another chat (a phone, for
   * instance). It ends by asking for the result as JSON, which can be pasted back.
   */
  promptFor(topicId: string, type: 'learn' | 'quiz' | 'review', level?: Level): string | null {
    const c = this.context(topicId);
    if (!c) return null;
    const target = (level ?? c.nextLevel ?? Math.max(1, c.mastery.level)) as Level;
    const def = c.topic.levels[target - 1];
    const lines = [
      `You are my tutor. ${type === 'learn' ? `Teach me "${c.topic.title}" up to the ${LEVEL_NAMES[target]} level.` : type === 'quiz' ? `Quiz me on "${c.topic.title}" at the ${LEVEL_NAMES[target]} level. Test only; do not teach unless I fail.` : `Run a short review of "${c.topic.title}": retrieval questions, one problem, then have me explain it back.`}`,
      '',
      `Topic: ${c.topic.title} (${c.domain?.name ?? ''} / ${c.cluster?.name ?? ''})`,
      `Summary: ${c.topic.summary}`,
      `My current level: ${LEVEL_NAMES[c.mastery.level]} (${c.mastery.evidence}).`,
      '',
      `Objectives for ${LEVEL_NAMES[target]}:`,
      ...(def?.objectives ?? []).map((o) => `- ${o}`),
      '',
      'Check questions for the mastery gate (use these or harder ones; do not show them to me in advance):',
      ...(def?.checkQuestions ?? []).map((q) => `- ${q}`),
      '',
      'What it builds on, with my level:',
      ...(c.prereqs.length > 0 ? c.prereqs.map((p) => `- ${p.title}: ${LEVEL_NAMES[p.have]}${p.met ? '' : ` (needs ${LEVEL_NAMES[p.needed]})`}`) : ['- nothing']),
      ...(c.misconceptions.filter((m) => !m.resolved).length > 0 ? ['', 'Misconceptions I have had here:', ...c.misconceptions.filter((m) => !m.resolved).map((m) => `- ${m.text}`)] : []),
      '',
      'How I learn:',
      ...[...c.learner.learningStyle, ...c.learner.preferences].map((x) => `- ${x}`),
      '',
      'How to run it: one question at a time; ask before you tell; keep explanations to a few lines; make me predict and attempt; use a worked example, then problems with less and less help; finish with the mastery gate and have me explain it back. Do not pass me out of politeness. Judge the substance of messy, spoken answers.',
      '',
      'When we finish, output the result as JSON in a fenced block, exactly in this shape, so I can paste it back into my learning app:',
      '```json',
      JSON.stringify(
        {
          topicId,
          type,
          minutes: 30,
          targetLevel: target,
          levelAfter: target,
          fsrsRating: 'good',
          objectivesMet: ['…'],
          struggles: ['…'],
          misconceptions: ['…'],
          inbox: ['a question I parked'],
          styleNotes: ['what helped me learn'],
          summary: '…',
          nextSteps: ['…'],
        },
        null,
        2,
      ),
      '```',
      '`levelAfter` is the level I actually reached, which may be below the target (0 New, 1 Basics, 2 Solid, 3 Mastered). `fsrsRating` is again, hard, good or easy, from how the recall went. The values above only show the shape. If we stop before I have answered enough to tell, add `"untested": true` and write my current level as `levelAfter`: my level then stays as it is.',
    ];
    return lines.join('\n');
  }
}

export type TopicContext = NonNullable<ReturnType<Tutor['context']>>;
