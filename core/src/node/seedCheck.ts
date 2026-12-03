/**
 * Validates the seed graph.
 *
 *   pnpm seed:check                 whole seed, every topic must be complete
 *   pnpm seed:check --stubs-ok      structure only (unfinished topics allowed)
 *   pnpm seed:check <file>...       completeness for the given cluster files only;
 *                                   structure is still checked across the whole seed
 */
import { resolve } from 'node:path';
import { normalizeSeed } from '../seed';
import { validateGraph, type Issue } from '../validate';
import { loadSeedDir } from './loadSeed';

const args = process.argv.slice(2);
const stubsOk = args.includes('--stubs-ok');
const seedDirFlag = args.find((a) => a.startsWith('--dir='));
const seedDir = resolve(seedDirFlag ? seedDirFlag.slice('--dir='.length) : 'seed');
const files = args.filter((a) => !a.startsWith('--')).map((f) => resolve(f));

const loaded = loadSeedDir(seedDir);
const normalized = normalizeSeed(loaded.domains, loaded.clusters);
const { graph } = normalized;

const selectedClusters = new Set<string>();
for (const [cluster, file] of loaded.fileOfCluster) {
  if (files.includes(file)) selectedClusters.add(cluster);
}
const unknownFiles = files.filter((f) => ![...loaded.fileOfCluster.values()].includes(f));

// Which unfinished topics are tolerated in this run.
let stubs: Set<string>;
if (stubsOk) {
  stubs = normalized.stubs;
} else if (files.length > 0) {
  const selectedTopics = new Set(graph.topics.filter((t) => selectedClusters.has(t.clusterId)).map((t) => t.id));
  stubs = new Set([...normalized.stubs].filter((id) => !selectedTopics.has(id)));
} else {
  stubs = new Set();
}

let issues: Issue[] = [...normalized.issues, ...validateGraph(graph, { roots: normalized.roots, stubs })];

if (files.length > 0) {
  // Report only what belongs to the selected files, plus graph-wide problems.
  const topicCluster = new Map(graph.topics.map((t) => [t.id, t.clusterId]));
  issues = issues.filter((i) => {
    if (i.code === 'cycle') return true;
    const cluster = i.clusterId ?? (i.topicId ? topicCluster.get(i.topicId) : undefined);
    return cluster === undefined || selectedClusters.has(cluster);
  });
}

let failed = false;
for (const e of loaded.errors) {
  if (files.length > 0 && !files.includes(e.file)) continue;
  console.error(`ERROR  ${e.file}\n       ${e.message}`);
  failed = true;
}
for (const f of unknownFiles) {
  console.error(`ERROR  ${f}\n       not a loadable cluster file inside ${seedDir}`);
  failed = true;
}
for (const i of issues) {
  const tag = i.severity === 'error' ? 'ERROR' : 'warn ';
  console.error(`${tag}  [${i.code}] ${i.message}`);
  if (i.severity === 'error') failed = true;
}

const byType = new Map<string, number>();
for (const e of graph.edges) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
const scope = files.length > 0 ? `${selectedClusters.size} selected cluster(s)` : 'whole seed';
const scopedTopics =
  files.length > 0 ? graph.topics.filter((t) => selectedClusters.has(t.clusterId)) : graph.topics;
const unfinished = scopedTopics.filter((t) => normalized.stubs.has(t.id)).length;

console.log(
  [
    `seed: ${graph.domains.length} domains, ${graph.clusters.length} clusters, ${graph.topics.length} topics, ` +
      `${normalized.roots.size} roots`,
    `edges: ${[...byType].map(([t, n]) => `${n} ${t}`).join(', ') || 'none'}`,
    `checked: ${scope}, ${scopedTopics.length} topics, ${unfinished} unfinished`,
    failed ? 'RESULT: FAILED' : 'RESULT: OK',
  ].join('\n'),
);

if (process.argv.includes('--by-domain')) {
  const clusterDomain = new Map(graph.clusters.map((c) => [c.id, c.domainId]));
  const counts = new Map<string, number>();
  for (const t of graph.topics) {
    const d = clusterDomain.get(t.clusterId) ?? '?';
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  for (const [d, n] of counts) console.log(`  ${d}: ${n}`);
}

process.exit(failed ? 1 : 0);
