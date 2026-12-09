import type Anthropic from '@anthropic-ai/sdk';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderSettings, type Usage } from '../types';

const MAX_ROUNDS = 12;
/** How much of a page the model's own web fetch reads (S-231): about 30,000 characters. */
const FETCHED_PAGE_TOKENS = 8000;
/** Models that accept the server-side refusal fallback. */
const FALLBACK_MODELS = /claude-(opus-5-5|sonnet-5-5|fable-5|opus-5\b)/;

/**
 * The SDK, loaded when a reply is first asked for: it was 0.15 s of every start, and most learners teach with another
 * provider.
 */
let sdk: Promise<typeof Anthropic> | undefined;
const loadSdk = () => (sdk ??= import('@anthropic-ai/sdk').then((m) => m.default));

/**
 * Anthropic API with the learner's own key. In a tutor thread the pedagogy and
 * the thread context are cached (two system blocks), and the growing
 * conversation is cached by the top-level breakpoint, so a long session pays
 * mostly for the new turn. A one-off call (a plan, a draft, a summary, the
 * connection test) is read back by nobody, so it writes no cache: a write
 * costs up to twice the input.
 */
export function anthropicProvider(options: { client?: (settings: ProviderSettings) => Anthropic } = {}): Provider {
  return {
    id: 'anthropic',
    label: 'Anthropic API key',
    blurb: 'Calls Claude with your own Anthropic API key. You pay Anthropic per token.',
    needsKey: true,
    keepsHistory: false,
    browses: true,
    models: { strong: 'claude-opus-5-5', light: 'claude-sonnet-5-5', cheap: 'claude-haiku-5-5', choices: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] },

    async status(settings) {
      return settings.apiKey ? { ready: true, detail: 'Key found.' } : { ready: false, detail: 'No Anthropic key yet.' };
    },

    async *chat(request: ChatRequest, settings: ProviderSettings): AsyncIterable<Delta> {
      if (!settings.apiKey) throw new ProviderError('Add an Anthropic API key in Settings first.');
      const Sdk = await loadSdk();
      const client = options.client ? options.client(settings) : new Sdk({ apiKey: settings.apiKey, maxRetries: 2 });
      const tools: Anthropic.Beta.BetaToolUnion[] = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
        eager_input_streaming: true,
      }));
      // S-231: the server-side web tools; the dynamic-filtering versions where the model has them. A page it opens is
      // read up to a limit: enough to judge a material, and a long page no longer comes in whole at the input price.
      if (request.web) {
        const dynamic = !/haiku/.test(request.model);
        tools.push(
          { type: dynamic ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: 6 } as Anthropic.Beta.BetaToolUnion,
          ...(dynamic ? [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 4, max_content_tokens: FETCHED_PAGE_TOKENS } as Anthropic.Beta.BetaToolUnion] : []),
        );
      }
      const messages: Anthropic.Beta.BetaMessageParam[] = [...request.history.map((m) => ({ role: m.role, content: m.content })), { role: 'user' as const, content: userContent(request) }];
      const fallback = FALLBACK_MODELS.test(request.model);
      // S-291: an hour for a thread, as Claude Code does on a plan: a learner's pause of more than five minutes then
      // reads the thread back instead of writing it again. A web call keeps the default five minutes, which its later
      // search rounds read.
      const kept = request.thread ? ({ type: 'ephemeral', ttl: '1h' } as const) : null;
      const rounds = kept ?? (request.web ? ({ type: 'ephemeral' } as const) : null);
      const total: Usage = emptyUsage();
      let wrote = false;

      for (let round = 0; round < MAX_ROUNDS; round++) {
        let response: Anthropic.Beta.BetaMessage;
        try {
          const stream = client.beta.messages.stream(
            {
              model: request.model,
              max_tokens: 16000,
              // The API refuses an empty text block, so a call without a context sends one block.
              system: [
                { type: 'text', text: request.system, ...(kept ? { cache_control: kept } : {}) },
                ...(request.context ? [{ type: 'text', text: request.context, ...(kept ? { cache_control: kept } : {}) }] : []),
                ...(request.summary ? [{ type: 'text', text: `Earlier in this thread (summary):\n${request.summary}` }] : []),
              ],
              tools,
              messages,
              ...(rounds ? { cache_control: rounds } : {}),
              output_config: { effort: request.effort },
              ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
            } as Anthropic.Beta.MessageCreateParamsStreaming,
            { signal: request.signal },
          );
          let started = false;
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              if (!started && wrote) yield { type: 'text', text: '\n\n' };
              started = true;
              wrote = true;
              yield { type: 'text', text: event.delta.text };
            }
          }
          response = await stream.finalMessage();
        } catch (error) {
          if (request.signal.aborted) return;
          throw new ProviderError(describe(error, Sdk));
        }
        total.inputTokens += response.usage.input_tokens ?? 0;
        total.outputTokens += response.usage.output_tokens ?? 0;
        total.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
        total.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;
        total.cacheWrite1hTokens = (total.cacheWrite1hTokens ?? 0) + ((response.usage as { cache_creation?: { ephemeral_1h_input_tokens?: number } }).cache_creation?.ephemeral_1h_input_tokens ?? 0);

        // S-231: what the web tools returned, so the caller knows which pages the model really saw.
        for (const block of response.content as Array<{ type: string; content?: unknown; url?: string }>) {
          if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
            for (const r of block.content as Array<{ type: string; url?: string; title?: string }>) if (r.type === 'web_search_result' && r.url) yield { type: 'source', url: r.url, title: r.title };
          }
          if (block.type === 'web_fetch_tool_result' && block.content && typeof block.content === 'object' && !Array.isArray(block.content)) {
            const url = (block.content as { url?: string }).url;
            if (url) yield { type: 'source', url };
          }
        }
        if (response.stop_reason === 'pause_turn') {
          // A long server-side search paused the turn: send it back as it stands and let it carry on.
          messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
          continue;
        }
        if (response.stop_reason === 'refusal') {
          yield { type: 'text', text: `${wrote ? '\n\n' : ''}The model declined to continue this one. Try rephrasing.` };
          break;
        }
        if (response.stop_reason !== 'tool_use') break;
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const block of response.content) {
          if (block.type !== 'tool_use') continue;
          yield { type: 'tool', name: block.name, phase: 'start' };
          const result = await request.runTool(block.name, block.input);
          yield { type: 'tool', name: block.name, phase: 'end', ok: result.ok };
          results.push({ type: 'tool_result', tool_use_id: block.id, content: result.text, ...(result.ok ? {} : { is_error: true }) });
        }
        messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
        messages.push({ role: 'user', content: results });
      }
      total.costUsd = estimateCost(request.model, total);
      yield { type: 'usage', model: request.model, usage: total };
    },
  };
}

function describe(error: unknown, Sdk: typeof Anthropic): string {
  if (error instanceof Sdk.AuthenticationError) return 'Anthropic did not accept the API key. Check it in Settings.';
  if (error instanceof Sdk.PermissionDeniedError) return 'This Anthropic key may not use that model.';
  if (error instanceof Sdk.NotFoundError) return 'Anthropic does not know that model. Pick another in Settings.';
  if (error instanceof Sdk.RateLimitError) return 'Anthropic is rate limiting this key. Wait a minute and try again.';
  if (error instanceof Sdk.BadRequestError) return `Anthropic refused the request: ${error.message}`;
  if (error instanceof Sdk.APIConnectionError) return 'Could not reach Anthropic. Check the connection.';
  if (error instanceof Sdk.APIError) return `Anthropic answered ${error.status ?? 'with an error'}: ${error.message}`;
  return (error as Error).message ?? 'The request failed.';
}

/** The learner's message, with this turn's images first (S-63). */
function userContent(request: ChatRequest): string | Anthropic.Beta.BetaContentBlockParam[] {
  if (!request.images?.length) return request.user;
  return [...request.images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mime, data: i.data } })), { type: 'text' as const, text: request.user }];
}
