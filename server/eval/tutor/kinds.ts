/**
 * S-298: does the real tutor write valid specs for each visual kind? For each
 * case (a kind, a topic, a learner's request) a fresh Learn thread starts and
 * the request is sent; the raw reply (before the app's repair) is checked:
 * the kind is there, and every spec parses.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/kinds.ts [--kinds concept-map,contrast] [--modes balanced,max]
 *
 * Writes `results/kinds-<date>.json` and prints a table.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVisual } from '@brain/core';
import { buildServer } from '../../src';
import { claudeCodeProvider } from '../../src/ai/providers/claude-code';
import { probeProvider } from './probe';
import { pool } from './helpers';

const CASES: { kind: string; topicId: string; ask: string }[] = [
  { kind: 'concept-map', topicId: 'conditional-probability-bayes', ask: 'Before we go on, can you show me the big picture of this whole topic as a map?' },
  { kind: 'concept-map', topicId: 'virtual-memory', ask: 'I am lost in the details. Show me how all of this fits together, as one map.' },
  { kind: 'contrast', topicId: 'conditional-probability-bayes', ask: 'I keep mixing up P(A|B) and P(B|A). Can you show them side by side?' },
  { kind: 'contrast', topicId: 'udp-tcp-basics', ask: 'What exactly is the difference between TCP and UDP? Put them side by side for me.' },
  { kind: 'derivation', topicId: 'gradient-descent', ask: 'Can you derive the gradient descent update for least squares, step by step?' },
  { kind: 'derivation', topicId: 'conditional-probability-bayes', ask: 'Derive Bayes\' rule from the definition of conditional probability, one line at a time.' },
  { kind: 'computation-graph', topicId: 'gradient-descent', ask: 'Can you show me how backpropagation computes the gradient for a single neuron, as a graph I can step through?' },
  { kind: 'computation-graph', topicId: 'attention-mechanism', ask: 'Show me the chain rule through a small calculation, as a circuit with values going forward and gradients coming back.' },
  { kind: 'transform', topicId: 'eigenvalues-eigenvectors', ask: 'Can you show me what this matrix does to the plane, and which directions stay put?' },
  { kind: 'transform', topicId: 'vectors-matrices', ask: 'Show me a rotation matrix acting on the grid, and what the determinant means as area.' },
  { kind: 'distribution-lab', topicId: 'hypothesis-testing', ask: 'Show me the central limit theorem: let me draw samples and watch the means.' },
  { kind: 'distribution-lab', topicId: 'conditional-probability-bayes', ask: 'Show me a test with a 1% base rate as a picture of 1000 people: how many positives really have it?' },
  { kind: 'matrix-view', topicId: 'attention-mechanism', ask: 'Show me the attention weights as a matrix: the scores, then the softmax by row.' },
  { kind: 'matrix-view', topicId: 'vectors-matrices', ask: 'Show me how a matrix product is computed, cell by cell.' },
  { kind: 'phasor', topicId: 'fourier-series', ask: 'Show me how circles add up to a square wave.' },
  { kind: 'phasor', topicId: 'oscillations-waves', ask: 'Show me two oscillations with a phase difference as rotating arrows, and their sum.' },
];

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const kinds = opt('--kinds')?.split(',');
const modes = opt('--modes')?.split(',') ?? ['balanced'];
const repoRoot = join(import.meta.dirname, '..', '..', '..');

async function run(c: (typeof CASES)[number], mode: string) {
  const dir = mkdtempSync(join(tmpdir(), 'brain-kinds-'));
  const probe = probeProvider(claudeCodeProvider({ workDir: join(dir, 'cc'), repoRoot, brainUrl: () => 'http://127.0.0.1:9', toolNames: [] }), `kinds-${Date.now()}`);
  const server = await buildServer({ demo: true, dbPath: join(dir, 'brain.db'), vaultDir: join(dir, 'vault'), providers: [probe] });
  try {
    await server.app.inject({ method: 'PUT', url: '/api/ai/settings', payload: { provider: probe.id, models: { [probe.id]: { strong: 'sonnet', light: 'sonnet' } } } });
    await server.app.inject({ method: 'PUT', url: '/api/app-settings', payload: { learningMode: mode } });
    const { id } = (await server.app.inject({ method: 'POST', url: '/api/threads', payload: { topicId: c.topicId } })).json() as { id: string };
    await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { mode: 'learn' } });
    const before = probe.calls.length;
    await server.app.inject({ method: 'POST', url: `/api/threads/${id}/turn`, payload: { text: c.ask } });
    const raw = probe.calls.slice(before).find((x) => x.thread)?.text ?? '';
    const specs = [...raw.matchAll(/```visual[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());
    const parsed = specs.map((s) => parseVisual(s));
    const drawn = parsed.flatMap((p) => (p.ok ? [p.spec.kind] : []));
    return { ...c, mode, visuals: specs.length, kinds: drawn, hasKind: drawn.includes(c.kind as never), invalid: parsed.filter((p) => !p.ok).map((p) => (p as { error: string }).error), specs };
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const cases = CASES.filter((c) => !kinds || kinds.includes(c.kind));
const results = await pool(
  cases.flatMap((c) => modes.map((m) => [c, m] as const)),
  4,
  ([c, m]) => run(c, m),
);
for (const r of results) console.log(`${r.mode.padEnd(9)} ${r.kind.padEnd(12)} ${r.topicId.padEnd(30)} ${r.hasKind ? 'drawn' : 'MISSING'} · ${r.visuals} visual(s) [${r.kinds.join(', ')}]${r.invalid.length ? ` · INVALID: ${r.invalid.join(' | ')}` : ''}`);
mkdirSync(join(import.meta.dirname, 'results'), { recursive: true });
writeFileSync(join(import.meta.dirname, 'results', `kinds-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(results, null, 1));
process.exit(0);
