import { create } from 'zustand';

/** Backups and updates from the app (S-104 to S-106). Both end in a short restart of Brain, shown as one calm overlay. */
export interface BackupView {
  name: string;
  takenAt: string;
  /** daily (made by itself), manual, before-update, before-restore. */
  label: string;
  notes: number;
}
interface BackupsView {
  enabled: boolean;
  canRestore: boolean;
  backups: BackupView[];
}
export interface UpdateState {
  behind: number;
  canUpdate: boolean;
  current: string | null;
  last: 'ok' | 'failed' | null;
}

interface UpkeepState {
  /** What Brain is busy with while it restarts ("Updating…", "Restoring…"); the app shows it over everything. */
  busy: string | null;
  update: UpdateState | null;
  backups: BackupsView | null;
  loadUpdate(): Promise<void>;
  loadBackups(): Promise<void>;
  backupNow(): Promise<string | null>;
  restore(name: string): Promise<string | null>;
  applyUpdate(): Promise<string | null>;
}

async function call<T>(method: string, url: string): Promise<T & { error?: string }> {
  const res = await fetch(url, { method });
  return (await res.json().catch(() => ({ error: `Brain answered ${res.status}.` }))) as T & { error?: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until Brain has gone away and answers again (`ready` may ask for more, such as the update's result), then reloads. */
async function reloadWhenBack(ready: () => Promise<boolean>, tries = 1200): Promise<void> {
  let wentAway = false;
  for (let i = 0; i < tries; i++) {
    await sleep(500);
    try {
      const ok = (await fetch('/api/health')).ok;
      if (!ok) wentAway = true;
      else if ((wentAway || i > 8) && (await ready())) break;
    } catch {
      wentAway = true;
    }
  }
  location.assign('/');
}

export const useUpkeep = create<UpkeepState>((set) => ({
  busy: null,
  update: null,
  backups: null,
  async loadUpdate() {
    try {
      set({ update: await call<UpdateState>('GET', '/api/update') });
    } catch {
      // No update news is fine.
    }
  },
  async loadBackups() {
    try {
      set({ backups: await call<BackupsView>('GET', '/api/backups') });
    } catch {
      set({ backups: null });
    }
  },
  async backupNow() {
    const res = await call<BackupsView & { ok?: boolean }>('POST', '/api/backups');
    if (res.error) return res.error;
    set({ backups: res });
    return null;
  },
  async restore(name) {
    set({ busy: 'Restoring your data…' });
    const res = await call<{ ok?: boolean }>('POST', `/api/backups/${encodeURIComponent(name)}/restore`);
    if (res.error) {
      set({ busy: null });
      return res.error;
    }
    await reloadWhenBack(async () => true);
    return null;
  },
  async applyUpdate() {
    set({ busy: 'Updating Brain. Your data is backed up first…' });
    const res = await call<{ ok?: boolean }>('POST', '/api/update');
    if (res.error) {
      set({ busy: null });
      return res.error;
    }
    // The new (or, after a failed update, the old) Brain says how the update went.
    await reloadWhenBack(async () => {
      const state = await call<UpdateState>('GET', '/api/update').catch(() => null);
      return state?.last === 'ok' || state?.last === 'failed';
    });
    return null;
  },
}));
