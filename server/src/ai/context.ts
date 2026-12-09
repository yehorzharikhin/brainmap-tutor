import { LEVEL_NAMES } from '@brain/core';

/**
 * The in-app tutor's per-thread context (S-73): the topic-context route's
 * data written as compact lines instead of raw JSON, keeping what teaching
 * needs (levels and checks, the learner's level, prerequisites and what the
 * topic opens with ids, misconceptions, recent sessions, the note, how this
 * learner learns) and dropping ranking internals and empty fields.
 */

interface Level {
  objectives?: string[];
  checkQuestions?: string[];
  estHours?: number;
}
interface Linked {
  topicId: string;
  title: string;
  level?: number;
  met?: boolean;
  needed?: number;
}
export interface TopicContextData {
  topic: { id: string; title: string; clusterId?: string; summary?: string; levels?: Level[] };
  cluster?: { name?: string };
  domain?: { name?: string };
  mastery?: { level?: number; evidence?: string; memory?: string };
  nextLevel?: number | null;
  isDraft?: boolean;
  prereqs?: Linked[];
  unlocks?: Linked[];
  helpful?: Linked[];
  bridges?: Linked[];
  estimatedPrereqs?: string[];
  misconceptions?: { text: string; resolved?: boolean }[] | string[];
  recentSessions?: { type: string; date: string; levelAfter: number | null; summary: string | null }[];
  note?: string | { excerpt?: string; latest?: string; body?: string } | null;
  learner?: { learningStyle?: string[]; preferences?: string[]; [k: string]: unknown };
  goals?: { title: string; level: number; isTarget?: boolean }[];
}

const lvl = (n: number | null | undefined) => LEVEL_NAMES[n ?? 0] ?? 'New';
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function linked(list: Linked[] | undefined, estimated: Set<string>, max = 8): string {
  return (list ?? [])
    .slice(0, max)
    .map((p) => `${p.topicId} "${p.title}" ${lvl(p.level)}${estimated.has(p.topicId) ? ' (est.)' : ''}${p.met === false ? ` (needs ${lvl(p.needed)})` : ''}`)
    .join('; ');
}

export function renderTopicContext(d: TopicContextData, extras: { siblings?: Linked[]; courses?: string; recentElsewhere?: string[]; visual?: string; today: string }): string {
  const est = new Set(d.estimatedPrereqs ?? []);
  const t = d.topic;
  const m = d.mastery ?? {};
  const out: string[] = [`## Context (today is ${extras.today})`];
  out.push(`Topic: ${t.title} (${t.id}) · ${d.cluster?.name ?? ''} · ${d.domain?.name ?? ''}${t.summary ? `\n${t.summary}` : ''}`);
  out.push(`Learner's level: ${lvl(m.level)} (${m.evidence ?? 'none'}${m.memory && m.memory !== 'fresh' ? `, memory ${m.memory}` : ''}); next: ${d.nextLevel ? lvl(d.nextLevel) : 'none (Mastered)'}${d.isDraft ? '; a draft topic: the level definitions below are general placeholders, so teach to what each level means for this topic' : ''}.`);
  const levels = (t.levels ?? [])
    .map((l, i) => `${i + 1} ${lvl(i + 1)}: ${(l.objectives ?? []).join('; ')}${l.checkQuestions?.length ? ` | Checks: ${l.checkQuestions.join(' / ')}` : ''}`)
    .join('\n');
  if (levels) out.push(`Levels:\n${levels}`);
  const pre = linked(d.prereqs, est);
  if (pre) out.push(`Prerequisites: ${pre}`);
  const opens = linked(d.unlocks, est);
  if (opens) out.push(`Opens: ${opens}`);
  const near = linked([...(d.helpful ?? []), ...(d.bridges ?? [])], est, 4);
  if (near) out.push(`Related: ${near}`);
  const siblings = linked(extras.siblings, est, 14);
  if (siblings) out.push(`Same cluster: ${siblings}`);
  const goal = (d.goals ?? []).filter((g) => g.isTarget).map((g) => `${g.title} (wants ${lvl(g.level)})`);
  if (goal.length) out.push(`Part of goals: ${goal.join('; ')}`);
  if (extras.courses) out.push(extras.courses);
  // Only what is still open, the newest five (resolved ones used to come back as open, the oldest five first).
  const mis = [...new Set((d.misconceptions ?? []).filter((x) => typeof x === 'string' || !x.resolved).map((x) => (typeof x === 'string' ? x : x.text)).filter(Boolean))];
  // One to a line: joined by "; " a misconception that holds a semicolon read as two, and none could be given back word for word.
  if (mis.length) out.push(`Open misconceptions:\n${mis.slice(-5).map((x) => `- ${x.replace(/\s+/g, ' ')}`).join('\n')}`);
  const sessions = (d.recentSessions ?? []).filter((s) => s.summary).slice(0, 3);
  if (sessions.length) out.push(`Sessions here:\n${sessions.map((s) => `- ${s.date} ${s.type}${s.levelAfter != null ? ` → ${lvl(s.levelAfter)}` : ''}: ${clip(s.summary ?? '', 240)}`).join('\n')}`);
  // The route sends the note's beginning as `excerpt` (this read `body`, so the note never reached the tutor) and
  // its newest part as `latest`: a note grows by a part per session, and the latest one says what the learner last
  // wrote down. (Taken from the excerpt, "the latest part" of a long note was an older one, cut off.)
  const note = (typeof d.note === 'string' ? d.note : (d.note?.excerpt ?? d.note?.body ?? '')).trim();
  const sent = typeof d.note === 'object' ? d.note?.latest?.trim() : undefined;
  const latest = sent || note.slice(Math.max(0, note.lastIndexOf('\n## ') + 1));
  if (latest) out.push(`Their note (${sent || latest.length < note.length ? 'latest part' : 'excerpt'}):\n${clip(latest, 600)}`);
  if (extras.recentElsewhere?.length) out.push(`Recent learning elsewhere:\n${extras.recentElsewhere.join('\n')}`);
  const style = d.learner?.learningStyle ?? [];
  const prefs = d.learner?.preferences ?? [];
  if (style.length || prefs.length) {
    out.push(`How they learn: ${style.join(' ')}${prefs.length ? `\nTheir saved preferences (follow them):\n${prefs.map((p) => `- ${p}`).join('\n')}` : ''}`);
  }
  if (extras.visual) out.push(extras.visual);
  return out.join('\n\n');
}
