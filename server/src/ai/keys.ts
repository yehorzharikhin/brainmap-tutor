import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BrainConfig } from '../config';

/**
 * API keys live in one local file, `<private dir>/.env` (demo mode: the demo
 * data folder), which both repositories ignore; or in the environment, which
 * wins. They are sent only to the provider they belong to and are never
 * returned to the browser, only whether one is set.
 */
export const KEY_NAMES = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' } as const;
export type KeyProvider = keyof typeof KEY_NAMES;

function keysFile(config: BrainConfig): string {
  return config.privateDir ? join(config.privateDir, '.env') : join(dirname(config.dbPath), '.env');
}

function parse(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    out.set(m[1]!, m[2]!.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return out;
}

export class Keys {
  constructor(private readonly config: BrainConfig) {}

  private read(): Map<string, string> {
    const file = keysFile(this.config);
    return existsSync(file) ? parse(readFileSync(file, 'utf8')) : new Map();
  }

  get(provider: KeyProvider): string | undefined {
    const name = KEY_NAMES[provider];
    const value = process.env[name] || this.read().get(name);
    return value ? value : undefined;
  }

  /** Where a key comes from, for Settings; never the key itself. */
  source(provider: KeyProvider): 'environment' | 'file' | null {
    const name = KEY_NAMES[provider];
    if (process.env[name]) return 'environment';
    return this.read().get(name) ? 'file' : null;
  }

  /** Writes or clears one key in the file, keeping every other line. */
  set(provider: KeyProvider, value: string | null): void {
    this.setNamed(KEY_NAMES[provider], value);
  }

  /** S-182: any other secret by its variable name (a Canvas token per school), same file, same rules. */
  getNamed(name: string): string | undefined {
    return process.env[name] || this.read().get(name) || undefined;
  }

  setNamed(name: string, value: string | null): void {
    const file = keysFile(this.config);
    const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
    const kept = lines.filter((line) => !new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(line));
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    if (value) kept.push(`${name}=${value.trim()}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, kept.length ? `${kept.join('\n')}\n` : '', { mode: 0o600 });
    chmodSync(file, 0o600);
  }
}
