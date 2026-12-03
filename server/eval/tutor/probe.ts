/**
 * S-288, S-289: a provider that wraps the real one for the evals.
 *
 * - **Profile:** every request is split into the sections it is made of
 *   (instructions by heading, the topic context by part, the summary, the
 *   history, the app's notes, the new message, tool specs), counted in
 *   characters; the report turns characters into tokens with the measured
 *   tokens of each call.
 * - **First token:** the time from the request to the first text.
 * - **Forced replay:** with `force` set, the real model still answers (its reply
 *   is kept as the candidate, with its real usage), but the app receives the
 *   reference reply instead, so the thread goes on exactly as in the reference
 *   transcript and two versions of the code answer the very same history.
 */
import type { ChatRequest, Delta, Provider, ProviderSettings } from '../../src/ai/types';

export interface Captured {
  thread: boolean;
  model: string;
  text: string;
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number; thinking?: number };
  ttftMs: number | null;
  ms: number;
  profile: Record<string, number>;
  error?: string;
}

export interface Probe extends Provider {
  /** The reference reply the app gets for the next thread turn (forced replay); null passes the real reply through. */
  force: string | null;
  calls: Captured[];
}

const NOTE = /\n*\[Note from the app, not from the learner:[\s\S]*$/;

/** Which part of the topic context a paragraph is, by how it starts (see `renderTopicContext`). */
const CONTEXT_PARTS: [RegExp, string][] = [
  [/^## Context/, 'context.header'],
  [/^Topic: /, 'context.topic'],
  [/^Learner's level/, 'context.level'],
  [/^Levels:/, 'context.levels'],
  [/^Prerequisites:/, 'context.prereqs'],
  [/^Opens:/, 'context.opens'],
  [/^Related:/, 'context.related'],
  [/^Same cluster:/, 'context.cluster'],
  [/^Part of goals/, 'context.goals'],
  [/^Part of the learner's course/, 'context.courses'],
  [/^Open misconceptions/, 'context.misconceptions'],
  [/^Sessions here/, 'context.sessions'],
  [/^Their note/, 'context.note'],
  [/^Recent learning elsewhere/, 'context.elsewhere'],
  [/^How they learn/, 'context.profile'],
  [/^Visual shapes/, 'context.visualShapes'],
  [/^Visual preferences/, 'context.visualGuidance'],
  [/^Steps to /, 'context.steps'],
];

function add(out: Record<string, number>, key: string, n: number): void {
  if (n > 0) out[key] = (out[key] ?? 0) + n;
}

function slug(title: string): string {
  return title.toLowerCase().replace(/[`'"(),/]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

/** The characters of a request by section. */
export function profileRequest(request: ChatRequest): Record<string, number> {
  const out: Record<string, number> = {};
  // Instructions: by level-2 heading.
  const system = request.system ?? '';
  for (const part of system.split(/\n(?=## )/)) {
    const m = /^## (.+)\n/.exec(part);
    add(out, `instructions.${m ? slug(m[1]!) : 'preamble'}`, part.length);
  }
  // The topic context: by paragraph.
  for (const para of (request.context ?? '').split(/\n\n/)) {
    const key = CONTEXT_PARTS.find(([re]) => re.test(para))?.[1] ?? (/visual/i.test(para.slice(0, 80)) ? 'context.visualGuidance' : 'context.other');
    add(out, key, para.length + 2);
  }
  add(out, 'summary', request.summary?.length ?? 0);
  for (const m of request.history) {
    const note = NOTE.exec(m.content)?.[0] ?? '';
    const body = m.content.slice(0, m.content.length - note.length);
    const shown = (body.match(/\[an? [a-z-]+ visual[^\]]*was shown here\]/g) ?? []).join('').length;
    add(out, m.role === 'user' ? 'history.learner' : 'history.tutor', body.length - shown);
    add(out, 'history.visualRefs', shown);
    add(out, 'history.notes', note.length);
  }
  const note = NOTE.exec(request.user)?.[0] ?? '';
  add(out, 'message.text', request.user.length - note.length);
  if (note) {
    const visuals = /here is the visual format[\s\S]*/.exec(note)?.[0].length ?? 0;
    add(out, 'message.visualFormat', visuals);
    add(out, 'message.notes', note.length - visuals);
  }
  add(out, 'tools', request.tools.length ? JSON.stringify(request.tools).length : 0);
  add(out, 'images', (request.images?.length ?? 0) * 1600 * 4);
  return out;
}

/** The coarse groups of the owner's list: instructions, profile, topic context, history, tool results, visuals, notes. */
export function groupOf(key: string): string {
  if (key === 'context.profile' || key === 'context.level') return 'profile';
  if (key === 'context.note' || key === 'history.notes' || key === 'message.notes') return 'notes';
  if (key.startsWith('context.visual') || key === 'history.visualRefs' || key === 'message.visualFormat' || key === 'instructions.visuals') return 'visuals';
  if (key === 'tools') return 'tool specs';
  if (key.startsWith('context.')) return 'topic context';
  if (key.startsWith('history.') || key === 'summary') return 'history';
  if (key.startsWith('message.')) return 'message';
  if (key.startsWith('instructions.')) return 'instructions';
  return key;
}

/** The characters of a reply by what they are: prose, visual specs, app blocks, pages. */
export function profileReply(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  let rest = text;
  for (const [re, key] of [
    [/```visual[^\n]*\n[\s\S]*?(?:```|$)/g, 'visuals'],
    [/```page[^\n]*\n[\s\S]*?(?:```|$)/g, 'page'],
    [/```(?:brain|session|note|steps|offmap)[^\n]*\n[\s\S]*?(?:```|$)/g, 'blocks'],
  ] as [RegExp, string][]) {
    for (const m of rest.matchAll(re)) add(out, key, m[0].length);
    rest = rest.replace(re, '');
  }
  add(out, 'prose', rest.length);
  return out;
}

/**
 * Forced runs replay identical histories, so a run would read the cache an
 * earlier run wrote (Claude Code keeps it an hour) and its tokens would depend
 * on the order of runs. A marker per run at the very start of every prompt
 * keeps each run's cache its own; within a run, lanes share it as one
 * learner's threads do.
 */
export function probeProvider(real: Provider, run = ''): Probe {
  const probe: Probe = {
    ...real,
    force: null,
    calls: [],
    async *chat(request: ChatRequest, settings: ProviderSettings): AsyncIterable<Delta> {
      const forced = request.thread ? probe.force : null;
      probe.force = null;
      const started = Date.now();
      const captured: Captured = { thread: Boolean(request.thread), model: request.model, text: '', usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, ttftMs: null, ms: 0, profile: profileRequest(request) };
      probe.calls.push(captured);
      try {
        const sent = run ? { ...request, system: `<!-- eval run ${run} -->\n${request.system}` } : request;
      for await (const d of real.chat(sent, settings)) {
          if (d.type === 'text') {
            captured.ttftMs ??= Date.now() - started;
            captured.text += d.text;
            if (forced == null) yield d;
            continue;
          }
          if (d.type === 'usage') {
            captured.model = d.model;
            captured.usage.input += d.usage.inputTokens;
            captured.usage.cacheRead += d.usage.cacheReadTokens;
            captured.usage.cacheWrite += d.usage.cacheWriteTokens;
            captured.usage.output += d.usage.outputTokens;
            if (d.usage.thinkingTokens != null) captured.usage.thinking = (captured.usage.thinking ?? 0) + d.usage.thinkingTokens;
          }
          yield d;
        }
      } catch (error) {
        captured.error = (error as Error).message;
        if (forced == null) throw error;
      } finally {
        captured.ms = Date.now() - started;
      }
      if (forced != null) yield { type: 'text', text: forced };
    },
  };
  return probe;
}
