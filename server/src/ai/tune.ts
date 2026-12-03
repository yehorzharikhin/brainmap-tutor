import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Tutor } from '../tutor';
import type { ChatTutor } from './chat';

/**
 * The tutor tunes itself (ADR 0022). After five sessions with the learner's
 * feedback, one light request reads what was said and how sessions went and
 * proposes a few adjustments to how this learner is taught. Small ones are
 * applied at once as preferences (the same list the learner edits in
 * Settings); every change is logged and can be reverted; big ones wait for a
 * yes. Nothing here touches the shared tutor instructions.
 */
export const TUNE_SYSTEM = `You tune how a tutor teaches one learner. You read what the learner said about recent sessions, what the tutor noticed and how the sessions went, next to the adjustments already in force.

Propose at most four changes, only where the evidence shows a pattern (the same remark twice, sessions ending below their target, a style note that keeps coming back). No change is a good answer.

Each change is one of:
- "add": a new adjustment, one plain sentence addressed to the tutor ("Give a worked example before the definition.").
- "rewrite": a clearer or corrected wording of an existing adjustment (give its number).
- "retire": an existing adjustment that the evidence contradicts or that another one covers (give its number).

Mark a change "big": true when it changes the method rather than the manner (dropping checks, changing levels or pace by a lot, skipping whole kinds of practice) or when you are not sure. Keep every text under 160 characters. Never include personal details.

Answer with one JSON object and nothing else:
{"changes":[{"kind":"add","text":"...","why":"..."},{"kind":"rewrite","number":2,"text":"...","why":"..."},{"kind":"retire","number":3,"why":"..."}]}`;

const ChangeSchema = z.object({
  kind: z.enum(['add', 'rewrite', 'retire']),
  number: z.coerce.number().int().positive().optional(),
  text: z.string().trim().max(400).optional(),
  why: z.string().trim().max(300).default(''),
  big: z.boolean().default(false),
});
const ReplySchema = z.object({ changes: z.array(ChangeSchema).max(8).default([]) });

export interface TuneEntry {
  id: string;
  at: string;
  kind: 'add' | 'rewrite' | 'retire';
  /** The adjustment as it reads after the change (for a retire: the one switched off). */
  text: string;
  /** The wording before a rewrite. */
  before?: string;
  why: string;
  preferenceId?: string;
  /** applied: in force · pending: big, waits for the learner · reverted / dismissed: closed. */
  state: 'applied' | 'pending' | 'reverted' | 'dismissed';
}

interface TuneRecord {
  auto: boolean;
  log: TuneEntry[];
}

/** Small changes applied per run; more than this at once would not be "small steps". */
const MAX_APPLIED = 3;
const KEEP_LOG = 60;

export class AutoTune {
  private running = false;

  constructor(
    private readonly tutor: Tutor,
    private readonly chat: ChatTutor,
  ) {}

  private record(): TuneRecord {
    const raw = this.tutor.appSetting('tune') as Partial<TuneRecord> | undefined;
    return { auto: raw?.auto !== false, log: Array.isArray(raw?.log) ? raw.log : [] };
  }

  private write(record: TuneRecord): void {
    this.tutor.setAppSetting('tune', { auto: record.auto, log: record.log.slice(0, KEEP_LOG) });
  }

  view() {
    const { auto, log } = this.record();
    return { auto, log, ...this.tutor.tuneStatus() };
  }

  setAuto(auto: boolean): void {
    this.write({ ...this.record(), auto });
  }

  /** Runs when it is switched on and due; never throws (a failed run waits for the next session). */
  async maybeRun(): Promise<void> {
    if (this.running || !this.record().auto || !this.tutor.tuneStatus().suggested) return;
    await this.run().catch(() => undefined);
  }

  async run(): Promise<{ applied: TuneEntry[]; pending: TuneEntry[] }> {
    if (this.running) return { applied: [], pending: [] };
    this.running = true;
    try {
      const data = this.tutor.tuningData();
      const current = this.tutor.profile().learnedPreferences.filter((p) => p.active);
      const sessions = data.sessions.filter((s) => s.sinceLastTune).slice(0, 25);
      const user = [
        'Adjustments in force:',
        ...(current.length ? current.map((p, i) => `${i + 1}. ${p.text} (${p.source === 'feedback' ? "the learner's own words" : p.source})`) : ['(none)']),
        '',
        'Sessions since the last tuning, newest first:',
        ...sessions.map((s) =>
          [
            `- ${s.date} ${s.type} "${s.topic}": level ${s.levelBefore ?? '?'} to ${s.levelAfter ?? '?'}${s.targetLevel != null ? ` (target ${s.targetLevel})` : ''}, ${s.rating ?? 'no result'}`,
            s.learnerSaid ? `the learner said: ${s.learnerSaid}` : '',
            s.struggles.length ? `struggled with: ${s.struggles.join('; ')}` : '',
            s.styleNotes.length ? `the tutor noticed: ${s.styleNotes.join('; ')}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      ].join('\n');
      const reply = await this.chat.complete({ system: TUNE_SYSTEM, user, tier: 'light', purpose: 'tune', signal: AbortSignal.timeout(120_000) });
      const parsed = ReplySchema.safeParse(parseJson(reply.text));
      const applied: TuneEntry[] = [];
      const pending: TuneEntry[] = [];
      const at = new Date().toISOString();
      for (const change of parsed.success ? parsed.data.changes : []) {
        const target = change.number ? current[change.number - 1] : undefined;
        if (change.kind !== 'add' && !target) continue;
        if (change.kind !== 'retire' && !change.text) continue;
        // The learner's own words are never rewritten or switched off without a yes.
        const big = change.big || (change.text?.length ?? 0) > 200 || (target?.source === 'feedback' && change.kind !== 'add') || applied.length >= MAX_APPLIED;
        const entry: TuneEntry = {
          id: randomUUID().slice(0, 8),
          at,
          kind: change.kind,
          text: change.kind === 'retire' ? target!.text : change.text!,
          ...(change.kind === 'rewrite' ? { before: target!.text } : {}),
          why: change.why,
          ...(target ? { preferenceId: target.id } : {}),
          state: 'pending',
        };
        if (big) pending.push(entry);
        else if (this.apply(entry)) applied.push(entry);
      }
      const record = this.record();
      this.write({ ...record, log: [...applied, ...pending, ...record.log] });
      this.tutor.markTuned();
      return { applied, pending };
    } finally {
      this.running = false;
    }
  }

  /** Puts one change in force; false when there was nothing to change (a duplicate, a vanished adjustment). */
  private apply(entry: TuneEntry): boolean {
    if (entry.kind === 'add') {
      const made = this.tutor.addPreference(entry.text, 'tune');
      if (!made) return false;
      entry.preferenceId = made.id;
    } else if (entry.kind === 'rewrite') {
      if (!entry.preferenceId || !this.tutor.updatePreference(entry.preferenceId, { text: entry.text })) return false;
    } else if (!entry.preferenceId || !this.tutor.updatePreference(entry.preferenceId, { active: false })) return false;
    entry.state = 'applied';
    return true;
  }

  private change(id: string, from: TuneEntry['state'], act: (entry: TuneEntry) => boolean): TuneEntry | null {
    const record = this.record();
    const entry = record.log.find((e) => e.id === id && e.state === from);
    if (!entry || !act(entry)) return null;
    this.write(record);
    return entry;
  }

  /** Undoes one applied change: an added adjustment goes, a retired one is back on, a rewrite gets its old words. */
  revert(id: string): TuneEntry | null {
    return this.change(id, 'applied', (entry) => {
      if (entry.preferenceId) {
        if (entry.kind === 'add') this.tutor.removePreference(entry.preferenceId);
        else if (entry.kind === 'rewrite') this.tutor.updatePreference(entry.preferenceId, { text: entry.before });
        else this.tutor.updatePreference(entry.preferenceId, { active: true });
      }
      entry.state = 'reverted';
      return true;
    });
  }

  /** The learner's answer to a big change: apply it or drop it. */
  decide(id: string, accept: boolean): TuneEntry | null {
    return this.change(id, 'pending', (entry) => {
      if (accept) return this.apply(entry);
      entry.state = 'dismissed';
      return true;
    });
  }
}

function parseJson(text: string): unknown {
  const body = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
