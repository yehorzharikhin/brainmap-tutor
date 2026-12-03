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
  misconceptions?: { text: string }[] | string[];
  recentSessions?: { type: string; date: string; levelAfter: number | null; summary: string | null }[];
  note?: string | { body?: string } | null;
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
  out.push(`Learner's level: ${lvl(m.level)} (${m.evidence ?? 'none'}${m.memory && m.memory !== 'fresh' ? `, memory ${m.memory}` : ''}); next: ${d.nextLevel ? lvl(d.nextLevel) : 'none (Mastered)'}${d.isDraft ? '; the level definitions are a draft' : ''}.`);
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
  const mis = (d.misconceptions ?? []).map((x) => (typeof x === 'string' ? x : x.text)).filter(Boolean);
  if (mis.length) out.push(`Open misconceptions: ${mis.slice(0, 5).join('; ')}`);
  const sessions = (d.recentSessions ?? []).filter((s) => s.summary).slice(0, 3);
  if (sessions.length) out.push(`Sessions here:\n${sessions.map((s) => `- ${s.date} ${s.type}${s.levelAfter != null ? ` → ${lvl(s.levelAfter)}` : ''}: ${clip(s.summary ?? '', 240)}`).join('\n')}`);
  const note = typeof d.note === 'string' ? d.note : d.note?.body;
  if (note) out.push(`Their note (excerpt):\n${clip(note, 600)}`);
  if (extras.recentElsewhere?.length) out.push(`Recent learning elsewhere:\n${extras.recentElsewhere.join('\n')}`);
  const style = d.learner?.learningStyle ?? [];
  const prefs = d.learner?.preferences ?? [];
  if (style.length || prefs.length) {
    out.push(`How they learn: ${style.join(' ')}${prefs.length ? `\nTheir saved preferences (follow them):\n${prefs.map((p) => `- ${p}`).join('\n')}` : ''}`);
  }
  if (extras.visual) out.push(extras.visual);
  return out.join('\n\n');
}
