#!/usr/bin/env node
// The build rituals as one script, so a session spends one tool call (not a
// dozen file reads) at the start and the end of a phase.
//
//   node scripts/phase.mjs kickoff [phase]     what a session needs to start: status, the phase's tracker items, the last handoff
//   node scripts/phase.mjs check [--quick]     verify (typecheck, tests, build, e2e unless --quick), then usage, cost and size checks
//   node scripts/phase.mjs cost [--since ISO]  the cost check alone
//   node scripts/phase.mjs record <phase>      count this checkpoint and remember the sizes (says when cleanup is due)
//
// Private records are read from $BRAIN_PRIVATE_DIR (default ./private); without
// that folder only the public checks run.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const priv = resolve(root, process.env.BRAIN_PRIVATE_DIR ?? 'private');
const [command = 'help', ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(name);
const opt = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const run = (cmd, args, extra = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', ...extra });

/** A Markdown section by its heading text (any level), up to the next heading of the same or a higher level. */
function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^#+ /.test(line) && line.replace(/^#+ /, '').toLowerCase().startsWith(heading.toLowerCase()));
  if (start < 0) return '';
  const level = lines[start].match(/^#+/)[0].length;
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line) && line.match(/^#+/)[0].length <= level);
  return lines.slice(start, end < 0 ? undefined : end).join('\n').trim();
}

/** The current phase's start time, written in its brief as `**Started:** <ISO>`. */
const phaseStart = () => read(join(priv, 'PROGRESS.md')).match(/\*\*Started:\*\*\s*(\S+)/)?.[1];

function kickoff() {
  if (!existsSync(priv)) return console.log('No private records here (BRAIN_PRIVATE_DIR). Read docs/codemap/ and the open GitHub issues.');
  const tracker = read(join(priv, 'TRACKER.md'));
  const phase = rest.find((x) => !x.startsWith('--'));
  console.log(read(join(priv, 'STATUS.md')).trim());
  console.log('\n---\n' + section(tracker, 'Phases'));
  if (phase) console.log('\n---\n' + (section(tracker, phase) || `No "${phase}" section in TRACKER.md.`));
  console.log('\n---\n' + (section(read(join(priv, 'PROGRESS.md')), 'Last handoff') || read(join(priv, 'PROGRESS.md')).trim()));
  console.log('\n---\nNext: the codemap files for the packages this phase touches (docs/codemap/), PRODUCT.md sections only as needed.');
}

function usage(since) {
  const out = run('node', ['scripts/usage.mjs', '--json', ...(since ? ['--since', since] : [])]);
  try {
    const sessions = JSON.parse(out.stdout).sessions ?? [];
    const sum = (pick) => sessions.reduce((n, s) => n + pick(s), 0);
    const part = (key) => ({
      requests: sum((s) => s[key]?.requests ?? 0),
      fresh: sum((s) => (s[key]?.input ?? 0) + (s[key]?.cacheWrite ?? 0)),
      cached: sum((s) => s[key]?.cacheRead ?? 0),
      output: sum((s) => s[key]?.output ?? 0),
    });
    return { sessions: sessions.length, main: part('main'), agents: part('subagents') };
  } catch {
    return null;
  }
}

/** What every request carries before any work: the files Claude Code loads each time. */
function fixedContext() {
  const front = (path) => read(path).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const dir = (path) => (existsSync(path) ? readdirSync(path) : []);
  const skills = dir(join(root, '.claude/skills')).map((name) => front(join(root, '.claude/skills', name, 'SKILL.md')).length);
  const commands = dir(join(root, '.claude/commands')).map((name) => front(join(root, '.claude/commands', name)).length);
  const agents = dir(join(root, '.claude/agents')).map((name) => front(join(root, '.claude/agents', name)).length);
  const total = (list) => list.reduce((a, b) => a + b, 0);
  return { claudeMd: read(join(root, 'CLAUDE.md')).length, skills: total(skills), commands: total(commands), agents: total(agents) };
}

function cost(since) {
  const lines = [];
  const flags = [];
  const fixed = fixedContext();
  const tokens = Math.round((fixed.claudeMd + fixed.skills + fixed.commands + fixed.agents) / 4);
  lines.push(`Project context on every request: about ${k(tokens)} tokens (CLAUDE.md ${fixed.claudeMd} chars, skill listings ${fixed.skills}, commands ${fixed.commands}, agents ${fixed.agents}).`);
  if (fixed.claudeMd > 2900) flags.push(`CLAUDE.md is ${fixed.claudeMd} chars (keep it under 2900: rules and pointers only).`);
  const used = usage(since);
  if (!used) lines.push('Usage: no Claude Code logs readable here.');
  else {
    const { main, agents } = used;
    lines.push(`Usage since ${since ?? 'the first log'}: main ${main.requests} req, new ${k(main.fresh)}, cached ${k(main.cached)}, out ${k(main.output)}; agents ${agents.requests} req, new ${k(agents.fresh)}, cached ${k(agents.cached)}, out ${k(agents.output)}.`);
    const perRequest = main.requests ? main.cached / main.requests : 0;
    if (perRequest > 300_000) flags.push(`The main session re-reads ${k(Math.round(perRequest))} cached tokens per request: start a fresh session (or /clear) at the next sub-phase.`);
    if (agents.fresh > main.fresh * 0.8 && agents.fresh > 300_000) flags.push(`Agents used ${k(agents.fresh)} new tokens against ${k(main.fresh)} in the main session: give them narrower briefs or a cheaper model.`);
    if (main.requests > 600) flags.push(`${main.requests} requests in one phase: split the next one smaller.`);
  }
  console.log(['## Cost check', ...lines, ...(flags.length ? flags.map((f) => `FLAG: ${f}`) : ['No flags.'])].join('\n'));
  return flags.length;
}

/** Lines of source by package and the files that have grown large (a cue for the maintainer). */
function sizes() {
  const files = run('git', ['ls-files', 'app/src', 'server/src', 'core/src', 'mcp/src', 'scripts', 'e2e']).stdout.split('\n').filter((f) => /\.(ts|tsx|css|mjs)$/.test(f));
  const byPackage = {};
  const big = [];
  for (const file of files) {
    const count = read(join(root, file)).split('\n').length;
    const pkg = file.split('/')[0];
    byPackage[pkg] = (byPackage[pkg] ?? 0) + count;
    if (count > 900) big.push(`${file} (${count})`);
  }
  return { byPackage, big };
}

const recordsFile = join(priv, 'checkpoints.json');
const records = () => (existsSync(recordsFile) ? JSON.parse(read(recordsFile)) : { count: 0, list: [] });

function sizeReport() {
  const now = sizes();
  const last = records().list.at(-1)?.sizes;
  const parts = Object.entries(now.byPackage).map(([pkg, n]) => `${pkg} ${n}${last?.[pkg] ? ` (${n >= last[pkg] ? '+' : ''}${n - last[pkg]})` : ''}`);
  const grown = last ? Object.entries(now.byPackage).filter(([pkg, n]) => last[pkg] && n > last[pkg] * 1.25).map(([pkg]) => pkg) : [];
  console.log(['## Size', `Lines by package: ${parts.join(', ')}.`, now.big.length ? `Over 900 lines: ${now.big.join(', ')}.` : 'No file over 900 lines.', grown.length ? `FLAG: ${grown.join(', ')} grew by more than a quarter since the last checkpoint: run the maintainer.` : ''].filter(Boolean).join('\n'));
}

function check() {
  const steps = [
    ['typecheck', 'pnpm', ['typecheck']],
    ['unit tests', 'pnpm', ['test']],
    ['build', 'pnpm', ['build']],
    ...(flag('--quick') ? [] : [['browser tests', 'pnpm', ['test:e2e']], ['performance budget', 'pnpm', ['perf']]]),
  ];
  console.log('## Verify');
  let failed = 0;
  for (const [name, cmd, args] of steps) {
    const started = Date.now();
    const out = run(cmd, args, { maxBuffer: 64 * 1024 * 1024 });
    const ok = out.status === 0;
    const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
    const summary = text.match(/Tests\s+.*|\d+ passed.*|\d+ failed.*/g)?.slice(-3).join(' · ') ?? '';
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${Math.round((Date.now() - started) / 1000)}s) ${summary}`);
    if (!ok) {
      failed += 1;
      console.log(text.split('\n').slice(-40).join('\n'));
      if (name !== 'browser tests') break;
    }
  }
  console.log('');
  cost(phaseStart());
  console.log('');
  sizeReport();
  const issues = run('gh', ['issue', 'list', '--state', 'open', '--json', 'number,title']);
  if (issues.status === 0) {
    const list = JSON.parse(issues.stdout || '[]');
    console.log(`\n## GitHub issues\n${list.length ? list.map((i) => `#${i.number} ${i.title}`).join('\n') : 'None open.'}`);
  }
  if (existsSync(priv)) {
    const { count } = records();
    console.log(`\n## Cleanup\n${(count + 1) % 2 === 0 ? 'DUE now: run the maintainer (cleanup and direction check), then `record`.' : 'Not due (every second checkpoint).'}`);
  }
  process.exit(failed ? 1 : 0);
}

function record() {
  const phase = rest[0];
  if (!phase || !existsSync(priv)) return console.error('Usage: node scripts/phase.mjs record <phase> (needs the private records folder)');
  const data = records();
  data.count += 1;
  data.list.push({ phase, at: new Date().toISOString(), sizes: sizes().byPackage, cleanup: data.count % 2 === 0 });
  writeFileSync(recordsFile, JSON.stringify(data, null, 1));
  console.log(`Checkpoint ${data.count} recorded for ${phase}. Cleanup ${data.count % 2 === 0 ? 'was due at this one' : 'is due at the next one'}.`);
}

if (command === 'kickoff') kickoff();
else if (command === 'check') check();
else if (command === 'cost') process.exit(cost(opt('--since') ?? phaseStart()) ? 2 : 0);
else if (command === 'record') record();
else console.log('Usage: node scripts/phase.mjs kickoff [phase] | check [--quick] | cost [--since ISO] | record <phase>');
