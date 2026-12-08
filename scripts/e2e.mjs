// Browser tests, in three runs one after the other, each with one Brain server shared by its workers
// (playwright.config.ts): the tests that only read the server on as many workers as the memory allows, then the
// tests that change it one at a time, then a first map on an empty one (the new learner's pass).
//   node scripts/e2e.mjs [playwright arguments]   (a spec file given runs only the runs it belongs to)
//   node scripts/e2e.mjs --grep @key              the key set (`pnpm check:ci`); everything is `pnpm check:full`
//   node scripts/e2e.mjs --shard=2/2              one CI shard of each run; the new learner's pass runs in shard 1
//   E2E_WORKERS=2 node scripts/e2e.mjs            a fixed number of workers for the parallel run
//
// Memory (the 14 GB laptop): one worker (its headless browser and the worker process) measured about 0.7 GB at its
// peak on the scene tests, so the parallel run gets (available memory - 3 GB) / 0.75 GB workers, no more than half the
// cores (software GL draws on threads of its own), at least one. While it runs, a guard watches the memory: below 2 GB available, or swap growing fast, it stops
// the run and starts it again on half the workers, rather than let the system kill processes. Only one run of these
// tests at a time on this computer, whichever checkout or session starts it: a lock file, and a look for headless
// browsers this run did not start.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from './memory.mjs';

const GB = 1024 ** 3;
const PER_WORKER = 0.75 * GB;
const MARGIN = 3 * GB;
const FLOOR = 2 * GB;

const args = process.argv.slice(2);
const named = args.filter((a) => a.endsWith('.spec.ts'));
const shard = args.find((a) => a.startsWith('--shard='));
const shardIndex = shard ? Number(shard.slice('--shard='.length).split('/')[0]) : 1;
const explicitWorkers = args.some((a) => a.startsWith('--workers') || a === '-j');

function pickWorkers() {
  if (process.env.E2E_WORKERS) return Math.max(1, Number(process.env.E2E_WORKERS));
  const { available } = memory();
  const byMemory = Math.floor((available - MARGIN) / PER_WORKER);
  // Software GL draws on several threads of its own: two cores a worker (CI's two-core runner: one worker).
  const byCores = Math.floor(availableParallelism() / 2);
  const n = Math.max(1, Math.min(byMemory, byCores));
  console.log(`e2e: ${(available / GB).toFixed(1)} GB available, ${availableParallelism()} cores: ${n} worker${n === 1 ? '' : 's'} for the parallel tests (${(PER_WORKER / GB).toFixed(2)} GB and two cores each, ${MARGIN / GB} GB kept free)`);
  return n;
}

// ----- one run at a time on this computer -----

const lock = join(tmpdir(), 'brain-e2e.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function othersRunning() {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (pid && pid !== process.pid && alive(pid)) return `another browser-test run (pid ${pid})`;
  }
  if (process.platform !== 'linux') return null;
  // Headless browsers from a run that predates the lock (another checkout's older script).
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    let cmd = '';
    try { cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8'); } catch { continue; }
    // The program itself, not any command line that mentions it (a shell running pgrep would match).
    const [program] = cmd.split('\0');
    if (/chrome-headless-shell$|headless_shell$/.test(program) && !cmd.includes('--type=')) return `a headless browser (pid ${p})`;
  }
  return null;
}

async function takeLock() {
  const started = Date.now();
  for (let who = othersRunning(); who; who = othersRunning()) {
    if (Date.now() - started > 30 * 60_000) { console.error(`e2e: still busy after 30 minutes (${who}); not running.`); process.exit(1); }
    console.log(`e2e: waiting: ${who} is running tests`);
    await new Promise((r) => setTimeout(r, 15_000));
  }
  writeFileSync(lock, String(process.pid));
  const free = () => { try { if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock); } catch {} };
  process.on('exit', free);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { free(); process.exit(130); });
}

// ----- a run, with the memory guard -----

function run(playwrightArgs, env, guard) {
  return new Promise((done) => {
    const child = spawn('pnpm', ['exec', 'playwright', 'test', ...playwrightArgs], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env }, detached: process.platform !== 'win32' });
    let squeezed = null;
    const swaps = [];
    const timer = guard
      ? setInterval(() => {
          const m = memory();
          swaps.push(m.swap);
          if (swaps.length > 5) swaps.shift();
          const swapGrowth = swaps.length === 5 ? swaps[4] - swaps[0] : 0;
          if (m.available < FLOOR || swapGrowth > 0.5 * GB) {
            squeezed = m.available < FLOOR ? `${(m.available / GB).toFixed(1)} GB available` : `swap grew ${(swapGrowth / GB).toFixed(1)} GB in 8 s`;
            clearInterval(timer);
            // SIGINT, not SIGTERM: Playwright then stops its demo server too (a SIGTERM left it running on the port, which
            // made every later run fail at once).
            try { process.kill(-child.pid, 'SIGINT'); } catch { child.kill('SIGINT'); }
          }
        }, 2000)
      : null;
    child.on('exit', (code) => {
      if (timer) clearInterval(timer);
      done({ code: code ?? 1, squeezed });
    });
  });
}

await takeLock();
// On CI every pass runs even after one has failed, so a night's report is whole: one slow-runner failure among the
// readers no longer hides what the writers would have shown. By hand the first failed pass stops the run.
let failed = 0;
const fail = (code) => { if (!process.env.CI) process.exit(code); failed ||= code; };
const passes = named.length === 0 ? ['', 'own'] : [...new Set(named.map((a) => (a.includes('own.spec') ? 'own' : '')))];
for (const pass of passes) {
  if (pass === 'own' && shardIndex !== 1) continue;
  let mine = named.length ? args.filter((a) => !a.endsWith('.spec.ts') || a.includes('own.spec') === (pass === 'own')) : args;
  if (pass === 'own') {
    mine = mine.filter((a) => a !== shard);
    const { code } = await run(mine, { E2E: 'own' }, false);
    if (code !== 0) fail(code);
    continue;
  }
  // The key set has few readers: one run on one worker beats a second server start.
  if (args.includes('@key')) {
    const { code } = await run(['--project=parallel', '--project=serial', '--project=serial-writes', '--pass-with-no-tests', '--workers=1', ...mine], { E2E: '' }, false);
    if (code !== 0) fail(code);
    continue;
  }
  // The readers on several workers, the memory watched; then the writers, one at a time.
  let workers = explicitWorkers ? null : pickWorkers();
  for (;;) {
    const { code, squeezed } = await run(['--project=parallel', '--pass-with-no-tests', ...(workers ? [`--workers=${workers}`] : []), ...mine], { E2E: '' }, true);
    if (!squeezed) {
      if (code !== 0) fail(code);
      break;
    }
    const fewer = Math.max(1, Math.floor((workers ?? 2) / 2));
    if (workers === 1) { console.error(`e2e: memory is short (${squeezed}) even on one worker; stopped.`); process.exit(1); }
    console.log(`e2e: memory is short (${squeezed}): the parallel tests again on ${fewer} worker${fewer === 1 ? '' : 's'}`);
    workers = fewer;
  }
  const { code } = await run(['--project=serial', '--project=serial-writes', '--pass-with-no-tests', '--workers=1', ...mine.filter((a) => !a.startsWith('--workers'))], { E2E: '' }, false);
  if (code !== 0) fail(code);
}
if (failed) process.exit(failed);
