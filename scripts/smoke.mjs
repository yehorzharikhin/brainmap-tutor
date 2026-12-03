#!/usr/bin/env node
// The first-run smoke test (S-82), run by CI on Linux (macOS and Windows by hand, release.yml) after
// `node brain.mjs install`: what a new learner does, then what keeps their
// progress safe. Plain Node so it runs the same everywhere.
//
//   node scripts/smoke.mjs
//
// 1. start Brain on an empty data folder: an own, empty map;
// 2. add a small map and a finished session through the API;
// 3. backup, export, restore into a fresh database;
// 4. update across a new migration (a local "origin" with a probe commit);
// 5. a broken migration rolls the update back, code and data.
// It works in a throwaway clone of this checkout, never in the checkout itself.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// ADR 0028: the feedback form is unreachable from here and from every Brain this starts.
import { takeFormHits } from './form-tripwire.mjs';

const source = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'brain-smoke-'));
const origin = join(work, 'origin.git');
const app = join(work, 'brain');
const port = 4870;
const base = `http://127.0.0.1:${port}`;
const tripwire = `--import=${pathToFileURL(join(source, 'scripts', 'form-tripwire.mjs')).href}`;
const env = {
  ...process.env,
  PORT: String(port),
  BRAIN_NO_GIT: '1',
  BRAIN_PRIVATE_DIR: '',
  BRAIN_DEMO: '',
  BRAIN_NO_FEEDBACK_FORM: '1',
  BRAIN_FORM_TRIPWIRE_LOG: join(work, 'form-tripwire.log'),
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${tripwire}`.trim(),
};
process.env.BRAIN_FORM_TRIPWIRE_LOG = env.BRAIN_FORM_TRIPWIRE_LOG;
delete env.BRAIN_PRIVATE_DIR;
delete env.BRAIN_DEMO;

let step = 0;
const say = (text) => console.log(`\n[smoke ${++step}] ${text}`);
function fail(text) {
  console.error(`\nSMOKE FAILED: ${text}`);
  process.exit(1);
}
function sh(cmd, args, cwd = work, extra = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  if (r.status !== 0) fail(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}
const brain = (args, extra) => sh(process.execPath, ['brain.mjs', ...args], app, extra);
const git = (args, cwd = app) => sh('git', args, cwd);

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) fail(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function withServer(fn) {
  const child = spawn(process.execPath, ['brain.mjs', '--no-open'], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) fail(`Brain exited early:\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  try {
    return await fn();
  } finally {
    // Windows has no signals to forward: stop the launcher and Brain under it together.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`${base}/api/health`);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

function addMigration(clone, name, sql) {
  writeFileSync(join(clone, 'server', 'drizzle', `${name}.sql`), sql);
  const journal = join(clone, 'server', 'drizzle', 'meta', '_journal.json');
  const data = JSON.parse(readFileSync(journal, 'utf8'));
  const last = data.entries.at(-1);
  data.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: name });
  writeFileSync(journal, JSON.stringify(data, null, 2));
}

try {
  say('a learner clones Brain from "origin" and starts it');
  git(['clone', '--quiet', '--bare', source, origin], work);
  git(['clone', '--quiet', origin, app], work);
  brain(['install']);
  await withServer(async () => {
    const health = await call('GET', '/api/health');
    if (health.demo || health.map !== 'own' || health.topics !== 0) fail(`expected an empty own map, got ${JSON.stringify(health)}`);
    if (!existsSync(join(app, 'private', 'README.md'))) fail('the data folder was not made');

    say('they build a small map and finish a session');
    const change = { domains: [{ name: 'Music' }], clusters: [{ name: 'Harmony', domain: 'Music' }], topics: [{ title: 'Intervals', cluster: 'Harmony' }, { title: 'Chords', cluster: 'Harmony', prereqs: ['Intervals'] }], start: { topic: 'Intervals', why: 'Chords are built from them.' } };
    const proposal = await call('POST', '/api/map/proposals', { origin: 'add', change });
    const applied = await call('POST', `/api/map/proposals/${proposal.id}/apply`, {});
    if (applied.start?.[0]?.topicId !== 'intervals') fail(`start here: ${JSON.stringify(applied.start)}`);
    await call('POST', '/api/sessions/record', { topicId: 'intervals', type: 'learn', minutes: 10, levelAfter: 1, fsrsRating: 'good', summary: 'Smoke session.' });
    await call('PUT', '/api/topics/intervals/note', { markdown: 'A fifth is 7 semitones.', mode: 'replace' });
  });

  say('backup, export, and restore into a fresh database');
  brain(['backup']);
  if (!readdirSync(join(app, 'private', 'backups')).length) fail('no backup folder');
  const exported = join(work, 'state.json');
  brain(['export', exported]);
  const state = JSON.parse(readFileSync(exported, 'utf8'));
  if (state.sessions.length !== 1 || state.ownTopics.length !== 2 || state.domains.length !== 1) fail(`export: ${state.sessions.length} sessions, ${state.ownTopics.length} topics`);
  rmSync(join(app, 'private', 'data', 'brain.db'), { force: true });
  brain(['restore', exported]);
  await withServer(async () => {
    const topic = await call('GET', '/api/topics/intervals');
    if (topic.mastery.level !== 1) fail(`restored level ${topic.mastery.level}`);
  });

  say('an update with a new migration keeps everything');
  const upstream = join(work, 'upstream');
  git(['clone', '--quiet', origin, upstream], work);
  git(['config', 'user.email', 'smoke@example.invalid'], upstream);
  git(['config', 'user.name', 'smoke'], upstream);
  addMigration(upstream, '9001_smoke_probe', 'ALTER TABLE `sessions` ADD `smoke_probe` text;');
  git(['add', '-A'], upstream);
  git(['commit', '--quiet', '-m', 'smoke: probe migration'], upstream);
  git(['push', '--quiet', 'origin', 'HEAD'], upstream);
  const updated = brain(['update']);
  if (!/Brain is updated/.test(updated)) fail(`update said:\n${updated}`);
  await withServer(async () => {
    const topic = await call('GET', '/api/topics/intervals');
    if (topic.mastery.level !== 1) fail('the level was lost in the update');
  });

  say('Update pressed in the app: Brain updates itself and comes back');
  writeFileSync(join(upstream, 'SMOKE_NOTE.md'), 'A newer version.\n');
  git(['add', '-A'], upstream);
  git(['commit', '--quiet', '-m', 'smoke: a newer version'], upstream);
  git(['push', '--quiet', 'origin', 'HEAD'], upstream);
  const newest = git(['rev-parse', 'HEAD'], upstream).trim();
  await withServer(async () => {
    let seen = null;
    for (let i = 0; i < 60 && !(seen?.behind > 0); i++) {
      seen = await call('GET', '/api/update');
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!(seen?.behind > 0) || !seen.canUpdate) fail(`the app did not see the newer version: ${JSON.stringify(seen)}`);
    await call('POST', '/api/update');
    let after = null;
    for (let i = 0; i < 480 && after?.last !== 'ok'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      after = await fetch(`${base}/api/update`).then((r) => r.json()).catch(() => null);
    }
    if (after?.last !== 'ok') fail(`Brain did not come back updated: ${JSON.stringify(after)}`);
    if (git(['rev-parse', 'HEAD']).trim() !== newest) fail('the code is not the newest version');
    const topic = await call('GET', '/api/topics/intervals');
    if (topic.mastery.level !== 1) fail('the level was lost in the in-app update');
  });

  say('a broken migration rolls the update back');
  const before = git(['rev-parse', 'HEAD']).trim();
  addMigration(upstream, '9002_smoke_broken', 'THIS IS NOT SQL;');
  git(['add', '-A'], upstream);
  git(['commit', '--quiet', '-m', 'smoke: broken migration'], upstream);
  git(['push', '--quiet', 'origin', 'HEAD'], upstream);
  const r = spawnSync(process.execPath, ['brain.mjs', 'update'], { cwd: app, env, encoding: 'utf8' });
  if (r.status === 0) fail('a broken update reported success');
  if (git(['rev-parse', 'HEAD']).trim() !== before) fail('the code was not put back');
  await withServer(async () => {
    const topic = await call('GET', '/api/topics/intervals');
    if (topic.mastery.level !== 1) fail('the data was not put back');
  });

  const hits = takeFormHits();
  if (hits.length) fail(`something tried to reach the feedback form:\n${hits.join('\n')}`);
  console.log('\nSMOKE OK: first start, map, session, backup, export, restore, update, update from the app, rollback.');
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
