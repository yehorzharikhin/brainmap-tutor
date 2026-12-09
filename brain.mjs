#!/usr/bin/env node
// Brain: one command to install, start and update. Needs only Node and git.
//
//   node brain.mjs              start Brain (the first time it installs itself)
//   node brain.mjs --demo       look around a made-up learner's map
//   node brain.mjs --dev        developer mode (token meter per turn, debug info, sandbox)
//   node brain.mjs update       get the latest version; your data is backed up and checked
//   node brain.mjs install      install and build without starting
//   node brain.mjs backup       copy your data into private/backups
//   node brain.mjs export [f]   save your learner state as one file
//   node brain.mjs restore <p>  restore a backup folder or an export file
//   node brain.mjs usage-report [--hours N | --since <time>]  tokens of your last hour of study, share of your plan
//   node brain.mjs help         this list
//
// Plain JavaScript on purpose: it runs before anything is installed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const command = args[0] && !args[0].startsWith('-') ? args[0] : 'start';
const windows = process.platform === 'win32';
const MIN_NODE = 22;

function say(text = '') {
  console.log(text);
}

function fail(text) {
  console.error(`\n${text}\n`);
  process.exit(1);
}

/** On Windows pnpm, npx and corepack are .cmd scripts and need a shell; git and node are real programs and must not get one. */
const needsShell = (cmd) => windows && ['pnpm', 'npx', 'corepack', 'npm'].includes(cmd);

function run(cmd, cmdArgs, options = {}) {
  return spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', shell: needsShell(cmd), ...options });
}

function quiet(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', shell: needsShell(cmd), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

// --- Prerequisites -----------------------------------------------------------

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < MIN_NODE) {
    fail(
      `Brain needs Node ${MIN_NODE} or newer; this computer has Node ${process.versions.node}.\n` +
        'Install the current "LTS" version from https://nodejs.org, close this window, open a new one and run the same command again.',
    );
  }
}

function checkGit() {
  if (!quiet('git', ['--version']).ok) {
    fail('Brain needs git to update itself. Install it from https://git-scm.com/downloads, then run the same command again.');
  }
}

/** Finds a way to run pnpm: installed, through corepack, or fetched by npx (the version Brain pins). */
function findPnpm() {
  const pinned = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager?.split('@')[1] ?? 'latest';
  const candidates = [['pnpm'], ['corepack', 'pnpm'], ['npx', '--yes', `pnpm@${pinned}`]];
  for (const candidate of candidates) {
    const [cmd, ...pre] = candidate;
    if (quiet(cmd, [...pre, '--version']).ok) return candidate;
  }
  fail('Brain could not find or fetch pnpm (its installer). Check the internet connection, then run the same command again.');
}

let pnpmCache;
function pnpm() {
  pnpmCache ??= findPnpm();
  return pnpmCache;
}

function runPnpm(pnpmArgs) {
  const [cmd, ...pre] = pnpm();
  return run(cmd, [...pre, ...pnpmArgs]);
}

// --- Install -----------------------------------------------------------------

const MARKER = join(root, 'node_modules', '.brain-installed');

function lockHash() {
  return createHash('sha1').update(readFileSync(join(root, 'pnpm-lock.yaml'))).digest('hex');
}

function installed() {
  return existsSync(MARKER) && readFileSync(MARKER, 'utf8').trim() === lockHash();
}

/** Installs when needed. Returns false when it failed (its last messages are printed). */
function tryInstall() {
  if (installed()) return true;
  const first = !existsSync(join(root, 'node_modules'));
  say(first ? 'Installing Brain. The first time takes a minute or two…' : 'Installing what changed…');
  const [cmd, ...pre] = pnpm();
  const result = spawnSync(cmd, [...pre, 'install', '--frozen-lockfile', '--reporter=append-only'], {
    cwd: root,
    shell: needsShell(cmd),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error(`${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-40).join('\n'));
    return false;
  }
  writeFileSync(MARKER, `${lockHash()}\n`);
  return true;
}

function install() {
  if (!tryInstall()) {
    fail(
      'The install did not finish (see the messages above).\n' +
        'Most often it is the internet connection; run the same command again. If it keeps failing, send the messages above to whoever gave you Brain.',
    );
  }
}

// --- Your data folder --------------------------------------------------------

/** The first real start makes the learner's own data folder, so Brain starts on their map, not on demo data. */
function ensureDataFolder() {
  if (process.env.BRAIN_PRIVATE_DIR || args.includes('--demo')) return;
  const dir = join(root, 'private');
  if (existsSync(dir)) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'README.md'),
    '# Your Brain data\n\nEverything Brain knows about you lives in this folder: your map and levels (`data/brain.db`),\n' +
      'notes (`vault/`), daily snapshots and backups. It stays on this computer and is never part of the\n' +
      'Brain code you downloaded. To move to another computer, copy this folder, or use\n' +
      '`node brain.mjs export` and `node brain.mjs restore <file>`.\n',
  );
  say('Made a folder for your data: private/ (it stays on this computer).');
}

// --- Running Brain's own commands --------------------------------------------

/**
 * Node's arguments for Brain's own script: TypeScript through tsx's loader, in the one process. (tsx's own command
 * starts a second process and stays beside it: 70 MB and a quarter of a second more at every start.)
 */
function brainScript() {
  return ['--import', pathToFileURL(join(root, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, join(root, 'scripts', 'brain.ts')];
}

/** Runs scripts/brain.ts; `options.main` pins the main learner (an update backs up and checks from there, whoever is current). */
function brainTs(tsArgs, options = {}) {
  return spawnSync(process.execPath, [...brainScript(), ...tsArgs], {
    cwd: root,
    stdio: options.capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, BRAIN_PNPM: JSON.stringify(pnpm()), ...(options.main ? { BRAIN_LEARNER: 'main' } : {}) },
  });
}

/** The server exits with this code when the learner pressed Update in the app (keep in step with scripts/brain.ts). */
const UPDATE_EXIT = 75;

function startBrain() {
  ensureDataFolder();
  if (oldHome()) say('Brain has a new home: https://github.com/yehorzharikhin/brainmap-tutor. Run node brain.mjs update once to follow it; your data stays as it is.\n');
  // A child that lives as long as this launcher: a stop sent to the launcher reaches Brain too.
  const child = spawn(process.execPath, [...brainScript(), ...args.filter((a) => a !== 'start')], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, BRAIN_PNPM: JSON.stringify(pnpm()) },
  });
  let running = child;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => running.kill(signal));
  child.on('exit', (code, signal) => {
    if (code !== UPDATE_EXIT) process.exit(code ?? (signal ? 0 : 1));
    // "Update" was pressed in the app: the same safe update as `node brain.mjs update`, then Brain starts again,
    // on the new version when it worked and on the old one when it was put back.
    say('\nUpdating Brain (asked for in the app)…');
    const self = fileURLToPath(import.meta.url);
    const updated = spawnSync(process.execPath, [self, 'update'], { cwd: root, stdio: 'inherit' });
    const again = [...args.filter((a) => a !== 'start' && a !== '--no-open'), '--no-open'];
    running = spawn(process.execPath, [self, 'start', ...again], { cwd: root, stdio: 'inherit', env: { ...process.env, BRAIN_UPDATED: updated.status === 0 ? 'ok' : 'failed' } });
    running.on('exit', (c, s) => process.exit(c ?? (s ? 0 : 1)));
  });
}

// --- Update ------------------------------------------------------------------

/** True when a Brain on this same data answers on Brain's port (another copy or program there is harmless for an update). */
async function running() {
  const port = Number(process.env.PORT ?? 4747);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const health = await res.json();
    if (!health.db) return true;
    const dir = resolve(process.env.BRAIN_PRIVATE_DIR ?? join(root, 'private'));
    // Paths compare case-insensitively on Windows and macOS's default disks.
    const same = (a, b) => (windows || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const db = resolve(health.db);
    return same(db, resolve(join(dir, 'data', 'brain.db'))) || same(db.slice(0, dir.length), dir) || db.startsWith(join(root, '.demo-data'));
  } catch {
    return false;
  }
}

function git(gitArgs) {
  return quiet('git', gitArgs);
}

/**
 * S-316: Brain was first shared from a private repository; it now lives in a public one with a history of its own.
 * A copy cloned from the old address moves to the new one on its next update (backed up, checked and put back like
 * any update). The data in private/ is not part of either, so it stays as it is.
 */
const OLD_HOMES = ['github.com:yehorzharikhin/brain', 'github.com/yehorzharikhin/brain'];
const isOldHome = (url) => OLD_HOMES.some((a) => url.trim().replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase().endsWith(a));
const HOME = 'https://github.com/yehorzharikhin/brainmap-tutor.git';
/** The address this copy came from, while an update moves it to the new home (put back if the update fails). */
let movedFrom = null;

function oldHome() {
  // As written in the copy's config (get-url would apply a url.insteadOf rewrite).
  const url = git(['config', '--get', 'remote.origin.url']);
  return url.ok && isOldHome(url.out) ? url.out : null;
}

function putBack(oldHead, backupDir, reason) {
  say('\nThe update did not work, so Brain is putting everything back as it was…');
  const reset = git(['reset', '--hard', '--quiet', oldHead]);
  if (movedFrom) git(['remote', 'set-url', 'origin', movedFrom]);
  if (backupDir && existsSync(join(backupDir, 'backup.json'))) {
    const info = JSON.parse(readFileSync(join(backupDir, 'backup.json'), 'utf8'));
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${info.dbPath}${suffix}`, { force: true });
    mkdirSync(dirname(info.dbPath), { recursive: true });
    cpSync(join(backupDir, 'brain.db'), info.dbPath);
    // Other learners' folders (S-77) go back as they were.
    const learners = join(dirname(dirname(info.dbPath)), 'learners');
    if (existsSync(join(backupDir, 'learners'))) {
      rmSync(learners, { recursive: true, force: true });
      cpSync(join(backupDir, 'learners'), learners, { recursive: true });
    }
  }
  rmSync(MARKER, { force: true });
  tryInstall();
  fail(
    `${reason}\n\n` +
      (reset.ok ? 'Brain is back on the version you had, with your data as it was' : 'Brain could not go back to the old version by itself') +
      (backupDir ? ` (a copy is in ${backupDir}).` : '.') +
      '\nSend this message to whoever gave you Brain.',
  );
}

/**
 * A new version that takes topics out of the starting map would take them, and the progress on them, out of a map
 * that follows it. Before such an update the map this install started from is copied into the data folder, where
 * Brain reads it in place of the new one (server/src/config.ts), so nothing of the learner's changes.
 */
function keepOwnSeed(oldHead, target) {
  const dir = resolve(process.env.BRAIN_PRIVATE_DIR ?? join(root, 'private'));
  if (!existsSync(join(dir, 'data', 'brain.db')) || existsSync(join(dir, 'seed'))) return;
  const gone = git(['diff', '--diff-filter=D', '--name-only', oldHead, target, '--', 'seed/']).out;
  if (!gone) return;
  cpSync(join(root, 'seed'), join(dir, 'seed'), { recursive: true });
  say('The new version starts new learners on a different map; yours stays as it is (a copy is in private/seed).');
}

async function update() {
  checkGit();
  if (!git(['rev-parse', '--is-inside-work-tree']).ok) fail('This Brain folder was not downloaded with git, so it cannot update itself. Download it again with git clone.');
  if (await running()) fail(`Brain is running (at http://localhost:${process.env.PORT ?? 4747}). Close it first: press Ctrl+C in the terminal window where it runs, then run node brain.mjs update again.`);
  const changed = git(['status', '--porcelain', '--untracked-files=no']).out;
  if (changed) {
    fail(
      "Some of Brain's own files were changed on this computer, so the update would overwrite them:\n" +
        `${changed}\n\nYour data in private/ is not one of them. To throw these changes away: git checkout -- .  then update again.`,
    );
  }
  movedFrom = oldHome();
  if (movedFrom) {
    say('Brain has a new home: https://github.com/yehorzharikhin/brainmap-tutor. This update moves your copy there; your data stays as it is.');
    if (!git(['remote', 'set-url', 'origin', HOME]).ok) fail('Brain could not point this copy at its new home, so it did not update. Nothing was changed.');
  }
  say('Checking for a new version…');
  const fetched = git(['fetch', '--quiet']);
  if (!fetched.ok) {
    if (movedFrom) git(['remote', 'set-url', 'origin', movedFrom]);
    fail(`Could not reach the place Brain updates from. Check the internet connection and try again.\n(${fetched.err})`);
  }
  const upstream = git(['rev-parse', '--verify', '--quiet', '@{u}']);
  if (!upstream.ok) fail('This copy of Brain does not follow a branch online, so there is nothing to update from.');
  const oldHead = git(['rev-parse', 'HEAD']).out;
  const target = upstream.out;
  if (oldHead === target) {
    say('Brain is up to date.');
    return;
  }
  if (!movedFrom && !git(['merge-base', '--is-ancestor', oldHead, target]).ok) {
    fail('This copy of Brain has changes of its own that the new version does not include, so it will not update automatically.');
  }
  if (movedFrom) say('Moving to the newest version from the new home.');
  else {
    const count = git(['rev-list', '--count', `${oldHead}..${target}`]).out;
    say(`A new version is out (${count} change${count === '1' ? '' : 's'}).`);
  }

  install();
  say('Backing up your data first…');
  const backedUp = brainTs(['backup', '--label', 'before-update', '--for-update'], { capture: true, main: true });
  const line = (backedUp.stdout ?? '').split('\n').find((l) => l.startsWith('BACKUP ')) ?? '';
  if (backedUp.status !== 0 || !line) fail('Brain could not back up your data, so it did not update. Nothing was changed.');
  const backupDir = line.startsWith('BACKUP none') ? null : line.slice('BACKUP '.length).trim();
  if (backupDir) say(`Backup: ${backupDir}`);

  keepOwnSeed(oldHead, target);
  // The new home's history does not continue the old one: the copy is set to it (its own files were checked unchanged above).
  const merged = movedFrom ? git(['reset', '--hard', '--quiet', target]) : git(['merge', '--ff-only', '--quiet', target]);
  if (!merged.ok) putBack(oldHead, backupDir, `Getting the new version failed: ${merged.err}`);
  if (!tryInstall()) putBack(oldHead, backupDir, 'Installing the new version failed.');

  say('Updating your data to the new version and checking that nothing is lost…');
  const checked = brainTs(backupDir ? ['check', backupDir] : ['check'], { main: true });
  if (checked.status !== 0) putBack(oldHead, backupDir, 'The check after the update failed (see above).');
  const short = (sha) => sha.slice(0, 7);
  say(`\nBrain is updated to the newest version, and all your progress is kept (version ${short(oldHead)} → ${short(target)}).\nStart it with: node brain.mjs`);
}

// --- Main --------------------------------------------------------------------

function help() {
  say(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
}

checkNode();
switch (command) {
  case 'help':
    help();
    break;
  case 'update':
    await update();
    break;
  case 'start':
    install();
    startBrain();
    break;
  case 'install':
    install();
    process.exit(brainTs(['build']).status ?? 1);
    break;
  case 'backup':
  case 'export':
  case 'restore':
  case 'check':
  case 'usage-report':
    install();
    process.exit(brainTs(args).status ?? 1);
    break;
  default:
    fail(`Unknown command "${command}". Run: node brain.mjs help`);
}
