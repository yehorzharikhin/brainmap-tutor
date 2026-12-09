import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { learnerDir, MAIN_LEARNER, readLearners, writeLearners as write, type BrainConfig, type LearnersFile } from './config';
import { openDb } from './db/open';
import { removeBackups } from './maintenance';
import { endOpenSessions } from './tutor';

/**
 * Several people on one install (S-77). Each learner has their own folder
 * (database, notes, snapshots); the main learner is the private directory
 * itself. Switching restarts the server on the other learner's data (the
 * launcher passes `onSwitch`); the app reloads when it reconnects. The guest
 * is a learner that can be wiped; the sandbox (developer mode) is a copy of the
 * current learner's data to try things on.
 */

const GUEST = 'guest';
const SANDBOX = 'sandbox';

interface LearnerView {
  id: string;
  name: string;
  kind: 'main' | 'guest' | 'sandbox' | 'learner';
}

function views(file: LearnersFile): LearnerView[] {
  return [
    { id: MAIN_LEARNER, name: 'You', kind: 'main' as const },
    ...file.learners.map((l) => ({ id: l.id, name: l.name, kind: l.guest ? ('guest' as const) : l.sandbox ? ('sandbox' as const) : ('learner' as const) })),
  ];
}

function slug(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'learner';
  let id = base;
  for (let n = 2; taken.has(id) || id === MAIN_LEARNER || id === GUEST || id === SANDBOX; n++) id = `${base}-${n}`;
  return id;
}

/** Restarts Brain on another learner: the launcher closes this server, runs `prepare` (files are free by then), then starts the next. */
export type SwitchLearner = (learner: string, prepare?: () => void) => void;

/**
 * A learner switch ends the session in progress (its clock stops; active time still counts toward the day) and any
 * the next learner left open, so they start clean. `endHere` ends this server's own; the next learner's database is
 * opened once the launcher has closed this one.
 */
export function registerLearnerRoutes(app: FastifyInstance, config: BrainConfig, onSwitch?: SwitchLearner, endHere?: () => void): void {
  const dev = process.env.BRAIN_DEV === '1';
  const privateDir = config.privateDir;

  app.get('/api/learners', async () => {
    if (!privateDir) return { enabled: false, current: MAIN_LEARNER, learners: [], canSwitch: false, dev };
    return { enabled: true, current: config.learner, learners: views(readLearners(privateDir)), canSwitch: Boolean(onSwitch), dev };
  });

  const switchTo = (id: string, prepare?: () => void) => {
    const file = readLearners(privateDir!);
    write(privateDir!, { ...file, current: id });
    endHere?.();
    const next = () => {
      prepare?.();
      const dbPath = join(learnerDir(privateDir!, id), 'data', 'brain.db');
      if (!existsSync(dbPath)) return;
      try {
        const { db, close } = openDb(dbPath, config.migrationsDir);
        try {
          endOpenSessions(db);
        } finally {
          close();
        }
      } catch {
        // A database that cannot be opened here is the next server's to report.
      }
    };
    // Answer first; the restart closes this server.
    setTimeout(() => onSwitch?.(id, next), 50);
  };

  const ensure = (file: LearnersFile, entry: LearnersFile['learners'][number]) => {
    if (!file.learners.some((l) => l.id === entry.id)) file.learners.push(entry);
    write(privateDir!, file);
  };

  app.post('/api/learners', async (request, reply) => {
    if (!privateDir || !onSwitch) return reply.code(409).send({ error: 'Learners need your own data folder and Brain started with node brain.mjs.' });
    const body = z.object({ name: z.string().trim().min(1).max(40) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Give the learner a name.' });
    const file = readLearners(privateDir);
    const id = slug(body.data.name, new Set(file.learners.map((l) => l.id)));
    ensure(file, { id, name: body.data.name, createdAt: new Date().toISOString() });
    switchTo(id);
    return { ok: true, id, restarting: true };
  });

  app.post('/api/learners/switch', async (request, reply) => {
    if (!privateDir || !onSwitch) return reply.code(409).send({ error: 'Switching learners needs Brain started with node brain.mjs.' });
    const body = z.object({ id: z.string().regex(/^[a-z0-9-]+$/), fresh: z.boolean().default(false) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Which learner?' });
    const { id, fresh } = body.data;
    const file = readLearners(privateDir);
    if (id === GUEST) ensure(file, { id: GUEST, name: 'Guest', guest: true, createdAt: new Date().toISOString() });
    else if (id !== MAIN_LEARNER && !file.learners.some((l) => l.id === id)) return reply.code(404).send({ error: 'No such learner.' });
    if (fresh && id !== GUEST) return reply.code(400).send({ error: 'Only the guest can start over.' });
    if (id === config.learner && !fresh) return { ok: true, restarting: false };
    // A guest who starts over leaves nothing behind: the folder, and the backups made of it.
    const wipe = () => {
      rmSync(learnerDir(privateDir, GUEST), { recursive: true, force: true });
      removeBackups(privateDir, GUEST);
    };
    switchTo(id, fresh ? wipe : undefined);
    return { ok: true, restarting: true };
  });

  // S-119: a learner's folder is removed for good; never the main learner, never the one who is learning right now.
  app.delete<{ Params: { id: string } }>('/api/learners/:id', async (request, reply) => {
    if (!privateDir) return reply.code(409).send({ error: 'Learners need your own data folder.' });
    const id = request.params.id;
    if (!/^[a-z0-9-]+$/.test(id) || id === MAIN_LEARNER) return reply.code(400).send({ error: 'That learner cannot be deleted.' });
    if (id === config.learner) return reply.code(400).send({ error: 'Switch to someone else first: this learner is the one learning now.' });
    const file = readLearners(privateDir);
    if (!file.learners.some((l) => l.id === id)) return reply.code(404).send({ error: 'No such learner.' });
    file.learners = file.learners.filter((l) => l.id !== id);
    write(privateDir, file);
    rmSync(learnerDir(privateDir, id), { recursive: true, force: true });
    removeBackups(privateDir, id);
    return { ok: true };
  });

  // Developer mode: a copy of the current learner's data to try things on.
  app.post('/api/learners/sandbox', async (_request, reply) => {
    if (!dev || !privateDir || !onSwitch) return reply.code(404).send({ error: 'Not available.' });
    if (config.learner === SANDBOX) return reply.code(400).send({ error: 'This is the sandbox already.' });
    const from = config.dataDir!;
    const to = learnerDir(privateDir, SANDBOX);
    const file = readLearners(privateDir);
    ensure(file, { id: SANDBOX, name: 'Sandbox', sandbox: true, createdAt: new Date().toISOString() });
    switchTo(SANDBOX, () => {
      rmSync(to, { recursive: true, force: true });
      for (const part of ['data', 'vault']) {
        const src = join(from, part);
        if (existsSync(src)) cpSync(src, join(to, part), { recursive: true, filter: (p) => !p.includes(join('data', 'snapshots')) });
      }
    });
    return { ok: true, restarting: true };
  });
}
