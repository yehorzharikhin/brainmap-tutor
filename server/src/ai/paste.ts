import { cleanSessionPayload, extractSessionPayload, fuzzyScore, resolveTopicRef, SessionPayloadSchema, type SessionPayload } from '@brain/core';
import type { Store } from '../store';
import type { ChatTutor } from './chat';
import type { ChatImage } from './types';
import { wishWords } from './plan';

/**
 * A session result from any AI (S-196): Brain's own result block when it is
 * there, otherwise whatever the other chat said (pasted text, a shared page,
 * a screenshot, spoken words) read by the learner's model into the same
 * record. Nothing is kept here: the caller previews, the learner applies.
 */
export interface ResultSource {
  text: string;
  /** Pages and files read beforehand (a shared chat link, an exported chat). */
  documents?: { name: string; text: string }[];
  images?: ChatImage[];
}

export interface ReadResult {
  payload: SessionPayload;
  title: string;
  levelBefore: number;
  /** `block`: Brain's own result block was found; `model`: the learner's model read free text or a picture. */
  by: 'block' | 'model';
}

export class ReadError extends Error {}

const MAX_CHARS = 60_000;

export const READ_SYSTEM = `You read the end of a study session a learner held in another AI chat (Claude, ChatGPT, Cursor or any other) and turn it into one record for their learning map. You get the chat's text, pages or screenshots, and candidate topics from their map (id | title | their level now).
Levels: 0 New, 1 Basics (can explain the idea), 2 Solid (solves standard problems unaided), 3 Mastered (fast, transfers it). Judge levelAfter only from what the learner showed in the chat; when that is unclear, leave levelAfter out.
Answer with one JSON object and nothing else:
{"topic": "the id of the candidate the session belongs to (a broader candidate that covers it counts: a session on cache associativity belongs to a cache topic); the topic's own name only when no candidate is close", "type": "learn | review | quiz", "minutes": 0, "levelAfter": 0, "untested": true, "fsrsRating": "again | hard | good | easy", "objectivesMet": [], "struggles": [], "misconceptions": [], "summary": "one or two plain sentences on what was covered and how it went"}
"untested": true only when the chat's result says so (the session stopped before it could tell); leave it out otherwise.
Leave out what the chat does not show. If it is not a study session at all, answer {"topic": null}.`;

/** Topics the words point at, best first: what the model chooses among. A topic counts by the share of its title's words the text says. */
export function resultCandidates(store: Store, text: string, limit = 30) {
  const graph = store.graph();
  const level = (id: string) => store.state().mastery.get(id)?.level ?? 0;
  const said = new Set(wishWords(text));
  if (said.size === 0) return [];
  const long = [...said].filter((w) => w.length >= 4);
  // Plurals and endings: "graphs" says "graph", "traversals" says "traversal".
  const says = (w: string) => said.has(w) || (w.length >= 4 && long.some((x) => x.startsWith(w) || w.startsWith(x)));
  return graph.topics
    .map((t) => {
      const words = wishWords(t.title);
      const hits = words.filter(says).length;
      // A longer title said in full is a stronger sign than a one-word title.
      return { t, share: words.length ? hits / words.length : 0, score: words.length ? (hits / words.length) * (1 + 0.15 * hits) : 0 };
    })
    // R2b: a third of the title is enough to be offered ("cache associativity" → "Cache hierarchy and locality").
    .filter((x) => x.share >= 1 / 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ t }) => ({ id: t.id, title: t.title, level: level(t.id) }));
}

function joined(source: ResultSource): string {
  const parts = [source.text.trim(), ...(source.documents ?? []).map((d) => `[Page: ${d.name}]\n${d.text.trim()}`)].filter(Boolean);
  return parts.join('\n\n').slice(0, MAX_CHARS);
}

/** Resolves a topic the model named: an id, an exact title, else the closest title. */
function topicFor(store: Store, ref: string): string | null {
  const graph = store.graph();
  const exact = resolveTopicRef(ref, graph);
  if (exact) return exact;
  let best: { id: string; score: number } | null = null;
  for (const t of graph.topics) {
    const score = fuzzyScore(ref, t.title, []);
    if (score > (best?.score ?? 0.7)) best = { id: t.id, score };
  }
  return best?.id ?? null;
}

export async function readSessionResult(chat: ChatTutor, store: Store, source: ResultSource, signal: AbortSignal): Promise<ReadResult> {
  const text = joined(source);
  const view = (payload: SessionPayload, by: ReadResult['by']): ReadResult => {
    const topic = store.index().topicById.get(payload.topicId);
    if (!topic) throw new ReadError(`The result is for "${payload.topicId}", which is not a topic here.`);
    return { payload, title: topic.title, levelBefore: store.ctx().level(payload.topicId), by };
  };

  const block = extractSessionPayload(text);
  if (block) return view(block, 'block');
  if (text.length < 20 && !source.images?.length) throw new ReadError('Paste more of the chat, a link to it or a screenshot.');

  const candidates = resultCandidates(store, text);
  const reply = await chat.complete({
    system: READ_SYSTEM,
    user: `${text || '(See the screenshots.)'}\n\nCandidates:\n${candidates.length ? candidates.map((c) => `${c.id} | ${c.title} | ${c.level}`).join('\n') : '(none matched the words: name the topic)'}`,
    ...(source.images?.length ? { images: source.images } : {}),
    tier: 'light',
    purpose: 'paste',
    signal,
  });
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(/\{[\s\S]*\}/.exec(reply.text)?.[0] ?? '') as Record<string, unknown>;
  } catch {
    throw new ReadError('Your AI could not read a session result from that.');
  }
  if (typeof raw.topic !== 'string' || !raw.topic.trim()) throw new ReadError('That does not look like a study session.');
  const topicId = topicFor(store, raw.topic.trim());
  if (!topicId) throw new ReadError(`"${raw.topic.trim().slice(0, 60)}" is not on your map. Add it first, then paste the result again.`);
  const clean = cleanSessionPayload(raw, (ref) => topicFor(store, ref));
  // No level read from the chat is "too little to tell": the level, how it is known and its card stay (the level held
  // was written as the result, and an estimated level became a checked one). So is a result marked so in the other
  // chat (Brain's prompt asks for the mark with the level held), read from a screenshot or a block that did not parse.
  const held = store.ctx().level(topicId);
  const untested = clean.levelAfter === undefined || raw.untested === true ? { untested: true, levelAfter: held } : {};
  const parsed = SessionPayloadSchema.safeParse({ type: 'learn', levelAfter: held, ...clean, ...untested, topicId });
  if (!parsed.success) throw new ReadError('Your AI could not read a session result from that.');
  return view(parsed.data, 'model');
}
