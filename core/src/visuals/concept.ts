import type { ConceptMapVisual, DerivationVisual } from './schema';

/**
 * Visuals III (8C, S-298): the logic the concept map and the derivation share
 * between the checks and the app's renderers.
 */

/** Each node's depth below the root (1 for the root's children); throws on an unknown parent or a cycle. */
export function conceptDepths(spec: Pick<ConceptMapVisual, 'nodes'>): Map<string, number> {
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  if (byId.size !== spec.nodes.length) throw new Error('two nodes share an id');
  if (byId.has('root')) throw new Error('"root" is the root\'s own name; give the node another id');
  const depth = new Map<string, number>();
  for (const node of spec.nodes) {
    let d = 0;
    let at: string = node.id;
    const seen = new Set<string>();
    while (at !== 'root') {
      if (seen.has(at)) throw new Error(`the parents of ${node.id} go round in a circle`);
      seen.add(at);
      const n = byId.get(at);
      if (!n) throw new Error(`${node.id} has an unknown parent ${at}`);
      at = n.parent;
      d++;
    }
    depth.set(node.id, d);
  }
  return depth;
}

/** The deepest level below the root. */
export const conceptLevels = (spec: Pick<ConceptMapVisual, 'nodes'>) => Math.max(0, ...conceptDepths(spec).values());

/** The ids on the way from the root to `id` (both ends included, the root as "root"). */
export function conceptPath(spec: Pick<ConceptMapVisual, 'nodes'>, id: string | undefined): string[] {
  if (!id) return [];
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const path: string[] = [];
  let at: string | undefined = id;
  while (at && at !== 'root' && !path.includes(at)) {
    path.push(at);
    at = byId.get(at)?.parent;
  }
  return ['root', ...path.reverse()];
}

export function checkConceptMap(spec: ConceptMapVisual): void {
  const depth = conceptDepths(spec);
  const ids = new Set(depth.keys());
  if (Math.max(...depth.values()) > 4) throw new Error('a concept map goes at most four levels below its root');
  for (const id of [spec.here, ...(spec.done ?? [])]) if (id && id !== 'root' && !ids.has(id)) throw new Error(`"${id}" is not a node of the map`);
  for (const l of spec.links ?? []) if (!ids.has(l.from) || !ids.has(l.to)) throw new Error(`the link ${l.from}→${l.to} names an unknown node`);
}

/** The highlight keys a derivation line uses: \hl{a}{…}. */
const HL = /\\hl\{([^}]*)\}/g;

export function derivationKeys(tex: string): string[] {
  return [...tex.matchAll(HL)].map((m) => m[1]!.trim());
}

export function checkDerivation(spec: DerivationVisual): void {
  spec.steps.forEach((s, i) => {
    const bad = derivationKeys(s.tex).find((k) => !/^[a-d]$/.test(k));
    if (bad !== undefined) throw new Error(`line ${i + 1}: \\hl takes a key from a to d, not "${bad}"`);
    if (s.ask && s.ask.answer >= s.ask.choices.length) throw new Error(`line ${i + 1}: the answer is not one of the choices`);
  });
}
