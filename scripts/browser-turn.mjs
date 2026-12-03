#!/usr/bin/env node
// Runs one command that opens a headless browser (screenshots, a polish pass, /jury, an Animate export) when no
// other browser run is going on this computer, and holds the lock of scripts/e2e.mjs while it works, so a test run
// in another session waits for it instead of sharing the memory (the 14 GB laptop).
//
//   node scripts/browser-turn.mjs <command> [arguments...]
//   BROWSER_TURN_WAIT=90 node scripts/browser-turn.mjs ...      minutes to wait for a turn (default 60)
//
// It waits while the lock is held by a live process, while a headless browser it did not start is running, or
// while less than 3 GB is available. The command sees BRAIN_BROWSER_TURN (this process's id): scripts/impeccable.mjs
// reads it and does not wait for the lock its own caller holds.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from './memory.mjs';

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error('usage: node scripts/browser-turn.mjs <command> [arguments...]'); process.exit(64); }

const GB = 1024 ** 3;
const lock = join(tmpdir(), 'brain-e2e.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const available = () => memory().available;
function busy() {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (pid && pid !== process.pid && alive(pid)) return `another browser run (pid ${pid})`;
  }
  if (process.platform === 'linux') {
    for (const p of readdirSync('/proc')) {
      if (!/^\d+$/.test(p)) continue;
      let line = '';
      try { line = readFileSync(`/proc/${p}/cmdline`, 'utf8'); } catch { continue; }
      const [program] = line.split('\0');
      if (/chrome-headless-shell$|headless_shell$/.test(program) && !line.includes('--type=')) return `a headless browser (pid ${p})`;
    }
  }
  if (available() < 3 * GB) return `only ${(available() / GB).toFixed(1)} GB available`;
  return null;
}

const limit = Number(process.env.BROWSER_TURN_WAIT ?? 60) * 60_000;
const started = Date.now();
let said = '';
for (let why = busy(); why; why = busy()) {
  if (Date.now() - started > limit) { console.error(`browser-turn: no turn after ${Math.round(limit / 60_000)} minutes (${why}); not running.`); process.exit(1); }
  if (why !== said) console.error(`browser-turn: waiting, ${why}`);
  said = why;
  await new Promise((r) => setTimeout(r, 5000));
}
writeFileSync(lock, String(process.pid));
const free = () => { try { if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock); } catch { /* gone */ } };
process.on('exit', free);
console.error(`browser-turn: ${(available() / GB).toFixed(1)} GB available, running ${cmd}`);

const child = spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, BRAIN_BROWSER_TURN: String(process.pid) } });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { child.kill(sig); });
child.on('exit', (code) => { free(); process.exit(code ?? 1); });
