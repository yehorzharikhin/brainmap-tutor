/**
 * Grass (ADR 0029): the one tiling texture of pen tufts the ground samples, rasterised once (in a worker, see
 * `tile.worker.ts`; pure, no DOM). Cells CW x CH (base texels) in staggered rows, one pen tuft in each, its root at
 * the bottom of its cell; under them a dense layer of short light strokes, so no page shows. Channels: r the tufts'
 * dark pen; g the light strokes; b the tuft's own random number (the whole cell), for sparseness and the moment it
 * grows back; a 1 - flower / 2. On a 2x screen the tile is drawn at twice the resolution (R), so the pen stays sharp.
 */

export const ROWS = 112;
export const COLS = 96;
/** A cell, in base texels (the tile is 1024 base texels across). */
export const CW = 1024 / COLS;
export const CH = 1024 / ROWS;

const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};

/** The tile at resolution R (1 or 2): N x N RGBA bytes, N = 1024 R. */
export function grassTile(R: number): Uint8ClampedArray<ArrayBuffer> {
  const N = 1024 * R;
  const D = new Uint8ClampedArray(N * N * 4);
  /**
   * A straight pen stroke, w texels wide with round ends, into channel ch (the larger coverage wins; the tile wraps).
   * With idv >= 0 it also writes idv into b where it covers well (a tuft carries its own number).
   */
  const stroke = (x0: number, y0: number, x1: number, y1: number, w: number, ch: number, idv: number) => {
    const cw = Math.max(w, 1), k = Math.min(w, 1), hw = cw / 2 + 0.5, r = hw + 0.5, in2 = Math.max(0, hw - 1) ** 2, out2 = hw * hw;
    const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
    const ya = Math.floor(Math.min(y0, y1) - r), yb = Math.ceil(Math.max(y0, y1) + r), xa = Math.floor(Math.min(x0, x1) - r), xb = Math.ceil(Math.max(x0, x1) + r);
    for (let y = ya; y <= yb; y++) {
      const py = y + 0.5 - y0, row = (y < 0 ? y + N : y >= N ? y - N : y) * N;
      for (let x = xa; x <= xb; x++) {
        const px = x + 0.5 - x0;
        let t = (px * dx + py * dy) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - t * dx, ey = py - t * dy, d2 = ex * ex + ey * ey;
        if (d2 >= out2) continue;
        const c = (d2 <= in2 ? 1 : Math.min(1, hw - Math.sqrt(d2))) * k;
        const i = (row + (x < 0 ? x + N : x >= N ? x - N : x)) * 4, v = (c * 255 + 0.5) | 0;
        if (D[i + ch]! < v) D[i + ch] = v;
        if (idv >= 0 && c > 0.3) D[i + 2] = idv;
      }
    }
  };
  /** A quadratic curve as three straight pieces. */
  const curve = (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, w: number, ch: number, idv: number) => {
    let px = x0, py = y0;
    for (let q = 1; q <= 3; q++) {
      const t = q / 3, u = 1 - t, x = u * u * x0 + 2 * t * u * cx + t * t * x1, y = u * u * y0 + 2 * t * u * cy + t * t * y1;
      stroke(px, py, x, y, w, ch, idv);
      px = x;
      py = y;
    }
  };

  const rnd = rng(20261130), id = new Uint8Array(ROWS * COLS);
  for (let k = 0; k < id.length; k++) id[k] = (rnd() * 255) | 0;
  // Each cell's number over the whole cell (a tuft then writes its own over its strokes), alpha 1: whole pixels at
  // once, a run per cell (little-endian RGBA: alpha in the top byte, b in the third).
  const U = new Uint32Array(D.buffer), cwT = CW * R;
  for (let y = 0; y < N; y++) {
    const j = Math.floor(y / (CH * R)) % ROWS, shift = j % 2 ? cwT / 2 : 0, row = j * COLS;
    for (let i = -1; i <= COLS; i++) {
      const xa = Math.max(0, Math.round(i * cwT + shift)), xb = Math.min(N, Math.round((i + 1) * cwT + shift));
      if (xb > xa) U.fill((0xff000000 | (id[row + ((i + COLS) % COLS)]! << 16)) >>> 0, y * N + xa, y * N + xb);
    }
  }
  // The light under-layer: short strokes leaning with the grass, everywhere.
  for (let k = 0, n = (N * N) / (28 * R * R); k < n; k++) {
    const x = rnd() * N, y = rnd() * N, a = (rnd() - 0.5) * 1.0, L = (2.4 + rnd() * 2.8) * R;
    stroke(x, y, x + Math.sin(a) * L, y - Math.cos(a) * L, 0.95 * R, 1, -1);
  }
  // The tufts: two to five pen blades from one root, bowed outwards, the middle ones the tallest; roots jittered well
  // across their cell (and a little up), so no row or column shows.
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) {
      const k = j * COLS + i, x0 = (i * CW + (j % 2 ? CW / 2 : 0)) * R, y0 = j * CH * R;
      const L = (5.4 + rnd() * 3.4) * R, tilt = (rnd() - 0.5) * 0.4, spread = 0.75 + rnd() * 0.55;
      const bx = x0 + (CW / 2 + (rnd() - 0.5) * CW * 0.85) * R, by = y0 + (CH - 0.8 - rnd() * 1.3) * R;
      const nb = rnd(), blades = nb < 0.12 ? [-1, 1] : nb < 0.55 ? [-1, 0, 1] : nb < 0.9 ? [-1, -0.35, 0.35, 1] : [-1, -0.5, 0, 0.5, 1];
      for (const s of blades) {
        const a = s * (0.38 + rnd() * 0.2) * spread + tilt, len = L * (Math.abs(s) > 0.6 ? 0.68 + rnd() * 0.2 : 0.9 + rnd() * 0.1), sx = bx + s * 0.6 * R;
        curve(sx, by, sx + Math.sin(a) * len * 0.3 + s * 0.8 * R, by - Math.cos(a) * len * 0.62, sx + Math.sin(a) * len, by - Math.cos(a) * len, 1.1 * R, 0, id[k]!);
      }
      // A white flower on a few: a small pale oval at the top of the middle blade (the shader shows them only inside
      // the drifting bloom patches, so there are more here than ever show at once). Picked by a hash of the cell
      // rather than the next draw, which runs in faint diagonal lines.
      rnd();
      let hc = Math.imul(i * 374761393 + j * 668265263, 1274126177) >>> 0;
      hc = Math.imul(hc ^ (hc >>> 13), 1274126177) >>> 0;
      if (((hc ^ (hc >>> 16)) >>> 0) / 4294967296 < 0.08) {
        const hx = bx + tilt * L, hy = by - L * 0.98;
        for (let y = Math.floor(hy - 3 * R); y <= hy + 3 * R; y++)
          for (let x = Math.floor(hx - 3 * R); x <= hx + 3 * R; x++) {
            const d = Math.hypot(x + 0.5 - hx, (y + 0.5 - hy) / 1.4) / R, cov = Math.max(0, Math.min(1, 1.9 - d));
            const p = ((((y % N) + N) % N) * N + (((x % N) + N) % N)) * 4 + 3;
            D[p] = Math.min(D[p]!, Math.round(255 * (1 - cov / 2)));
          }
      }
    }
  return D;
}
