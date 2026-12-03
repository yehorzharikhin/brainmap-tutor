/**
 * The AI provider contract (ADR 0010, extension point 2; ADR 0011). A provider
 * turns one user turn into a stream of deltas. API providers run the tool loop
 * themselves through `runTool`; a provider that drives its own agent (Claude
 * Code) reaches the same tools over MCP and ignores `runTool`.
 */

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments (an object schema). */
  inputSchema: Record<string, unknown>;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatImage {
  mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** Base64, without a data: prefix. */
  data: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** S-291: the part of the cache writes kept for an hour (priced at twice the input instead of 1.25 times). */
  cacheWrite1hTokens?: number;
  /** S-289: hidden thinking inside the output, where the provider reports it. */
  thinkingTokens?: number;
  /** What the call cost, when the provider says or the price is known; on a subscription it is the API-equivalent. */
  costUsd: number | null;
}

export type Delta =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; phase: 'start' | 'end'; ok?: boolean }
  | { type: 'usage'; model: string; usage: Usage }
  | { type: 'external'; id: string }
  /** S-231: a page the provider's own web search or fetch returned this turn. */
  | { type: 'source'; url: string; title?: string };

export interface ChatRequest {
  /** Stable instructions (pedagogy): first in the prompt, cached where the provider supports it. */
  system: string;
  /** Per-thread context (topic, prerequisites, learner, recent learning): stable within a thread, after `system`. */
  context: string;
  /** S-282: a tutor thread's turn. The conversation then grows append-only (system, context, summary, every past message, the new one), so each turn re-reads the last one's prefix from the cache. */
  thread?: boolean;
  /** S-282: the summary of the thread's older messages; after the context, before the history. */
  summary?: string;
  history: ChatTurn[];
  user: string;
  /** Images attached to this turn's message (S-63); earlier ones live on in the history as a line of text. */
  images?: ChatImage[];
  model: string;
  /** Low effort for light tasks (reviews, quizzes, summaries), normal for teaching. */
  effort: 'low' | 'medium';
  tools: ToolSpec[];
  runTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }>;
  /** The provider's own conversation id from an earlier turn (Claude Code --resume). */
  externalId?: string | null;
  /** S-231: let the model search and read the web this turn (only where the provider `browses`). */
  web?: boolean;
  signal: AbortSignal;
}

export interface ProviderSettings {
  apiKey?: string;
  baseUrl?: string;
}

export interface ProviderStatus {
  ready: boolean;
  /** One plain line saying what is missing, for Settings. */
  detail: string;
  /** For a subscription CLI: not installed, installed but signed out, or signed in (S-167). */
  cli?: 'missing' | 'signed-out' | 'ready';
  /** Ready, with something the learner should know (Codex signed in with an API key bills per use). */
  warning?: string;
}

/** How to get a subscription CLI going on this computer's OS (S-167), shown under the option when it is not ready. */
export interface SubscriptionSetup {
  /** The product, as the learner knows it ("Codex", "Cursor CLI"). */
  tool: string;
  /** Where its own install page is. */
  url: string;
  /** The install command for this OS, to type in a terminal. */
  install: string;
  /** What to type to sign in, once. */
  signIn: string;
}

export interface Provider {
  id: string;
  label: string;
  /** One sentence for Settings: what it uses and who pays. */
  blurb: string;
  needsKey: boolean;
  /** A subscription used through the learner's own signed-in CLI: usage shows as API-equivalent, it counts as connected once it has answered. */
  subscription?: { setup(platform: NodeJS.Platform): SubscriptionSetup };
  /** Keeps its own conversation (resume by id): the app sends only the new message, not the history. */
  keepsHistory: boolean;
  /** S-231: it can search and read the web when a request asks (`ChatRequest.web`). */
  browses?: boolean;
  /** `cheap` (S-282): a small model for mechanical steps only (folding old messages into a summary), used while the learner keeps the default light model. */
  models: { strong: string; light: string; cheap?: string; choices: string[] };
  status(settings: ProviderSettings): Promise<ProviderStatus>;
  chat(request: ChatRequest, settings: ProviderSettings): AsyncIterable<Delta>;
  /**
   * Speech to text for dictation in browsers without their own (S-62), where
   * the provider has it. Takes a 16 kHz mono WAV; throws `ProviderError` when
   * the endpoint does not offer it, and the browser then transcribes locally.
   */
  transcribe?(wav: Uint8Array, settings: ProviderSettings, signal: AbortSignal): Promise<string>;
  /**
   * The chat models this endpoint really has (S-108), best first. Lets "Test
   * connection" recover when the default model names are not offered there
   * (a newer OpenAI line-up, a local server with its own models).
   */
  listModels?(settings: ProviderSettings, signal: AbortSignal): Promise<string[]>;
}

export class ProviderError extends Error {}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null });
