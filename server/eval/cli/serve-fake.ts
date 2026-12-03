/**
 * The fake OpenAI endpoint on its own, for trying Codex by hand (S-290):
 *
 *   pnpm --filter @brain/server exec tsx eval/cli/serve-fake.ts --port 47992 --dump <dir>
 *   codex exec -c openai_base_url="http://127.0.0.1:47992/v1" ...   (CODEX_HOME signed in with any key)
 *
 * Prints one line per request (tokens, prefix, parts) and writes each body to <dir>.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeOpenAI } from './fake-openai';
import { breakdown } from './tokens';

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dump = opt('--dump');
if (dump) mkdirSync(dump, { recursive: true });

const fake = await startFakeOpenAI({ port: Number(opt('--port') ?? 47992) });
console.log(`fake OpenAI at ${fake.url}`);
let shown = 0;
setInterval(() => {
  for (const r of fake.requests.slice(shown)) {
    const b = breakdown(r.body, () => false);
    console.log(`#${r.n} ${r.transport}${r.warmup ? ' warmup' : ''} in=${r.inputTokens} prefix=${r.prefixTokens} effort=${r.body.reasoning?.effort ?? '-'} ${JSON.stringify(b.parts)} other=${JSON.stringify(b.otherLabels)} tools=${b.toolNames.join(',')}`);
    if (dump) writeFileSync(join(dump, `req-${r.n}.json`), JSON.stringify(r.body, null, 1));
  }
  shown = fake.requests.length;
}, 200);
