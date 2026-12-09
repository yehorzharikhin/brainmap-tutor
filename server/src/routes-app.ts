import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BrainConfig } from './config';
import { backup, ensureDailyBackup, listBackups, restoreBackupFiles } from './maintenance';
import type { SwitchLearner } from './routes-learners';
import type { Tutor } from './tutor';

/**
 * App-level settings and upkeep, per learner (6B-1): the settings store,
 * backups made and restored from the app, and the update check.
 */

export const LEARNING_MODES = ['efficient', 'balanced', 'max'] as const;

/** Settings the app keeps with the learner (`profile.preferences.app`); the daily goal is the profile's own field. */
export const AppSettingsSchema = z.object({
  /** How rich the tutor's visuals and explanations are (S-157). */
  learningMode: z.enum(LEARNING_MODES).default('balanced'),
  /** The top bar hides until the pointer reaches the top edge (S-132). */
  barAutoHide: z.boolean().default(false),
  /** The voice key is held while speaking instead of pressed to start and stop (S-209). */
  voiceHold: z.boolean().default(false),
  /** Shortcut overrides: action id → key (S-121). */
  keys: z.record(z.string().max(40), z.string().max(20)).default({}),
  /** One-time things already shown: the tour, the last "what's new". */
  seen: z.record(z.string().max(40), z.string().max(60)).default({}),
});
export type AppSettings = z.infer<typeof AppSettingsSchema> & { dailyGoalMin: number };

/** A change to some of them (no defaults here: an absent field stays as it is). */
const AppSettingsPatch = z.object({
  learningMode: z.enum(LEARNING_MODES).optional(),
  barAutoHide: z.boolean().optional(),
  voiceHold: z.boolean().optional(),
  keys: z.record(z.string().max(40), z.string().max(20)).optional(),
  seen: z.record(z.string().max(40), z.string().max(60)).optional(),
  dailyGoalMin: z.number().int().min(5).max(600).optional(),
});

export function readAppSettings(tutor: Tutor): AppSettings {
  const parsed = AppSettingsSchema.safeParse(tutor.appSetting('app') ?? {});
  return { ...(parsed.success ? parsed.data : AppSettingsSchema.parse({})), dailyGoalMin: tutor.profile().dailyXpGoal };
}

export interface UpdateState {
  /** Commits the installed version is behind the one online; 0 when up to date or unknown. */
  behind: number;
  /** Whether one click can update from here (started by `node brain.mjs`, on real data, from a git checkout). */
  canUpdate: boolean;
  current: string | null;
  /** The outcome of an update that just ran in this terminal window. */
  last: 'ok' | 'failed' | null;
  checkedAt: string | null;
}

interface Deps {
  tutor: Tutor;
  config: BrainConfig;
  onSwitch?: SwitchLearner;
  /** Given by the launcher: stop, update with backup and check, start again. */
  onUpdate?: () => void;
}

const CHECK_EVERY_MS = 6 * 3_600_000;

export function registerAppRoutes(app: FastifyInstance, { tutor, config, onSwitch, onUpdate }: Deps): { stop(): void } {
  const git = (args: string[], timeout = 20_000) =>
    new Promise<string | null>((resolve) => execFile('git', args, { cwd: config.repoRoot, timeout, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout.trim())));
  let version: string | null = null;
  void git(['rev-parse', '--short', 'HEAD']).then((v) => (version = v));

  // --- settings ---
  app.get('/api/app-settings', async () => readAppSettings(tutor));
  app.put('/api/app-settings', async (request, reply) => {
    const body = AppSettingsPatch.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Those settings were not understood.' });
    const { dailyGoalMin, ...rest } = body.data;
    if (dailyGoalMin !== undefined) tutor.setDailyGoal(dailyGoalMin);
    if (Object.keys(rest).length > 0) {
      const { dailyGoalMin: _goal, ...current } = readAppSettings(tutor);
      const changed = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      tutor.setAppSetting('app', { ...current, ...changed, seen: { ...current.seen, ...rest.seen } });
    }
    return readAppSettings(tutor);
  });

  // --- backups ---
  const canBackup = !config.demo && Boolean(config.privateDir);
  const view = () => ({ enabled: canBackup, canRestore: canBackup && Boolean(onSwitch), backups: listBackups(config) });
  app.get('/api/backups', async () => view());
  app.post('/api/backups', async (_request, reply) => {
    if (!canBackup) return reply.code(409).send({ error: 'This is the demo: there is nothing of yours to back up.' });
    const made = await backup('manual', new Date(), version ?? undefined, config);
    return made ? { ok: true, ...view() } : reply.code(409).send({ error: 'There is no data to back up yet.' });
  });
  app.post<{ Params: { name: string } }>('/api/backups/:name/restore', async (request, reply) => {
    if (!canBackup || !onSwitch) return reply.code(409).send({ error: 'Restoring needs your own data folder and Brain started with node brain.mjs.' });
    const name = request.params.name;
    const dir = join(config.privateDir!, 'backups', name);
    if (!/^[\w.-]+$/.test(name) || !listBackups(config).some((b) => b.name === name) || !existsSync(join(dir, 'brain.db'))) return reply.code(404).send({ error: 'No such backup.' });
    // What is there now is kept first, then the server restarts on the restored database.
    await backup('before-restore', new Date(), version ?? undefined, config, name);
    setTimeout(() => onSwitch(config.learner, () => restoreBackupFiles(dir, config.dbPath, config.vaultDir)), 50);
    return { ok: true, restarting: true };
  });

  const timers: Array<ReturnType<typeof setTimeout>> = [];
  if (canBackup) {
    const run = () => void ensureDailyBackup(config, version ?? undefined).catch(() => undefined);
    timers.push(setTimeout(run, 3000).unref(), setInterval(run, 3_600_000).unref());
  }

  // --- updates ---
  const canUpdate = Boolean(onUpdate) && !config.demo && existsSync(join(config.repoRoot, '.git'));
  const last = process.env.BRAIN_UPDATED === 'ok' || process.env.BRAIN_UPDATED === 'failed' ? process.env.BRAIN_UPDATED : null;
  const update: UpdateState = { behind: 0, canUpdate, current: null, last, checkedAt: null };
  const check = async () => {
    if (!canUpdate || process.env.BRAIN_NO_UPDATE_CHECK === '1') return;
    if (update.checkedAt && Date.now() - Date.parse(update.checkedAt) < CHECK_EVERY_MS) return;
    update.checkedAt = new Date().toISOString();
    if ((await git(['fetch', '--quiet'])) === null) return;
    const behind = Number(await git(['rev-list', '--count', 'HEAD..@{u}']));
    // S-316: a copy from the old private address moves to the public one on its next update (brain.mjs), so one is due.
    const origin = ((await git(['config', '--get', 'remote.origin.url'])) ?? '').trim().replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase();
    const moving = ['github.com:yehorzharikhin/brain', 'github.com/yehorzharikhin/brain'].some((a) => origin.endsWith(a));
    update.behind = Math.max(moving ? 1 : 0, Number.isFinite(behind) ? behind : 0);
  };
  timers.push(setTimeout(() => void check(), 8000).unref());
  app.get('/api/update', async () => {
    void check();
    return { ...update, current: version };
  });
  app.post('/api/update', async (_request, reply) => {
    if (!canUpdate || !onUpdate) return reply.code(409).send({ error: 'Updating from the app needs Brain started with node brain.mjs. In a terminal: node brain.mjs update' });
    setTimeout(onUpdate, 50);
    return { ok: true, restarting: true };
  });
  // Browser tests show the banner without a newer version online.
  if (config.demo && process.env.BRAIN_TEST_ROUTES === '1') {
    // A small public page for the "read a web page" test.
    app.get('/api/test/page', async (_request, reply) =>
      reply.type('text/html').send(`<html><head><title>Signals 101</title></head><body><main><h1>Signals 101</h1><p>${'Week by week: sampling, aliasing, the Fourier transform and filters. '.repeat(8)}</p></main></body></html>`),
    );
    app.post('/api/test/update', async (request) => {
      const body = z.object({ behind: z.number().int().min(0), last: z.enum(['ok', 'failed']).nullable().default(null) }).parse(request.body);
      Object.assign(update, body, { canUpdate: true });
      return update;
    });
  }

  return { stop: () => timers.forEach((t) => clearTimeout(t)) };
}
