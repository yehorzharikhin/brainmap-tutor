import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrainConfig } from './config';
import { exportState } from './state-format';
import type { Store } from './store';

/**
 * The daily snapshot: learner state as plain JSON in the private directory,
 * so it is diffable, versioned by git and enough to rebuild the database
 * together with the seed. It is committed and pushed to the private
 * repository only; in demo mode nothing is written.
 */
/**
 * At least this long between two writes. A write exports the whole learner state and saves it in one go, which holds
 * the server for a moment that grows with the history (a quarter of a second after a year of use); it ran 20 seconds
 * after every change. The file is pushed at most this often anyway.
 */
export const SNAPSHOT_GAP_MS = 30 * 60_000;

export class Snapshots {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastPush = 0;
  private lastWrite = 0;

  constructor(
    private readonly store: Store,
    private readonly config: BrainConfig,
  ) {}

  get enabled(): boolean {
    return this.config.dataDir !== null && process.env.BRAIN_NO_SNAPSHOT !== '1';
  }

  write(now: Date = new Date()): string | null {
    if (!this.enabled) return null;
    const dir = join(this.config.dataDir!, 'data', 'snapshots');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${now.toLocaleDateString('en-CA')}.json`);
    const snapshot = exportState(this.store, now);
    writeFileSync(file, `${JSON.stringify(snapshot, null, 1)}\n`);
    return file;
  }

  /** Commits snapshots and notes to the private repository and pushes, quietly, at most twice an hour. */
  private push(now: Date): void {
    const dir = this.config.privateDir!;
    // Only the main learner's folder is the private repository; other learners' data stays local (S-77).
    if (this.config.learner !== 'main' || process.env.BRAIN_NO_GIT === '1' || !existsSync(join(dir, '.git'))) return;
    if (now.getTime() - this.lastPush < 30 * 60_000) return;
    this.lastPush = now.getTime();
    const message = `brain: snapshot ${now.toLocaleDateString('en-CA')}`;
    const script = `git add -A data/snapshots; [ -d vault ] && git add -A vault; (git diff --cached --quiet || git commit -q -m "${message}") && git push -q`;
    try {
      spawn('sh', ['-c', script], { cwd: dir, detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    } catch {
      // A missing git or remote must never get in the way of learning.
    }
  }

  /**
   * Call after anything worth keeping changed. The write waits 20 seconds (a burst of changes is one write), and for
   * half an hour since the last one.
   */
  touch(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setTimeout(() => this.flush(), Math.max(20_000, this.lastWrite + SNAPSHOT_GAP_MS - Date.now()));
    this.timer.unref?.();
  }

  /** Writes now what a change left waiting. Also at a stop, so the day's file holds the whole session. */
  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = new Date();
    this.lastWrite = now.getTime();
    this.write(now);
    this.push(now);
  }
}
