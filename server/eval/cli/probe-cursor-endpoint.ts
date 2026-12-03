/**
 * Offline check (S-290): does the Cursor CLI send its requests to `--endpoint`
 * over plain HTTP, so the counting proxy sees them? The proxy's upstream is a
 * closed local port, so nothing leaves this computer; the CLI just fails.
 *
 *   pnpm --filter @brain/server exec tsx eval/cli/probe-cursor-endpoint.ts <cursor-agent> [args...]
 */
import { spawn } from 'node:child_process';
import { startCountingProxy } from './cursor-proxy';

const [bin, ...rest] = process.argv.slice(2);
if (!bin) throw new Error('Give the path of cursor-agent.');
const proxy = await startCountingProxy({ upstream: 'https://127.0.0.1:9' });
const args = [...(rest.length ? rest : ['models']), '--endpoint', proxy.url];
// Not spawnSync: the proxy runs in this process and must keep answering.
const child = spawn(bin, args, { env: { ...process.env, NO_OPEN_BROWSER: '1' }, timeout: 45_000 });
let out = '';
let err = '';
child.stdout.on('data', (c) => (out += c));
child.stderr.on('data', (c) => (err += c));
const code = await new Promise((resolve) => child.on('close', resolve));
console.log(`exit ${code}; stdout: ${out.trim().slice(0, 300)}; stderr: ${err.trim().slice(-300)}`);
for (const q of proxy.requests) console.log(`${q.protocol} ${q.path} ${q.requestBytes} B, ${q.textTokens} tokens, status ${q.status ?? '-'}`);
console.log(`${proxy.requests.length} request(s) through the proxy, ${proxy.connections()} connection(s)`);
await proxy.close();
process.exit(0);
