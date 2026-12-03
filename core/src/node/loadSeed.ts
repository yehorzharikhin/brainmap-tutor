import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/**
 * Reads a seed directory laid out as `<domain>/_domain.yaml` plus one
 * `<domain>/<cluster>.yaml` per cluster.
 */
export function loadSeedDir(seedDir: string): LoadedSeed {
  const result: LoadedSeed = { domains: [], clusters: [], fileOfCluster: new Map(), errors: [] };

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
        data = parse(readFileSync(file, 'utf8'));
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
  return result;
}
