/**
 * Brain's command line. Learners run it through `node brain.mjs` (which also
 * installs and updates); developers can use `pnpm brain`.
 *
 *   brain                    start Brain and open it in the browser
 *   brain --demo             start on demo data, no private directory needed
 *   brain --no-open          do not open a browser window
 *   brain --dev              developer mode: token meter per turn, debug info, a sandbox copy
 *   brain --reapply-inputs   re-read priors, goals and profile files
 *   brain backup [--label x] copy your data into <private>/backups
 *   brain export [file]      write your learner state as one JSON file
 *   brain restore <path>     restore a backup folder or an export file
 *   brain check [backup]     after an update: migrate, compare with the backup, build the app
 *   brain usage-report [--hours N | --since <ISO>]  tokens of the last hour of tutor use and the estimated share of the plan
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLearners, writeLearners } from '../server/src/config';
import { resolveConfig, startServer } from '../server/src/index';
import { backup, checkAfterUpdate, exportTo, restoreFrom, whoIsRunning } from '../server/src/maintenance';
import { formatUsageReport, readUsageRows, reportWindow, usageReport } from '../server/src/ai/usage-report';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'start';
const rest = command === 'start' ? argv : argv.slice(1);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const positional = rest.filter((a, i) => !a.startsWith('--') && !['--label', '--hours', '--since'].includes(rest[i - 1] ?? ''));
const value = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);

/** How to run pnpm: `node brain.mjs` passes the way it found (pnpm may not be on PATH). */
const pnpm: string[] = process.env.BRAIN_PNPM ? JSON.parse(process.env.BRAIN_PNPM) : ['pnpm'];

function appVersion(): string | undefined {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

function newestChange(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    newest = Math.max(newest, newestChange(join(path, entry)));
  }
  return newest;
}

function buildApp(force = false): void {
  const built = join(root, 'app', 'dist', 'index.html');
  const sources = Math.max(
    newestChange(join(root, 'app', 'src')),
    newestChange(join(root, 'app', 'index.html')),
    newestChange(join(root, 'app', 'package.json')),
    newestChange(join(root, 'core', 'src')),
  );
  if (!force && existsSync(built) && statSync(built).mtimeMs >= sources) return;
  console.log('Getting the app ready…');
  const [cmd, ...pre] = pnpm;
  const result = spawnSync(cmd, [...pre, '--filter', '@brain/app', 'build'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // pnpm, npx and corepack are .cmd scripts on Windows.
    shell: process.platform === 'win32',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error(`${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-40).join('\n'));
    throw new Error('The app failed to build (see the messages above).');
  }
}

function openBrowser(url: string): void {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const openerArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(opener, openerArgs, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  } catch {
    // No way to open a browser here; the URL is printed below.
  }
}

async function refuseWhileRunning(what: string): Promise<void> {
  if ((await whoIsRunning()) === 'this') {
    const port = process.env.PORT ?? '4747';
    throw new Error(`Brain is running (at http://localhost:${port}). Close it first: press Ctrl+C in the terminal window where it runs, then ${what} again.`);
  }
}

/** Exit code that asks `brain.mjs` to update and start again (keep in step with brain.mjs). */
const UPDATE_EXIT = 75;

async function start(): Promise<void> {
  const demo = flags.has('--demo') ? true : undefined;
  if (flags.has('--dev')) process.env.BRAIN_DEV = '1';
  const config = resolveConfig({ demo });
  const url = `http://localhost:${config.port}`;
  buildApp();
  let server: Awaited<ReturnType<typeof startServer>>;
  // S-77: switching learners restarts the server on the other learner's folder; the app reloads when it reconnects.
  let switching = false;
  const onSwitch = (learner: string, prepare?: () => void) => {
    // One restart at a time: a second request while the first is under way found the port taken and stopped Brain.
    if (switching) return;
    switching = true;
    void (async () => {
      const { learner: was, privateDir } = server.config;
      await server.close();
      try {
        prepare?.();
        server = await startServer({ demo, onSwitch, onUpdate, learnerRun: true });
        console.log(`Switched to ${learner === 'main' ? 'your own data' : `learner "${learner}"`} (${server.store.graph().topics.length} topics).`);
      } catch (error) {
        // A backup that cannot be read, a learner whose data does not open: Brain goes on with the learner it had
        // (and says so here), where it used to stop and then start on the same failure every time.
        console.error(`Could not ${learner === was ? 'do that' : 'switch learners'}: ${(error as Error).message}`);
        if (privateDir && learner !== was) writeLearners(privateDir, { ...readLearners(privateDir), current: was });
        server = await startServer({ demo, onSwitch, onUpdate, learnerRun: true });
        console.log(`Brain goes on with ${was === 'main' ? 'your own data' : `learner "${was}"`} as it was.`);
      }
      switching = false;
    })().catch((error) => {
      console.error(`Brain could not start again: ${(error as Error).message}`);
      process.exit(1);
    });
  };
  // S-106: the launcher (brain.mjs) sees this exit code, runs the safe update and starts Brain again. Started without
  // it (by the terminal tutor's connection, or `pnpm brain`) nothing would: the app then says how to update instead.
  const onUpdate = process.env.BRAIN_PNPM ? () => void server.close().then(() => process.exit(UPDATE_EXIT)) : undefined;
  try {
    server = await startServer({ demo, reapplyInputs: flags.has('--reapply-inputs'), onSwitch, onUpdate, learnerRun: true });
    const topics = server.store.graph().topics.length;
    const who = server.config.learner === 'main' ? 'your data' : `learner "${server.config.learner}"`;
    const what = server.config.demo ? 'demo data' : topics === 0 ? `${who}, no map yet` : `${who}, ${topics} topics`;
    console.log(`\nBrain is running at ${url} (${what}${process.env.BRAIN_DEV === '1' ? ', developer mode' : ''}).`);
    console.log('Keep this window open while you use Brain. Press Ctrl+C here to stop it.\n');
    if (!flags.has('--no-open')) openBrowser(url);
    // One stop: a Ctrl+C reaches Brain from the terminal and once more through the launcher. A second one a moment
    // later means the first did not finish, and ends Brain at once.
    let stopping = 0;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.on(signal, () => {
        if (stopping) return void (Date.now() - stopping > 1500 && process.exit(1));
        stopping = Date.now();
        void server.close().then(() => process.exit(0));
      });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      if ((await whoIsRunning(config.port, config.dbPath)) === 'this') {
        console.log(`Brain is already running at ${url}, in another terminal window. Opening it.`);
        if (!flags.has('--no-open')) openBrowser(url);
        process.exit(0);
      }
      throw new Error(
        `Something else is using port ${config.port} (another copy of Brain, or another program). Close it, or start Brain on another port:\n` +
          (process.platform === 'win32' ? `  $env:PORT=${config.port + 1}; node brain.mjs` : `  PORT=${config.port + 1} node brain.mjs`),
      );
    }
    throw error;
  }
}

async function main(): Promise<void> {
  switch (command) {
    case 'start':
      return start();
    case 'build':
      buildApp();
      console.log('Brain is installed. Start it with: node brain.mjs');
      return;
    case 'backup': {
      await refuseWhileRunning('make the backup');
      const at = rest.indexOf('--label');
      const info = await backup(at >= 0 ? rest[at + 1] : '', new Date(), appVersion());
      // `node brain.mjs update` passes --for-update and reads this line.
      if (flags.has('--for-update')) console.log(info ? `BACKUP ${info.dir}` : 'BACKUP none');
      else console.log(info ? `Backed up your data to ${info.dir}` : 'Nothing to back up yet: there is no data of yours here.');
      return;
    }
    case 'check': {
      const result = await checkAfterUpdate(positional[0] ?? null);
      buildApp(true);
      console.log(`Checked: all your data is there (${result.topics} topic${result.topics === 1 ? '' : 's'}; database version ${result.migrations}).`);
      return;
    }
    case 'export': {
      const out = await exportTo(positional[0] ?? null, appVersion());
      console.log(`Saved your learner state to ${out.file}.`);
      return;
    }
    case 'restore': {
      if (!positional[0]) throw new Error('Say what to restore: node brain.mjs restore <backup folder or export file>.');
      await refuseWhileRunning('restore');
      const result = await restoreFrom(positional[0], appVersion());
      if (result.safety) console.log(`Your data as it was a moment ago is kept in ${result.safety}.`);
      if (result.from === 'backup') console.log('Restored the backup.');
      else {
        const n = (r?: Record<string, number>) => Object.entries(r ?? {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing';
        console.log(`Restored: ${n(result.restored)}.`);
        if (result.skipped && Object.keys(result.skipped).length > 0) console.log(`Skipped (their topics no longer exist): ${n(result.skipped)}.`);
      }
      return;
    }
    case 'usage-report': {
      // S-290: read-only; the current learner's ledger (demo data when there is no private folder).
      const config = resolveConfig({ demo: flags.has('--demo') ? true : undefined });
      const hours = value('--hours') ? Number(value('--hours')) : undefined;
      if (hours !== undefined && !(hours > 0)) throw new Error('--hours takes a number of hours, for example --hours 2.');
      const { rows, lastAt } = readUsageRows(config.dbPath);
      const window = reportWindow(lastAt, { hours, since: value('--since') });
      if (!window) {
        console.log(`No tutor use recorded yet${config.demo ? ' (this is the demo data: there is no private folder)' : ''}. Study a while in Brain, then run this again.`);
        return;
      }
      if (config.demo) console.log('(Demo data: there is no private folder here.)\n');
      console.log(formatUsageReport(usageReport(rows, window.from, window.to)));
      return;
    }
    default:
      throw new Error(`Unknown command "${command}". Try: node brain.mjs help`);
  }
}

try {
  await main();
} catch (error) {
  console.error(`\n${(error as Error).message}`);
  process.exit(1);
}
