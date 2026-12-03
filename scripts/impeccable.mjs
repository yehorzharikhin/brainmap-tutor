#!/usr/bin/env node
// The one way this repository runs Impeccable's engine (ADR 0033, docs/DESIGN_TOOLS.md). The skill's launcher
// (.claude/skills/impeccable/scripts/impeccable) calls this file, so every playbook command passes through it.
//
//   node scripts/impeccable.mjs detect [--json] <paths from the repo root>         the slop detector on source (`pnpm check:design`)
//   node scripts/impeccable.mjs detect --json http://127.0.0.1:<port>/<path> --viewport 1440x900   on a rendered demo Brain
//   node scripts/impeccable.mjs shot http://127.0.0.1:<port>/<path>                desktop and phone captures of a demo Brain
//   node scripts/impeccable.mjs context                                            Brain's own context (answered here, not by the engine)
//
// What it holds to:
// - Only the verbs in ALLOWED reach the engine. Live mode, init, document, login, install, update, hooks, doctor,
//   foundations, font-fetch and image generation are refused: Impeccable is for polish, the look is locked.
// - Telemetry, the update check, the sign-in offer, taste sync and saved reports are off, by the environment below
//   and by .impeccable/config.json. The engine's home is .impeccable/home inside the repo, never the user's.
// - A URL must be a local one and never the owner's Brain (port 4747): a demo Brain only.
// - A verb that opens a browser waits for any other browser run on this computer and holds the same lock as
//   scripts/e2e.mjs while it works.
// - The engine is a prebuilt binary (@impeccable/cli-<os>-<arch>), installed by pnpm into tools/design on first use
//   (its own lockfile: a learner's install never downloads it) and checked against the checksum the skill pins
//   before every run.
// - On Linux with bubblewrap the engine runs in a sandbox: the repository read-only (only .impeccable writable),
//   the home folder and private/ hidden, and no network at all unless the verb opens a browser on the demo Brain.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skill = join(root, '.claude/skills/impeccable');
const home = join(root, '.impeccable/home');
const argv = process.argv.slice(2);
const [verb, ...rest] = argv;

const ALLOWED = new Set(['detect', 'shot', 'critique-storage', 'audit-storage', 'ignores', 'engine-probe']);
const refuse = (why) => { console.error(`impeccable (Brain): ${why} See docs/DESIGN_TOOLS.md.`); process.exit(64); };

if (!verb || verb === 'help' || verb === '--help') {
  console.log('Brain runs these Impeccable verbs: detect, shot, context, critique-storage, audit-storage, ignores list. Rules: docs/DESIGN_TOOLS.md.');
  process.exit(0);
}

if (verb === 'context') {
  // The engine's own `context` looks for PRODUCT.md and DESIGN.md at the root, offers init, a sign-in and its hook,
  // and records a telemetry choice. Brain's context is fixed, so it is said here.
  console.log([
    'BRAIN CONTEXT (from scripts/impeccable.mjs; the engine\'s own context is not run in this repository)',
    'MODE: Operate (app UI: Today, Map, Learn, Settings). Refinement only.',
    'DESIGN (locked, the owner\'s): docs/DESIGN.md (§0 decisions, §2 principles, §4 banned patterns, §5-§9); tokens app/src/styles/tokens.css; themes app/src/styles/themes.css and app/src/lib/themes.ts (six themes, each with an animated twin); components on the /design route.',
    'PRODUCT: private/PRODUCT.md when it is there (read the sections for the target; never copy from it into tracked files).',
    'RULES: docs/DESIGN_TOOLS.md. Allowed here: critique, audit, polish. Fix only what is polish (spacing, contrast, alignment, states, accessibility, performance). Anything that would change the look (type, palette, layout model, motion language, copy voice, new components) is written up as options for the owner, never applied.',
    'NEVER: init, document, doctor, hooks, live, generate, login, install, update, font-fetch; never write PRODUCT.md or DESIGN.md; never start `live-server` (critique runs its read-only path: `detect --json` on source and on a local URL).',
    'DETECTOR: `pnpm check:design` runs it on app/ (it is part of `pnpm check:ci`); run it once at the end of a polish pass, not after every edit.',
    'BROWSER: a demo Brain only (`PORT=<port> BRAIN_LAUNCH=off pnpm brain --demo --no-open`), never port 4747; never beside another session\'s browser run.',
  ].join('\n'));
  process.exit(0);
}

if (!ALLOWED.has(verb)) refuse(`"${verb}" is not run in this repository.`);
if (verb === 'ignores' && !['list', 'status', 'ls', undefined].includes(rest.find((a) => !a.startsWith('-')))) {
  refuse('rules are switched off by hand in .impeccable/config.json, each with its reason in docs/DESIGN_TOOLS.md.');
}
if (rest.includes('--cdp')) refuse('--cdp (attaching to a running browser) is not used here.');

const urls = rest.filter((a) => /^[a-z][a-z0-9+.-]*:\/\//i.test(a));
for (const text of urls) {
  let url;
  try { url = new URL(text); } catch { refuse(`"${text}" is not a URL.`); }
  if (!/^https?:$/.test(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) refuse(`only a local demo Brain is scanned, not ${url.host}.`);
  if ((url.port || '80') === '4747') refuse('port 4747 is the owner\'s Brain: start a demo Brain on another port.');
  if (url.username || url.password) refuse('no credentials in a URL.');
}
const opensBrowser = verb === 'shot' || urls.length > 0;

// ----- the engine: the binary pnpm installed, checked against the pinned checksum -----

const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform] ?? process.platform;
const arch = process.arch;
const asset = `impeccable-${os}-${arch}${os === 'windows' ? '.exe' : ''}`;
const version = readFileSync(join(skill, 'scripts/VERSION'), 'utf8').trim();
const tools = join(root, 'tools/design');
function engine() {
  try {
    const cli = createRequire(join(tools, 'package.json')).resolve('impeccable/package.json');
    const pkg = createRequire(cli).resolve(`@impeccable/cli-${os}-${arch}/package.json`);
    return join(dirname(pkg), 'bin', os === 'windows' ? 'impeccable.exe' : 'impeccable');
  } catch {
    return null;
  }
}
let bin = engine();
if (!bin || !existsSync(bin)) {
  console.error('impeccable (Brain): installing the detector engine into tools/design (once)');
  const install = spawnSync('pnpm', ['install', '--ignore-workspace', '--frozen-lockfile', '--silent'], { cwd: tools, stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  bin = install.status === 0 ? engine() : null;
}
if (!bin || !existsSync(bin)) refuse(`no engine for ${os}-${arch} (pnpm install --ignore-workspace --frozen-lockfile in tools/design did not provide one).`);
const pinned = readFileSync(join(skill, 'scripts/engine-checksums.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find(([v, a]) => v === version && a === asset)?.[2];
const actual = createHash('sha256').update(readFileSync(bin)).digest('hex');
if (!pinned || pinned !== actual) refuse(`the engine in node_modules is not the pinned ${version} build for ${asset} (checksum ${actual.slice(0, 12)}…, pinned ${pinned?.slice(0, 12) ?? 'none'}…): not running it.`);

// ----- its environment: everything that phones home off, its home inside the repo -----

mkdirSync(home, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) {
  // The two IMPECCABLE_*_META variables carry a report's scores to the storage verbs; everything else of its own is set below.
  if (/^OPENAI_|^IMPECCABLE_|^PUPPETEER_|^CHROME_PATH$/.test(key) && !/^IMPECCABLE_(CRITIQUE|REPORT)_META$/.test(key)) delete env[key];
}
Object.assign(env, {
  HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local/share'),
  IMPECCABLE_HOME: home, IMPECCABLE_SKILL_DIR: skill, IMPECCABLE_SELF: 'node scripts/impeccable.mjs',
  DO_NOT_TRACK: '1', IMPECCABLE_NO_TELEMETRY: '1', IMPECCABLE_NO_UPDATE_CHECK: '1', IMPECCABLE_NO_SIGN_IN_OFFER: '1',
  IMPECCABLE_NO_TASTE: '1', IMPECCABLE_NO_SWITCH_SYNC: '1', IMPECCABLE_NO_STALENESS_CHECK: '1', IMPECCABLE_PRO: 'off', IMPECCABLE_HOOK_DISABLED: '1',
});
if (!existsSync(join(home, '.impeccable'))) mkdirSync(join(home, '.impeccable'), { recursive: true });
// The engine's user config, in its home: telemetry is already answered "no" before it can ask.
writeFileSync(join(home, '.impeccable/config.json'), '{"telemetry": false, "updateCheck": false}\n');

// ----- a browser verb: one browser run at a time on this computer (the lock of scripts/e2e.mjs) -----

const lock = join(tmpdir(), 'brain-e2e.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function othersRunning() {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (pid && pid !== process.pid && alive(pid)) return `a browser run (pid ${pid})`;
  }
  if (process.platform !== 'linux') return null;
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    let cmd = '';
    try { cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8'); } catch { continue; }
    const [program] = cmd.split('\0');
    if (/chrome-headless-shell$|headless_shell$/.test(program) && !cmd.includes('--type=')) return `a headless browser (pid ${p})`;
  }
  return null;
}
// Inside `node scripts/browser-turn.mjs ...` the caller already holds the lock.
const held = existsSync(lock) && process.env.BRAIN_BROWSER_TURN === readFileSync(lock, 'utf8').trim();
if (opensBrowser && !held) {
  const started = Date.now();
  for (let who = othersRunning(); who; who = othersRunning()) {
    if (Date.now() - started > 30 * 60_000) refuse(`still busy after 30 minutes (${who}).`);
    console.error(`impeccable (Brain): waiting, ${who} is going`);
    await new Promise((r) => setTimeout(r, 15_000));
  }
  writeFileSync(lock, String(process.pid));
  const free = () => { try { if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock); } catch { /* gone */ } };
  process.on('exit', free);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { free(); process.exit(130); });
}
if (opensBrowser) {
  // The browser the tests use, when Playwright has it; otherwise the engine looks for an installed Chrome.
  try {
    const { chromium } = await import('playwright');
    if (existsSync(chromium.executablePath())) env.IMPECCABLE_BROWSER = chromium.executablePath();
  } catch { /* no Playwright here */ }
  // The engine drops Chrome's sandbox when CI is set; a browser verb is a local job. (Set again below when the
  // engine itself is sandboxed.)
  delete env.CI;
}

// ----- the sandbox (Linux with bubblewrap): no home, no private/, no network unless a browser needs the demo Brain -----

function sandbox() {
  if (process.platform !== 'linux') return null;
  const priv = resolve(root, process.env.BRAIN_PRIVATE_DIR ?? 'private');
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/home', '--tmpfs', '/root', '--tmpfs', '/tmp', '--ro-bind', root, root, '--bind', join(root, '.impeccable'), join(root, '.impeccable')];
  if (existsSync(priv)) args.push('--tmpfs', priv);
  // A file handed to the engine from outside the repository (a report's temporary copy) is shown to it read-only.
  for (const a of rest) {
    const path = resolve(a);
    if (!a.startsWith('-') && existsSync(path) && !path.startsWith(root + '/') && path !== root) args.push('--ro-bind', path, path);
  }
  if (env.IMPECCABLE_BROWSER) args.push('--ro-bind', dirname(dirname(env.IMPECCABLE_BROWSER)), dirname(dirname(env.IMPECCABLE_BROWSER)));
  if (!opensBrowser) args.push('--unshare-net');
  args.push('--unshare-pid', '--die-with-parent', '--chdir', root);
  const works = spawnSync('bwrap', [...args, '/bin/true'], { stdio: 'ignore' }).status === 0;
  return works ? args : null;
}
const box = sandbox();
if (!box && process.platform === 'linux' && !process.env.CI) console.error('impeccable (Brain): no bubblewrap sandbox here (apt install bubblewrap); the engine runs with telemetry off but unconfined');

// Chrome cannot build its own sandbox inside bubblewrap's; there bubblewrap is the sandbox (no home, no private/,
// the repository read-only), and the page is the demo Brain on this computer.
if (box && opensBrowser) env.CI = '1';

const out = box ? spawnSync('bwrap', [...box, bin, ...argv], { cwd: root, env, stdio: 'inherit' }) : spawnSync(bin, argv, { cwd: root, env, stdio: 'inherit' });
if (out.error) refuse(`could not start the engine: ${out.error.message}.`);
process.exit(out.status ?? 1);
