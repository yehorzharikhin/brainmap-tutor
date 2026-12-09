import { brainTools, cleanSessionPayload, normalizeKind, salvageVisual, LEVEL_NAMES, notOnMap, parseOffMap, parseReplyActions, parseSessionBlocks, parseStepsBlock, parseVisual, resolveTopicRef, runTool, stripReplyBlocks, suitedKinds, askedKinds, visualShapes, VISUAL_SHAPES, type VisualKind, type BrainPort, type ToolDef } from '@brain/core';
import { renderTopicContext, type TopicContextData } from './context';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { and, asc, desc, eq, gt, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { BrainConfig } from '../config';
import * as t from '../db/schema';
import type { Store } from '../store';
import type { Tutor } from '../tutor';
import { Keys, type KeyProvider } from './keys';
import { budgetTokens } from './pricing';
import { usagePeriods, usageSince } from './usage';
import { endMessage, modeById, tutorSystemPrompt, type TutorMode } from './prompt';
import { VisualPrefs } from '../visual-prefs';
import { MAX_SOURCE_CHARS } from '../sources';
import { Steps } from '../steps';
import { Pages } from '../pages';
import { modeEffect, type LearningMode } from './learning-mode';
import { ProviderError, type ChatImage, type ChatTurn, type Delta, type Provider, type ProviderSettings, type ToolSpec } from './types';

/** What the browser receives, one JSON object per line, while a turn runs. */
/** Something attached to a learner's message in Learn (S-63): a document's text or an image. */
export const MAX_ATTACHMENTS = 6;
/** Documents in one message, together: about as much as a first map reads. */
const MAX_ATTACHED_CHARS = 90_000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const IMAGE_EXT: Record<(typeof IMAGE_TYPES)[number], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** A name past 200 characters, or a document past what one reads (`MAX_SOURCE_CHARS`), is cut, not refused (S-335: a long paste was refused as "Nothing to send." once the field had emptied). */
const AttachmentName = z.string().min(1).transform((name) => name.slice(0, 200));
export const AttachmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), name: AttachmentName, text: z.string().min(1) }),
  // About 5 MB of image, as base64.
  z.object({ kind: z.literal('image'), name: AttachmentName, mime: z.enum(IMAGE_TYPES), data: z.string().min(8).max(7_000_000).regex(/^[A-Za-z0-9+/=]+$/) }),
]);
export type Attachment = z.infer<typeof AttachmentSchema>;
/** What a message keeps about its attachments, for showing them again. */
interface AttachmentMeta {
  kind: 'text' | 'image';
  name: string;
  chars?: number;
  file?: string;
}

/** A step a reply took (a block applied, a picture mended), kept with the reply; a saved result keeps its undo id (S-330). */
type ToolStep = { name: string; ok: boolean; undoId?: number; undone?: boolean };

export type TurnEvent =
  | { type: 'start'; threadId: string; mode: string; model: string; provider: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; phase: 'start' | 'end'; ok?: boolean }
  | { type: 'done'; messageId: number; tokens: number; costUsd: number | null }
  | { type: 'budget'; used: number; budget: number }
  | { type: 'error'; message: string };

export interface AiSettings {
  provider: string | null;
  /** Per provider: the chosen models, and the models its endpoint was found to offer (S-108). */
  models: Record<string, { strong?: string; light?: string; known?: string[] }>;
  baseUrl: string;
  /** Daily token budget (input + output, cache reads at a tenth); 0 = none. */
  dailyBudget: number;
  /** Providers that passed "Test connection" at least once. */
  answered?: string[];
}

export const AiSettingsPatch = z.object({
  provider: z.string().max(40).nullable().optional(),
  models: z.record(z.string(), z.object({ strong: z.string().max(80).optional(), light: z.string().max(80).optional(), known: z.array(z.string().max(80)).max(40).optional() })).optional(),
  baseUrl: z.string().max(300).optional(),
  dailyBudget: z.number().int().min(0).max(100_000_000).optional(),
});

/** The whole prompt of "Test connection". */
const CONNECTION_TEST = 'Connection test from Brain. Reply with the single word: Ready';

/**
 * S-73, S-282: once a thread's messages pass SUMMARIZE_AFTER characters, all
 * but the last KEEP_RECENT fold into a summary; until then a turn carries every
 * message since the last summary, each clipped, so the conversation only
 * grows and each turn re-reads the last one from the cache.
 */
// S-282: high, now that the history is a cached prefix: a summary re-writes the context and the kept messages, a longer history is read back at a tenth of the price.
const SUMMARIZE_AFTER = 32_000;
const KEEP_RECENT = 6;
const HISTORY_CLIP = 1500;
/** How much of a clipped reply is kept from its end: the question comes last, and the next message answers it. */
const HISTORY_TAIL = 500;
/** After this long without a message the thread's context is read again: the provider's cache is cold by then, and the level, the date and what was learned elsewhere may have changed. */
const CONTEXT_KEPT_MS = 60 * 60_000;
const TOOL_RESULT_LIMIT = 20_000;
const KEY_OF: Record<string, KeyProvider> = { anthropic: 'anthropic', openai: 'openai', gemini: 'gemini' };

type Inject = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => Promise<{ status: number; data: unknown }>;

/**
 * The in-app tutor (A18): per-topic threads on the learner's chosen provider,
 * with the same tools as the MCP server (called in-process through the HTTP
 * routes, so validation, Undo and the live push are the same), compact
 * context, cached prompts, summaries of long threads, and a usage ledger.
 */
/**
 * A past reply of the tutor as the next turn reads it (S-73): no app blocks, visuals named instead of carried,
 * clipped in the middle (its end is the question the next message answers). A learner's message is never compacted: it is read back exactly as it was sent, so an attached document
 * or a long paste stays whole (cut after one turn, the tutor lost it and the cached prefix broke at that message).
 */
function compactMessage(content: string): string {
  const text = stripReplyBlocks(content).replace(/```visual[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, body: string) => {
    const kind = /"kind"\s*:\s*"([a-z-]+)"/.exec(body)?.[1] ?? 'visual';
    const title = /"title"\s*:\s*"([^"]{1,80})"/.exec(body)?.[1];
    return `[a ${kind} visual${title ? `: ${title}` : ''} was shown here]`;
  });
  // Only where the cut saves something (a reply of 1,501 characters came back as 1,509), and never inside a character
  // that takes two code units.
  if (text.length <= HISTORY_CLIP + CUT_MARK.length) return text;
  const high = (at: number) => at > 0 && (text.charCodeAt(at - 1) & 0xfc00) === 0xd800;
  const head = HISTORY_CLIP - HISTORY_TAIL;
  const tail = text.length - HISTORY_TAIL;
  return `${text.slice(0, high(head) ? head - 1 : head)}${CUT_MARK}${text.slice(high(tail) ? tail + 1 : tail)}`;
}
const CUT_MARK = '… (cut) …';


/** An attached document inside a learner's message, as `withAttachments` wrote it. */
const ATTACHED_DOCUMENT = /\[Attached document: (.*?)(?: \(cut short: too long to send whole\))?\]\n[\s\S]*?\n\[End of \1\]/g;

/**
 * What the tutor reads in place of a document it no longer carries: one of an earlier session, or one of this session
 * that the documents attached after it pushed out (asking for it again would push out another).
 */
const droppedDocument = (name: string, thisSession = false) =>
  thisSession
    ? `[Attached document: ${name}; its text is no longer sent: the documents attached after it fill what is sent each turn, so ask the learner which one to work from if it is needed]`
    : `[Attached document: ${name}; its text is not sent again, ask the learner to attach it again if it is needed]`;

/** A learner's message with each attached document named in a line instead of carried. */
const withoutDocuments = (content: string) => content.replace(ATTACHED_DOCUMENT, '[Attached document: $1]');
/**
 * Whether a message was sent with attachments: only those hold documents the app framed. Text a learner typed or
 * pasted that looks like one (a piece of an exported chat) is theirs, and was replaced by a line naming a document
 * that was never attached.
 */
const attached = (meta: unknown) => Boolean((meta as { attachments?: unknown } | null)?.attachments);

/** S-292: the one-off request that repairs a visual spec. */
const REPAIR_SYSTEM = 'You fix visual specs for a tutoring app. You get a JSON spec the app could not draw, the reason, and the JSON shapes of the kinds it uses. Answer with the corrected JSON object only: keep its content and intent, change only what the reason and the shapes require (an explorer stage needs title, text and a panel holding a full spec of another kind; a composite needs 2-3 panels). Formulas are arithmetic over the names the spec declares.';

/**
 * 8C: a topic where a derivation is likely to help: its own words (title, summary, cluster), or its domain's id, where
 * a science or AI domain counts as a whole ("science", "data-science", "ai"; not "political-science", "tax-law" or
 * "ai-ethics"). In a topic's words they gave the shape to "Stress and mental health" and "Sleep science"; "proof" and
 * "law" count only as maths says them ("proofs", "laws of motion", "Newton's laws"; not "Proofreading", "Criminal law").
 */
const MATH_STEMS = '(?:math|quant|formula|equation|derivative|integral|theorem|probabilit|statistic|matrix|matrices|vector|gradient|calculus|algebra|transform|regression|estimat|likelihood|entropy|energy)\\w*';
const MATHY = new RegExp(`\\b(?:${MATH_STEMS}|proofs?\\b|(?:series|forces?|rates?)\\b|laws? of\\b)|[’']s laws?\\b`, 'i');
const MATHY_DOMAIN = new RegExp(`^(?:(?:data|natural|physical|earth|computer)-)?sciences?$|^ai$|^(?:math|statistic|physics)\\w*$|\\b${MATH_STEMS}`, 'i');
/** Whether a derivation is a shape that suits a topic: its own words (title, summary, cluster) or its domain's id. */
export const suitsDerivation = (words: string, domainId = ''): boolean => MATHY.test(words) || MATHY_DOMAIN.test(domainId);

/**
 * A learner's message that may be a skip: "skip this", "I already know it", "I've seen this before", "I'm familiar with
 * this". Not the things named with the word ("a skip list", "a skip scan"), not "don't skip the proof", and not a denial
 * ("I have not seen this before", "I'm not familiar with it", "I can't say I already know this").
 */
const NOT_SKIP = "(?<!\\b(?:not|never|cannot|without|(?:do|does|did|ca|wo|could|should|would|must)n[’']?t)\\s)";
const DENIED = "(?<!\\b(?:not|never|(?:do|does|did|have|has|had|is|are|was|were|ca|wo|could|should|would)n[’']?t)\\s(?:\\w+\\s){0,2})";
const THING = '(?:lists?|connections?|grams?|links?|pointers?|counts?|counting|scans?)';
const IT = '(?:this|that|it|these|those)';
const SAYS_KNOWN = new RegExp(
  `\\b(?:${[
    // "Skip" as a request: before what is skipped or at the end ("skip this", "can we skip to the quiz?", "skip the
    // warm-up", "skip"), not in an answer ("you skip the header row", "skip index 0") or a thing's name ("a skip list").
    `${NOT_SKIP}skip(?:ping)?(?![ -]${THING}\\b)(?=[ \\t]+(?:this|that|it|ahead|on|over|past|forward|to|please|for now|the[ \\t]+(?:\\w+[ \\t]+)?(?:part|section|step|topic|warm-?up|intro\\w*|basics|lesson|review|quiz|theory|proof|rest of (?:this|the) (?:topic|lesson|session)))\\b|[ \\t]*[.!?]?[ \\t]*$)`,
    // "I know this", "I know it, next", "I know these already": the commonest way to say it.
    `${DENIED}I (?:already )?know ${IT}(?: one| stuff| topic| part)?(?: already| well)?(?=[ \\t]*(?:[.!,;]|$))`,
    // "We covered this in class", "I did this last semester".
    `${DENIED}(?:did|covered|learned|learnt|studied|took) ${IT} (?:in class|at school|last (?:week|term|semester|year))`,
    `${DENIED}I(?:[’']ve| have|[’']d| had|[’']m| am)? (?:\\w+ )?already (?:know|knew|done|did|covered|learned|learnt|seen|studied|understand|familiar)`,
    `${DENIED}already (?:know|knew|done|did|covered|learned|learnt|studied) ${IT}`,
    `${DENIED}(?:know|knew|done|did|seen|covered|studied|learned|learnt) (?:(?:all|most) of )?${IT}(?: (?:in|at) \\w+)? (?:already|before)`,
    `${DENIED}I (?:\\w+ )?know [\\w ,]{1,40}? already`,
    `${DENIED}familiar with ${IT}`,
  ].join('|')})\\b`,
  'i',
);
/** Said once to the tutor when the learner goes on talking after End. */
const SESSION_OVER = 'This session is over and saved; the learner is now just talking with you. Answer what they ask: mark no step and do not point at End (a new session starts from the buttons above the message field).';
/** Said once to the tutor in a chat with no session: never started, started fresh, or stopped by the learner (S-333). */
const NO_SESSION = 'No session is open in this chat; the learner is just talking with you. Answer what they ask: plan and mark no step and do not point at End (a session starts from the buttons above the message field).';

/** The kind of session row a chat's mode keeps (a relearn is learning; practice is reviewing). */
export const sessionKind = (mode: string): 'learn' | 'review' | 'quiz' => (mode === 'quiz' ? 'quiz' : mode === 'review' || mode === 'practice' ? 'review' : 'learn');

/** The marks in a chat that begin or end a session: its opening line, a fresh start, a stop, an End message. */
const SESSION_MARK = sql`(json_extract(${t.threadMessages.meta}, '$.mode') is not null or json_extract(${t.threadMessages.meta}, '$.fresh') is not null or json_extract(${t.threadMessages.meta}, '$.stopped') is not null or json_extract(${t.threadMessages.meta}, '$.end') is not null)`;
type Mark = 'mode' | 'fresh' | 'stopped' | 'end' | null;
const markOf = (role: string, meta: unknown): Mark => {
  const m = (meta ?? {}) as { mode?: unknown; fresh?: unknown; stopped?: unknown; end?: unknown };
  if (role === 'event') return m.mode ? 'mode' : m.fresh ? 'fresh' : m.stopped ? 'stopped' : null;
  return role === 'user' && m.end ? 'end' : null;
};
/** S-292: a message that asks for the whole idea as one large visual (the explorer). */
const ASKS_FOR_EXPLORER = /\b(explorer|whole (?:idea|thing|concept|process|of)|big picture|all of it|end to end|step by step from)\b/i;

/** S-282: a learner message reads next turn as it was sent, the app's notes included, so the cached prefix holds. */
function withNotes(content: string, meta: unknown): string {
  const notes = (meta as { notes?: unknown } | null)?.notes;
  return typeof notes === 'string' && notes ? `${content}\n\n${notes}` : content;
}

/** S-295: how long a deleted chat can still be put back (the toast offers Undo for 6 s). */
export const HOLD_MS = 5 * 60_000;

/** A session left open in the app ends this long after its last turn. */
export const IDLE_MS = 30 * 60_000;

export class ChatTutor {
  readonly keys: Keys;
  private readonly tools: ToolDef[] = brainTools().filter((d) => d.inApp);
  private readonly specs: ToolSpec[] = this.tools.map((d) => {
    const { $schema: _, ...schema } = z.toJSONSchema(z.object(d.shape), { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    return { name: d.name, description: d.description, inputSchema: schema };
  });
  private systemCache: Map<string, string> | null = null;
  private readonly beats = new Map<string, ReturnType<typeof setInterval>>();
  /** Stops a thread's beat half an hour after its last turn: a session left open in the app then ends. */
  private readonly idle = new Map<string, ReturnType<typeof setTimeout>>();
  /** One per reply in progress: `stop()` ends them all. */
  private readonly replies = new Set<AbortController>();
  /** The reply in progress in each chat, for the composer's Stop (`stopReply`). */
  private readonly stoppers = new Map<string, AbortController>();
  private readonly running = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly tutor: Tutor,
    private readonly config: BrainConfig,
    readonly providers: Provider[],
    private readonly inject: Inject,
  ) {
    this.keys = new Keys(config);
    this.visuals = new VisualPrefs(store, tutor);
    this.steps = new Steps(store);
    this.pages = new Pages(store);
  }

  /** A3: verdicts on visuals and what the tutor reads from them. */
  readonly visuals: VisualPrefs;
  /** S-126: the steps a level is walked in. */
  readonly steps: Steps;
  /** S-230: pages the tutor wrote, kept per topic. */
  readonly pages: Pages;
  /** Threads whose visual ratings changed since their context was built; the next turn carries the new guidance. */
  readonly visualNews = new Set<string>();
  /** The last visual in a thread that could not be drawn, told to the model on the next turn. */
  private visualErrors = new Map<string, string>();
  /** S-288: a thread's summary while it is being written (the evals wait for it, so runs compare). */
  readonly summarizing = new Map<string, Promise<boolean>>();
  /** S-295: chats deleted a moment ago, kept only in memory until Undo is no longer offered. */
  private readonly removed = new Map<string, { thread: typeof t.threads.$inferSelect; messages: Array<typeof t.threadMessages.$inferSelect>; at: number }>();
  /** Rolls for exploring a less-tried visual kind (A3); replaced in tests. */
  random: () => number = Math.random;

  get toolNames(): string[] {
    return this.tools.map((d) => d.name);
  }

  private get db() {
    return this.store.db;
  }

  // ----- settings and providers -----

  settings(): AiSettings {
    const raw = (this.tutor.profile().preferences as { ai?: Partial<AiSettings> }).ai ?? {};
    return { provider: raw.provider ?? null, models: raw.models ?? {}, baseUrl: raw.baseUrl ?? '', dailyBudget: raw.dailyBudget ?? 0, answered: raw.answered ?? [] };
  }

  updateSettings(patch: z.infer<typeof AiSettingsPatch>): AiSettings {
    const current = this.settings();
    const next: AiSettings = { ...current, ...patch, models: { ...current.models, ...(patch.models ?? {}) } } as AiSettings;
    this.tutor.updateSettings({ ai: next } as never);
    return this.settings();
  }

  /** Whether this provider has ever answered here: a passed test or any recorded use. Only the subscription needs it. */
  hasAnswered(providerId: string): boolean {
    if (!this.providers.find((p) => p.id === providerId)?.subscription) return true;
    if (this.settings().answered?.includes(providerId)) return true;
    return this.db.select({ id: t.aiUsage.id }).from(t.aiUsage).where(eq(t.aiUsage.providerId, providerId)).limit(1).all().length > 0;
  }

  providerSettings(provider: Provider): ProviderSettings {
    const key = KEY_OF[provider.id];
    return { apiKey: key ? this.keys.get(key) : undefined, baseUrl: provider.id === 'openai' ? this.settings().baseUrl || undefined : undefined };
  }

  async providersView() {
    const settings = this.settings();
    const list = await Promise.all(
      this.providers.map(async (p) => {
        const key = KEY_OF[p.id];
        const chosen = settings.models[p.id] ?? {};
        return {
          id: p.id,
          label: p.label,
          blurb: p.blurb,
          needsKey: p.needsKey,
          setup: p.subscription?.setup(process.platform) ?? null,
          keySource: key ? this.keys.source(key) : null,
          status: await p.status(this.providerSettings(p)).catch(() => ({ ready: false, detail: 'Could not check.' })),
          models: { strong: chosen.strong ?? p.models.strong, light: chosen.light ?? p.models.light, choices: chosen.known?.length ? chosen.known : p.models.choices },
        };
      }),
    );
    const active = await this.activeProvider();
    // Connected means the learner chose a provider and it is set up; until then the app opens "Connect your AI".
    // The subscription is "found on this computer" long before it is signed in: it counts once it has answered (R2 friction 3).
    const connected = Boolean(settings.provider && list.find((p) => p.id === settings.provider)?.status.ready && this.hasAnswered(settings.provider));
    return { providers: list, active: active?.id ?? null, connected, settings, keysFile: this.config.privateDir ? 'private/.env' : '.demo-data/.env' };
  }

  /**
   * "Test connection": one tiny request to a provider with its light model,
   * so the learner sees it work (or why not) before relying on it.
   */
  async testConnection(providerId?: string): Promise<{ ok: true; provider: string; model: string; ms: number; reply: string } | { ok: false; provider: string | null; detail: string }> {
    const provider = providerId ? this.providers.find((p) => p.id === providerId) : await this.activeProvider();
    if (!provider) return { ok: false, provider: providerId ?? null, detail: 'Choose one of the options first.' };
    const settings = this.providerSettings(provider);
    const status = await provider.status(settings).catch(() => ({ ready: false, detail: 'Could not check.' }));
    if (!status.ready) return { ok: false, provider: provider.id, detail: status.detail };
    let model = this.modelFor(provider, 'light');
    const signal = AbortSignal.timeout(90_000);
    const started = Date.now();
    let reply = '';
    // S-108: when the endpoint lists its models and ours is not among them, use the best ones it has.
    const offered = provider.listModels ? await provider.listModels(settings, AbortSignal.timeout(15_000)).catch(() => []) : [];
    if (offered.length > 0 && !offered.includes(model)) {
      const light = offered.find((m) => /mini|nano|small|lite|haiku/i.test(m)) ?? offered[0]!;
      const current = this.settings().models[provider.id] ?? {};
      this.updateSettings({ models: { [provider.id]: { strong: offered.includes(current.strong ?? provider.models.strong) ? (current.strong ?? provider.models.strong) : offered[0]!, light, known: offered.slice(0, 12) } } });
      model = light;
    } else if (offered.length > 0) {
      this.updateSettings({ models: { [provider.id]: { ...this.settings().models[provider.id], known: offered.slice(0, 12) } } });
    }
    try {
      for await (const delta of provider.chat(
        { system: CONNECTION_TEST, context: '', history: [], user: 'Are you there?', model, effort: 'low', tools: [], runTool: async () => ({ ok: false, text: 'No tools here.' }), signal },
        settings,
      )) {
        if (delta.type === 'text') reply += delta.text;
        if (delta.type === 'usage') this.record(provider.id, delta.model, null, 'test', delta.usage);
      }
    } catch (error) {
      const detail = signal.aborted ? 'No answer within 90 seconds.' : error instanceof Error ? error.message : 'The request failed.';
      return { ok: false, provider: provider.id, detail };
    }
    if (!reply.trim()) return { ok: false, provider: provider.id, detail: 'The model answered with nothing.' };
    const answered = this.settings().answered ?? [];
    if (!answered.includes(provider.id)) this.tutor.updateSettings({ ai: { ...this.settings(), answered: [...answered, provider.id] } } as never);
    return { ok: true, provider: provider.id, model, ms: Date.now() - started, reply: reply.trim().slice(0, 80) };
  }

  /**
   * Dictation through the connected provider (S-62). `null` when it has no
   * speech to text, so the browser falls back to its local model.
   */
  async transcribe(wav: Uint8Array): Promise<string | null> {
    const provider = await this.activeProvider();
    if (!provider?.transcribe) return null;
    try {
      return await provider.transcribe(wav, this.providerSettings(provider), AbortSignal.timeout(60_000));
    } catch (error) {
      if (error instanceof ProviderError) return null;
      throw error;
    }
  }

  /** The chosen provider, or the first ready one. */
  /** S-231: whether the model in use can search the web (and which one it is). */
  async webAccess(): Promise<{ provider: string | null; browses: boolean }> {
    const provider = await this.activeProvider();
    return { provider: provider?.label ?? null, browses: Boolean(provider?.browses) };
  }

  async activeProvider(): Promise<Provider | null> {
    const chosen = this.providers.find((p) => p.id === this.settings().provider);
    if (chosen) return chosen;
    for (const p of this.providers) {
      if ((await p.status(this.providerSettings(p)).catch(() => ({ ready: false }))).ready) return p;
    }
    return null;
  }

  modelFor(provider: Provider, tier: 'strong' | 'light' | 'cheap'): string {
    const chosen = this.settings().models[provider.id] ?? {};
    // S-282: the cheap model only while the learner keeps the default light one (an endpoint of their own may not have it).
    if (tier === 'cheap') return chosen.light ?? provider.models.cheap ?? provider.models.light;
    return (tier === 'strong' ? chosen.strong : chosen.light) ?? provider.models[tier];
  }

  // ----- usage -----

  usedToday(now = new Date()): number {
    const day = now.toLocaleDateString('en-CA');
    const rows = this.db.select().from(t.aiUsage).where(eq(t.aiUsage.day, day)).all();
    return rows.reduce((sum, r) => sum + budgetTokens(r), 0);
  }

  usage(now = new Date()) {
    const since = new Date(now.getTime() - 6 * 86_400_000).toLocaleDateString('en-CA');
    const ledger = this.db.select().from(t.aiUsage).where(gte(t.aiUsage.day, [since, usageSince(now)].sort()[0]!)).all();
    const rows = ledger.filter((r) => r.day >= since);
    const days = new Map<string, { day: string; tokens: number; costUsd: number; calls: number }>();
    for (const r of rows) {
      const d = days.get(r.day) ?? { day: r.day, tokens: 0, costUsd: 0, calls: 0 };
      d.tokens += budgetTokens(r);
      d.costUsd += r.costUsd ?? 0;
      d.calls += 1;
      days.set(r.day, d);
    }
    const today = now.toLocaleDateString('en-CA');
    const plans = new Set(this.providers.filter((p) => p.subscription).map((p) => p.id));
    return {
      today: days.get(today) ?? { day: today, tokens: 0, costUsd: 0, calls: 0 },
      week: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      budget: this.settings().dailyBudget,
      // S-195: today, this week and this month, tokens in and out and what they cost.
      periods: usagePeriods(ledger, now, (id) => plans.has(id)),
    };
  }

  // ----- threads -----

  /**
   * The chats, newest first; with `query`, only those whose topic name or any message holds it (S-320).
   * One statement for the list: a chat's own columns (not the context kept with it, several kB a chat), whether it
   * has been used, and its last reply. (A query per chat made the list 13 to 32 ms at a year of chats.)
   */
  threads(query?: string) {
    const rows = this.db
      .select({
        id: t.threads.id,
        topicId: t.threads.topicId,
        mode: t.threads.mode,
        updatedAt: t.threads.updatedAt,
        title: t.topics.title,
        level: t.mastery.level,
        last: sql<string | null>`(select m.content from thread_messages m where m.thread_id = ${t.threads.id} and m.role = 'assistant' order by m.id desc limit 1)`,
      })
      .from(t.threads)
      .leftJoin(t.topics, eq(t.topics.id, t.threads.topicId))
      .leftJoin(t.mastery, eq(t.mastery.topicId, t.threads.topicId))
      // A thread that was only opened, never used, stays out of the list.
      .where(sql`exists (select 1 from thread_messages m where m.thread_id = ${t.threads.id})`)
      .orderBy(desc(t.threads.updatedAt))
      .all();
    const q = query?.trim().toLowerCase();
    // The database folds only the letters a to z, so a word with others is also looked for in capitals and with a
    // capital first ("über" finds "Über"); %, _ and \ in the words stand for themselves.
    const forms = q ? [...new Set(/[^\x00-\x7f]/.test(q) ? [q, q.toUpperCase(), q.replace(/(^|\s)\S/g, (c) => c.toUpperCase())] : [q])] : [];
    const holds = (words: string) => sql`${t.threadMessages.content} like ${`%${words.replace(/[\\%_]/g, '\\$&')}%`} escape '\\'`;
    const said = q
      ? new Set(
          this.db
            .selectDistinct({ id: t.threadMessages.threadId })
            .from(t.threadMessages)
            .where(and(inArray(t.threadMessages.role, ['user', 'assistant']), or(...forms.map(holds))))
            .all()
            .map((r) => r.id),
        )
      : null;
    return rows
      .filter((row) => !q || said!.has(row.id) || (row.title ?? row.topicId).toLowerCase().includes(q))
      .map(({ last, title, level, ...row }) => ({ ...row, title: title ?? row.topicId, level: level ?? 0, preview: last ? preview(last) : '' }));
  }

  thread(id: string) {
    const thread = this.db.select().from(t.threads).where(eq(t.threads.id, id)).get();
    if (!thread) return null;
    const messages = this.db
      .select()
      .from(t.threadMessages)
      .where(eq(t.threadMessages.threadId, id))
      .orderBy(asc(t.threadMessages.id))
      .all()
      .filter((m) => !(m.meta as { hidden?: boolean } | null)?.hidden)
      .map((m) => ({ id: m.id, role: m.role, content: m.content, meta: this.withUndone(m.meta ?? {}), createdAt: m.createdAt }));
    const topic = this.db.select({ title: t.topics.title }).from(t.topics).where(eq(t.topics.id, thread.topicId)).get();
    return { id: thread.id, topicId: thread.topicId, title: topic?.title ?? thread.topicId, mode: thread.mode, targetLevel: thread.targetLevel, providerId: thread.providerId, running: this.running.has(id), messages };
  }

  /** Undo entries among these that were undone. */
  private undone(ids: number[]): Set<number> {
    if (!ids.length) return new Set();
    return new Set(this.db.select({ id: t.undoLog.id }).from(t.undoLog).where(and(inArray(t.undoLog.id, ids), sql`${t.undoLog.undoneAt} is not null`)).all().map((r) => r.id));
  }

  /** A message's tool steps as the app shows them: a saved result that was undone since is marked so (S-330). */
  private withUndone(meta: Record<string, unknown>): Record<string, unknown> {
    const tools = (meta as { tools?: ToolStep[] }).tools;
    const ids = (tools ?? []).flatMap((x) => (x.undoId ? [x.undoId] : []));
    if (!ids.length) return meta;
    const gone = this.undone(ids);
    return gone.size ? { ...meta, tools: tools!.map((x) => (x.undoId && gone.has(x.undoId) ? { ...x, undone: true } : x)) } : meta;
  }

  /** The topic's thread, created when missing. One thread per topic keeps a topic's story in one place. */
  openThread(topicId: string, now = new Date()): string {
    const existing = this.db.select({ id: t.threads.id }).from(t.threads).where(eq(t.threads.topicId, topicId)).get();
    if (existing) return existing.id;
    if (!this.db.select({ id: t.topics.id }).from(t.topics).where(eq(t.topics.id, topicId)).get()) throw new ProviderError(`No topic ${topicId}.`);
    const id = `th-${topicId}-${now.getTime().toString(36)}`;
    const iso = now.toISOString();
    this.db.insert(t.threads).values({ id, topicId, mode: 'learn', providerId: '', createdAt: iso, updatedAt: iso }).run();
    return id;
  }

  /**
   * S-320: a fresh start in a topic's chat. The conversation so far stays, folded above a divider, but the
   * tutor no longer sees it: the provider's own conversation and the summary are dropped, and the history
   * the model gets begins after the divider.
   */
  freshStart(id: string): 'missing' | 'running' | 'ok' {
    if (!this.db.select({ id: t.threads.id }).from(t.threads).where(eq(t.threads.id, id)).get()) return 'missing';
    if (this.running.has(id)) return 'running';
    const divider = this.add(id, 'event', 'Fresh start', { fresh: true });
    // The context goes too: it is read again with the next message (the level, the sessions and the steps as they are now).
    // The quiz or review a chat last ran is over too: a question after a fresh start went out under the quiz's prompt.
    this.db.update(t.threads).set({ externalId: null, summary: null, summarizedUpTo: divider, context: null, mode: 'learn', targetLevel: null }).where(eq(t.threads.id, id)).run();
    return 'ok';
  }

  /**
   * S-295: deletes a chat, the thread row and its messages only (sessions, levels, steps, notes, pages and visual
   * verdicts stay). What was removed is held in memory for `HOLD_MS`, so the toast's Undo can put it back.
   */
  removeThread(id: string, now = Date.now()): 'missing' | 'running' | 'ok' {
    const thread = this.db.select().from(t.threads).where(eq(t.threads.id, id)).get();
    if (!thread) return 'missing';
    if (this.running.has(id)) return 'running';
    const messages = this.db.select().from(t.threadMessages).where(eq(t.threadMessages.threadId, id)).orderBy(asc(t.threadMessages.id)).all();
    this.db.transaction((tx) => {
      tx.delete(t.threadMessages).where(eq(t.threadMessages.threadId, id)).run();
      tx.delete(t.threads).where(eq(t.threads.id, id)).run();
    });
    this.visualNews.delete(id);
    this.visualErrors.delete(id);
    this.prune(now);
    this.removed.set(id, { thread, messages, at: now });
    return 'ok';
  }

  /**
   * The learner stopped these topics' sessions with the stop button, which is final (the owner, 2026-12-09): a chat in
   * such a session says so with a line, and from there it has no session (no End, nothing for a walk to write up).
   */
  markStopped(topicIds: string[]): void {
    for (const topicId of new Set(topicIds)) {
      const thread = this.db.select({ id: t.threads.id }).from(t.threads).where(eq(t.threads.topicId, topicId)).get();
      if (!thread) continue;
      const here = this.sessionHere(thread.id);
      if (!here || here.recorded) continue;
      this.add(thread.id, 'event', 'Stopped, not saved', { stopped: true });
      this.unbeat(thread.id);
    }
  }

  /** Puts a chat deleted in the last `HOLD_MS` back as it was. A new chat on the same topic that is still empty gives way. */
  restoreThread(id: string, now = Date.now()): 'gone' | 'taken' | 'ok' {
    this.prune(now);
    const held = this.removed.get(id);
    if (!held) return 'gone';
    const other = this.db.select({ id: t.threads.id }).from(t.threads).where(eq(t.threads.topicId, held.thread.topicId)).get();
    if (other && this.db.select({ id: t.threadMessages.id }).from(t.threadMessages).where(eq(t.threadMessages.threadId, other.id)).limit(1).get()) return 'taken';
    this.db.transaction((tx) => {
      if (other) tx.delete(t.threads).where(eq(t.threads.id, other.id)).run();
      tx.insert(t.threads).values(held.thread).run();
      for (const message of held.messages) tx.insert(t.threadMessages).values(message).run();
    });
    this.removed.delete(id);
    return 'ok';
  }

  private prune(now: number): void {
    for (const [id, held] of this.removed) if (now - held.at > HOLD_MS) this.removed.delete(id);
  }

  private add(threadId: string, role: 'user' | 'assistant' | 'event', content: string, meta: Record<string, unknown> = {}): number {
    const iso = new Date().toISOString();
    const row = this.db.insert(t.threadMessages).values({ threadId, role, content, meta, createdAt: iso }).returning({ id: t.threadMessages.id }).get();
    this.db.update(t.threads).set({ updatedAt: iso }).where(eq(t.threads.id, threadId)).run();
    return row.id;
  }

  // ----- context -----

  private system(session?: string): string {
    // Read once per process (one per learning mode, S-282, S-292): the skill file changes only between releases, and a stable prompt is what makes caching work.
    const mode = this.learningModeId();
    // S-293: one prompt per learning mode and session mode (a quiz's prompt has no learning-session or steps sections).
    const key = `${mode}:${session ?? ''}`;
    this.systemCache ??= new Map();
    if (!this.systemCache.has(key)) this.systemCache.set(key, tutorSystemPrompt(this.config.repoRoot, this.config.dataDir, mode, session));
    return this.systemCache.get(key)!;
  }

  /** Compact context (S-73): this topic as short lines, its cluster, recent learning elsewhere (threads share memory), and the shapes of the visuals that suit it. */
  async buildContext(topicId: string, session = 'learn', now = new Date()): Promise<string> {
    const res = await this.inject('GET', `/api/topics/${encodeURIComponent(topicId)}/context`);
    if (res.status !== 200) throw new ProviderError(`Could not read topic ${topicId}.`);
    const data = res.data as TopicContextData;
    const recent = this.db
      .select({ topicId: t.sessions.topicId, title: t.topics.title, type: t.sessions.type, at: t.sessions.startedAt, levelAfter: t.sessions.levelAfter, summary: t.sessions.summary })
      .from(t.sessions)
      .leftJoin(t.topics, eq(t.topics.id, t.sessions.topicId))
      .where(and(ne(t.sessions.topicId, topicId), sql`${t.sessions.summary} is not null and ${t.sessions.summary} != ''`))
      .orderBy(desc(t.sessions.startedAt))
      .limit(3)
      .all();
    // A25: the courses this topic is part of; their materials are read on demand.
    const courseList = ((await this.inject('GET', '/api/courses')).data as { title: string; topicIds: string[]; materials: { name: string }[]; exams?: { title: string; date: string | null; topicIds: string[] }[] }[] | null) ?? [];
    const inCourses = courseList.filter((c) => c.topicIds.includes(topicId));
    const courses = inCourses.length
      ? `Part of the learner's course${inCourses.length > 1 ? 's' : ''} ${inCourses.map((c) => `"${c.title}" (materials: ${c.materials.map((m) => m.name).join(', ') || 'none'})`).join(' and ')}. When the course's framing, notation or exercises matter, read them with get_course_materials and teach to the course.${(() => {
          // S-142: the exams this topic is in, so the tutor teaches to what will be asked.
          const exams = inCourses.flatMap((c) => (c.exams ?? []).filter((e) => e.topicIds.includes(topicId)).map((e) => `"${e.title}"${e.date ? ` on ${e.date}` : ''}`));
          return exams.length ? ` This topic is in the exam${exams.length > 1 ? 's' : ''} ${exams.join(' and ')}: favour exam-style problems${exams.length > 1 ? ', and when you mention an exam, name every one it is in' : ''}.` : '';
        })()}`
      : '';
    const graph = this.store.graph();
    const state = this.store.state();
    const siblings = graph.topics
      .filter((x) => x.clusterId === data.topic.clusterId && x.id !== topicId)
      .map((x) => ({ topicId: x.id, title: x.title, level: state.mastery.get(x.id)?.level ?? 0 }));
    const domainId = this.store.index().domainOf.get(topicId) ?? null;
    const ranked = this.visuals.ranking(domainId).kinds.filter((k) => k.score > 0.2).map((k) => k.kind);
    const suited = suitedKinds({ title: data.topic.title, cluster: data.cluster?.name, summary: data.topic.summary }, ranked, this.learningMode().shapes);
    // S-292: Max learning asks for an explorer when a level hangs together, so its shape must be at hand (without it, stages came without their panel).
    // 8C (S-297, S-298): the big picture and the contrast carry the owner's teaching principles on any topic; a derivation where the topic is mathematical.
    const mathy = suitsDerivation(`${data.topic.title} ${data.topic.summary ?? ''} ${data.cluster?.name ?? ''}`, domainId ?? '');
    const always: VisualKind[] = ['concept-map', 'contrast', ...(mathy ? (['derivation'] as VisualKind[]) : [])];
    const base = [...new Set([...always, ...suited.filter((k) => !always.includes(k))])];
    const kinds: VisualKind[] = this.learningModeId() === 'max' ? [...base, 'explorer'] : base;
    // Steps belong to a learning session: a review, a quiz and practice mark none, and a relearn's would be those of the
    // next level up, not of the level being relearned.
    const stepLines = session === 'learn' ? this.steps.forTutor(topicId) : null;
    return (stepLines ? (ctx: string) => `${ctx}\n\n${stepLines}` : (ctx: string) => ctx)(renderTopicContext(data, {
      today: now.toLocaleDateString('en-CA'),
      siblings,
      courses,
      recentElsewhere: recent.map((s) => `- ${new Date(s.at).toLocaleDateString('en-CA')} ${s.title ?? s.topicId} (${s.topicId}) ${s.type}${s.levelAfter != null ? ` → ${LEVEL_NAMES[s.levelAfter]}` : ''}: ${(s.summary ?? '').slice(0, 200)}`),
      visual: kinds.length ? `${this.visuals.guidance(topicId)}\n\n${visualShapes(kinds)}` : this.visuals.guidance(topicId),
    }));
  }

  /**
   * S-152: a topic the map lacks is offered once. Names offered before are
   * left out, unless the learner's own message asks to add something.
   */
  private notOfferedBefore(names: string[], said: string): string[] {
    if (names.length === 0) return names;
    const before = new Set(((this.tutor.appSetting('offmapOffered') as string[] | undefined) ?? []).map((n) => n.toLowerCase()));
    const asked = /\b(add|map)\b/i.test(said.replace(/\[Note from the app[\s\S]*$/, ''));
    const fresh = asked ? names : names.filter((n) => !before.has(n.trim().toLowerCase()));
    const next = [...before, ...fresh.map((n) => n.trim().toLowerCase())];
    if (next.length !== before.size) this.tutor.setAppSetting('offmapOffered', [...new Set(next)].slice(-300));
    return fresh;
  }

  /** S-157: the learner's learning mode (Settings), as what it changes. */
  private learningMode() {
    return modeEffect(this.learningModeId());
  }

  learningModeId(): LearningMode {
    const id = (this.tutor.appSetting('app') as { learningMode?: string } | undefined)?.learningMode;
    return id === 'efficient' || id === 'max' ? id : 'balanced';
  }

  // ----- a turn -----

  private port(threadId: string): BrainPort {
    const call = async <T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> => {
      const res = await this.inject(method, path, body ?? (method === 'GET' ? undefined : {}));
      if (res.status >= 400) throw new Error((res.data as { error?: string } | null)?.error ?? `Brain answered ${res.status} for ${path}.`);
      return res.data as T;
    };
    return {
      get: (path) => call('GET', path),
      post: (path, body) => call('POST', path, body),
      put: (path, body) => call('PUT', path, body),
      watch: (sessionId) => {
        clearInterval(this.beats.get(threadId));
        // Stops by itself once the session is over (recorded, ended in the app, or reaped).
        const beat = () =>
          void this.inject('POST', '/api/sessions/beat', { sessionId })
            .then((res) => (res.data as { open?: boolean } | null)?.open === false && this.unbeat(threadId, timer))
            .catch(() => {});
        const timer: ReturnType<typeof setInterval> = setInterval(beat, 8000);
        timer.unref?.();
        this.beats.set(threadId, timer);
        this.touch(threadId);
        // The first beat lands before the turn goes on (in-process), so the reaper cannot close the session under a
        // reply that has just begun.
        if (!this.tutor.beat(sessionId)) this.unbeat(threadId, timer);
      },
      unwatch: () => this.unbeat(threadId),
    };
  }

  private unbeat(threadId: string, only?: ReturnType<typeof setInterval>): void {
    const timer = this.beats.get(threadId);
    if (!timer || (only && timer !== only)) return;
    clearInterval(timer);
    this.beats.delete(threadId);
    clearTimeout(this.idle.get(threadId));
    this.idle.delete(threadId);
  }

  /**
   * The half hour a session left open in the app has before it ends starts again: at its start, when a turn begins and
   * when its reply is done. (It ran once from the session's start, and ended a session at minute 30 under a learner
   * who was still answering.)
   */
  private touch(threadId: string): void {
    if (!this.beats.has(threadId)) return;
    clearTimeout(this.idle.get(threadId));
    const timer = setTimeout(() => this.unbeat(threadId), IDLE_MS);
    timer.unref?.();
    this.idle.set(threadId, timer);
  }

  /** The chat's marks that begin or end a session, newest first. */
  private marks(threadId: string): Array<{ id: number; kind: Mark; at: string }> {
    return this.db
      .select({ id: t.threadMessages.id, role: t.threadMessages.role, meta: t.threadMessages.meta, at: t.threadMessages.createdAt })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), inArray(t.threadMessages.role, ['event', 'user']), SESSION_MARK))
      .orderBy(desc(t.threadMessages.id))
      .all()
      .map((m) => ({ id: m.id, kind: markOf(m.role, m.meta), at: m.at }))
      .filter((m) => m.kind);
  }

  /**
   * The session this chat is in: where it began, whether the learner has said anything in it, whether End has saved
   * it, and where it was saved. `null` when the chat has no session: never started, started fresh since, or stopped
   * by the learner. A result undone since does not count as saved (S-330: End was refused for good after an Undo).
   */
  private sessionHere(threadId: string): { began: number; at: string; answered: boolean; recorded: boolean; savedAt: number } | null {
    const first = this.marks(threadId).find((m) => m.kind !== 'end');
    if (!first || first.kind !== 'mode') return null;
    const since = this.db
      .select({ id: t.threadMessages.id, role: t.threadMessages.role, meta: t.threadMessages.meta })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), gt(t.threadMessages.id, first.id)))
      .all();
    const meta = (m: (typeof since)[number]) => (m.meta ?? {}) as { hidden?: boolean; tools?: ToolStep[] };
    const saves = since.flatMap((m) => (m.role === 'assistant' ? (meta(m).tools ?? []).filter((x) => x.name === 'record_session' && x.ok).map((x) => ({ at: m.id, undoId: x.undoId })) : []));
    const gone = this.undone(saves.flatMap((x) => (x.undoId ? [x.undoId] : [])));
    // A line without an undo id (a chat from before) counts as saved, as it did.
    const saved = saves.filter((x) => !x.undoId || !gone.has(x.undoId)).at(-1);
    return { began: first.id, at: first.at, answered: since.some((m) => m.role === 'user' && !meta(m).hidden), recorded: Boolean(saved), savedAt: saved?.at ?? 0 };
  }

  /** Whether the tutor was told a line in a note of a message after `after` that it still reads (not folded into a summary since). */
  private toldSince(threadId: string, after: number, line: string): boolean {
    const folded = this.db.select({ after: t.threads.summarizedUpTo }).from(t.threads).where(eq(t.threads.id, threadId)).get()?.after ?? 0;
    return this.db
      .select({ meta: t.threadMessages.meta })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), eq(t.threadMessages.role, 'user'), gt(t.threadMessages.id, Math.max(after, folded))))
      .all()
      .some((m) => String((m.meta as { notes?: unknown } | null)?.notes ?? '').includes(line));
  }

  /**
   * Where the documents the tutor reads whole begin. A session reads those attached in it and in the talk just before
   * it, since the topic's last session ended (its End, a stop or a fresh start): a sheet attached before a starter is
   * read in the session (the owner, 2026-12-09; it was only named). A session after one that was never ended reads its
   * own; talk with no session, what was attached since the last fresh start.
   */
  private documentsFrom(threadId: string): number {
    const marks = this.marks(threadId);
    const at = marks.findIndex((m) => m.kind === 'mode' || m.kind === 'fresh');
    const divider = marks[at];
    if (!divider) return 0;
    if (divider.kind === 'fresh') return divider.id;
    const before = marks[at + 1];
    return !before ? 0 : before.kind === 'mode' ? divider.id : before.id;
  }

  /**
   * The attached documents the tutor still reads whole, each as `<message id>:<its place in the message>`. A document
   * is for the session it was attached in (and the one it was attached just before): a later session, or a chat after
   * a fresh start, reads only a line naming it (it used to ride whole into every later session until a summary
   * happened to fold its message). The newest ones stay while they fit `MAX_ATTACHED_CHARS` together, so no chat sends
   * more than that again on every turn; once one does not fit, no older one comes back (one did, and pushed a newer
   * one out).
   */
  private carriedDocuments(threadId: string): { began: number; whole: Set<string>; texts: Set<string> } {
    const began = this.documentsFrom(threadId);
    const rows = this.db
      .select({ id: t.threadMessages.id, content: t.threadMessages.content })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), eq(t.threadMessages.role, 'user'), gt(t.threadMessages.id, began), sql`json_extract(${t.threadMessages.meta}, '$.attachments') is not null`))
      .orderBy(desc(t.threadMessages.id))
      .all();
    const whole = new Set<string>();
    // By its text, not its name: every long typed message is "Your message", and main.py comes back edited.
    const texts = new Set<string>();
    // The text alone counts, as it did when the message was sent: with the two lines around it counted too, two
    // documents that filled the limit together lost the older one on the next turn.
    const size = (doc: string) => doc.lastIndexOf('\n') - doc.indexOf('\n') - 1;
    let room = MAX_ATTACHED_CHARS;
    newest: for (const m of rows) {
      const docs = [...m.content.matchAll(ATTACHED_DOCUMENT)];
      for (let i = docs.length - 1; i >= 0; i--) {
        if (size(docs[i]![0]) > room) break newest;
        room -= size(docs[i]![0]);
        whole.add(`${m.id}:${i}`);
        texts.add(docs[i]![0]);
      }
    }
    return { began, whole, texts };
  }

  /**
   * The documents of this session whose messages the summary has folded out of the history: they travel after the
   * thread's context, so the tutor still reads the problem sheet an hour in. (They used to go with the fold: twelve
   * lines of summary cannot hold a sheet.)
   */
  private foldedDocuments(threadId: string, upTo: number, carried = this.carriedDocuments(threadId)): string {
    if (!upTo || carried.began >= upTo || !carried.whole.size) return '';
    const rows = this.db
      .select({ id: t.threadMessages.id, content: t.threadMessages.content })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), eq(t.threadMessages.role, 'user'), gt(t.threadMessages.id, carried.began), lte(t.threadMessages.id, upTo), sql`json_extract(${t.threadMessages.meta}, '$.attachments') is not null`))
      .orderBy(asc(t.threadMessages.id))
      .all();
    const kept = rows.flatMap((m) => (m.content.match(ATTACHED_DOCUMENT) ?? []).filter((_, i) => carried.whole.has(`${m.id}:${i}`)));
    return kept.length ? `Documents the learner attached earlier in this session:\n\n${kept.join('\n\n')}` : '';
  }

  private history(threadId: string, after: number, exclude: number, carried = this.carriedDocuments(threadId)): ChatTurn[] {
    // A learner's message is read back as it was sent, but for the documents the tutor no longer carries. A document
    // attached again later (the same text) is named as such: "not sent again, ask for it" stood right above its whole
    // text. One of the same name with other text is an older version: the tutor asks for it.
    const said = (m: { id: number; content: string; meta: unknown }) => {
      if (!attached(m.meta)) return m.content;
      let place = 0;
      return m.content.replace(ATTACHED_DOCUMENT, (doc, name: string) =>
        carried.whole.has(`${m.id}:${place++}`) ? doc : carried.texts.has(doc) ? `[Attached document: ${name}; attached again later in this chat]` : droppedDocument(name, m.id > carried.began),
      );
    };
    return this.db
      .select()
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), gt(t.threadMessages.id, after)))
      .orderBy(asc(t.threadMessages.id))
      .all()
      .filter((m) => m.id !== exclude && (m.role === 'user' || m.role === 'assistant') && m.content.trim())
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: withNotes(m.role === 'user' ? said(m) : compactMessage(m.content), m.meta) }));
  }

  /**
   * Runs one turn: a new session (mode) or a learner message. Emits events as
   * they happen; resolves when the reply is stored.
   */
  async turn(threadId: string, input: { text?: string; mode?: string; target?: number; end?: boolean; confirm?: boolean; attachments?: Attachment[] }, emit: (e: TurnEvent) => void, caller: AbortSignal): Promise<void> {
    let thread = this.db.select().from(t.threads).where(eq(t.threads.id, threadId)).get();
    if (!thread) return emit({ type: 'error', message: 'No such thread.' });
    if (this.running.has(threadId)) return emit({ type: 'error', message: 'The tutor is still answering in this thread.' });
    const provider = await this.activeProvider();
    if (!provider) return emit({ type: 'error', message: 'Connect a model in Settings first.' });

    const budget = this.settings().dailyBudget;
    const used = this.usedToday();
    if (budget > 0 && used >= budget && !input.confirm) return emit({ type: 'budget', used, budget });

    const mode: TutorMode | undefined = input.mode ? modeById(input.mode) : modeById(thread.mode);
    if (input.mode && !mode) return emit({ type: 'error', message: `Unknown mode ${input.mode}.` });
    // A session's opening is never also its end (sent together, the opening reply was recorded as the result).
    const end = Boolean(input.end) && !input.mode;
    // Before the context is read again and the app's notes are used up: an empty message used to take both with it.
    if (!input.mode && !end && !(input.text ?? '').trim() && !input.attachments?.length) return emit({ type: 'error', message: 'Nothing to send.' });
    const here = input.mode ? null : this.sessionHere(threadId);
    // End writes up the session this chat is in, once: a second End (a double request, a stale tab) recorded it again,
    // with another line in the history and the memory card moved twice.
    if (end && (!here || here.recorded)) return emit({ type: 'error', message: here?.recorded ? 'This session is already saved.' : 'There is no session to end here.' });
    // S-333: a chat in a session, one whose session is saved, or one with none (never started, started fresh, stopped):
    // only a session plans and marks steps and is pointed to End.
    const state: 'open' | 'over' | 'none' = input.mode || (here && !here.recorded) ? 'open' : here ? 'over' : 'none';
    const level = this.db.select({ level: t.mastery.level }).from(t.mastery).where(eq(t.mastery.topicId, thread.topicId)).get()?.level ?? 0;
    const topic = this.db.select({ title: t.topics.title }).from(t.topics).where(eq(t.topics.id, thread.topicId)).get();

    // Asked again: the provider was looked up meanwhile, and a second request (End pressed in two tabs) passed the first check.
    if (this.running.has(threadId)) return emit({ type: 'error', message: 'The tutor is still answering in this thread.' });
    this.running.add(threadId);
    this.touch(threadId);
    // The reply stops when the learner stops it, and when Brain itself stops (a restart, another learner, an update):
    // that used to wait until the reply had run to its end. An End runs on to its record when the page goes (closed,
    // reloaded, a laptop put to sleep): the write-up used to be lost with the tab. The composer's Stop still ends it
    // (`stopReply`).
    const ending = new AbortController();
    this.replies.add(ending);
    this.stoppers.set(threadId, ending);
    const signal = input.end ? ending.signal : AbortSignal.any([caller, ending.signal]);
    try {
      // A provider change mid-thread cannot resume the other provider's conversation; the history is replayed as text instead.
      const switched = thread.providerId !== provider.id;
      let freshContext = false;
      // Read again when a session starts, after one ended or a fresh start (both clear it), on another provider, and
      // after a long silence.
      const idle = Date.now() - Date.parse(thread.updatedAt) > CONTEXT_KEPT_MS;
      if (input.mode || !thread.context || switched || idle) {
        // Outside a session the context holds no steps: there is no step to walk or mark.
        const context = await this.buildContext(thread.topicId, state === 'open' ? (mode?.id ?? thread.mode) : 'talk');
        freshContext = true;
        this.db
          .update(t.threads)
          .set({ context, mode: mode?.id ?? thread.mode, targetLevel: input.mode ? (input.target ?? null) : thread.targetLevel, providerId: provider.id, ...(switched ? { externalId: null } : {}) })
          .where(eq(t.threads.id, threadId))
          .run();
        thread = this.db.select().from(t.threads).where(eq(t.threads.id, threadId)).get()!;
      }

      const port = this.port(threadId);
      // The learner goes on in a session that was closed without its result (a half-hour pause), or ends it: it is
      // taken up again, so the app shows it as in progress, its time counts, and the result lands on the session the
      // learner was in. Past six hours a message (not End) begins a new session of the chat's kind (S-329).
      if (here && !here.recorded) {
        const begin = end ? {} : { begin: { type: sessionKind(thread.mode), ...(thread.targetLevel ? { targetLevel: thread.targetLevel } : {}) } };
        await this.inject('POST', '/api/sessions/resume', { topicId: thread.topicId, since: here.at, ...begin }).catch(() => null);
      }
      // The session beats from the start of the turn, not only from its end: an End sent just after the chat's idle half
      // hour was closed under the reply and its result landed on a second line of 0 minutes (S-331).
      if (!input.mode) await this.keepAlive(threadId, thread.topicId, port);
      // S-282: the app's notes are kept with the learner's message, so the next turn reads it back exactly as it was sent.
      const told = state === 'over' ? this.toldSince(threadId, here!.savedAt, SESSION_OVER) : state === 'none' ? this.toldSince(threadId, this.marks(threadId).find((m) => m.kind !== 'end')?.id ?? 0, NO_SESSION) : false;
      const notes = this.turnNotes(threadId, thread.topicId, freshContext, thread.mode, input.text, end, state, told);
      const noted = notes ? { notes } : {};
      let userText: string;
      let userId: number;
      let images: ChatImage[] = [];
      let shown: { key: string; kind: string }[] = [];
      if (input.mode && mode) {
        const target = input.target ?? undefined;
        this.add(threadId, 'event', `${mode.label}${target ? ` · ${LEVEL_NAMES[target]}` : ''}`, { mode: mode.id, target: target ?? null });
        userText = mode.kickoff({ title: topic?.title ?? thread.topicId, level }, target);
        userId = this.add(threadId, 'user', userText, { hidden: true, ...noted });
      } else if (end) {
        userText = endMessage(thread.mode);
        userId = this.add(threadId, 'user', userText, { hidden: true, end: true, ...noted });
      } else {
        const typed = (input.text ?? '').trim();
        const attached = input.attachments ?? [];
        // A23: how the learner moved on from the visuals in the last reply.
        shown = this.lastReplyVisuals(threadId);
        for (const v of shown) {
          const use = this.visuals.useOf(v.key);
          this.visuals.signal({ key: v.key, kind: v.kind, topicId: thread.topicId, threadId, followup: typed.includes('?'), skipped: !use || (use.viewMs < 3000 && use.interactions === 0) });
        }
        const message = this.withAttachments(typed, attached);
        userText = message.content;
        images = message.images;
        userId = this.add(threadId, 'user', userText, { ...message.meta, ...noted });
      }

      // S-157: the learning mode may run every turn on the light model, or every turn on the strong one.
      const tier = this.learningMode().tier(mode?.tier ?? 'strong');
      const model = this.modelFor(provider, tier);
      emit({ type: 'start', threadId, mode: thread.mode, model, provider: provider.id });
      // S-73: the app opens the session itself (no start_session round trip for the model).
      if (input.mode && mode) await this.openSession(thread.topicId, mode, input.target, port);

      const resume = provider.keepsHistory && thread.externalId ? thread.externalId : null;
      const carried = this.carriedDocuments(threadId);
      const history = resume ? [] : this.history(threadId, thread.summarizedUpTo, userId, carried);
      const context = [thread.context ?? '', this.foldedDocuments(threadId, thread.summarizedUpTo, carried)].filter(Boolean).join('\n\n');
      const said = withNotes(userText, noted);
      // A resumed Claude Code session keeps its first system prompt; a refreshed context travels with the message instead.
      const user = resume && freshContext ? `${context}\n\n---\n\n${said}` : said;

      let text = '';
      const tools: ToolStep[] = [];
      let tokens = 0;
      let costUsd: number | null = null;
      // Developer mode (S-77) shows each turn's tokens by kind and its duration.
      const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, ms: 0 };
      const started = Date.now();
      let failure: string | null = null;
      try {
        for await (const delta of provider.chat(
          {
            system: this.system(thread.mode),
            context,
            thread: true,
            ...(thread.summary ? { summary: thread.summary } : {}),
            history,
            user,
            ...(images.length ? { images } : {}),
            model,
            effort: 'low',
            // The same tools on every turn of a thread, the end turn too: they come first in the cached prefix, and a turn
            // without them wrote the whole thread again.
            tools: this.lookups(thread.topicId),
            runTool: (name, args) => this.callTool(name, args, port),
            externalId: resume,
            signal,
          },
          this.providerSettings(provider),
        )) {
          this.handle(delta, threadId, provider, tier, emit, { sessionMode: thread.mode, started }, (d) => {
            if (d.type === 'text') text += d.text;
            if (d.type === 'tool' && d.phase === 'end') tools.push({ name: d.name, ok: d.ok !== false });
            if (d.type === 'usage') {
              tokens += budgetTokens(d.usage);
              costUsd = d.usage.costUsd;
              usage.input += d.usage.inputTokens;
              usage.cacheRead += d.usage.cacheReadTokens;
              usage.cacheWrite += d.usage.cacheWriteTokens;
              usage.output += d.usage.outputTokens;
            }
          });
        }
      } catch (error) {
        failure = error instanceof ProviderError ? error.message : `The tutor stopped: ${(error as Error).message}`;
      }
      if (signal.aborted && !failure) failure = 'Stopped.';
      // An End answered with nothing (the output spent on thinking, an empty CLI answer) said nothing either: the chat
      // looked as before, End still there, with no word that nothing was saved.
      if (end && !failure && !text.trim()) failure = 'The tutor returned nothing, so the session was not saved. Press End session again.';
      // S-230: a page the reply wrote is kept with the topic; the reply keeps a reference to it.
      if (!failure) text = this.pages.extract(text, thread.topicId);
      // S-292: a visual that does not validate gets one repair round, then its valid parts; the learner never sees an error or raw JSON.
      if (!failure) text = await this.repairVisuals(text, provider, threadId, thread.mode, emit, tools);
      // S-72: topics the reply names that the map lacks, offered under it as "Add to map".
      const offMap = mode?.tier === 'light' ? [] : this.notOfferedBefore(notOnMap(parseOffMap(text), this.store.graph()), userText);
      // S-73: what the reply writes back (known topics, a preference, the next topic; the session and note when it ends).
      const wrote = failure ? { next: null, recorded: false } : await this.applyBlocks(text, threadId, thread.topicId, thread.mode, end, port, emit, tools);
      // The session is written up: the next message reads the topic again (the level it gave, the session, the next level's steps).
      if (wrote.recorded) this.db.update(t.threads).set({ context: null }).where(eq(t.threads.id, threadId)).run();
      usage.ms = Date.now() - started;
      const messageId = text.trim() || failure ? this.add(threadId, 'assistant', text, { model, provider: provider.id, tools, tokens, costUsd, usage, ...(offMap.length ? { offMap } : {}), ...(wrote.next ? { next: wrote.next } : {}), ...(failure ? { error: failure } : {}) }) : 0;
      this.checkVisuals(threadId, text);
      // A23: the reply's first words say how the answer to the last visual's question went.
      const answer = shown.length && !failure ? answerOutcome(text) : null;
      if (answer) for (const v of shown) this.visuals.signal({ key: v.key, kind: v.kind, topicId: thread.topicId, threadId, nextAnswer: answer });
      if (failure) emit({ type: 'error', message: failure });
      else emit({ type: 'done', messageId, tokens, costUsd });
      if (!provider.keepsHistory && !failure && !end) {
        const pending = this.maybeSummarize(threadId, provider).catch(() => false);
        this.summarizing.set(threadId, pending);
        void pending.finally(() => this.summarizing.get(threadId) === pending && this.summarizing.delete(threadId));
      }
      // A provider whose tools run in another process (Claude Code over MCP) leaves the session to us between turns.
      await this.keepAlive(threadId, thread.topicId, port);
    } finally {
      this.running.delete(threadId);
      this.replies.delete(ending);
      if (this.stoppers.get(threadId) === ending) this.stoppers.delete(threadId);
    }
  }

  private get attachDir(): string {
    return join(dirname(this.config.dbPath), 'attachments');
  }

  /**
   * A learner's message with what they attached (S-63). Documents become text
   * the model reads in this turn and for the rest of the session (in the
   * history, then after the context once a summary folds the message:
   * `foldedDocuments`); images go to the model with this turn and are kept as
   * files, so the thread can show them again; later turns carry only a line
   * naming them.
   */
  private withAttachments(typed: string, attached: Attachment[]): { content: string; meta?: Record<string, unknown>; images: ChatImage[] } {
    if (!attached.length) return { content: typed, images: [] };
    const parts = [typed || '(See what I attached.)'];
    const kept: AttachmentMeta[] = [];
    const images: ChatImage[] = [];
    let room = MAX_ATTACHED_CHARS;
    for (const a of attached) {
      if (a.kind === 'text') {
        const text = a.text.slice(0, Math.max(0, Math.min(room, MAX_SOURCE_CHARS)));
        room -= text.length;
        const cut = text.length < a.text.length ? ' (cut short: too long to send whole)' : '';
        parts.push(text ? `[Attached document: ${a.name}${cut}]\n${text}\n[End of ${a.name}]` : `[Attached document: ${a.name}, left out: the message was already too long]`);
        kept.push({ kind: 'text', name: a.name, chars: text.length });
      } else {
        if (!existsSync(this.attachDir)) mkdirSync(this.attachDir, { recursive: true });
        const file = `${randomUUID()}.${IMAGE_EXT[a.mime]}`;
        writeFileSync(join(this.attachDir, file), Buffer.from(a.data, 'base64'));
        images.push({ mime: a.mime, data: a.data });
        parts.push(`[Attached image: ${a.name}]`);
        kept.push({ kind: 'image', name: a.name, file });
      }
    }
    return { content: parts.join('\n\n'), meta: { text: typed, attachments: kept }, images };
  }

  /** An attached image by its file name, for the thread view. */
  attachment(file: string): { mime: string; data: Buffer } | null {
    const m = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.exec(file);
    if (!m) return null;
    const path = join(this.attachDir, file);
    if (!existsSync(path)) return null;
    const mime = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[m[1] as 'png'];
    return { mime, data: readFileSync(path) };
  }

  /**
   * Quiet notes from the app that ride along with the learner's message (never
   * stored in the thread): a visual that failed to draw, ratings given since
   * the context was built, and now and then a less-tried visual kind to use if
   * it fits (A3).
   */
  private turnNotes(threadId: string, topicId: string, freshContext: boolean, mode = '', typed = '', ending = false, state: 'open' | 'over' | 'none' = 'open', told = false): string {
    const notes: string[] = [];
    // The learner goes on talking after End, or talks with no session: said once (again once a summary folds it), or the
    // tutor kept marking steps and pointing at an End that is not there.
    if (state === 'over' && !told) notes.push(SESSION_OVER);
    if (state === 'none' && !told) notes.push(NO_SESSION);
    // S-292: an explorer asked for where its shape is not in the context.
    if (this.learningModeId() !== 'max' && ASKS_FOR_EXPLORER.test(typed) && !this.readsShape(threadId, 'explorer')) notes.push(`The learner asks for the whole idea at once; the explorer's shape: ${visualShapes(['explorer'])}`);
    // 8C: a kind asked for by name travels with its shape (the context holds only a few), once: an answer that merely
    // says "softmax" or "determinant" carried the shape again on every such message.
    const asked = askedKinds(typed).filter((kind) => !this.readsShape(threadId, kind));
    if (asked.length) notes.push(`If you draw it: ${visualShapes(asked)}`);
    // S-126: the context was built when the thread started; where the learner stands in the steps travels with each message.
    // Not with the End message (three lines and the result need no step), nor once the session is saved.
    const progress = mode === 'learn' && state === 'open' && !freshContext && !ending ? this.steps.progress(topicId) : null;
    if (progress?.next && progress.level) {
      // The tutor's own plan leaves the history with its block, and the context still holds the rough one it was built
      // with: the plan travels once with a message and stays in what the tutor reads back.
      const own = this.steps.level(topicId, progress.level);
      const plan = own?.origin === 'tutor' ? `Your step plan to ${own.name} (the app keeps it; it replaces the rough plan in the context): ${own.steps.map((s) => `${s.position}. ${s.title}`).join('; ')}.` : '';
      notes.push(`${plan && !this.reads(threadId, plan, '(your plan;') ? `${plan} ` : ''}Steps: ${progress.done} of ${progress.total} done; now step ${progress.next.position}, "${progress.next.title}".`);
    }
    // A skip accepted in words only was lost (6 of 24 recorded skip sessions): the block is what records it.
    if (SAYS_KNOWN.test(typed)) notes.push('If the learner says they already know something or asks to skip a part of the topic (not a question they cannot answer), the `brain` block (Writing back) is what records it.');
    const failed = this.visualErrors.get(threadId);
    if (failed) notes.push(`Your last visual could not be drawn (${failed}); follow the visual format exactly.`);
    this.visualErrors.delete(threadId);
    if (this.visualNews.delete(threadId) && !freshContext) {
      const guidance = this.visuals.guidance(topicId);
      if (guidance) notes.push(guidance);
    }
    // S-157: how rich to be, said with each message so the cached prompt never changes.
    // Not Max learning's in a quiz: it asks for a worked example and the common mistake, and a quiz only tests.
    const rich = mode === 'quiz' && this.learningModeId() === 'max' ? '' : this.learningMode().note;
    if (rich) notes.push(rich);
    // Not in a session's closing message: three lines and the record are no place to try a picture.
    const explore = ending || this.learningMode() === modeEffect('efficient') ? null : this.visuals.exploration(topicId, this.random());
    if (explore) notes.push(`If a visual fits this reply, try the kind ${explore}: the learner has rated it less, and it helps to learn what works.`);
    return notes.length ? `[Note from the app, not from the learner: ${notes.join(' ')}]` : '';
  }

  /** Whether the tutor already reads a kind's shape in this thread. */
  private readsShape(threadId: string, kind: VisualKind): boolean {
    return this.reads(threadId, `- ${kind}: ${VISUAL_SHAPES[kind]}`);
  }

  /** Whether the tutor already reads a line in this thread: in its context (as `inContext`), or in a note of a message it still gets. */
  private reads(threadId: string, line: string, inContext = line): boolean {
    const thread = this.db.select({ context: t.threads.context, after: t.threads.summarizedUpTo }).from(t.threads).where(eq(t.threads.id, threadId)).get();
    if (!thread) return false;
    if (thread.context?.includes(inContext)) return true;
    return this.db
      .select({ meta: t.threadMessages.meta })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), gt(t.threadMessages.id, thread.after), eq(t.threadMessages.role, 'user')))
      .all()
      .some((m) => String((m.meta as { notes?: unknown } | null)?.notes ?? '').includes(line));
  }

  /** The visuals in the thread's last tutor reply, by the key the app rates and reports them with (A23). */
  private lastReplyVisuals(threadId: string): { key: string; kind: string }[] {
    const last = this.db
      .select({ id: t.threadMessages.id, role: t.threadMessages.role, content: t.threadMessages.content })
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), ne(t.threadMessages.role, 'event')))
      .orderBy(desc(t.threadMessages.id))
      .limit(1)
      .get();
    if (!last || last.role !== 'assistant') return [];
    const out: { key: string; kind: string }[] = [];
    let i = 0;
    for (const m of last.content.matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)) {
      const parsed = parseVisual(m[1]!.trim());
      if (parsed.ok) out.push({ key: `${last.id}:${i}`, kind: parsed.spec.kind });
      i++;
    }
    return out;
  }

  /**
   * S-292: each visual in a reply that does not validate goes back to the
   * model once with its errors and the shapes it needs; a repaired spec takes
   * its place. If the repair fails too, the parts that validate are kept
   * (`salvageVisual`), or the block is left out; the next turn is told.
   */
  private async repairVisuals(text: string, provider: Provider, threadId: string, sessionMode: string, emit: (e: TurnEvent) => void, steps: { name: string; ok: boolean }[]): Promise<string> {
    const blocks = [...text.matchAll(/```visual([^\n]*)\n([\s\S]*?)```/g)].filter((m) => !parseVisual(m[2]!.trim()).ok);
    if (!blocks.length) return text;
    let out = text;
    for (const m of blocks) {
      const body = m[2]!.trim();
      const error = (parseVisual(body) as { error: string }).error;
      emit({ type: 'tool', name: 'repair_visual', phase: 'start' });
      let fixed: string | null = null;
      try {
        const kinds = [...new Set([...body.matchAll(/"(?:kind|type)"\s*:\s*"([a-z0-9-]+)"/gi)].map((k) => normalizeKind({ kind: k[1] }) as { kind: string }).map((k) => k.kind))].filter((k): k is VisualKind => k in VISUAL_SHAPES);
        let reply = '';
        const started = Date.now();
        for await (const delta of provider.chat(
          {
            system: REPAIR_SYSTEM,
            context: '',
            history: [],
            user: `The app could not draw this visual: ${error}.\n\n${kinds.length ? visualShapes(kinds) : ''}\n\nThe spec:\n${body}`,
            model: this.modelFor(provider, 'light'),
            effort: 'low',
            tools: [],
            runTool: async () => ({ ok: false, text: 'No tools here.' }),
            signal: AbortSignal.timeout(120_000),
          },
          this.providerSettings(provider),
        )) {
          if (delta.type === 'text') reply += delta.text;
          if (delta.type === 'usage') this.record(provider.id, delta.model, threadId, 'repair', delta.usage, { sessionMode, ms: Date.now() - started });
        }
        const json = /\{[\s\S]*\}/.exec(reply.replace(/```(?:json|visual)?/g, ''))?.[0] ?? '';
        if (parseVisual(json).ok) fixed = json;
      } catch {
        // the parts that can be drawn, below
      }
      if (!fixed) {
        const salvaged = salvageVisual(body);
        fixed = salvaged ? JSON.stringify(salvaged.spec) : null;
        this.visualErrors.set(threadId, error);
      }
      emit({ type: 'tool', name: 'repair_visual', phase: 'end', ok: Boolean(fixed) });
      steps.push({ name: 'repair_visual', ok: Boolean(fixed) });
      out = out.replace(m[0], fixed ? `\`\`\`visual${m[1]}\n${fixed}\n\`\`\`` : '');
    }
    return out;
  }

  /** Remembers the first visual in a reply that does not parse, for the next turn. */
  private checkVisuals(threadId: string, text: string): void {
    for (const m of text.matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)) {
      const parsed = parseVisual(m[1]!.trim());
      if (!parsed.ok) {
        // S-73: the shapes are not all in the prompt any more, so the note carries the one that failed.
        const kind = /"kind"\s*:\s*"([^"]+)"/.exec(m[1]!)?.[1] as VisualKind | undefined;
        this.visualErrors.set(threadId, kind && VISUAL_SHAPES[kind] ? `${parsed.error}. ${visualShapes([kind])}` : parsed.error);
        return;
      }
    }
  }

  /** Tools offered to the model in a turn (S-73): none, except reading a course's materials on a course topic. */
  private lookups(topicId: string): ToolSpec[] {
    const inCourse = this.db.select({ id: t.courseTopics.courseId }).from(t.courseTopics).where(eq(t.courseTopics.topicId, topicId)).get();
    return inCourse ? this.specs.filter((s) => s.name === 'get_course_materials') : [];
  }

  private async openSession(topicId: string, mode: TutorMode, target: number | undefined, port: BrainPort): Promise<void> {
    const type = sessionKind(mode.id);
    const started = await this.callTool('start_session', { topicId, type, ...(target ? { targetLevel: target } : {}) }, port);
    if (!started.ok) throw new ProviderError(started.text);
  }

  /** Applies the reply's blocks through the same tool definitions (validation, Undo, live push) and reports each as a tool step. */
  private async applyBlocks(
    text: string,
    threadId: string,
    topicId: string,
    mode: string,
    ending: boolean,
    port: BrainPort,
    emit: (e: TurnEvent) => void,
    steps: ToolStep[],
  ): Promise<{ next: { topicId: string; title: string } | null; recorded: boolean }> {
    const run = async (name: string, args: unknown) => {
      emit({ type: 'tool', name, phase: 'start' });
      const result = await this.callTool(name, args, port);
      emit({ type: 'tool', name, phase: 'end', ok: result.ok });
      const undoId = (result.data as { undoId?: unknown } | undefined)?.undoId;
      steps.push({ name, ok: result.ok, ...(typeof undoId === 'number' ? { undoId } : {}) });
      return result;
    };
    // The session this chat is in now (a stop may have come while the reply was written).
    const here = this.sessionHere(threadId);
    const graph = this.store.graph();
    let next: { topicId: string; title: string } | null = null;
    // On the end turn the result goes through the session block only (a repeated brain block would save things twice).
    const actions = ending ? null : parseReplyActions(text);
    if (actions) {
      const entries = actions.known.map((k) => ({ topicId: resolveTopicRef(k.topic, graph), level: k.level })).filter((e): e is { topicId: string; level: 0 | 1 | 2 | 3 } => Boolean(e.topicId));
      if (entries.length) await run('rate_topics', { entries, evidence: 'self', where: 'what you said you know' });
      if (actions.remember) await run('save_feedback', { text: actions.remember });
      const id = actions.next ? resolveTopicRef(actions.next, graph) : null;
      if (id && id !== topicId) next = { topicId: id, title: graph.topics.find((x) => x.id === id)!.title };
    }
    // S-126: the tutor's plan for the level (once), and the step the learner has just shown. Not in a relearn: its
    // steps would be the next level's (a plan for relearning Basics was kept as the plan for Mastered, for good). Only
    // in a session that is not saved (S-333: a chat with none, or after End, ticked steps with no session anywhere).
    if (!ending && mode === 'learn' && here && !here.recorded) {
      const toward = this.steps.progress(topicId)?.level;
      const plan = toward ? parseStepsBlock(text) : null;
      if (plan && toward) {
        const res = await this.inject('PUT', `/api/topics/${encodeURIComponent(topicId)}/steps/${toward}`, { steps: plan });
        if ((res.data as { planned?: boolean } | null)?.planned) steps.push({ name: 'plan_steps', ok: true });
      }
      if (actions?.step) {
        const res = await this.inject('POST', `/api/topics/${encodeURIComponent(topicId)}/steps/reached`, { position: actions.step });
        emit({ type: 'tool', name: 'step_done', phase: 'end', ok: res.status === 200 });
        steps.push({ name: 'step_done', ok: res.status === 200 });
      }
    }
    // Only the end turn records. A `session` or `note` block in any other reply is left alone: it used to be recorded
    // too, so one review was saved up to four times, each on one answer, and shown as ended while it went on.
    if (!ending) return { next, recorded: false };
    const { session, note } = parseSessionBlocks(text);
    // Stopped by the learner while End was being written: the stop is final, nothing is saved.
    if (!here || here.recorded) {
      emit({ type: 'tool', name: 'record_session', phase: 'end', ok: false });
      steps.push({ name: 'record_session', ok: false });
      return { next, recorded: false };
    }
    const answered = here.answered;
    // The learner answered and the result cannot be read (no block, one cut off, JSON that does not mend): nothing is
    // recorded and the session stays as it was, so End can be pressed again. (It was saved as a session that showed
    // nothing, with success, and End was gone.)
    if (answered && (!session || typeof session !== 'object' || Array.isArray(session))) {
      emit({ type: 'tool', name: 'record_session', phase: 'end', ok: false });
      steps.push({ name: 'record_session', ok: false });
      return { next, recorded: false };
    }
    const held = this.db.select({ level: t.mastery.level, evidence: t.mastery.evidence }).from(t.mastery).where(eq(t.mastery.topicId, topicId)).get();
    const level = held?.level ?? 0;
    const type = sessionKind(mode);
    const said = cleanSessionPayload(session, (ref) => resolveTopicRef(ref, graph));
    // The time is the app's own count.
    delete said.minutes;
    // Nothing was answered: only the write-up is kept. A prerequisite's level, a misconception, a rating or a note
    // cannot be the learner's (the topic's own level was protected, and a prerequisite still became "verified").
    const given = answered ? said : Object.fromEntries(Object.entries(said).filter(([key]) => key === 'summary' || key === 'nextSteps'));
    // A result without a level means "too little to tell" (the End message says so): a rating alone moves the memory
    // card of a level that is already verified, and never turns a guess into a checked level.
    const unshown = given.levelAfter === undefined && (given.fsrsRating === undefined || held?.evidence !== 'verified');
    const kept = !answered || unshown ? { levelAfter: level, untested: true } : {};
    // The note is the cheat sheet of what was learned: a session that teaches adds to it, when the learner took part.
    // It goes with the result, as one edit: one toast, and its Undo takes back the level, the write-up and the note (a
    // note saved after the result put its own toast on top, and Undo took back only the note).
    const noted = note && answered && (mode === 'learn' || mode === 'relearn') ? { note } : {};
    // The topic and the type are this thread's (a quiz is a quiz whatever the block says); a missing level keeps the current one.
    const first = await run('record_session', { levelAfter: level, ...given, ...kept, type, topicId, ...noted });
    const recorded = first.ok
      ? first
      : await run('record_session', { topicId, type, levelAfter: given.levelAfter ?? level, ...kept, ...(given.fsrsRating ? { fsrsRating: given.fsrsRating } : {}), ...(typeof given.summary === 'string' ? { summary: given.summary } : {}), ...noted });
    if (recorded.ok && noted.note) {
      emit({ type: 'tool', name: 'save_note', phase: 'end', ok: true });
      steps.push({ name: 'save_note', ok: true });
    }
    return { next, recorded: recorded.ok };
  }

  /** Keeps beating for this topic's open session, so the app shows it as in progress between turns. */
  private async keepAlive(threadId: string, topicId: string, port: BrainPort): Promise<void> {
    if (this.beats.has(threadId)) return this.touch(threadId);
    const res = await this.inject('GET', '/api/sessions/open').catch(() => null);
    const open = (res?.data as { session?: { id: string; topicId: string } | null } | null)?.session;
    if (open && open.topicId === topicId) port.watch?.(open.id);
  }

  private handle(delta: Delta, threadId: string, provider: Provider, tier: string, emit: (e: TurnEvent) => void, turn: { sessionMode: string; started: number }, collect: (d: Delta) => void): void {
    collect(delta);
    if (delta.type === 'text') emit({ type: 'text', text: delta.text });
    else if (delta.type === 'tool') emit({ type: 'tool', name: delta.name, phase: delta.phase, ok: delta.ok });
    else if (delta.type === 'external') this.db.update(t.threads).set({ externalId: delta.id }).where(eq(t.threads.id, threadId)).run();
    else if (delta.type === 'usage') this.record(provider.id, delta.model, threadId, tier === 'strong' ? 'teach' : 'light', delta.usage, { sessionMode: turn.sessionMode, ms: Date.now() - turn.started });
  }

  /** S-280: every model call is one ledger row: tokens by kind, model, provider, purpose, learning mode, session mode and duration. */
  private record(providerId: string, model: string, threadId: string | null, purpose: string, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number | null }, extra: { sessionMode?: string | null; ms?: number } = {}): void {
    const now = new Date();
    this.db
      .insert(t.aiUsage)
      .values({ at: now.toISOString(), day: now.toLocaleDateString('en-CA'), providerId, model, threadId, purpose, inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, cacheWriteTokens: u.cacheWriteTokens, costUsd: u.costUsd, learningMode: this.learningModeId(), sessionMode: extra.sessionMode ?? null, ms: extra.ms ?? null })
      .run();
  }

  private async callTool(name: string, args: unknown, port: BrainPort): Promise<{ ok: boolean; text: string; data?: unknown }> {
    const def = this.tools.find((d) => d.name === name);
    if (!def) return { ok: false, text: `There is no tool called ${name}.` };
    try {
      const result = await runTool(def, args, port);
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      return { ok: true, text: text.length > TOOL_RESULT_LIMIT ? `${text.slice(0, TOOL_RESULT_LIMIT)}… (cut)` : text, data: result };
    } catch (error) {
      return { ok: false, text: (error as Error).message };
    }
  }

  /** Folds older messages into a short summary once a thread is long, using the light model; the recent messages stay verbatim. */
  async maybeSummarize(threadId: string, provider: Provider): Promise<boolean> {
    const thread = this.db.select().from(t.threads).where(eq(t.threads.id, threadId)).get();
    if (!thread) return false;
    const rows = this.db
      .select()
      .from(t.threadMessages)
      .where(and(eq(t.threadMessages.threadId, threadId), gt(t.threadMessages.id, thread.summarizedUpTo)))
      .orderBy(asc(t.threadMessages.id))
      .all()
      .filter((m) => m.role !== 'event');
    // An attached document is not conversation: it neither brings a fold nearer nor goes to the summary (it stays
    // with the session, see `foldedDocuments`).
    const said = (m: { role: string; content: string; meta: unknown }) => (m.role === 'user' && attached(m.meta) ? withoutDocuments(m.content) : m.content);
    const sizeOf = (list: typeof rows) => list.reduce((n, m) => n + said(m).length, 0);
    if (sizeOf(rows) < SUMMARIZE_AFTER || rows.length <= KEEP_RECENT) return false;
    const old = rows.slice(0, rows.length - KEEP_RECENT);
    // A fold has to take something out: while the recent messages alone are long (two long pastes), folding the two
    // short ones before them ran on every turn, and each fold writes the thread's prefix again.
    if (sizeOf(old) < SUMMARIZE_AFTER / 4) return false;
    // The app's own lines (a session's opening, the End message) are not the learner's words.
    const who = (m: (typeof rows)[number]) => (m.role !== 'user' ? 'Tutor' : (m.meta as { hidden?: boolean } | null)?.hidden ? 'App' : 'Learner');
    const transcript = old.map((m) => `${who(m)}: ${said(m)}`).join('\n\n');
    const model = this.modelFor(provider, 'cheap');
    let summary = '';
    const started = Date.now();
    for await (const delta of provider.chat(
      {
        system: 'You compress tutoring transcripts. Write at most 12 short lines: the kind of session and its target (the lines marked App say), what was taught, what the learner got right, where they broke and which misconceptions came up, any level reached, and where the session stopped. Plain text; LaTeX for formulas.',
        context: thread.summary ? `Summary so far:\n${thread.summary}` : 'No earlier summary.',
        history: [],
        user: transcript,
        model,
        effort: 'low',
        tools: [],
        runTool: async () => ({ ok: false, text: 'No tools here.' }),
        signal: AbortSignal.timeout(120_000),
      },
      this.providerSettings(provider),
    )) {
      if (delta.type === 'text') summary += delta.text;
      if (delta.type === 'usage') this.record(provider.id, delta.model, threadId, 'summary', delta.usage, { sessionMode: thread.mode, ms: Date.now() - started });
    }
    if (!summary.trim()) return false;
    // Only when the thread still stands where this summary started: a fresh start made meanwhile moved the mark, and
    // a summary written over it brought the old conversation back into the tutor's context.
    const kept = this.db
      .update(t.threads)
      .set({ summary: summary.trim(), summarizedUpTo: old[old.length - 1]!.id })
      .where(and(eq(t.threads.id, threadId), eq(t.threads.summarizedUpTo, thread.summarizedUpTo)))
      .run();
    return kept.changes > 0;
  }

  /**
   * One request without tools or a thread (map drafts, summaries): the active
   * provider, the chosen tier's model, usage recorded under `purpose`.
   * Streams text through `onText`; throws `ProviderError` when there is no
   * model or it fails; refuses past the daily budget unless `confirm`.
   */
  async complete(input: { system: string; context?: string; user: string; images?: ChatImage[]; tier: 'strong' | 'light'; purpose: string; signal: AbortSignal; confirm?: boolean; web?: boolean; onStart?(info: { provider: string; model: string }): void; onText?(text: string): void }): Promise<{ text: string; tokens: number; costUsd: number | null; sources: string[] }> {
    const provider = await this.activeProvider();
    if (!provider) throw new ProviderError('Connect a model in Settings first.');
    const budget = this.settings().dailyBudget;
    const used = this.usedToday();
    if (budget > 0 && used >= budget && !input.confirm) throw new BudgetError(used, budget);
    const model = this.modelFor(provider, input.tier);
    input.onStart?.({ provider: provider.id, model });
    let text = '';
    let tokens = 0;
    let costUsd: number | null = null;
    const sources: string[] = [];
    const started = Date.now();
    for await (const delta of provider.chat(
      {
        system: input.system,
        context: input.context ?? '',
        history: [],
        user: input.user,
        ...(input.images?.length ? { images: input.images } : {}),
        model,
        effort: input.tier === 'strong' ? 'medium' : 'low',
        tools: [],
        runTool: async () => ({ ok: false, text: 'No tools here.' }),
        ...(input.web && provider.browses ? { web: true } : {}),
        signal: input.signal,
      },
      this.providerSettings(provider),
    )) {
      if (delta.type === 'text') {
        text += delta.text;
        input.onText?.(delta.text);
      }
      if (delta.type === 'usage') {
        this.record(provider.id, delta.model, null, input.purpose, delta.usage, { ms: Date.now() - started });
        tokens += budgetTokens(delta.usage);
        costUsd = (costUsd ?? 0) + (delta.usage.costUsd ?? 0);
      }
      if (delta.type === 'source') sources.push(delta.url);
    }
    return { text, tokens, costUsd, sources };
  }

  /** The composer's Stop: the reply in progress in this chat ends, an End's too (it runs on when only the page goes). */
  stopReply(threadId: string): boolean {
    const reply = this.stoppers.get(threadId);
    reply?.abort();
    return Boolean(reply);
  }

  stop(): void {
    for (const timer of this.beats.values()) clearInterval(timer);
    this.beats.clear();
    for (const timer of this.idle.values()) clearTimeout(timer);
    this.idle.clear();
    for (const reply of this.replies) reply.abort();
  }
}

/** The daily token budget is used up; the caller asks the learner before going on. */
export class BudgetError extends Error {
  constructor(
    readonly used: number,
    readonly budget: number,
  ) {
    super('Today\'s token budget is used up.');
  }
}

function preview(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' … ')
    .replace(/^\s*(?:[-+]|\d+\.)\s+/gm, '')
    .replace(/[*_`#>$]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
}

/**
 * A23: how the learner's answer went, from the first words of the tutor's
 * feedback ("Right…", "Not quite…"); null when the reply does not open with a
 * verdict. Counted, not interpreted: no model call.
 */
export function answerOutcome(reply: string): 'right' | 'wrong' | null {
  const start = reply.replace(/^[\s*_#>]+/, '').slice(0, 40).toLowerCase();
  if (/^(not quite|not yet|no[,.!\s]|close[,.!\s]|almost|incorrect|wrong|careful|that's not|that is not)/.test(start)) return 'wrong';
  if (/^(right|correct|yes[,.!\s]|exactly|spot on|that's right|that is right|good[,.!\s]|nice[,.!\s]|well done)/.test(start)) return 'right';
  return null;
}
