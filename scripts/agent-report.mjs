#!/usr/bin/env node
/**
 * What an outside coding agent (Codex, Gemini CLI) looks like from inside, so
 * a Brain session can find and test the same CLI as the app's tutor:
 *   node scripts/agent-report.mjs codex|gemini [--note "anything else"]
 *
 * Writes `<private>/agent-reports/<tool>.json` (the owner's machine; never in
 * the public repo). Records paths, versions and the sign-in state, never a
 * key, token or the value of any environment variable but PATH.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform, release, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tool = process.argv[2];
const TOOLS = {
  codex: { names: ['codex'], version: ['--version'], signIn: ['login', 'status'], env: /^(CODEX|OPENAI)_/ },
  gemini: { names: ['gemini'], version: ['--version'], signIn: null, env: /^(GEMINI|GOOGLE)_/ },
};
if (!TOOLS[tool]) {
  console.error('Usage: node scripts/agent-report.mjs codex|gemini [--note "..."]');
  process.exit(1);
}
const spec = TOOLS[tool];
const noteAt = process.argv.indexOf('--note');
const note = noteAt > 0 ? process.argv.slice(noteAt + 1).join(' ') : '';

const run = (cmd, args, timeout = 15000) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, shell: process.platform === 'win32' });
  if (r.error) return { error: r.error.message };
  return { code: r.status, out: redact(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim()).slice(0, 2000) };
};
/** Anything that looks like a key or token goes before it is written. */
const redact = (text) => text.replace(/\b(sk-|AIza|ya29\.|eyJ)[\w.-]{8,}/g, '[redacted]').replace(/([\w.+-]+)@([\w-]+\.[\w.]+)/g, '[email]');
const executable = (file) => {
  try {
    accessSync(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Every place on PATH that has the tool. */
const pathDirs = (process.env.PATH ?? process.env.Path ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
const onPath = pathDirs.flatMap((dir) => spec.names.flatMap((n) => exts.map((e) => join(dir, n + e)))).filter(executable);

/** The processes above this one: run from inside the agent, one of them is its own binary. */
function ancestors() {
  if (process.platform === 'win32') return [];
  const chain = [];
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    const r = spawnSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8' });
    const line = (r.stdout ?? '').trim();
    if (!line) break;
    const [, ppid, args] = line.match(/^(\d+)\s+(.*)$/) ?? [];
    let exe = null;
    try {
      exe = spawnSync('readlink', ['-f', `/proc/${pid}/exe`], { encoding: 'utf8' }).stdout.trim() || null;
    } catch {}
    chain.push({ pid, exe, args: redact(args ?? '').slice(0, 300) });
    pid = Number(ppid);
  }
  return chain;
}
const chain = ancestors();
const fromChain = chain.map((p) => p.exe).filter((e) => e && spec.names.some((n) => e.split(/[\\/]/).pop().startsWith(n)));

const binaries = [...new Set([...onPath, ...fromChain])];
const report = {
  tool,
  at: new Date().toISOString(),
  os: { platform: platform(), release: release(), arch: arch(), wsl: existsSync('/proc/version') && /microsoft/i.test(readFileSync('/proc/version', 'utf8')) },
  node: { execPath: process.execPath, version: process.version },
  cwd: process.cwd(),
  repoRoot: root,
  home: homedir(),
  path: pathDirs,
  envNames: Object.keys(process.env).filter((k) => spec.env.test(k)).sort(),
  binaries: binaries.map((file) => ({
    file,
    version: run(file, spec.version),
    ...(spec.signIn ? { signIn: run(file, spec.signIn) } : {}),
  })),
  ancestors: chain,
  configDir: { codex: join(homedir(), '.codex'), gemini: join(homedir(), '.gemini') }[tool],
  note,
};
report.configDirExists = existsSync(report.configDir);

const privateDir = process.env.BRAIN_PRIVATE_DIR ?? join(root, 'private');
const outDir = join(privateDir, 'agent-reports');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${tool}.json`);
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${out}: ${binaries.length ? binaries.join(', ') : `no ${tool} binary found on PATH or above this process`}.`);
