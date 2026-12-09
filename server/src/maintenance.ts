import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { learnerDir, MAIN_LEARNER, readLearners, resolveConfig, type BrainConfig } from './config';
import * as schema from './db/schema';
import { buildServer } from './index';
import { exportState, restoreState, upgrade, type StateSnapshot } from './state-format';
import type { Store } from './store';

/**
 * Keeping a learner's data safe across updates (spec A21): backups, the
 * after-update check, export and restore. Used by `node brain.mjs` through
 * `scripts/brain.ts`; every function expects Brain itself not to be running
 * (one writer, ADR 0003).
 */

/** Backups kept per learner in `<private>/backups`; that learner's older ones are removed. */
export const KEEP_BACKUPS = 10;

export interface BackupInfo {
  dir: string;
  takenAt: string;
  appVersion: string | null;
  dbPath: string;
  schemaMigrations: number;
  notes: number;
  /** Whose data it is (absent in backups made before 6B: the main learner). */
  learner?: string;
}

/** Learner rows that an update must never lose. */
const KEPT: (keyof StateSnapshot)[] = [
  'mastery', 'sessions', 'misconceptions', 'goals', 'inbox', 'resources', 'visuals', 'threads', 'threadMessages',
  'aiUsage', 'visualFeedback', 'visualSignals', 'courses', 'courseTopics', 'courseMaterials', 'courseExams', 'topicSteps', 'topicPages', 'topicMaterials',
  'ownTopics', 'ownEdges', 'layout',
];

function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function countNotes(vaultDir: string): number {
  const dir = join(vaultDir, 'topics');
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).filter((f) => f.endsWith('.md')).length;
}

/** A read-only export of a database file, without migrating or touching it. */
function exportFile(dbPath: string, now: Date, appVersion?: string): StateSnapshot {
  const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const db = drizzle(sqlite, { schema });
    return exportState({ db } as unknown as Store, now, appVersion);
  } finally {
    sqlite.close();
  }
}

function dataConfig(): BrainConfig {
  const config = resolveConfig({});
  if (config.demo || !config.privateDir) {
    throw new Error('Brain is using demo data here, so there is nothing of yours to back up or restore.');
  }
  return config;
}

/**
 * Copies the database (SQLite online backup), the notes and kept images into
 * `<private>/backups/<time>[-label]/`, with a `state.json` export next to it.
 * Returns null on demo data or when there is no database yet. `keep` names a
 * backup folder that making room for this one must not remove (the one about
 * to be restored).
 */
export async function backup(label = '', now = new Date(), appVersion?: string, config: BrainConfig = resolveConfig({}), keep?: string): Promise<BackupInfo | null> {
  if (config.demo || !config.privateDir || !existsSync(config.dbPath)) return null;
  const root = join(config.privateDir!, 'backups');
  const who = config.learner === 'main' ? '' : `-${config.learner}`;
  const dir = join(root, `${stamp(now)}${who}${label ? `-${label.replace(/[^a-z0-9-]/gi, '')}` : ''}`);
  mkdirSync(dir, { recursive: true });

  const source = new Database(config.dbPath, { fileMustExist: true });
  try {
    await source.backup(join(dir, 'brain.db'));
  } finally {
    source.close();
  }
  const state = exportFile(join(dir, 'brain.db'), now, appVersion);
  writeFileSync(join(dir, 'state.json'), `${JSON.stringify(state, null, 1)}\n`);
  if (existsSync(config.vaultDir)) cpSync(config.vaultDir, join(dir, 'vault'), { recursive: true });
  const attachments = join(dirname(config.dbPath), 'attachments');
  if (existsSync(attachments)) cpSync(attachments, join(dir, 'attachments'), { recursive: true });
  // S-77: the other learners' folders come along as they are (Brain is not running, so their files are consistent).
  const learners = join(config.privateDir!, 'learners');
  if (config.learner === 'main' && existsSync(learners)) cpSync(learners, join(dir, 'learners'), { recursive: true });

  const info: BackupInfo = {
    dir,
    takenAt: now.toISOString(),
    appVersion: appVersion ?? null,
    dbPath: config.dbPath,
    schemaMigrations: state.schemaMigrations,
    notes: countNotes(config.vaultDir),
    learner: config.learner,
  };
  writeFileSync(join(dir, 'backup.json'), `${JSON.stringify(info, null, 1)}\n`);
  pruneBackups(root, config.learner, keep);
  return info;
}

/** Whose backup a folder is; null when it is not a backup. */
function backupLearner(dir: string): string | null {
  try {
    return (JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as BackupInfo).learner ?? MAIN_LEARNER;
  } catch {
    return null;
  }
}

/**
 * Removes one learner's oldest backups beyond the ten kept. Each learner's are counted alone (a guest's daily backups
 * pushed out the main learner's), and the folder named `keep` stays whatever its age (a restore of the oldest of ten
 * removed it while making its safety copy, then failed and stopped Brain).
 */
function pruneBackups(root: string, learner: string, keep?: string): void {
  const dirs = readdirSync(root)
    .filter((d) => d !== keep && backupLearner(join(root, d)) === learner)
    .sort();
  for (const old of dirs.slice(0, Math.max(0, dirs.length - KEEP_BACKUPS))) rmSync(join(root, old), { recursive: true, force: true });
}

/** A learner who is deleted, or a guest who starts over, leaves no backups for the next one to find and restore. */
export function removeBackups(privateDir: string, learner: string): void {
  const root = join(privateDir, 'backups');
  if (learner === MAIN_LEARNER || !existsSync(root)) return;
  for (const d of readdirSync(root)) if (backupLearner(join(root, d)) === learner) rmSync(join(root, d), { recursive: true, force: true });
}

/** The backups of one learner, newest first (for Settings → Your data). */
export function listBackups(config: BrainConfig): Array<{ name: string; takenAt: string; label: string; notes: number }> {
  if (config.demo || !config.privateDir) return [];
  const root = join(config.privateDir, 'backups');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => existsSync(join(root, d, 'backup.json')))
    .sort()
    .reverse()
    .map((name) => ({ name, info: JSON.parse(readFileSync(join(root, name, 'backup.json'), 'utf8')) as BackupInfo }))
    .filter(({ info }) => (info.learner ?? MAIN_LEARNER) === config.learner)
    .map(({ name, info }) => ({ name, takenAt: info.takenAt, label: /-(before-[a-z]+|daily|manual)$/.exec(name)?.[1] ?? '', notes: info.notes }));
}

/** One backup a day without being asked: made at the first start (or the first hour) of a day that has none yet. */
export async function ensureDailyBackup(config: BrainConfig, appVersion?: string, now = new Date()): Promise<BackupInfo | null> {
  if (config.demo || !config.privateDir || !existsSync(config.dbPath)) return null;
  const today = stamp(now).slice(0, 10);
  if (listBackups(config).some((b) => b.name.startsWith(today))) return null;
  return backup('daily', now, appVersion, config);
}

export function readBackup(dir: string): { info: BackupInfo; state: StateSnapshot } {
  const info = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as BackupInfo;
  const state = upgrade(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')));
  return { info, state };
}

/** Lists what an update lost compared with a backup's export; empty means nothing. */
export function compareStates(before: StateSnapshot, after: StateSnapshot): string[] {
  const problems: string[] = [];
  for (const key of KEPT) {
    const a = (before[key] as unknown[] | undefined)?.length ?? 0;
    const b = (after[key] as unknown[] | undefined)?.length ?? 0;
    if (b < a) problems.push(`${key}: ${a} before the update, ${b} after`);
  }
  const levels = new Map(after.mastery.map((m) => [m.topicId, m.level]));
  for (const m of before.mastery) {
    const now = levels.get(m.topicId);
    if (now !== undefined && now !== m.level) problems.push(`the level of ${m.topicId} changed from ${m.level} to ${now}`);
  }
  if (before.profile && !after.profile) problems.push('the profile is gone');
  return problems;
}

/**
 * After an update: opens the data with the new code (which applies any new
 * migrations and seed changes, as a normal start would) and checks that every
 * learner row in the backup is still there. Throws with the list otherwise.
 */
export async function checkAfterUpdate(backupDir: string | null): Promise<{ migrations: number; topics: number }> {
  const server = await buildServer({});
  try {
    const after = exportState(server.store);
    if (backupDir) {
      const { info, state } = readBackup(backupDir);
      const problems = compareStates(state, after);
      const notes = countNotes(server.config.vaultDir);
      if (notes < info.notes) problems.push(`notes: ${info.notes} before the update, ${notes} after`);
      if (after.schemaMigrations < state.schemaMigrations) problems.push('the database is at an older schema than before');
      if (problems.length > 0) throw new Error(`Something would be lost:\n- ${problems.join('\n- ')}`);
    }
    const result = { migrations: after.schemaMigrations, topics: server.store.graph().topics.length };
    await server.close();
    // S-77: every other learner's database is opened too, so its migrations run and a failure rolls the update back.
    if (server.config.privateDir && server.config.learner === MAIN_LEARNER) {
      for (const l of readLearners(server.config.privateDir).learners) {
        if (!existsSync(join(learnerDir(server.config.privateDir, l.id), 'data', 'brain.db'))) continue;
        const other = await buildServer({ learner: l.id });
        await other.close();
      }
    }
    return result;
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}

function removeDb(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
}

/**
 * Puts a backup's database back, and its notes and kept images where the current ones are missing (a file that is
 * there stays as it is). The database is copied beside the current one first and swapped in after, so a copy that
 * fails leaves the current data where it was.
 */
export function restoreBackupFiles(dir: string, dbPath?: string, vaultDir?: string): void {
  const info = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as BackupInfo;
  const target = dbPath ?? info.dbPath;
  mkdirSync(dirname(target), { recursive: true });
  const incoming = `${target}.restoring`;
  copyFileSync(join(dir, 'brain.db'), incoming);
  removeDb(target);
  renameSync(incoming, target);
  const missing = (from: string, to: string) => existsSync(from) && cpSync(from, to, { recursive: true, force: false });
  if (vaultDir) missing(join(dir, 'vault'), vaultDir);
  missing(join(dir, 'attachments'), join(dirname(target), 'attachments'));
}

/** Writes the learner state as one JSON file (a portable, versioned export). */
/**
 * Writes the learner state as one JSON file. Without a path it goes into
 * `<private>/exports/`, never the Brain folder itself, where `git add .` would
 * pick it up (R2). Demo data, which has no private folder, goes to the current
 * directory.
 */
export async function exportTo(file: string | null, appVersion?: string, now = new Date()): Promise<{ file: string; topics: number }> {
  const config = resolveConfig({});
  if (!existsSync(config.dbPath)) throw new Error('There is no Brain data here yet.');
  const state = exportFile(config.dbPath, now, appVersion);
  const who = config.learner === 'main' ? '' : `-${config.learner}`;
  const name = `brain-state${who}-${now.toLocaleDateString('en-CA')}.json`;
  const out = file ? resolve(file) : !config.demo && config.privateDir ? join(config.privateDir, 'exports', name) : resolve(name);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(state, null, 1)}\n`);
  return { file: out, topics: state.ownTopics.length };
}

/**
 * Restores from a backup folder (the database as it was) or an export file
 * (a fresh database with the export's rows written in). The current data is
 * backed up first.
 */
export async function restoreFrom(path: string, appVersion?: string): Promise<{ from: 'backup' | 'export'; safety: string | null; restored?: Record<string, number>; skipped?: Record<string, number> }> {
  const config = dataConfig();
  const source = resolve(path);
  if (!existsSync(source)) throw new Error(`Not found: ${path}`);
  const isBackup = statSync(source).isDirectory();
  if (isBackup && !existsSync(join(source, 'brain.db'))) throw new Error(`${basename(source)} is not a Brain backup folder (no brain.db inside).`);
  const snapshot = isBackup ? null : upgrade(JSON.parse(readFileSync(source, 'utf8')));

  // The safety copy must not push out the backup being restored (it may be the oldest of the ten kept).
  const safety = await backup('before-restore', new Date(), appVersion, config, isBackup ? basename(source) : undefined);
  if (isBackup) {
    restoreBackupFiles(source, config.dbPath, config.vaultDir);
    return { from: 'backup', safety: safety?.dir ?? null };
  }
  const aside = `${config.dbPath}.replaced`;
  removeDb(aside);
  if (existsSync(config.dbPath)) renameSync(config.dbPath, aside);
  for (const suffix of ['-wal', '-shm']) rmSync(`${config.dbPath}${suffix}`, { force: true });
  try {
    const origin = snapshot!.meta.map_origin === 'own' || snapshot!.meta.map_origin === 'seed' ? snapshot!.meta.map_origin : undefined;
    const server = await buildServer({ map: origin });
    try {
      const result = restoreState(server.store, snapshot);
      return { from: 'export', safety: safety?.dir ?? null, ...result };
    } finally {
      await server.close();
    }
  } catch (error) {
    removeDb(config.dbPath);
    if (existsSync(aside)) renameSync(aside, config.dbPath);
    throw error;
  } finally {
    removeDb(aside);
  }
}

/**
 * What answers on Brain's port: nothing, this Brain (the same database: the
 * one writer must be stopped first), or another copy of Brain or another
 * program (harmless for backups and updates).
 */
export async function whoIsRunning(port = Number(process.env.PORT ?? 4747), dbPath = resolveConfig({}).dbPath): Promise<'none' | 'this' | 'other'> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return 'other';
    const health = (await res.json()) as { db?: string };
    const fold = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? resolve(p).toLowerCase() : resolve(p));
    return health.db && fold(health.db) !== fold(dbPath) ? 'other' : 'this';
  } catch {
    return 'none';
  }
}
