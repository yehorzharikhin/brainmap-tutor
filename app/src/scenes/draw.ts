import type { BackdropView } from './types';

/** ADR 0029: drawing helpers a scene may import (also on `SceneApi`). Each draws from a cached sprite: no `ctx.filter`, no big paths. */

/**
 * A soft shadow without a canvas filter in the frame (a `ctx.filter = 'blur()'` whose size changes makes the browser
 * build new blur kernels and stall): the shape is blurred once per quarter-pixel of blur on the CPU and stamped.
 */
const shadowSprites = new Map<string, { c: HTMLCanvasElement; half: number }>();
export function softShadow(ctx: CanvasRenderingContext2D, shape: Array<[number, number]>, x: number, y: number, angle: number, scale: number, blurPx: number, alpha: number): void {
  if (alpha <= 0.002) return;
  const b = Math.max(0.25, Math.round((blurPx / scale) * 4) / 4);
  const key = shape.map((p) => p.join(',')).join(';') + '|' + b;
  let sp = shadowSprites.get(key);
  if (!sp) {
    let r = 0;
    for (const [u, v] of shape) r = Math.max(r, Math.abs(u), Math.abs(v));
    const k = 2, half = Math.ceil(r + b * 3 + 2), c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true })!;
    c.width = c.height = half * 2 * k;
    g.setTransform(k, 0, 0, k, half * k, half * k);
    g.fillStyle = '#000';
    g.beginPath();
    shape.forEach(([u, v], i) => (i ? g.lineTo(u, v) : g.moveTo(u, v)));
    g.closePath();
    g.fill();
    const W = c.width, img = g.getImageData(0, 0, W, W), A = new Float32Array(W * W), T = new Float32Array(W * W);
    for (let i = 0; i < W * W; i++) A[i] = img.data[i * 4 + 3]!;
    // Three box blurs approximate a Gaussian of sigma b * k.
    const w = Math.max(1, Math.round(Math.sqrt((12 * (b * k) ** 2) / 3 + 1))), h2 = w >> 1;
    const pass = (src: Float32Array, dst: Float32Array, stride: number, step: number) => {
      for (let line = 0; line < W; line++) {
        const o = line * stride;
        let acc = 0;
        for (let i = -h2; i <= h2; i++) if (i >= 0 && i < W) acc += src[o + i * step]!;
        for (let i = 0; i < W; i++) {
          dst[o + i * step] = acc / (2 * h2 + 1);
          const add = i + h2 + 1, sub = i - h2;
          if (add < W) acc += src[o + add * step]!;
          if (sub >= 0) acc -= src[o + sub * step]!;
        }
      }
    };
    for (let n = 0; n < 3; n++) { pass(A, T, W, 1); pass(T, A, 1, W); }
    for (let i = 0; i < W * W; i++) img.data[i * 4 + 3] = A[i]!;
    g.putImageData(img, 0, 0);
    sp = { c, half };
    if (shadowSprites.size > 200) shadowSprites.clear();
    shadowSprites.set(key, sp);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ctx.drawImage(sp.c, -sp.half, -sp.half, sp.half * 2, sp.half * 2);
  ctx.restore();
}

/** Soft washes under the names (from `drawBackdrop`): each box grown by `pad` and feathered, one cached sprite per size. */
const washSprites = new Map<string, HTMLCanvasElement>();
export function washLabels(ctx: CanvasRenderingContext2D, view: BackdropView, color: string, alpha: number, opts: { pad?: number; feather?: number; kinds?: string[] } = {}): void {
  const pad = opts.pad ?? 4, F = opts.feather ?? 9, kinds = opts.kinds;
  const n = parseInt(color.replace('#', ''), 16) || 0, rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  // The names keep their size on screen as the map zooms, so their washes are drawn in CSS px, not the scene's pixels.
  const z = view.zoom ?? 1, css = (v: number) => Math.round(v * z * 100) / 100;
  ctx.save();
  if (z !== 1) {
    const m = ctx.getTransform();
    ctx.setTransform(m.a / z, m.b / z, m.c / z, m.d / z, m.e, m.f);
  }
  for (const label of view.labels) {
    if (kinds && !kinds.includes(label.kind)) continue;
    const l = { x: css(label.x), y: css(label.y), w: css(label.w), h: css(label.h) };
    const w = Math.ceil((l.w + 2 * pad) / 8) * 8, h = Math.ceil(l.h + 2 * pad), key = `${color}|${w}|${h}|${F}`;
    let sp = washSprites.get(key);
    if (!sp) {
      const W = w + 2 * F, H = h + 2 * F, c = document.createElement('canvas'), g = c.getContext('2d')!;
      c.width = W;
      c.height = H;
      const img = g.createImageData(W, H), R = Math.min(h / 2, 7);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const dx = Math.max(0, Math.abs(x + 0.5 - W / 2) - (w / 2 - R)), dy = Math.max(0, Math.abs(y + 0.5 - H / 2) - (h / 2 - R));
          const d = Math.max(0, Math.hypot(dx, dy) - R) / F, k = Math.max(0, 1 - d), i = (y * W + x) * 4;
          img.data[i] = rgb[0]!;
          img.data[i + 1] = rgb[1]!;
          img.data[i + 2] = rgb[2]!;
          img.data[i + 3] = Math.round(255 * k * k * (3 - 2 * k));
        }
      g.putImageData(img, 0, 0);
      sp = c;
      if (washSprites.size > 300) washSprites.clear();
      washSprites.set(key, sp);
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(sp, l.x - sp.width / 2, l.y - sp.height / 2);
  }
  ctx.restore();
}
