import { MAX_SOURCE_CHARS, SourceError } from './index';
import type { PageSource } from './web';

/**
 * S-214: a chat shared by link (ChatGPT's "Share"), as a source. The page
 * builds itself in the browser, so its text is not in its HTML; the whole
 * conversation is, though, as data in a script tag. That data is unpacked
 * here and written out as "You:" and "ChatGPT:" turns. Public links only.
 */

type Fetch = typeof fetch;

/** Whether an address is a shared chat this can read. */
export function chatShare(address: string): URL | null {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
    return /^(chatgpt\.com|chat\.openai\.com)$/.test(url.host) && /^\/share\//.test(url.pathname) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Rebuilds the object a page was sent as a flat list (the way React Router streams loader data):
 * element 0 is the root; an object is `{"_<index of key>": <index of value>}`; an array lists indices;
 * a negative index stands for an empty value.
 */
export function unflatten(flat: unknown[]): unknown {
  const seen = new Map<number, unknown>();
  const at = (i: unknown): unknown => {
    if (typeof i !== 'number') return i;
    if (i < 0) return null;
    if (seen.has(i)) return seen.get(i);
    const v = flat[i];
    if (Array.isArray(v)) {
      // A tagged value (a date, a promise...) is a one-letter tag and its payload.
      if (typeof v[0] === 'string' && /^[A-Z]$/.test(v[0])) {
        const out = typeof v[1] === 'number' && v[0] !== 'D' ? at(v[1]) : (v[1] ?? null);
        seen.set(i, out);
        return out;
      }
      const out: unknown[] = [];
      seen.set(i, out);
      for (const x of v) out.push(at(x));
      return out;
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      seen.set(i, out);
      for (const [k, x] of Object.entries(v)) out[String(flat[Number(k.slice(1))] ?? k)] = at(x);
      return out;
    }
    seen.set(i, v);
    return v;
  };
  return at(0);
}

interface Turn {
  role: string;
  text: string;
  at: number;
}

/** Every message in a conversation's data, wherever it sits: an author with a role, and text parts. */
export function turnsIn(data: unknown): Turn[] {
  const turns: Turn[] = [];
  const visited = new Set<unknown>();
  const walk = (o: unknown) => {
    if (!o || typeof o !== 'object' || visited.has(o)) return;
    visited.add(o);
    const x = o as Record<string, any>;
    const role = x.author?.role;
    const parts = x.content?.parts;
    if (typeof role === 'string' && Array.isArray(parts)) {
      const text = parts.filter((p: unknown) => typeof p === 'string').join('\n').trim();
      if (text && (role === 'user' || role === 'assistant')) turns.push({ role, text, at: typeof x.create_time === 'number' ? x.create_time : turns.length });
      return;
    }
    for (const v of Array.isArray(o) ? o : Object.values(x)) walk(v);
  };
  walk(data);
  const unique = new Map(turns.map((t) => [`${t.role}:${t.text}`, t]));
  return [...unique.values()].sort((a, b) => a.at - b.at);
}

/** The conversation data inside a shared chat's HTML, in either of the two ways the page has carried it. */
export function shareData(html: string): { title: string; turns: Turn[] } {
  const title = (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').replace(/^ChatGPT\s*-\s*/, '').trim();
  const chunks: unknown[] = [];
  // Streamed loader data: enqueue("<a JSON array, as a JavaScript string>").
  for (const m of html.matchAll(/streamController\.enqueue\(("(?:[^"\\]|\\.)*")\)/g)) {
    try {
      const flat = JSON.parse(JSON.parse(m[1]!) as string) as unknown;
      if (Array.isArray(flat)) chunks.push(unflatten(flat));
    } catch {
      // A chunk that is not the data (a closing marker) is skipped.
    }
  }
  // The older page: one JSON document.
  const next = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (next) {
    try {
      chunks.push(JSON.parse(next));
    } catch {
      // Not readable: the other form may be.
    }
  }
  return { title, turns: turnsIn(chunks) };
}

export async function fetchChatShare(address: string, doFetch: Fetch = fetch): Promise<PageSource> {
  const url = chatShare(address);
  if (!url) throw new SourceError('That is not a shared chat link.');
  let res: Response;
  try {
    res = await doFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', accept: 'text/html', 'accept-language': 'en' } });
  } catch {
    throw new SourceError(`${url.host} could not be reached. Check the internet connection.`);
  }
  const html = res.ok ? await res.text() : '';
  const { title, turns } = shareData(html);
  if (turns.length === 0) {
    throw new SourceError(
      res.status === 404
        ? 'That shared chat no longer exists. Share it again and paste the new link.'
        : 'That shared chat could not be read from its link. Open it, select everything (Ctrl+A), copy, and paste the text here instead.',
    );
  }
  const full = turns.map((t) => `${t.role === 'user' ? 'You' : 'ChatGPT'}: ${t.text}`).join('\n\n');
  const text = full.slice(0, MAX_SOURCE_CHARS);
  return { name: title || 'A shared ChatGPT chat', kind: 'web', text, truncated: full.length > text.length, url: url.href, note: `${turns.length} messages from a shared chat` };
}
