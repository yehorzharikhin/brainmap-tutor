/**
 * The sketchbook paper of Warm light (and of its twin, Paper): a fine tooth and a few fibres, no squares, no
 * motion (S-270, ADR 0029). One tiling noise, made once, serves both the page's background (a CSS tile set as
 * `--paper-grain` on <html>) and the Paper scene's ground shader (`noiseTex()`), so the two papers match.
 * Loaded only while the chart palette is light.
 */

const N = 256;
let noise: Uint8Array | null = null;

/** Park-Miller, so the paper is the same on every load. */
const lehmer = (seed: number) => {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
};

/**
 * The tiling noise, 256 px RGBA: r fine (3 px), g medium (16 px), b paper fibres, a white. The design
 * prototypes' texture, unchanged.
 */
export function paperNoise(): Uint8Array {
  if (noise) return noise;
  const data = new Uint8Array(N * N * 4);
  const lattice = (g: number, seed: number) => {
    const a = new Float32Array(g * g);
    const r = lehmer(seed);
    for (let i = 0; i < a.length; i++) a[i] = r();
    return a;
  };
  const value = (a: Float32Array, g: number, x: number, y: number) => {
    const fx = (x / N) * g, fy = (y / N) * g, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    const at = (p: number, q: number) => a[((q + g) % g) * g + ((p + g) % g)]!;
    return (at(i, j) * (1 - su) + at(i + 1, j) * su) * (1 - sv) + (at(i, j + 1) * (1 - su) + at(i + 1, j + 1) * su) * sv;
  };
  const fine = lattice(85, 7), mid = lattice(16, 11);
  // Fibres: short, slightly curved strokes, wrapped so the tile repeats.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = N;
  const f = canvas.getContext('2d', { willReadFrequently: true })!;
  const rnd = lehmer(3);
  f.lineCap = 'round';
  for (let k = 0; k < 140; k++) {
    const x = rnd() * N, y = rnd() * N, a = rnd() * Math.PI * 2, len = 6 + rnd() * 22, bend = (rnd() - 0.5) * 8;
    f.strokeStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
    f.lineWidth = 0.6 + rnd() * 0.7;
    for (const ox of [-N, 0, N])
      for (const oy of [-N, 0, N]) {
        f.beginPath();
        f.moveTo(x + ox, y + oy);
        f.quadraticCurveTo(x + ox + (Math.cos(a) * len) / 2 - Math.sin(a) * bend, y + oy + (Math.sin(a) * len) / 2 + Math.cos(a) * bend, x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len);
        f.stroke();
      }
  }
  const fib = f.getImageData(0, 0, N, N).data;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      data[i] = value(fine, 85, x, y) * 255;
      data[i + 1] = value(mid, 16, x, y) * 255;
      data[i + 2] = fib[i + 3]!;
      data[i + 3] = rnd() * 255;
    }
  return (noise = data);
}

let tile: { bg: string; url: string } | null = null;

/**
 * Sets `--paper-grain` on <html>: the paper's tooth and fibres over the current `--bg`, as the Paper ground draws
 * its open paper (a few percent of light either way, so text keeps its contrast).
 */
export function applyGrain(): void {
  const root = document.documentElement;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (tile?.bg === bg) {
    root.style.setProperty('--paper-grain', `url(${tile.url})`);
    return;
  }
  const n = parseInt(bg.replace('#', ''), 16);
  if (!Number.isFinite(n)) return;
  const base = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const data = paperNoise();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = N;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(N, N);
  for (let i = 0; i < N * N * 4; i += 4) {
    const k = 1 + (data[i]! / 255 - 0.5) * 0.035 + (data[i + 1]! / 255 - 0.5) * 0.008;
    const fibre = (data[i + 2]! / 255) * 0.016 * 255;
    for (let c = 0; c < 3; c++) img.data[i + c] = Math.max(0, Math.min(255, Math.round(base[c]! * k + fibre)));
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) return;
    if (tile) URL.revokeObjectURL(tile.url);
    tile = { bg, url: URL.createObjectURL(blob) };
    // The theme may have changed while the tile was encoded.
    if (getComputedStyle(root).getPropertyValue('--bg').trim() === bg) root.style.setProperty('--paper-grain', `url(${tile.url})`);
  });
}
