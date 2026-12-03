import type { MemoryLayoutVisual } from './schema';

type Layout = MemoryLayoutVisual['layouts'][number];
type Access = NonNullable<MemoryLayoutVisual['accesses']>[number];

export interface PlacedField {
  name: string;
  type?: string;
  /** Offset of the first byte, from byte 0 of the drawing. */
  offset: number;
  /** Bytes in total (size × count). */
  bytes: number;
  size: number;
  count: number;
  /** Which struct of a repeated layout (0 when not repeated). */
  element: number;
}

export interface Placement {
  fields: PlacedField[];
  /** Padding spans as [offset, bytes]. */
  padding: Array<[number, number]>;
  /** Size of one struct, with its tail padding. */
  structSize: number;
  /** Bytes drawn (structSize × repeat, or the end of the last given field). */
  total: number;
  align: number;
}

const alignUp = (n: number, a: number) => Math.ceil(n / a) * a;

/**
 * Lays a struct out the way C does (each field at the next multiple of its
 * alignment, the struct padded to its largest alignment), unless every field
 * gives its offset or the layout is packed.
 */
export function placeLayout(layout: Layout): Placement {
  const given = layout.fields.every((f) => f.offset !== undefined);
  const one: Array<Omit<PlacedField, 'element'>> = [];
  let cursor = 0;
  let maxAlign = 1;
  for (const f of layout.fields) {
    const count = f.count ?? 1;
    const align = layout.packed ? 1 : (f.align ?? Math.min(f.size, 8));
    maxAlign = Math.max(maxAlign, align);
    const offset = given ? f.offset! : alignUp(cursor, align);
    one.push({ name: f.name, type: f.type, offset, bytes: f.size * count, size: f.size, count });
    cursor = Math.max(cursor, offset + f.size * count);
  }
  const structSize = given || layout.packed ? cursor : alignUp(cursor, maxAlign);
  const repeat = layout.repeat ?? 1;
  const fields: PlacedField[] = [];
  for (let e = 0; e < repeat; e++) for (const f of one) fields.push({ ...f, offset: f.offset + e * structSize, element: e });
  const covered = new Uint8Array(structSize * repeat);
  for (const f of fields) covered.fill(1, f.offset, Math.min(f.offset + f.bytes, covered.length));
  const padding: Array<[number, number]> = [];
  if (!given) {
    for (let i = 0; i < covered.length; ) {
      if (covered[i]) {
        i++;
        continue;
      }
      const start = i;
      while (i < covered.length && !covered[i]) i++;
      padding.push([start, i - start]);
    }
  }
  return { fields, padding, structSize, total: structSize * repeat, align: maxAlign };
}

/** The bytes an access touches, as [offset, size], or null when it names nothing in this layout. */
export function accessSpan(access: Access, placement: Placement): [number, number] | null {
  if (access.offset !== undefined) return [access.offset, access.size ?? 1];
  if (!access.field) return null;
  const index = access.index ?? 0;
  const own = placement.fields.filter((f) => f.name === access.field);
  if (!own.length) return null;
  const first = own[0]!;
  // An array field takes the index itself; otherwise it picks the struct of a repeated layout.
  if (first.count > 1) return index < first.count ? [first.offset + index * first.size, access.size ?? first.size] : null;
  const f = own.find((x) => x.element === index);
  return f ? [f.offset, access.size ?? f.size] : null;
}

export interface AccessResult {
  span: [number, number] | null;
  lines: number[];
  by: string;
  hit: boolean;
  /** Another core's copy of the line was dropped by this write. */
  invalidated: string[];
  /** This core lost the line to another core's write since it last held it. */
  stolen: boolean;
}

/**
 * Runs the access sequence through one small cache per core (fully
 * associative, LRU) with write-invalidate between cores: enough to show
 * locality, padding waste and false sharing.
 */
export function simulateAccesses(spec: MemoryLayoutVisual, placement: Placement): AccessResult[] {
  const lineBytes = spec.lineBytes === 0 ? 0 : (spec.lineBytes ?? 64);
  const capacity = spec.cacheLines ?? 8;
  const caches = new Map<string, number[]>();
  const lostTo = new Map<string, Set<number>>();
  const out: AccessResult[] = [];
  for (const a of spec.accesses ?? []) {
    const by = a.by ?? 'cpu';
    const span = accessSpan(a, placement);
    const lines: number[] = [];
    if (span && lineBytes > 0) for (let l = Math.floor(span[0] / lineBytes); l <= Math.floor((span[0] + span[1] - 1) / lineBytes); l++) lines.push(l);
    const cache = caches.get(by) ?? [];
    caches.set(by, cache);
    const lost = lostTo.get(by) ?? new Set<number>();
    lostTo.set(by, lost);
    let hit = lines.length > 0;
    let stolen = false;
    for (const l of lines) {
      const at = cache.indexOf(l);
      if (at >= 0) cache.splice(at, 1);
      else {
        hit = false;
        if (lost.has(l)) stolen = true;
      }
      lost.delete(l);
      cache.push(l);
      if (cache.length > capacity) cache.shift();
    }
    const invalidated: string[] = [];
    if (a.write) {
      for (const [other, c] of caches) {
        if (other === by) continue;
        for (const l of lines) {
          const at = c.indexOf(l);
          if (at >= 0) {
            c.splice(at, 1);
            lostTo.get(other)!.add(l);
            if (!invalidated.includes(other)) invalidated.push(other);
          }
        }
      }
    }
    out.push({ span, lines, by, hit, invalidated, stolen });
  }
  return out;
}
