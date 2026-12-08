import { createHash } from 'node:crypto';
import { estimateCost } from '../pricing';
import { emptyUsage, ProviderError, type ChatRequest, type Delta, type Provider, type ProviderSettings, type Usage } from '../types';

const MAX_ROUNDS = 12;
const OPENAI_BASE_URL = 'https://api.openai.com/v1';

type Message =
  | { role: 'system' | 'user'; content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface Chunk {
  choices?: { delta?: { content?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
}

/**
 * Any OpenAI-compatible chat-completions endpoint: OpenAI with a key, or a
 * local or hosted server through its base URL (Ollama, LM Studio, vLLM...).
 * Streaming over server-sent events with plain fetch, so a new endpoint needs
 * no new dependency. OpenAI caches long prompt prefixes by itself.
 */
export function openaiProvider(options: { fetch?: typeof fetch; body?(request: ChatRequest): Record<string, unknown> } = {}): Provider {
  const doFetch = options.fetch ?? fetch;
  return {
    id: 'openai',
    label: 'OpenAI-compatible',
    blurb: 'OpenAI with your own key, or any compatible endpoint by its base URL (a local model too). You pay the provider, if anyone.',
    needsKey: true,
    keepsHistory: false,
    models: { strong: 'gpt-5', light: 'gpt-5-mini', choices: ['gpt-5', 'gpt-5-mini'] },

    async status(settings) {
      const local = settings.baseUrl && settings.baseUrl !== OPENAI_BASE_URL;
      if (settings.apiKey || local) return { ready: true, detail: local ? `Uses ${settings.baseUrl}.` : 'Key found.' };
      return { ready: false, detail: 'No OpenAI key yet. Paste your key, or give the address of a local or other service.' };
    },

    async transcribe(wav, settings, signal) {
      const base = (settings.baseUrl || OPENAI_BASE_URL).replace(/\/$/, '');
      if (!settings.apiKey && base === OPENAI_BASE_URL) throw new ProviderError('No OpenAI key.');
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', base === OPENAI_BASE_URL ? 'gpt-4o-mini-transcribe' : 'whisper-1');
      let res: Response;
      try {
        res = await doFetch(`${base}/audio/transcriptions`, { method: 'POST', headers: settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}, body: form, signal });
      } catch {
        throw new ProviderError('The transcription endpoint could not be reached.');
      }
      if (!res.ok) throw new ProviderError(`Transcription is not available here (${res.status}).`);
      const body = (await res.json().catch(() => ({}))) as { text?: string };
      if (typeof body.text !== 'string') throw new ProviderError('The transcription answer was not understood.');
      return body.text.trim();
    },

    async listModels(settings, signal) {
      const base = (settings.baseUrl || OPENAI_BASE_URL).replace(/\/$/, '');
      const res = await doFetch(`${base}/models`, { headers: settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}, signal }).catch(() => null);
      if (!res?.ok) return [];
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
      return rankChatModels((body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string'));
    },

    async *chat(request: ChatRequest, settings: ProviderSettings): AsyncIterable<Delta> {
      const base = (settings.baseUrl || OPENAI_BASE_URL).replace(/\/$/, '');
      if (!settings.apiKey && base === OPENAI_BASE_URL) throw new ProviderError('Add an OpenAI API key in Settings first.');
      const messages: Message[] = [
        { role: 'system', content: [request.system, request.context, request.summary ? `Earlier in this thread (summary):\n${request.summary}` : ''].filter(Boolean).join('\n\n') },
        ...request.history.map((m) => ({ role: m.role, content: m.content })),
        {
          role: 'user',
          content: request.images?.length ? [{ type: 'text', text: request.user }, ...request.images.map((i) => ({ type: 'image_url' as const, image_url: { url: `data:${i.mime};base64,${i.data}` } }))] : request.user,
        },
      ];
      const tools = request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
      const total: Usage = emptyUsage();
      let wrote = false;
      // S-291: on OpenAI itself, a cache key per prompt (requests land where the prefix is cached), the long cache where the model has it, and the effort asked for.
      const official = base === OPENAI_BASE_URL;
      let extended = EXTENDED_CACHE.test(request.model);

      for (let round = 0; round < MAX_ROUNDS; round++) {
        let res: Response;
        try {
          res = await doFetch(`${base}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}) },
            // No `tools` key without tools: OpenAI refuses an empty list (most turns offer none, S-73).
            body: JSON.stringify({ model: request.model, messages, ...(tools.length ? { tools } : {}), stream: true, stream_options: { include_usage: true }, ...(official ? cacheAndEffort(request, extended) : {}), ...options.body?.(request) }),
            signal: request.signal,
          });
        } catch (error) {
          if (request.signal.aborted) return;
          throw new ProviderError(`Could not reach ${base}.`);
        }
        if (!res.ok || !res.body) {
          const body = await res.text().catch(() => '');
          // A model without the 24-hour cache says so; ask again without it.
          if (res.status === 400 && extended && /prompt_cache_retention/.test(body)) {
            extended = false;
            round--;
            continue;
          }
          const detail = /"message"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? body.slice(0, 200);
          if (res.status === 401) throw new ProviderError('The endpoint did not accept the API key. Check it in Settings.');
          throw new ProviderError(`The endpoint answered ${res.status}${detail ? `: ${detail}` : ''}`);
        }

        const calls: ToolCall[] = [];
        let text = '';
        let finish: string | null | undefined;
        for await (const chunk of sse(res.body)) {
          const choice = chunk.choices?.[0];
          if (choice?.delta?.content) {
            if (!text && wrote) yield { type: 'text', text: '\n\n' };
            text += choice.delta.content;
            wrote = true;
            yield { type: 'text', text: choice.delta.content };
          }
          for (const part of choice?.delta?.tool_calls ?? []) {
            const call = (calls[part.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
            if (part.id) call.id = part.id;
            if (part.function?.name) call.function.name += part.function.name;
            if (part.function?.arguments) call.function.arguments += part.function.arguments;
          }
          if (choice?.finish_reason) finish = choice.finish_reason;
          if (chunk.usage) {
            const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
            total.inputTokens += (chunk.usage.prompt_tokens ?? 0) - cached;
            total.cacheReadTokens += cached;
            total.outputTokens += chunk.usage.completion_tokens ?? 0;
          }
        }
        if (calls.length === 0 || (finish && finish !== 'tool_calls' && finish !== 'stop')) break;
        messages.push({ role: 'assistant', content: text || null, tool_calls: calls });
        for (const call of calls) {
          yield { type: 'tool', name: call.function.name, phase: 'start' };
          let args: unknown = {};
          try {
            args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
          } catch {
            args = null;
          }
          const result = args === null ? { ok: false, text: 'The arguments were not valid JSON.' } : await request.runTool(call.function.name, args);
          yield { type: 'tool', name: call.function.name, phase: 'end', ok: result.ok };
          messages.push({ role: 'tool', tool_call_id: call.id, content: result.text });
        }
      }
      total.costUsd = base === OPENAI_BASE_URL ? estimateCost(request.model, total) : null;
      yield { type: 'usage', model: request.model, usage: total };
    },
  };
}

/** Not chat models: speech, images, embeddings, moderation, realtime and the like. */
const NOT_CHAT = /embed|whisper|tts|audio|speech|transcri|image|dall-e|sora|moderation|realtime|rerank|search|instruct|babbage|davinci|computer-use|codex/i;

/**
 * Chat models, best first: the newest GPT generation, full size before mini
 * before nano, undated names before dated snapshots; anything else (a local
 * server's own models) keeps its order after them.
 */
export function rankChatModels(ids: string[]): string[] {
  const score = (id: string) => {
    const gpt = /^gpt-(\d+(?:\.\d+)?)/.exec(id);
    if (!gpt) return -1;
    const size = /nano/.test(id) ? 0 : /mini/.test(id) ? 1 : 2;
    const plain = /-\d{4}-\d{2}-\d{2}$|preview|chat-latest/.test(id) ? 0 : 1;
    return Number(gpt[1]) * 100 + size * 10 + plain;
  };
  return ids
    .filter((id) => !NOT_CHAT.test(id))
    .map((id, i) => ({ id, i, s: score(id) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((m) => m.id);
}

/** Parses a server-sent-events body into JSON chunks, stopping at [DONE]. */
async function* sse(body: ReadableStream<Uint8Array>): AsyncIterable<Chunk> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data) as Chunk;
      } catch {
        // a partial or non-JSON line; skip it
      }
    }
  }
}

/** S-291: models that keep a cached prefix for 24 hours on request (OpenAI's extended prompt caching). */
const EXTENDED_CACHE = /^gpt-(5\.[1-9]|[6-9])/;

/** S-291: the prompt-cache key (the system prompt's hash: every thread of one learner shares it), the 24-hour cache, and the reasoning effort for OpenAI's own models. */
function cacheAndEffort(request: ChatRequest, extended: boolean): Record<string, unknown> {
  return {
    prompt_cache_key: `brain-${createHash('sha1').update(request.system).digest('hex').slice(0, 16)}`,
    ...(extended ? { prompt_cache_retention: '24h' } : {}),
    ...(/^(gpt-5|o\d)/.test(request.model) ? { reasoning_effort: request.effort } : {}),
  };
}
