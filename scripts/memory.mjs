// Memory a new process can get, in bytes, on each platform (the e2e runner and the browser turns use it).
// Linux: MemAvailable. macOS: free + inactive + speculative + purgeable pages from vm_stat, since os.freemem()
// there counts only completely free pages and reads ~2 GB on a machine with most of its memory in reclaimable
// cache (it stopped the macOS release check). Windows: os.freemem() (the OS's available figure).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { freemem } from 'node:os';

/** { available, swap } in bytes; swap in use is known on Linux only (0 elsewhere). */
export function memory() {
  if (existsSync('/proc/meminfo')) {
    const info = Object.fromEntries(readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map((l) => { const [k, v] = l.split(':'); return [k, Number.parseInt(v, 10) * 1024]; }));
    return { available: info.MemAvailable ?? freemem(), swap: (info.SwapTotal ?? 0) - (info.SwapFree ?? 0) };
  }
  if (process.platform === 'darwin') {
    try { return { available: darwinAvailable(execFileSync('vm_stat', { encoding: 'utf8' })), swap: 0 }; } catch { /* fall through */ }
  }
  return { available: freemem(), swap: 0 };
}

/** vm_stat's output -> bytes a process could get (free, inactive, speculative and purgeable pages). */
export function darwinAvailable(text) {
  const page = Number(text.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
  const pages = (name) => Number(text.match(new RegExp(`Pages ${name}:\\s+(\\d+)`))?.[1] ?? 0);
  return (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page;
}
