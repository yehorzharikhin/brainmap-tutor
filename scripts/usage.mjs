#!/usr/bin/env node
// Real token use of the Claude Code sessions that built this project, read
// from Claude Code's own local logs (~/.claude/projects/<this folder>/*.jsonl,
// subagents in a folder per session). Prints numbers only; reads nothing else.
//
//   node scripts/usage.mjs                       every session, newest last
//   node scripts/usage.mjs --since 2026-11-28    sessions active since a date or ISO time
//   node scripts/usage.mjs --session <id>        one session, by model
//   node scripts/usage.mjs --json                machine-readable
//
// "new" = input + cache writes (what is processed fresh); "cached" = cache
// reads (about a tenth of the price); "out" = output. One model request is
// counted once even when the log repeats it per content block.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const projectDir = opt('--project') ?? join(homedir(), '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
const since = opt('--since') ? new Date(opt('--since')).getTime() : 0;
const until = opt('--until') ? new Date(opt('--until')).getTime() : Infinity;
const only = opt('--session');

if (!existsSync(projectDir)) {
  console.error(`No Claude Code logs for this folder at ${projectDir}.`);
  process.exit(1);
}

/** Every log file with the session it belongs to (a subagent's log counts to its parent session). */
function logFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (entry.endsWith('.jsonl')) out.push({ path, session: basename(entry, '.jsonl'), sub: false });
    else if (statSync(path).isDirectory()) {
      const walk = (d) => {
        for (const e of readdirSync(d)) {
          const p = join(d, e);
          if (statSync(p).isDirectory()) walk(p);
          else if (e.endsWith('.jsonl')) out.push({ path: p, session: entry, sub: true });
        }
      };
      walk(path);
    }
  }
  return out;
}

const empty = () => ({ requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
const add = (a, u) => {
  a.requests += 1;
  a.input += u.input_tokens ?? 0;
  a.cacheWrite += u.cache_creation_input_tokens ?? 0;
  a.cacheRead += u.cache_read_input_tokens ?? 0;
  a.output += u.output_tokens ?? 0;
};

const sessions = new Map();
const seen = new Set();
for (const file of logFiles(projectDir)) {
  if (only && file.session !== only) continue;
  for (const line of readFileSync(file.path, 'utf8').split('\n')) {
    if (!line.includes('"usage"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const usage = row.message?.usage;
    if (!usage || row.type !== 'assistant') continue;
    const key = row.message.id ?? row.requestId ?? row.uuid;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = Date.parse(row.timestamp ?? '');
    if (!(at >= since && at <= until)) continue;
    const s = sessions.get(file.session) ?? { id: file.session, first: at, last: at, main: empty(), sub: empty(), models: new Map() };
    s.first = Math.min(s.first, at);
    s.last = Math.max(s.last, at);
    add(file.sub ? s.sub : s.main, usage);
    const model = row.message.model ?? 'unknown';
    if (!s.models.has(model)) s.models.set(model, empty());
    add(s.models.get(model), usage);
    sessions.set(file.session, s);
  }
}

const list = [...sessions.values()].sort((a, b) => a.first - b.first);
const sum = (parts) => parts.reduce((t, p) => (Object.keys(t).forEach((k) => (t[k] += p[k])), t), empty());
const total = sum(list.flatMap((s) => [s.main, s.sub]));

if (args.includes('--json')) {
  const plain = (s) => ({ id: s.id, first: new Date(s.first).toISOString(), last: new Date(s.last).toISOString(), main: s.main, subagents: s.sub, models: Object.fromEntries(s.models) });
  console.log(JSON.stringify({ sessions: list.map(plain), total }, null, 1));
  process.exit(0);
}

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const row = (label, u) => `${label.padEnd(26)} ${String(u.requests).padStart(6)} req   new ${k(u.input + u.cacheWrite).padStart(8)}   cached ${k(u.cacheRead).padStart(8)}   out ${k(u.output).padStart(7)}`;
const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
for (const s of list) {
  console.log(`\n${s.id.slice(0, 8)}  ${when(s.first)} → ${when(s.last)} UTC`);
  console.log(row('  main session', s.main));
  if (s.sub.requests) console.log(row('  subagents', s.sub));
  if (only) for (const [model, u] of s.models) console.log(row(`  ${model}`, u));
}
console.log(`\n${row(`TOTAL (${list.length} sessions)`, total)}`);
