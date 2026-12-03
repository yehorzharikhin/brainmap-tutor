import { fuzzyScore } from '@brain/core';
import type { Store } from '../store';
import type { ChatTutor } from './chat';

/**
 * "I want to learn X for Y" (S-143): the topics on the map that a wish in the
 * learner's own words calls for, in the order to walk them. The words pick
 * the candidates; the learner's model, when one is connected, chooses among
 * them and names what the map lacks. Without a model the best matches are
 * walked as they are.
 */
export interface WishPlan {
  title: string;
  topics: { topicId: string; title: string; level: number }[];
  /** Things the wish names that the map does not have. */
  missing: string[];
  /** Whether the learner's model chose (otherwise matched by words alone). */
  byModel: boolean;
}

export const PLAN_SYSTEM = `You plan a short walk through a learner's knowledge map. You get what the learner wants, in their words, and a list of candidate topics from their map (id | title | their level 0-3).
Answer with one JSON object and nothing else:
{"title": "a name for this walk, at most 6 words", "topicIds": ["ids from the list, in the order to learn them, at most 8"], "missing": ["up to 3 things they ask for that no candidate covers"]}
Choose only topics that serve the wish; prerequisites first; skip what they already hold at level 3 unless it is the point.`;

const STOP = new Set(['i', 'want', 'to', 'learn', 'for', 'the', 'a', 'an', 'my', 'me', 'and', 'of', 'in', 'on', 'about', 'how', 'need', 'study', 'would', 'like', 'understand', 'know', 'get', 'better', 'at', 'with', 'so', 'that', 'can', 'is', 'it', 'please', 'teach', 'exam', 'course', 'class', 'test', 'prepare', 'some', 'more']);

/** Words of a wish that can name a topic. */
export function wishWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}+#]{2,}/gu) ?? [])].filter((w) => !STOP.has(w));
}

/** Prerequisites first, among the chosen topics; otherwise the order given. */
export function teachingOrder(store: Store, ids: string[]): string[] {
  const chosen = new Set(ids);
  const needs = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  for (const e of store.graph().edges) {
    if (e.type === 'prereq' && chosen.has(e.from) && chosen.has(e.to) && e.from !== e.to) needs.get(e.to)!.add(e.from);
  }
  const out: string[] = [];
  const left = [...ids];
  while (left.length) {
    const at = left.findIndex((id) => [...needs.get(id)!].every((p) => out.includes(p)));
    out.push(...left.splice(at < 0 ? 0 : at, 1));
  }
  return out;
}

export async function planWish(chat: ChatTutor, store: Store, text: string, signal: AbortSignal): Promise<WishPlan> {
  const graph = store.graph();
  const state = store.state();
  const level = (id: string) => state.mastery.get(id)?.level ?? 0;
  const clusters = new Map(graph.clusters.map((c) => [c.id, c.name]));
  const words = wishWords(text);
  const scored = graph.topics
    .map((t) => {
      const hay = [clusters.get(t.clusterId) ?? '', ...t.tags];
      const whole = fuzzyScore(text, t.title, hay);
      const byWord = words.reduce((n, w) => Math.max(n, fuzzyScore(w, t.title, hay)), 0);
      return { t, score: Math.max(whole, byWord * 0.9) };
    })
    .filter((x) => x.score >= 0.3)
    .sort((a, b) => b.score - a.score);
  const candidates = scored.slice(0, 40).map((x) => x.t);
  const view = (ids: string[]) => teachingOrder(store, ids).map((id) => ({ topicId: id, title: graph.topics.find((t) => t.id === id)!.title, level: level(id) }));
  const fallback = (): WishPlan => ({ title: text.trim().slice(0, 60), topics: view(candidates.slice(0, 5).map((t) => t.id)), missing: [], byModel: false });
  if (candidates.length === 0) return { ...fallback(), missing: words.length ? [text.trim().slice(0, 80)] : [] };

  try {
    const reply = await chat.complete({
      system: PLAN_SYSTEM,
      user: `What I want: ${text.trim().slice(0, 600)}\n\nCandidates:\n${candidates.map((t) => `${t.id} | ${t.title} | ${level(t.id)}`).join('\n')}`,
      tier: 'light',
      purpose: 'plan',
      signal,
    });
    const raw = JSON.parse(/\{[\s\S]*\}/.exec(reply.text)?.[0] ?? '') as { title?: unknown; topicIds?: unknown; missing?: unknown };
    const known = new Set(candidates.map((t) => t.id));
    const ids = (Array.isArray(raw.topicIds) ? raw.topicIds : []).filter((x): x is string => typeof x === 'string' && known.has(x)).slice(0, 8);
    if (ids.length === 0) return fallback();
    return {
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 60) : text.trim().slice(0, 60),
      topics: view([...new Set(ids)]),
      missing: (Array.isArray(raw.missing) ? raw.missing : []).filter((x): x is string => typeof x === 'string' && x.trim().length > 1).slice(0, 3),
      byModel: true,
    };
  } catch {
    // No model, no budget or an answer that is not JSON: the words alone still give a walk.
    return fallback();
  }
}
