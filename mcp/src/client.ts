import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export class BrainError extends Error {}

/**
 * Talks to the local Brain server. The server is the only writer of learner
 * state, so everything the tutor does shows up in the open app at once.
 */
export class BrainClient {
  readonly baseUrl: string;
  private ready: Promise<void> | undefined;

  constructor(options: { baseUrl?: string; autostart?: boolean } = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.BRAIN_URL ?? `http://127.0.0.1:${process.env.PORT ?? 4747}`).replace(/\/$/, '');
    this.autostart = options.autostart ?? process.env.BRAIN_AUTOSTART !== '0';
  }

  private readonly autostart: boolean;

  private async healthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Makes sure the server answers, starting it in the background when it is not running. */
  private async ensure(): Promise<void> {
    if (await this.healthy()) return;
    if (!this.autostart) throw new BrainError(`Brain is not running at ${this.baseUrl}. Start it with \`node brain.mjs\`.`);
    try {
      spawn(process.execPath, ['--import', 'tsx', join('scripts', 'brain.ts'), '--no-open'], {
        cwd: repoRoot,
        detached: true,
        stdio: 'ignore',
      })
        .on('error', () => {})
        .unref();
    } catch {
      // Reported below, once the wait runs out.
    }
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await this.healthy()) return;
    }
    throw new BrainError(`Brain did not start at ${this.baseUrl}. Run \`node brain.mjs\` in the Brain folder and try again.`);
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    this.ready ??= this.ensure().catch((error) => {
      this.ready = undefined;
      throw error;
    });
    await this.ready;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      this.ready = undefined;
      throw new BrainError(`Brain stopped answering at ${this.baseUrl}.`);
    }
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new BrainError(data?.error ?? `Brain answered ${res.status} for ${path}.`);
    return data as T;
  }

  private watched: string | null = null;
  private pulse: ReturnType<typeof setInterval> | undefined;

  /**
   * Tells the server every few seconds that this session is still running.
   * When the terminal is closed this process dies and the reports stop, which
   * is how the app learns the session is over.
   */
  watch(sessionId: string): void {
    this.unwatch();
    this.watched = sessionId;
    const beat = () => void fetch(`${this.baseUrl}/api/sessions/beat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) }).catch(() => {});
    beat();
    this.pulse = setInterval(beat, 8000);
    this.pulse.unref?.();
  }

  unwatch(): void {
    clearInterval(this.pulse);
    this.watched = null;
  }

  /** Ends the watched session right away; called when this process is told to stop. */
  async release(): Promise<void> {
    const sessionId = this.watched;
    if (!sessionId) return;
    this.unwatch();
    await fetch(`${this.baseUrl}/api/sessions/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => {});
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T = unknown>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  put<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', path, body);
  }
}
