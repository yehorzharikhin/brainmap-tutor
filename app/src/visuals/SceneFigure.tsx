import { paramEnv, resolveScene, type Env, type Primitive, type Scene3dVisual, type V3 } from '@brain/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

const W = 640;
const H = 380;

interface Camera {
  yaw: number;
  pitch: number;
  zoom: number;
}

const rad = (d: number) => (d * Math.PI) / 180;

function basis(c: Camera) {
  const y = rad(c.yaw);
  const p = rad(c.pitch);
  return {
    right: [-Math.sin(y), Math.cos(y), 0] as V3,
    up: [-Math.sin(p) * Math.cos(y), -Math.sin(p) * Math.sin(y), Math.cos(p)] as V3,
    toward: [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), Math.sin(p)] as V3,
  };
}
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Radius of everything at the sliders' starting values, so the camera frames the scene once and holds. */
function sceneRadius(spec: Scene3dVisual): number {
  const prims = resolveScene(spec, paramEnv(spec.params));
  let r = 0;
  for (const p of prims) for (const pt of p.points) r = Math.max(r, Math.hypot(...pt) + (p.radius ?? 0));
  return Math.max(r, 1);
}

/**
 * Geometry in space, drawn with Brain's ink: points, vectors, segments,
 * faces (shaded by their angle to the light), spheres, boxes. Drag to orbit,
 * scroll to zoom; sliders move whatever the spec ties to them.
 */
export function SceneFigure({ spec, env }: { spec: Scene3dVisual; env: Env }) {
  const start: Camera = { yaw: spec.camera?.yaw ?? 35, pitch: spec.camera?.pitch ?? 22, zoom: spec.camera?.zoom ?? 1 };
  const [cam, setCam] = useState<Camera>(start);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; cam: Camera } | null>(null);
  useEffect(() => setCam(start), [spec]); // eslint-disable-line react-hooks/exhaustive-deps
  const radius = useMemo(() => sceneRadius(spec), [spec]);
  const prims = useMemo(() => resolveScene(spec, env), [spec, env]);

  const { right, up, toward } = basis(cam);
  const D = radius * 5;
  const scale = ((H * 0.4) / radius) * cam.zoom;
  const project = (p: V3) => {
    const z = dot(p, toward);
    const s = D / Math.max(D - z, D * 0.1);
    return { x: W / 2 + dot(p, right) * s * scale, y: H / 2 - dot(p, up) * s * scale, z, s };
  };
  const light = sub(toward, [0, 0, -0.6]);

  type Drawable = { z: number; node: ReactNode };
  const items: Drawable[] = [];
  const arrow = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const k = Math.min(9, len * 0.35);
    return `M${b.x - ux * k - uy * k * 0.5} ${b.y - uy * k + ux * k * 0.5} L${b.x} ${b.y} L${b.x - ux * k + uy * k * 0.5} ${b.y - uy * k - ux * k * 0.5}`;
  };

  if (spec.grid) {
    const n = Math.ceil(radius);
    for (let i = -n; i <= n; i++) {
      const a = project([i, -n, 0]);
      const b = project([i, n, 0]);
      const c = project([-n, i, 0]);
      const d = project([n, i, 0]);
      items.push({ z: -Infinity, node: <g key={`g${i}`} className="vz-grid"><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} /><line x1={c.x} y1={c.y} x2={d.x} y2={d.y} /></g> });
    }
  }
  if (spec.axes) {
    const len = radius * 1.05;
    (['x', 'y', 'z'] as const).forEach((name, i) => {
      const end: V3 = [0, 0, 0];
      end[i] = len;
      const o = project([0, 0, 0]);
      const e = project(end);
      items.push({
        z: (o.z + e.z) / 2 - radius * 3,
        node: (
          <g key={`axis-${name}`} className="vz-axis3">
            <line x1={o.x} y1={o.y} x2={e.x} y2={e.y} />
            <path d={arrow(o, e)} />
            <text x={e.x + (e.x - o.x) * 0.06} y={e.y + (e.y - o.y) * 0.06} dy="0.35em">
              {name}
            </text>
          </g>
        ),
      });
    });
  }

  prims.forEach((p: Primitive, i) => {
    const pts = p.points.map(project);
    const z = pts.reduce((s, q) => s + q.z, 0) / Math.max(1, pts.length);
    // Labels sit clear of their object: past a segment's tip along its direction, beside a sphere's outline.
    const labelAt = (() => {
      if (!pts[0]) return null;
      if ((p.type === 'vector' || p.type === 'segment') && pts[1]) {
        const dx = pts[1].x - pts[0].x;
        const dy = pts[1].y - pts[0].y;
        const len = Math.hypot(dx, dy) || 1;
        return { x: pts[1].x + (dx / len) * 12, y: pts[1].y + (dy / len) * 12, anchor: (dx < 0 ? 'end' : 'start') as 'end' | 'start' };
      }
      if (p.type === 'sphere') return { x: pts[0].x + (p.radius ?? 0.5) * pts[0].s * scale + 6, y: pts[0].y, anchor: 'start' as const };
      return { x: pts[0].x + 8, y: pts[0].y - 8, anchor: 'start' as const };
    })();
    const label = p.label && labelAt && (
      <text x={labelAt.x} y={labelAt.y} dy="0.35em" textAnchor={labelAt.anchor} className="vz-label3">
        {p.label}
      </text>
    );
    let node: ReactNode = null;
    switch (p.type) {
      case 'point':
        node = <circle cx={pts[0]!.x} cy={pts[0]!.y} r={3.6} className="vz-point3" />;
        break;
      case 'label':
        node = null;
        break;
      case 'sphere':
        node = <circle cx={pts[0]!.x} cy={pts[0]!.y} r={Math.max(2, (p.radius ?? 0.5) * pts[0]!.s * scale)} className="vz-sphere3" />;
        break;
      case 'vector':
        node = (
          <>
            <line x1={pts[0]!.x} y1={pts[0]!.y} x2={pts[1]!.x} y2={pts[1]!.y} className="vz-line3" />
            <path d={arrow(pts[0]!, pts[1]!)} className="vz-line3" />
          </>
        );
        break;
      case 'segment':
        node = (
          <>
            <line x1={pts[0]!.x} y1={pts[0]!.y} x2={pts[1]!.x} y2={pts[1]!.y} className="vz-line3" data-heavy />
            <circle cx={pts[0]!.x} cy={pts[0]!.y} r={2.6} className="vz-joint3" />
            <circle cx={pts[1]!.x} cy={pts[1]!.y} r={2.6} className="vz-joint3" />
          </>
        );
        break;
      case 'polyline':
        node = <polyline points={pts.map((q) => `${q.x},${q.y}`).join(' ')} className="vz-line3" />;
        break;
      case 'face': {
        const w = p.points;
        const n = w.length >= 3 ? cross(sub(w[1]!, w[0]!), sub(w[2]!, w[0]!)) : ([0, 0, 1] as V3);
        const nl = Math.hypot(...n) || 1;
        const ll = Math.hypot(...light) || 1;
        const lit = Math.abs(dot(n, light)) / (nl * ll);
        node = <polygon points={pts.map((q) => `${q.x},${q.y}`).join(' ')} className="vz-face3" style={{ fillOpacity: 0.05 + 0.26 * lit }} />;
        break;
      }
    }
    items.push({ z, node: <g key={i} className="vz-obj3" data-style={p.style}>{node}{label}</g> });
  });
  items.sort((a, b) => a.z - b.z);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setCam((c) => ({ ...c, zoom: Math.min(6, Math.max(0.25, c.zoom * Math.exp(-Math.sign(e.deltaY) * 0.1))) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="vz-scene">
      <svg
        ref={svg}
        className="vz-svg"
        data-interactive
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={spec.title ?? '3D scene'}
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, cam };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const d = drag.current;
          setCam({ ...d.cam, yaw: d.cam.yaw - (e.clientX - d.x) * 0.5, pitch: Math.max(-89, Math.min(89, d.cam.pitch + (e.clientY - d.y) * 0.5)) });
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => setCam(start)}
      >
        {items.map((it) => it.node)}
      </svg>
      <p className="vz-readline mono">
        <span className="vz-hint">Drag to turn, scroll to zoom, double-click to go back.</span>
      </p>
    </div>
  );
}
