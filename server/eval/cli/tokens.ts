/**
 * Counting what a CLI sends per model request (S-290). Tokens are counted
 * with o200k_base (the GPT-4o and later tokenizer, close to what the Codex
 * models bill); tool definitions are counted as their JSON, which is near
 * what the API renders. A request is split into the parts that matter for a
 * tutor turn, and the stable prefix is the part the provider's prompt cache
 * could reuse from the previous request.
 */
import { Tiktoken } from 'js-tiktoken/lite';
import o200k from 'js-tiktoken/ranks/o200k_base';

const enc = new Tiktoken(o200k);

export const countTokens = (text: string): number => (text ? enc.encode(text).length : 0);
export const encode = (text: string): number[] => enc.encode(text);

export const PARTS = ['codexBase', 'brainPrompt', 'tools', 'environment', 'conversation', 'other'] as const;
export type Part = (typeof PARTS)[number];

export const PART_NAMES: Record<Part, string> = {
  codexBase: "Codex's own instructions",
  brainPrompt: "Brain's prompt and topic context",
  tools: 'Tool definitions',
  environment: 'Environment context, AGENTS.md, repo',
  conversation: 'The conversation (stdin)',
  other: 'Other Codex additions',
};

export interface Breakdown {
  parts: Record<Part, number>;
  total: number;
  /** What the "other" part holds, by its first tag or words, with tokens. */
  otherLabels: Record<string, number>;
  /** Tool names offered (functions, namespaces flattened). */
  toolNames: string[];
}

interface Item {
  type?: string;
  role?: string;
  content?: { type?: string; text?: string }[] | string;
  tools?: unknown[];
  [key: string]: unknown;
}

export interface ResponsesBody {
  model?: string;
  instructions?: string;
  input?: Item[] | string;
  tools?: unknown[];
  reasoning?: { effort?: string } | null;
  prompt_cache_key?: string;
  previous_response_id?: string;
  generate?: boolean;
  [key: string]: unknown;
}

const textOf = (item: Item): string => (typeof item.content === 'string' ? item.content : (item.content ?? []).map((c) => c.text ?? '').join(''));

/** Ids differ per run and are not shown to the model: left out of what is counted and compared. */
function withoutIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutIds);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'id').map(([k, v]) => [k, withoutIds(v)]));
  return value;
}

function toolNames(tools: unknown[]): string[] {
  const out: string[] = [];
  for (const t of tools as { type?: string; name?: string; tools?: unknown[] }[]) {
    if (t.tools) out.push(...toolNames(t.tools).map((n) => `${t.name}.${n}`));
    else out.push(t.name ?? t.type ?? '?');
  }
  return out;
}

const firstLabel = (text: string) => /^\s*<([a-z_ -]+)>/i.exec(text)?.[1] ?? text.trim().split(/\s+/).slice(0, 4).join(' ');

/**
 * Splits one Responses API request into parts. `isBrain(text)` says whether a
 * text is Brain's prompt file (it replaces Codex's instructions, or arrives as
 * AGENTS.md).
 */
export function breakdown(body: ResponsesBody, isBrain: (text: string) => boolean): Breakdown {
  const parts = Object.fromEntries(PARTS.map((p) => [p, 0])) as Record<Part, number>;
  const otherLabels: Record<string, number> = {};
  const names: string[] = [];
  const add = (part: Part, n: number, label?: string) => {
    parts[part] += n;
    if (part === 'other' && label) otherLabels[label] = (otherLabels[label] ?? 0) + n;
  };
  if (body.instructions) add(isBrain(body.instructions) ? 'brainPrompt' : 'codexBase', countTokens(body.instructions));
  if (body.tools?.length) {
    add('tools', countTokens(JSON.stringify(withoutIds(body.tools))));
    names.push(...toolNames(body.tools));
  }
  const items = typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: body.input } as Item] : (body.input ?? []);
  const lastUser = items.map((it, i) => (it.type === 'message' && it.role === 'user' && !/^\s*<environment_context>/.test(textOf(it)) ? i : -1)).filter((i) => i >= 0).at(-1);
  items.forEach((item, i) => {
    if (item.type === 'additional_tools' || (item.tools && !item.content)) {
      add('tools', countTokens(JSON.stringify(withoutIds(item.tools ?? []))));
      names.push(...toolNames(item.tools ?? []));
      return;
    }
    const text = textOf(item);
    if (item.type !== 'message') {
      add('other', countTokens(text || JSON.stringify(withoutIds(item))), item.type ?? 'item');
      return;
    }
    const n = countTokens(text);
    if (isBrain(text)) add('brainPrompt', n);
    else if (/^\s*You are Codex/.test(text)) add('codexBase', n);
    else if (/^\s*<environment_context>|^\s*# AGENTS\.md instructions/.test(text)) add('environment', n);
    else if (i === lastUser || (item.role === 'assistant' && i < (lastUser ?? -1))) add('conversation', n);
    else add('other', n, firstLabel(text));
  });
  return { parts, total: PARTS.reduce((s, p) => s + parts[p], 0), otherLabels, toolNames: names };
}

/** The request as the model would read it, in order, without ids: what a prefix cache compares. */
export function rendered(body: ResponsesBody): string {
  const out: string[] = [];
  if (body.instructions) out.push(`system:${body.instructions}`);
  if (body.tools?.length) out.push(`tools:${JSON.stringify(withoutIds(body.tools))}`);
  const items = typeof body.input === 'string' ? [{ type: 'message', role: 'user', content: body.input } as Item] : (body.input ?? []);
  for (const item of items) out.push(item.type === 'message' ? `${item.role}:${textOf(item)}` : `${item.type}:${JSON.stringify(withoutIds(item))}`);
  return out.join('\n<|sep|>\n');
}

/** Tokens two encodings share from the start. */
export function commonPrefix(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/** What OpenAI's prompt cache bills as cached for a shared prefix: nothing under 1,024 tokens, then in steps of 128. */
export const cacheable = (prefix: number): number => (prefix < 1024 ? 0 : Math.floor(prefix / 128) * 128);
