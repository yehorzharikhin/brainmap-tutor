import { estimateCost } from '../pricing';
import { ProviderError, type ChatRequest, type Delta, type Provider, type ProviderSettings } from '../types';
import { openaiProvider } from './openai';

/**
 * Gemini with the learner's own API key from Google AI Studio (ADR 0036),
 * through Google's OpenAI-compatible endpoint: the same streaming and tool
 * calls as `openai.ts`, at Google's address, with Gemini's own key, model
 * names and errors. A free key covers the Flash models.
 */
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

/** Not chat models: embeddings, speech, pictures, video, live audio. */
const NOT_CHAT = /embed|tts|audio|image|imagen|veo|live|aqa|learnlm|robotics|computer-use|native/i;

/**
 * Gemini chat models, best first for a tutor: the newest version, Flash
 * before Pro (a free key has Flash only), Lite last, stable names before
 * previews and dated snapshots. Google lists them as `models/<id>`.
 */
export function rankGeminiModels(ids: string[]): string[] {
  const score = (id: string) => {
    const v = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
    const version = v ? Number(v[1]) : 0;
    const size = /lite/.test(id) ? 0 : /pro/.test(id) ? 1 : 2;
    const stable = /preview|exp|latest|-\d{2,}$/.test(id) ? 0 : 1;
    return version * 1000 + size * 10 + stable;
  };
  return [...new Set(ids.map((id) => id.replace(/^models\//, '')))]
    .filter((id) => /^gemini-/.test(id) && !NOT_CHAT.test(id))
    .map((id, i) => ({ id, i, s: score(id) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((m) => m.id);
}

function explain(error: unknown): unknown {
  if (!(error instanceof ProviderError)) return error;
  const text = error.message;
  if (/API key not valid|API_KEY_INVALID|answered 40[13]|did not accept/i.test(text)) return new ProviderError('Google did not accept the Gemini key. Check it in Settings, or make a new one in Google AI Studio.');
  if (/answered 429|quota|RESOURCE_EXHAUSTED/i.test(text)) return new ProviderError(`Your Gemini key’s limit is reached for now (a free key allows a set number of requests a day): ${text}`);
  if (/answered 404/i.test(text) && /model/i.test(text)) return new ProviderError(`Gemini does not offer that model to this key: ${text}. Choose another in Settings → Your AI.`);
  return error;
}

export function geminiProvider(options: { fetch?: typeof fetch } = {}): Provider {
  // S-291's counterpart: Gemini takes the reasoning effort by the same name.
  const inner = openaiProvider({ fetch: options.fetch, body: (request: ChatRequest) => ({ reasoning_effort: request.effort === 'medium' ? 'medium' : 'low' }) });
  const at = (settings: ProviderSettings): ProviderSettings => ({ ...settings, baseUrl: GEMINI_BASE_URL });
  return {
    id: 'gemini',
    label: 'Gemini API key',
    blurb: 'Calls Gemini with your own API key from Google AI Studio. A free key covers the Flash models up to a daily limit; past it, you pay Google per token.',
    needsKey: true,
    keepsHistory: false,
    models: { strong: 'gemini-3.8-flash', light: 'gemini-3.8-flash', choices: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'] },

    async status(settings) {
      return settings.apiKey ? { ready: true, detail: 'Key found.' } : { ready: false, detail: 'No Gemini key yet. Make one in Google AI Studio and paste it here.' };
    },

    async listModels(settings, signal) {
      if (!settings.apiKey) return [];
      const res = await (options.fetch ?? fetch)(`${GEMINI_BASE_URL}/models`, { headers: { authorization: `Bearer ${settings.apiKey}` }, signal }).catch(() => null);
      if (!res?.ok) return [];
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
      return rankGeminiModels((body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string'));
    },

    async *chat(request: ChatRequest, settings: ProviderSettings): AsyncIterable<Delta> {
      if (!settings.apiKey) throw new ProviderError('Add a Gemini API key in Settings first.');
      try {
        for await (const delta of inner.chat(request, at(settings))) {
          // The OpenAI provider prices only OpenAI's own models; Gemini's come from its own list.
          yield delta.type === 'usage' ? { ...delta, usage: { ...delta.usage, costUsd: estimateCost(request.model, delta.usage) } } : delta;
        }
      } catch (error) {
        throw explain(error);
      }
    },
  };
}
