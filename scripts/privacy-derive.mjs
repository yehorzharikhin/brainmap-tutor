#!/usr/bin/env node
// Builds the second list of the privacy check (scripts/check-personal-markers.sh, ADR 0034): pieces of the owner's own
// data that must never be in this repository. The first list (private/personal-markers.txt) is written by hand:
// names, addresses, the school. This one is read from the data itself, so it follows it without anyone remembering:
//
//   - every Brain database under private/ (the owner's, other learners', the backups): courses, exams and their
//     materials, goals, the topics the learner added, notes, steps, sessions, every message of every chat, map
//     requests, the profile;
//   - private/profile.yaml and goals.yaml, the vault's notes, the feedback pulled from the form.
//
// What the app itself wrote into that data is left out, or every commit would trip over Brain's own words: the
// hidden instructions it adds to a chat, anything the seed says in the same words, the diagnostics under a piece
// of feedback, the release notes the profile remembers having shown.
//
// Out: $BRAIN_PRIVATE_DIR/personal-derived.txt, one piece a line, matched as it stands (no patterns), case ignored.
// Short names count whole (a course's title, a goal's id); long text is cut into its lines, and a line into the
// parts between quotes and backslashes, so a copy inside a JSON fixture is still found. A piece that is fine in the
// repository after all (a coincidence) goes into private/personal-allow.txt, one a line.
//
//   node scripts/privacy-derive.mjs             write the list
//   node scripts/privacy-derive.mjs --if-stale  only when a source is newer than the list (the check runs this)
//
// Nothing here is printed: only the count. Project notes in private/ (the tracker, the spec, the handoff) are not
// sources: they describe public work in the same words; the path rule and the first list cover them.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const priv = resolve(root, process.env.BRAIN_PRIVATE_DIR ?? 'private');
const out = join(priv, 'personal-derived.txt');
if (!existsSync(priv)) process.exit(0);

/** Every file under a folder (not node_modules, not .git), with its time of change. */
function walk(dir, keep, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, keep, found);
    else if (keep(path)) found.push(path);
  }
  return found;
}
const databases = walk(priv, (p) => /\.db$/.test(p));
const texts = [
  ...['profile.yaml', 'goals.yaml', 'learners.json'].map((f) => join(priv, f)).filter(existsSync),
  ...walk(join(priv, 'vault'), (p) => /\.(md|txt)$/.test(p)),
  ...walk(join(priv, 'learners'), (p) => /\.(md|txt|yaml)$/.test(p)),
  ...walk(join(priv, 'feedback'), (p) => /\.md$/.test(p)),
];
// The allow-list counts too: a piece added to it must leave the list at the next run.
const sources = [...databases, ...databases.map((d) => `${d}-wal`).filter(existsSync), ...texts, join(priv, 'personal-allow.txt')].filter(existsSync);

if (process.argv.includes('--if-stale') && existsSync(out)) {
  const made = statSync(out).mtimeMs;
  const self = statSync(fileURLToPath(import.meta.url)).mtimeMs;
  if (self < made && sources.every((s) => statSync(s).mtimeMs < made)) process.exit(0);
}

const pieces = new Set();
const words = (s) => s.split(/\s+/).filter(Boolean).length;
/** A name counts whole: long enough, or several words, that it is not an everyday word. */
function name(value, { min = 12, minWords = 2 } = {}) {
  const s = String(value ?? '').trim();
  if (s.length >= min && words(s) >= minWords) pieces.add(s.toLowerCase());
}
/** Text counts by its lines, and a line by the parts between quotes, backslashes and table bars. */
function text(value) {
  for (const line of String(value ?? '').split(/\r?\n|\\n/)) {
    for (const part of line.split(/["\\|`]/)) {
      const s = part.replace(/\s+/g, ' ').replace(/^[\s>*#\-·:.,;()[\]]+|[\s:.,;()[\]]+$/g, '');
      if (s.length >= 36 && words(s) >= 5) pieces.add(s.slice(0, 80).trimEnd().toLowerCase());
    }
  }
}
/** Every string inside a JSON value. */
function strings(value, each) {
  if (typeof value === 'string') each(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, each));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, each));
}
const parsed = (json) => { try { return JSON.parse(json); } catch { return json; } };

// What is read from a database: [table, columns as names, columns as text, a condition]. A table or column an older
// backup does not have yet is skipped.
const TABLES = [
  ['courses', ['title'], ['title', 'summary']],
  ['course_exams', [], ['scope', 'cheatsheet', 'result']],
  ['course_materials', ['name'], ['text']],
  ['goals', ['id', 'title'], []],
  ['topics', ['id', 'title'], ['summary', 'project'], "created_by != 'seed'"],
  ['clusters', ['name'], ['description'], 'edited = 1'],
  ['domains', ['name'], ['description'], 'edited = 1'],
  ['topic_steps', [], ['title', 'note'], "origin != 'seed'"],
  ['topic_materials', [], ['title', 'why']],
  ['topic_pages', ['title'], []],
  ['sessions', [], ['summary', 'result', 'payload']],
  ['threads', [], ['summary']],
  ['thread_messages', [], ['content'], `meta not like '%"hidden":true%'`],
  ['map_proposals', [], ['request', 'sources', 'materials']],
  ['misconceptions', [], ['text']],
  ['inbox_items', [], ['text']],
  ['resources', [], ['title']],
  ['visuals', ['title'], []],
];
// Of the profile only what describes the learner (it also keeps which release notes were shown).
const PROFILE_KEYS = ['about', 'learningStyle', 'learnedPreferences', 'preferences'];

/** The seed's text, read once: what is in it is public. */
let seedText = null;
function seed() {
  seedText ??= walk(join(root, 'seed'), (p) => /\.(ya?ml|md)$/.test(p)).map((f) => readFileSync(f, 'utf8')).join('\n').toLowerCase();
  return seedText;
}

let sqlite = null;
try {
  process.removeAllListeners('warning');
  process.on('warning', () => {});
  sqlite = await import('node:sqlite');
} catch { /* an older Node: the text sources still count */ }

for (const file of sqlite ? databases : []) {
  let db;
  try { db = new sqlite.DatabaseSync(file, { readOnly: true }); } catch { continue; }
  for (const [table, names, textCols, where] of TABLES) {
    let rows;
    try {
      const has = new Set(db.prepare(`pragma table_info("${table}")`).all().map((c) => c.name));
      const cols = [...new Set([...names, ...textCols])].filter((c) => has.has(c));
      if (cols.length === 0) continue;
      const cond = where && has.has(where.split(' ')[0]) ? ` where ${where}` : '';
      rows = db.prepare(`select ${cols.map((c) => `"${c}"`).join(', ')} from "${table}"${cond}`).all();
    } catch { continue; }
    for (const row of rows) {
      for (const c of names) if (row[c] != null) name(row[c], c === 'id' ? { min: 14, minWords: 1 } : table === 'course_materials' ? { min: 8, minWords: 1 } : table === 'topics' ? { min: 20, minWords: 3 } : {});
      for (const c of textCols) if (row[c] != null) strings(parsed(row[c]), text);
    }
  }
  try {
    for (const row of db.prepare('select data from profile').all()) {
      const profile = parsed(row.data);
      // preferences.app is the app's own state (which release notes were shown, panel sizes), not the learner's words.
      for (const key of PROFILE_KEYS) strings(key === 'preferences' ? { ...profile?.preferences, app: undefined } : profile?.[key], text);
    }
  } catch { /* no profile table yet */ }
  db.close();
}

for (const file of texts) {
  const body = readFileSync(file, 'utf8');
  if (file.endsWith('learners.json')) {
    // Learners' names: any that is not the stock "Guest".
    strings(parsed(body), (s) => { if (!/^(guest|main)$/i.test(s.trim()) && !/^\d{4}-\d\d-\d\dT/.test(s)) name(s, { min: 4, minWords: 1 }); });
    continue;
  }
  // The files' own explanations (comment lines of the YAML templates, the vault's welcome note) ship with Brain.
  if (/Welcome\.md$/.test(file)) continue;
  if (file.startsWith(join(priv, 'feedback'))) {
    // Of a piece of feedback only what the person wrote: the details under it are Brain's own diagnostics.
    for (const block of body.split(/^## /m)) text((block.split('**Feedback**')[1] ?? '').split('**Details**')[0]);
    continue;
  }
  text(body.split('\n').filter((l) => !/^\s*#/.test(l) || !/\.yaml$/.test(file)).join('\n'));
  if (file.endsWith('goals.yaml')) for (const m of body.matchAll(/^\s*-?\s*(?:id|title):\s*"?([^"\n]+)"?\s*$/gm)) name(m[1], { min: 10, minWords: 1 });
}

// The owner's own starting map (private/seed, kept when the public seed became the neutral one, S-83): the topics
// it has and the public seed has not are the owner's selection.
const ownSeed = join(priv, 'seed');
if (existsSync(ownSeed)) {
  const publicIds = new Set([...seed().matchAll(/^\s*- id: (\S+)/gm)].map((m) => m[1]));
  for (const f of walk(ownSeed, (p) => /\.ya?ml$/.test(p))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s*- id: (\S+)\s*\n\s*title: "?([^"\n]+)"?/gm)) {
      if (!publicIds.has(m[1].toLowerCase())) name(m[2], { min: 20, minWords: 3 });
    }
  }
}

const allowFile = join(priv, 'personal-allow.txt');
const allowed = new Set(existsSync(allowFile) ? readFileSync(allowFile, 'utf8').split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#')) : []);
// What the seed says in the same words is public (a cheat sheet lists the seed's own topic titles).
const list = [...pieces].filter((p) => !allowed.has(p) && !seed().includes(p)).sort();
writeFileSync(out, list.join('\n') + (list.length ? '\n' : ''));
console.error(`privacy-derive: ${list.length} pieces of personal data from ${databases.length} databases and ${texts.length} files`);
