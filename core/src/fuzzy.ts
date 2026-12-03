/**
 * Search that forgives typos (S-137): a score from 0 (no match) to 1 for how
 * well `query` finds `text`. Exact and prefix matches rank first; then words
 * in any order, each allowed one slip (a missing, extra, wrong or swapped
 * letter) per four letters; then letters in order ("lnalg" for linear algebra).
 */

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();

/** Edit distance where a swap of two neighbours counts as one slip; gives up past `max`. */
export function slips(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      row.push(v);
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length]!;
}

/** How well one typed word finds one word of the text: 1 exact, less for a prefix, less again for a slip. */
function wordScore(typed: string, word: string): number {
  if (word === typed) return 1;
  if (word.startsWith(typed)) return 0.9;
  if (typed.length >= 3 && word.includes(typed)) return 0.7;
  const allowed = typed.length < 4 ? 0 : typed.length < 8 ? 1 : 2;
  if (allowed === 0) return 0;
  // A typo in the whole word, or in the part typed so far.
  const whole = slips(typed, word, allowed);
  if (whole <= allowed) return 0.62 - 0.1 * whole;
  if (word.length > typed.length) {
    const part = Math.min(slips(typed, word.slice(0, typed.length), allowed), slips(typed, word.slice(0, typed.length + 1), allowed));
    if (part <= allowed) return 0.5 - 0.1 * part;
  }
  return 0;
}

/** Letters of `typed` found in order in `text` (0 when not all are), favouring starts of words. */
function inOrder(typed: string, text: string): number {
  let at = 0;
  let starts = 0;
  for (const ch of typed) {
    const found = text.indexOf(ch, at);
    if (found < 0) return 0;
    if (found === 0 || text[found - 1] === ' ') starts++;
    at = found + 1;
  }
  return 0.12 + 0.2 * (starts / typed.length);
}

export function fuzzyScore(query: string, text: string, keywords: string[] = []): number {
  const q = norm(query);
  if (!q) return 1;
  const t = norm(text);
  if (t === q) return 1;
  if (t.startsWith(q)) return 0.96;
  if (t.includes(q)) return 0.9;
  const words = t.split(' ');
  const extra = keywords.flatMap((k) => norm(k).split(' ')).filter(Boolean);
  let total = 0;
  for (const typed of q.split(' ')) {
    let best = 0;
    for (const w of words) best = Math.max(best, wordScore(typed, w));
    // A word found only in the cluster's name or a tag counts for less.
    for (const w of extra) best = Math.max(best, wordScore(typed, w) * 0.7);
    if (best === 0) {
      const compact = q.replace(/ /g, '');
      return compact.length >= 3 ? inOrder(compact, t) : 0;
    }
    total += best;
  }
  return 0.85 * (total / q.split(' ').length);
}

/** The best matches for `query`, best first. */
export function fuzzyFind<T>(query: string, items: T[], text: (item: T) => string, limit = 8, keywords?: (item: T) => string[]): T[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, text(item), keywords?.(item)) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}
