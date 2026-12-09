import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import {
  SeedClusterFileSchema,
  SeedDomainFileSchema,
  type SeedClusterFile,
  type SeedDomainFile,
} from '../seed';

export interface LoadedSeed {
  domains: SeedDomainFile[];
  clusters: SeedClusterFile[];
  /** cluster id -> path of the file that defines it */
  fileOfCluster: Map<string, string>;
  /** Files that could not be read or did not match the schema. */
  errors: Array<{ file: string; message: string }>;
}

/** The parsed files of a seed, each under the hash of its text, and the YAML library that parsed them. */
interface ParsedFiles {
  by: string;
  docs: Record<string, unknown>;
}

function yamlVersion(): string {
  try {
    return String((createRequire(import.meta.url)('yaml/package.json') as { version: string }).version);
  } catch {
    return '';
  }
}

function readParsed(file: string, by: string): Record<string, unknown> {
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as ParsedFiles;
    return kept.by === by && kept.docs !== null && typeof kept.docs === 'object' ? kept.docs : {};
  } catch {
    return {};
  }
}

/** Writes the file in one move (another Brain may read it meanwhile), and only what reads back the same. */
function writeParsed(file: string, by: string, docs: Record<string, unknown>): void {
  const part = `${file}.${process.pid}.part`;
  try {
    const text = JSON.stringify({ by, docs });
    if (!isDeepStrictEqual((JSON.parse(text) as ParsedFiles).docs, docs)) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(part, text);
    renameSync(part, file);
  } catch {
    // Nothing kept then: the next read parses again.
    rmSync(part, { force: true });
  }
}

/**
 * Reads a seed directory laid out as `<domain>/_domain.yaml` plus one
 * `<domain>/<cluster>.yaml` per cluster.
 *
 * Parsing the YAML is nine tenths of the work (0.4 s for the 90 files of the generic seed, at every start), and the
 * files change only with an update. With `parsedFile`, what the parser made of each file is kept there under the
 * hash of the file's text, and a file is parsed again only when its text, or the YAML library, is another. Nothing
 * made of the parsed files is kept: the schemas here, and the normalising and checks after, run on every read.
 */
export function loadSeedDir(seedDir: string, parsedFile?: string): LoadedSeed {
  const result: LoadedSeed = { domains: [], clusters: [], fileOfCluster: new Map(), errors: [] };
  const by = parsedFile ? `yaml@${yamlVersion()}` : '';
  const kept = parsedFile ? readParsed(parsedFile, by) : {};
  const used: Record<string, unknown> = {};
  let parsedNew = false;

  const domainDirs = readdirSync(seedDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'))
    .map((e) => e.name)
    .sort();

  for (const dir of domainDirs) {
    const files = readdirSync(join(seedDir, dir))
      .filter((f) => f.endsWith('.yaml'))
      .sort();
    for (const name of files) {
      const file = join(seedDir, dir, name);
      let data: unknown;
      try {
        const text = readFileSync(file, 'utf8');
        const key = parsedFile ? createHash('sha256').update(text).digest('hex') : '';
        if (parsedFile && Object.hasOwn(kept, key)) data = kept[key];
        else {
          data = parse(text);
          parsedNew = true;
        }
        if (parsedFile) used[key] = data;
      } catch (e) {
        result.errors.push({ file, message: `YAML syntax: ${(e as Error).message}` });
        continue;
      }
      const schema = name === '_domain.yaml' ? SeedDomainFileSchema : SeedClusterFileSchema;
      const parsed = schema.safeParse(data);
      if (!parsed.success) {
        const detail = parsed.error.issues
          .slice(0, 8)
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
          .join('; ');
        result.errors.push({ file, message: detail });
        continue;
      }
      if (name === '_domain.yaml') {
        result.domains.push(parsed.data as SeedDomainFile);
      } else {
        const cluster = parsed.data as SeedClusterFile;
        result.clusters.push(cluster);
        result.fileOfCluster.set(cluster.cluster, file);
      }
    }
  }
  // Kept again when a file was new, or one is gone (its parse would stay there for ever).
  if (parsedFile && (parsedNew || Object.keys(kept).length !== Object.keys(used).length)) writeParsed(parsedFile, by, used);
  return result;
}
