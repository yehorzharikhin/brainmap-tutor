import { compileValue, type Env } from './formula';
import type { Scene3dVisual, SceneObject } from './schema';

export type V3 = [number, number, number];
/** Row-major 3×4: rotation and translation. */
type M = [number, number, number, number, number, number, number, number, number, number, number, number];

const IDENTITY: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function mul(a: M, b: M): M {
  const o = new Array(12).fill(0) as M;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let s = c === 3 ? a[r * 4 + 3]! : 0;
      for (let k = 0; k < 3; k++) s += a[r * 4 + k]! * b[k * 4 + c]!;
      o[r * 4 + c] = s;
    }
  }
  return o;
}

export function apply(m: M, p: V3): V3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

/** Rotation about an axis by an angle in degrees (Rodrigues). */
function rotation(axis: V3, degrees: number): M {
  const len = Math.hypot(...axis) || 1;
  const [x, y, z] = axis.map((v) => v / len) as V3;
  const t = (degrees * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const k = 1 - c;
  return [x * x * k + c, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, y * y * k + c, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, z * z * k + c, 0];
}

export interface Primitive {
  id?: string;
  type: SceneObject['type'];
  /** World points: one for point / sphere / label, two for vector / segment, a ring for faces. */
  points: V3[];
  radius?: number;
  label?: string;
  style: 'ink' | 'accent' | 'pencil';
}

/** Names a scene's formulas may read: its sliders. */
export const sceneNames = (spec: Scene3dVisual) => (spec.params ?? []).map((p) => p.id);

/** Every formula in a scene, for checking before drawing. */
export function sceneValues(o: SceneObject): Array<number | string> {
  return [
    ...(o.at ?? []),
    ...(o.to ?? []),
    ...(o.points ?? []).flat(),
    ...(o.size ?? []),
    ...(o.translate ?? []),
    ...(o.rotate ? [...o.rotate.axis, o.rotate.angle] : []),
    ...(o.radius !== undefined ? [o.radius] : []),
  ];
}

/** Checks parents exist and chains end; returns the first problem in plain words. */
export function checkScene(spec: Scene3dVisual): string | null {
  const ids = new Map(spec.objects.filter((o) => o.id).map((o) => [o.id!, o]));
  for (const o of spec.objects) {
    const seen = new Set<string>();
    let cur: SceneObject | undefined = o;
    while (cur?.parent) {
      if (!ids.has(cur.parent)) return `object ${o.id ?? o.type} has an unknown parent ${cur.parent}`;
      if (seen.has(cur.parent)) return `parents of ${o.id ?? o.type} loop`;
      seen.add(cur.parent);
      cur = ids.get(cur.parent);
    }
    if ((o.type === 'vector' || o.type === 'segment') && !o.to) return `${o.type} ${o.id ?? ''} needs "to"`.replace('  ', ' ');
    if ((o.type === 'face' || o.type === 'polyline') && (o.points?.length ?? 0) < (o.type === 'face' ? 3 : 2)) return `${o.type} ${o.id ?? ''} needs more points`.replace('  ', ' ');
  }
  return null;
}

/** The scene in world space for the sliders' current values. */
export function resolveScene(spec: Scene3dVisual, env: Env): Primitive[] {
  const names = Object.keys(env);
  const num = (v: number | string | undefined, fallback = 0) => {
    if (v === undefined) return fallback;
    const n = compileValue(v, names)(env);
    return Number.isFinite(n) ? n : fallback;
  };
  const vec = (v: readonly (number | string)[] | undefined, fallback: V3 = [0, 0, 0]): V3 => (v ? [num(v[0]), num(v[1]), num(v[2])] : fallback);
  const byId = new Map(spec.objects.filter((o) => o.id).map((o) => [o.id!, o]));
  const frames = new Map<SceneObject, M>();
  const frameOf = (o: SceneObject, depth = 0): M => {
    const known = frames.get(o);
    if (known) return known;
    let own = IDENTITY;
    if (o.rotate) own = rotation(vec(o.rotate.axis, [0, 0, 1]), num(o.rotate.angle));
    if (o.translate) {
      const [x, y, z] = vec(o.translate);
      own = [own[0], own[1], own[2], x, own[4], own[5], own[6], y, own[8], own[9], own[10], z];
    }
    const parent = o.parent ? byId.get(o.parent) : undefined;
    const m = parent && depth < 20 ? mul(frameOf(parent, depth + 1), own) : own;
    frames.set(o, m);
    return m;
  };
  const out: Primitive[] = [];
  for (const o of spec.objects) {
    const m = frameOf(o);
    const style = o.style ?? 'ink';
    const at = vec(o.at);
    switch (o.type) {
      case 'point':
      case 'label':
      case 'sphere':
        out.push({ id: o.id, type: o.type, points: [apply(m, at)], radius: o.type === 'sphere' ? Math.abs(num(o.radius, 0.5)) : undefined, label: o.label, style });
        break;
      case 'vector':
      case 'segment':
        out.push({ id: o.id, type: o.type, points: [apply(m, at), apply(m, vec(o.to))], label: o.label, style });
        break;
      case 'polyline':
      case 'face':
        out.push({ id: o.id, type: o.type, points: (o.points ?? []).map((p) => apply(m, vec(p))), label: o.label, style });
        break;
      case 'box': {
        const [w, h, d] = vec(o.size, [1, 1, 1]).map((v) => Math.abs(v) / 2) as V3;
        const c = (sx: number, sy: number, sz: number) => apply(m, [at[0] + sx * w, at[1] + sy * h, at[2] + sz * d]);
        const faces: Array<[number, number, number][]> = [
          [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1]],
          [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
          [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
          [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]],
          [[-1, -1, -1], [-1, 1, -1], [-1, 1, 1], [-1, -1, 1]],
          [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]],
        ];
        faces.forEach((f, i) => out.push({ id: o.id, type: 'face', points: f.map(([x, y, z]) => c(x, y, z)), label: i === 1 ? o.label : undefined, style }));
        break;
      }
    }
  }
  return out;
}
