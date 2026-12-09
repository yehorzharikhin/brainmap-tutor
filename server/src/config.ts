import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BrainConfig {
  repoRoot: string;
  seedDir: string;
  /**
   * Where the seed's parsed YAML is kept between starts (`loadSeedDir`): the public seed's with the installed
   * packages, the main learner's own seed's beside their database; null for any other folder.
   */
  seedParsed: string | null;
  /** Directory holding priors.yaml, goals.yaml and profile.yaml. */
  inputsDir: string;
  dbPath: string;
  /** Obsidian vault holding topic notes. */
  vaultDir: string;
  /** Private directory when running on real data; null in demo mode. Holds the AI keys every learner shares. */
  privateDir: string | null;
  /** S-77: whose data this is: `main` (the private directory itself) or a learner under `<private>/learners/<id>`. */
  learner: string;
  /** The current learner's own folder (database, notes, snapshots, tutor overlay); null in demo mode. */
  dataDir: string | null;
  /** Built web app, served when it exists. */
  appDist: string;
  migrationsDir: string;
  port: number;
  host: string;
  /** True when running on demo data instead of a private directory. */
  demo: boolean;
}

export interface ConfigOverrides {
  demo?: boolean;
  port?: number;
  dbPath?: string;
  inputsDir?: string;
  seedDir?: string;
  vaultDir?: string;
  learner?: string;
}

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The public seed's parsed YAML: with the installed packages, so every Brain and test run of this copy shares it. */
export const publicSeedParsed = (repoRoot: string) => join(repoRoot, 'node_modules', '.cache', 'brain', 'seed-parsed.json');

/**
 * Personal data is read only through BRAIN_PRIVATE_DIR (default ./private).
 * Without one, or with `demo`, the app runs entirely on the public demo data.
 */
export function resolveConfig(overrides: ConfigOverrides = {}): BrainConfig {
  const repoRoot = resolve(serverRoot, '..');
  const privateDir = resolve(process.env.BRAIN_PRIVATE_DIR ?? join(repoRoot, 'private'));
  const demo = overrides.demo ?? (process.env.BRAIN_DEMO === '1' || !existsSync(privateDir));
  // Demo data (database and notes) lives outside git; tests point this at a throwaway folder.
  const demoData = resolve(process.env.BRAIN_DEMO_DATA ?? join(repoRoot, '.demo-data'));

  const learner = demo ? MAIN_LEARNER : (overrides.learner ?? process.env.BRAIN_LEARNER ?? currentLearner(privateDir));
  const dataDir = learnerDir(privateDir, learner);
  const main = learner === MAIN_LEARNER;
  // The main learner's own seed in the private folder (an older install's map, kept as it was) wins over the public one.
  // Never for another learner: their map would be drafted against the main learner's topics.
  const seedDir = overrides.seedDir ?? (main ? process.env.BRAIN_SEED_DIR : undefined) ?? (!demo && main && existsSync(join(privateDir, 'seed')) ? join(privateDir, 'seed') : join(repoRoot, 'seed'));
  return {
    repoRoot,
    seedDir,
    seedParsed: seedDir === join(repoRoot, 'seed') ? publicSeedParsed(repoRoot) : !demo && overrides.seedDir === undefined && overrides.dbPath === undefined ? join(dataDir, 'data', 'seed-parsed.json') : null,
    // Starting files (priors, goals, profile) belong to the main learner; another learner starts with a map of their own.
    inputsDir: overrides.inputsDir ?? (demo ? join(repoRoot, 'demo') : dataDir),
    dbPath: overrides.dbPath ?? (demo ? join(demoData, 'brain.db') : join(dataDir, 'data', 'brain.db')),
    vaultDir: overrides.vaultDir ?? (main ? process.env.BRAIN_VAULT_DIR : undefined) ?? (demo ? join(demoData, 'vault') : join(dataDir, 'vault')),
    privateDir: demo ? null : privateDir,
    learner,
    dataDir: demo ? null : dataDir,
    appDist: join(repoRoot, 'app', 'dist'),
    migrationsDir: join(serverRoot, 'drizzle'),
    port: overrides.port ?? Number(process.env.PORT ?? 4747),
    host: process.env.HOST ?? '127.0.0.1',
    demo,
  };
}

// ----- learners (S-77) -----

export const MAIN_LEARNER = 'main';

/** `<private>/learners.json`: which learner Brain opens, and the others' names. */
export interface LearnersFile {
  current: string;
  learners: { id: string; name: string; guest?: boolean; sandbox?: boolean; createdAt: string }[];
}

export function learnersFile(privateDir: string): string {
  return join(privateDir, 'learners.json');
}

export function readLearners(privateDir: string): LearnersFile {
  try {
    const data = JSON.parse(readFileSync(learnersFile(privateDir), 'utf8')) as Partial<LearnersFile>;
    return { current: typeof data.current === 'string' ? data.current : MAIN_LEARNER, learners: Array.isArray(data.learners) ? data.learners : [] };
  } catch {
    return { current: MAIN_LEARNER, learners: [] };
  }
}

export function writeLearners(privateDir: string, file: LearnersFile): void {
  mkdirSync(privateDir, { recursive: true });
  writeFileSync(learnersFile(privateDir), `${JSON.stringify(file, null, 1)}\n`);
}

function currentLearner(privateDir: string): string {
  const file = readLearners(privateDir);
  return file.current === MAIN_LEARNER || file.learners.some((l) => l.id === file.current) ? file.current : MAIN_LEARNER;
}

/** The main learner's data is the private directory itself (as it always was); the others live under `learners/`. */
export function learnerDir(privateDir: string, learner: string): string {
  return learner === MAIN_LEARNER ? privateDir : join(privateDir, 'learners', learner);
}
