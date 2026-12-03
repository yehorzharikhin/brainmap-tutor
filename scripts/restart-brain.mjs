#!/usr/bin/env node
/**
 * Restart the Brain that runs from this checkout, so the browser shows the
 * latest code:  node scripts/restart-brain.mjs [--demo]   (PORT, default 4747)
 *
 * It finds the process by the port it listens on and checks through
 * /api/health that it serves this folder's data; another copy of Brain is
 * left alone. Nothing is ever stopped by name. Not running: it just starts.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT ?? 4747);
const url = `http://127.0.0.1:${port}`;
const extra = process.argv.slice(2).filter((a) => a.startsWith('--'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function health() {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }).stdout ?? '';

/** The process listening on the port, by the port alone. */
function listener() {
  if (process.platform === 'win32') {
    const line = run('netstat', ['-ano', '-p', 'tcp']).split('\n').find((l) => l.includes(`:${port} `) && /LISTENING/.test(l));
    return line ? Number(line.trim().split(/\s+/).pop()) : null;
  }
  const ss = run('ss', ['-ltnpH', `sport = :${port}`]).match(/pid=(\d+)/);
  if (ss) return Number(ss[1]);
  const lsof = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).trim().split('\n')[0];
  return lsof ? Number(lsof) : null;
}

/** Climb from the server to its launcher (`brain.ts`, then `brain.mjs`), so the whole of it stops. */
function launcherOf(pid) {
  if (process.platform === 'win32') return pid;
  let top = pid;
  for (let i = 0; i < 4; i++) {
    const parent = Number(run('ps', ['-o', 'ppid=', '-p', String(top)]).trim());
    if (!parent || parent === 1) break;
    const args = run('ps', ['-o', 'args=', '-p', String(parent)]);
    if (!/brain\.(mjs|ts)/.test(args)) break;
    top = parent;
  }
  return top;
}

const before = await health();
if (before) {
  const mine = typeof before.db !== 'string' || resolve(before.db).startsWith(root);
  if (!mine) {
    console.error(`Port ${port} is another copy of Brain (${before.db}); left alone.`);
    process.exit(1);
  }
  const pid = listener();
  if (!pid) {
    console.error(`Brain answers on ${port}, but its process was not found; left alone.`);
    process.exit(1);
  }
  process.kill(launcherOf(pid), 'SIGTERM');
  for (let i = 0; i < 40 && (await health()); i++) await sleep(250);
  if (await health()) {
    // The launcher did not pass the signal on: stop the server itself.
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    for (let i = 0; i < 40 && (await health()); i++) await sleep(250);
  }
  if (await health()) {
    console.error(`Brain on ${port} did not stop.`);
    process.exit(1);
  }
}

mkdirSync(join(root, '.demo-data'), { recursive: true });
const log = openSync(join(root, '.demo-data', `brain-${port}.log`), 'a');
spawn(process.execPath, ['brain.mjs', '--no-open', ...extra], {
  cwd: root,
  detached: true,
  stdio: ['ignore', log, log],
  env: { ...process.env, PORT: String(port) },
}).unref();

// A stale build is rebuilt first, so give it time.
for (let i = 0; i < 480; i++) {
  const now = await health();
  if (now) {
    console.log(`Brain ${before ? 'restarted' : 'started'} on ${url} (${now.demo ? 'demo' : now.learner ?? 'main'}).`);
    process.exit(0);
  }
  await sleep(500);
}
console.error(`Brain did not come back on ${url}; see .demo-data/brain-${port}.log`);
process.exit(1);
