#!/usr/bin/env node
/**
 * Feedback from the form into the private repository.
 *
 *   node scripts/feedback.mjs pull [--file <csv>] [--no-commit]   new rows of the form's sheet → <private>/feedback/INBOX.md
 *   node scripts/feedback.mjs triaged [timestamp ...]             mark entries read (all the new ones when none is named)
 *   node scripts/feedback.mjs selftest                            the same on a made-up CSV in a temporary folder
 *
 * The sheet's address is private: <private>/feedback-source.json {"sheet": "<the sheet's link>"} (BRAIN_PRIVATE_DIR,
 * default ./private). Each row becomes one entry with its date, Feedback, Details and the status "new"; a row is known
 * by its timestamp, so pulling twice adds nothing. Reading only: this never opens or submits the form.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HEAD = '# Feedback inbox (from the form)\n\nFilled by `node scripts/feedback.mjs pull`. Each entry is `new` until it has been read at a kickoff, then `triaged`.\n';

/** RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') (row.push(field), (field = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** The address a sheet gives its rows as CSV at, from the link copied out of the browser. */
export function csvAddress(sheet) {
  const url = new URL(sheet);
  if (/export|output=csv|format=csv/.test(url.pathname + url.search)) return url.href;
  const id = /\/spreadsheets\/d\/([\w-]+)/.exec(url.pathname)?.[1];
  if (!id) throw new Error('feedback-source.json: "sheet" is not a Google Sheets link.');
  const gid = /gid=(\d+)/.exec(url.hash)?.[1] ?? url.searchParams.get('gid') ?? '0';
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
}

/** Rows as entries: the timestamp is the first column unless a header names it; Feedback and Details by their headers. */
export function entriesOf(rows) {
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const find = (re, fallback) => {
    const at = header.findIndex((h) => re.test(h));
    return at >= 0 ? at : fallback;
  };
  const at = { time: find(/time|date/, 0), feedback: find(/feedback/, 1), details: find(/detail/, 2) };
  return rows.slice(1).flatMap((r) => {
    const time = (r[at.time] ?? '').trim();
    return time ? [{ time, feedback: (r[at.feedback] ?? '').trim(), details: (r[at.details] ?? '').trim() }] : [];
  });
}

const quote = (text) => (text ? text.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n') : '> (empty)');
const entryText = (e) => `## ${e.time} · new\n\n**Feedback**\n\n${quote(e.feedback)}\n\n**Details**\n\n${quote(e.details)}\n`;
const seenIn = (inbox) => new Set([...inbox.matchAll(/^## (.+?) · (?:new|triaged)\s*$/gm)].map((m) => m[1]));

function paths(privateDir) {
  return { source: join(privateDir, 'feedback-source.json'), inbox: join(privateDir, 'feedback', 'INBOX.md') };
}

/** Appends the rows not seen before. Returns how many were added. */
export function addEntries(privateDir, entries) {
  const { inbox } = paths(privateDir);
  const before = existsSync(inbox) ? readFileSync(inbox, 'utf8') : HEAD;
  const seen = seenIn(before);
  const fresh = entries.filter((e) => !seen.has(e.time) && (seen.add(e.time), true));
  if (fresh.length === 0) return 0;
  mkdirSync(dirname(inbox), { recursive: true });
  writeFileSync(inbox, `${before.trimEnd()}\n\n${fresh.map(entryText).join('\n')}`);
  return fresh.length;
}

/** Marks entries as triaged: the named ones, or every new one. Returns how many changed. */
export function markTriaged(privateDir, times) {
  const { inbox } = paths(privateDir);
  if (!existsSync(inbox)) return 0;
  let changed = 0;
  const text = readFileSync(inbox, 'utf8').replace(/^## (.+?) · new\s*$/gm, (line, time) => {
    if (times.length && !times.includes(time)) return line;
    changed++;
    return `## ${time} · triaged`;
  });
  if (changed) writeFileSync(inbox, text);
  return changed;
}

function commit(privateDir, message) {
  if (!existsSync(join(privateDir, '.git'))) return;
  try {
    execFileSync('git', ['-C', privateDir, 'add', 'feedback/INBOX.md'], { stdio: 'ignore' });
    execFileSync('git', ['-C', privateDir, 'commit', '-q', '-m', message, '--', 'feedback/INBOX.md'], { stdio: 'ignore' });
  } catch {
    // Nothing to commit, or no identity set: the file is written either way.
  }
}

async function pull(privateDir, { file, noCommit }) {
  let csv;
  if (file) csv = readFileSync(file, 'utf8');
  else {
    const { source } = paths(privateDir);
    if (!existsSync(source)) return console.log('No feedback-source.json in the private folder: nothing to pull.');
    const sheet = JSON.parse(readFileSync(source, 'utf8')).sheet;
    const res = await fetch(csvAddress(sheet), { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    csv = await res.text();
    if (!res.ok || /^\s*</.test(csv)) {
      console.error('The sheet did not answer with CSV (it asks for a sign-in). In the sheet: Share → General access → "Anyone with the link" (Viewer), then pull again.');
      process.exitCode = 1;
      return;
    }
  }
  const added = addEntries(privateDir, entriesOf(parseCsv(csv)));
  if (added && !noCommit) commit(privateDir, `feedback: ${added} new from the form`);
  const waiting = existsSync(paths(privateDir).inbox) ? [...readFileSync(paths(privateDir).inbox, 'utf8').matchAll(/ · new\s*$/gm)].length : 0;
  console.log(`Feedback: ${added} new ${added === 1 ? 'entry' : 'entries'} pulled; ${waiting} waiting to be triaged (private/feedback/INBOX.md).`);
}

function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'brain-feedback-'));
  try {
    const csv = readFileSync(join(root, 'scripts', 'feedback.fixture.csv'), 'utf8');
    const entries = entriesOf(parseCsv(csv));
    const check = (ok, what) => {
      if (!ok) throw new Error(`selftest failed: ${what}`);
    };
    check(entries.length === 3, `3 rows expected, got ${entries.length}`);
    check(entries[1].feedback.includes('"Next"') && entries[1].feedback.includes('\n'), 'quotes and line breaks inside a field');
    check(addEntries(dir, entries) === 3, 'the first pull adds 3');
    check(addEntries(dir, entries) === 0, 'the second pull adds none');
    check(addEntries(dir, [...entries, { time: '12/01/2026 08:00:00', feedback: 'One more', details: '' }]) === 1, 'only the unseen row is added');
    const inbox = readFileSync(paths(dir).inbox, 'utf8');
    check((inbox.match(/ · new$/gm) ?? []).length === 4, 'four entries marked new');
    check(markTriaged(dir, ['11/30/2026 09:15:02']) === 1, 'one named entry triaged');
    check(markTriaged(dir, []) === 3, 'the rest triaged');
    check(!/ · new$/m.test(readFileSync(paths(dir).inbox, 'utf8')), 'none left new');
    check(csvAddress('https://docs.google.com/spreadsheets/d/abc_DEF-123/edit?resourcekey=&gid=42#gid=42') === 'https://docs.google.com/spreadsheets/d/abc_DEF-123/export?format=csv&gid=42', 'the CSV address of a sheet link');
    console.log('feedback selftest: ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const privateDir = resolve(process.env.BRAIN_PRIVATE_DIR ?? join(root, 'private'));
  if (command === 'pull') await pull(privateDir, { file: rest.includes('--file') ? rest[rest.indexOf('--file') + 1] : undefined, noCommit: rest.includes('--no-commit') });
  else if (command === 'triaged') {
    const n = markTriaged(privateDir, rest);
    if (n) commit(privateDir, `feedback: ${n} triaged`);
    console.log(`Feedback: ${n} marked triaged.`);
  } else if (command === 'selftest') selftest();
  else console.log('Usage: node scripts/feedback.mjs pull [--file <csv>] [--no-commit] | triaged [timestamp ...] | selftest');
}
