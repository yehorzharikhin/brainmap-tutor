import { unzipSync, strFromU8 } from 'fflate';
import { SourceError, type Source, type SourceInput } from './index';

/**
 * Learning history from another AI (S-120): a ChatGPT or Claude data export
 * (the zip as downloaded, or its conversations.json). Becomes a compact list
 * of what the learner talked about, newest first, which the map drafter reads
 * to set starting levels. Nothing but that list leaves the file.
 */

interface Talk {
  title: string;
  at: number;
  /** The learner's first message, as a hint of depth. */
  first: string;
  turns: number;
}

type Json = Record<string, unknown>;
const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const one = (text: unknown) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');

/** ChatGPT: `{title, create_time, mapping: {id: {message: {author: {role}, content: {parts}}}}}`. */
function chatgptTalk(c: Json): Talk | null {
  if (!isObject(c.mapping)) return null;
  const messages = Object.values(c.mapping)
    .map((node) => (isObject(node) && isObject(node.message) ? node.message : null))
    .filter((m): m is Json => m !== null && isObject(m.author) && m.author.role === 'user')
    .sort((a, b) => Number(a.create_time ?? 0) - Number(b.create_time ?? 0));
  const parts = messages[0] && isObject(messages[0].content) && Array.isArray(messages[0].content.parts) ? messages[0].content.parts : [];
  return { title: one(c.title) || 'Untitled', at: Number(c.create_time ?? 0) * 1000, first: one(parts.find((p) => typeof p === 'string')), turns: messages.length };
}

/** Claude: `{name, created_at, chat_messages: [{sender, text}]}`. */
function claudeTalk(c: Json): Talk | null {
  if (!Array.isArray(c.chat_messages)) return null;
  const mine = c.chat_messages.filter((m): m is Json => isObject(m) && m.sender === 'human');
  return { title: one(c.name) || 'Untitled', at: Date.parse(String(c.created_at ?? '')) || 0, first: one(mine[0]?.text), turns: mine.length };
}

/** The conversations of an export as one compact text, or null when the JSON is something else. */
export function historyText(data: unknown, budget: number): { text: string; from: string; count: number } | null {
  const list = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.conversations) ? data.conversations : null;
  if (!list || list.length === 0) return null;
  const sample = list.find(isObject);
  if (!sample) return null;
  const from = isObject(sample.mapping) ? 'ChatGPT' : Array.isArray(sample.chat_messages) ? 'Claude' : null;
  if (!from) return null;
  const talks = list
    .filter(isObject)
    .map((c) => (from === 'ChatGPT' ? chatgptTalk(c) : claudeTalk(c)))
    .filter((t): t is Talk => t !== null && t.turns > 0)
    .sort((a, b) => b.at - a.at);
  if (talks.length === 0) return null;
  // The more conversations, the shorter each one's excerpt, so the whole history fits.
  const head = `Learning history from ${from}: ${talks.length} conversations, newest first. Each line: month, title (learner's messages), how it began.\n`;
  const room = Math.max(0, Math.floor((budget - head.length) / talks.length) - 40);
  const excerpt = Math.min(220, room);
  const lines = talks.map((t) => {
    const month = t.at ? new Date(t.at).toISOString().slice(0, 7) : '';
    return `- ${month} ${t.title.slice(0, 90)} (${t.turns})${excerpt >= 30 && t.first ? `: ${t.first.slice(0, excerpt)}` : ''}`;
  });
  return { text: head + lines.join('\n'), from, count: talks.length };
}

const isZip = (i: SourceInput) => /\.zip$/i.test(i.name) || i.type === 'application/zip' || i.type === 'application/x-zip-compressed';

export function historySource(budget: number): Source {
  return {
    id: 'history',
    label: 'ChatGPT or Claude export',
    accepts: (i) => isZip(i) || (/\.json$/i.test(i.name) && /"(mapping|chat_messages)"\s*:/.test((i.text ?? i.bytes?.subarray(0, 200_000).toString('utf8') ?? '').slice(0, 200_000))),
    async extract(input) {
      let raw = input.text ?? input.bytes?.toString('utf8') ?? '';
      if (isZip(input)) {
        if (!input.bytes) throw new SourceError('The zip arrived empty.');
        let files: Record<string, Uint8Array>;
        try {
          files = unzipSync(new Uint8Array(input.bytes), { filter: (f) => /(^|\/)conversations\.json$/i.test(f.name) });
        } catch {
          throw new SourceError(`${input.name} could not be opened as a zip.`);
        }
        const found = Object.values(files)[0];
        if (!found) throw new SourceError(`${input.name} has no conversations.json inside. Attach the export from ChatGPT or Claude as it was downloaded.`);
        raw = strFromU8(found);
      }
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new SourceError(`${input.name} is not valid JSON.`);
      }
      const out = historyText(data, budget);
      if (!out) throw new SourceError(`${input.name} does not look like a ChatGPT or Claude export.`);
      return { kind: 'history', text: out.text };
    },
  };
}
