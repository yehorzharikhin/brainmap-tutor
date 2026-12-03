import type { GraphData } from './schema';

/**
 * Topics from chat (S-72, A24): the tutor ends a reply with a fenced block
 * with the language `offmap`, one topic title per line, when the conversation
 * needs topics the map may lack. The app keeps only those really missing and
 * offers to add them; nothing is drafted until the learner asks.
 */

export const MAX_OFF_MAP = 3;

/** The names in a reply's ```offmap block (the last one wins), cleaned and capped. */
export function parseOffMap(text: string): string[] {
  const blocks = [...text.matchAll(/```offmap[^\n]*\n([\s\S]*?)(?:```|$)/g)];
  const body = blocks.at(-1)?.[1] ?? '';
  const names = body
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/[`*_]/g, '').trim())
    .filter((line) => line.length >= 2 && line.length <= 80);
  return [...new Map(names.map((n) => [normalizeTitle(n), n])).values()].slice(0, MAX_OFF_MAP);
}

/** A title reduced for comparison: lowercase words, no punctuation, simple plurals folded. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

/** The names that match no topic on the map, by title or id. */
export function notOnMap(names: string[], graph: Pick<GraphData, 'topics'>): string[] {
  const known = new Set<string>();
  for (const t of graph.topics) {
    known.add(normalizeTitle(t.title));
    known.add(normalizeTitle(t.id.replace(/-/g, ' ')));
  }
  return names.filter((n) => !known.has(normalizeTitle(n)));
}
