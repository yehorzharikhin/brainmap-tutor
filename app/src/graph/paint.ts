import type { Ghost } from '../lib/mapedit';
import type { Lens } from '../lib/store';
import { withAlpha, type Palette } from '../lib/theme';
import { domainBounds, type GNode, type GraphModel, type GRegion } from './model';
import { CELL, GlRelief, GROUND_LEVEL, HeightField, PENCIL_KNOWN, LEVELS, levelFade, lineGap, reliefStats, type Cells, type GroundScene, type Sync, type SyncOptions } from './relief';

export { trust } from './relief';

/**
 * Semantic zoom. Far out the map is an atlas: domains and clusters, each
 * cluster a region lit by how well it is known. Closer in, regions recede and
 * individual topics take over. `detail` blends between the two, 0..1.
 */
export const detailAt = (scale: number): number => Math.max(0, Math.min(1, (scale - 0.26) / 0.2));

export interface Frame {
  palette: Palette;
  lens: Lens;
  fog: boolean;
  /** Screen px per map unit. */
  scale: number;
  /** 0 = atlas, 1 = topics. */
  detail: number;
  /** Map coordinates of the screen's top-left corner. */
  origin: { x: number; y: number };
  width: number;
  height: number;
  /** Seconds, for the frontier pulse. */
  time: number;
  reducedMotion: boolean;
  hoverId: string | null;
  selectedId: string | null;
  /** When set, everything outside this set is dimmed: the topic in focus and its drawn neighbours. */
  focus: Set<string> | null;
  /** The lines drawn for the topic in focus: what it builds on and what it opens, already capped. */
  routes: Routes | null;
  /** Clusters in view focus after clicking a domain or cluster name; everything else is veiled. */
  scope: Set<string> | null;
  /** A25, the Course view: only these topics stay lit inside the focused clusters. */
  scopeTopics: Set<string> | null;
  /** Topics pointed out for a moment (a course or an exam under the pointer): each carries a ring. */
  lit: Set<string> | null;
  /** The lit set is only being pointed at (S-211): everything else dims a little instead of stepping far back. */
  quietLit?: boolean;
  /** S-243: an exam pointed at: its topics' marks are stronger (a wider halo and an accent ring). */
  litStrong?: boolean;
  /** A course topic pointed at in the course card: its mark pulses (S-181). */
  pointed: string | null;
  /** The key is open in the bottom-left corner: no name goes under it. */
  keyOpen: boolean;
  /** Screen boxes of the panels open over the map (the course card, Where to start, a draft): no name goes under them. */
  panels: Box[];
  /** How visible topics outside the focus stay, 0..1. */
  focusDim: number;
  /** Topics whose names are always drawn. */
  named: Set<string> | null;
  /** Prerequisites of the topic in focus that are not met yet. */
  missing: Set<string> | null;
  /** Region or domain whose name is under the pointer, or which is being dragged. */
  activeGroup: string | null;
  /** Region the pointer is inside. */
  hoverRegion: string | null;
  /** Visible map rectangle, used to skip work off-screen. */
  view: { x0: number; y0: number; x1: number; y1: number };
  glow: HTMLCanvasElement;
  /** S-252: the canvas under the map that the GPU draws the relief on; without it (or without WebGL2) the relief is drawn in 2D. */
  reliefCanvas?: HTMLCanvasElement | null;
  /** Device pixels per CSS pixel. */
  dpr: number;
  /** A proposed map change being previewed: new parts are drawn as ghosts in the accent colour. */
  ghost: Ghost | null;
  /** ADR 0029: the animated scene drawn on the map, if one runs (its ground, the points' look, the names' halo). */
  scene?: FrameScene | null;
}

/**
 * ADR 0029: how a scene draws a topic's point and the thin halo under it (so no dot blends into the ground), in
 * map units; false when it cannot this frame (the app then draws both itself).
 */
export interface PointLook {
  readonly halo: string;
  point(ctx: CanvasRenderingContext2D, id: string, kind: 'speck' | 'ring' | 'dot', x: number, y: number, r: number, alpha: number, color: string, lineWidth: number, haloR: number, haloAlpha: number, scale: number, dpr: number): boolean;
}

/** What paint.ts needs of a running scene (`scenes/runtime.ts`). */
export interface FrameScene {
  readonly ground: GroundScene;
  readonly look: PointLook;
  /** The names' halo; null for none. */
  readonly halo: string | null;
  /** No GPU, or it failed: the scene steps aside and the still twin is drawn. */
  fail(): void;
}

/** Direct neighbours of one topic, as drawn: `before` builds into it, `after` is opened by it. */
export interface Routes {
  id: string;
  before: string[];
  after: string[];
  /** How many of each exist in all, so the tooltip can say what was left out. */
  beforeTotal: number;
  afterTotal: number;
}

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A soft radial sprite, drawn under frontier nodes. Rebuilt when the accent changes. */
export function makeGlow(color: string): HTMLCanvasElement {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, withAlpha(color, 0.75));
  gradient.addColorStop(0.3, withAlpha(color, 0.3));
  gradient.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

/** How strongly a node shows under the current lens and focus, 0..1. */
export function emphasis(node: GNode, f: Frame): number {
  // S-181: around a course the rest goes much quieter, so its own topics stand out.
  const outside = (f.scope && !f.scope.has(node.clusterId)) || (f.scopeTopics && !f.scopeTopics.has(node.id)) ? (f.quietLit ? 0.5 : f.scopeTopics ? 0.07 : 0.18) : 1;
  return outside * lensEmphasis(node, f);
}

function lensEmphasis(node: GNode, f: Frame): number {
  if (f.focus) return f.focus.has(node.id) ? 1 : f.focusDim;
  if (node.id === f.selectedId) return 1;
  // S-187: each view lights only its answer: the few best next steps, or the few basics that hold you back.
  if (f.lens === 'frontier') return node.pick !== null ? 1 : 0.13;
  if (f.lens === 'foundations') return node.basisDepth !== null ? (LAYER_EMPHASIS[node.basisDepth] ?? 0.13) * (node.basisDepth > 0 && !node.basisWeak ? 0.8 : 1) : 0.13;
  return 1;
}

/** S-225: how strongly each Foundations layer shows: the basics in full, what lies under them quieter the deeper it is. */
const LAYER_EMPHASIS = [1, 0.65, 0.45, 0.3];
/** S-225: the zoom from which each deeper layer is named (screen px per map unit); the basics are named at every zoom. */
const LAYER_NAMED_AT = [0, 0.75, 1.05, 1.4];

/**
 * S-225: in Foundations, a faint line from each deeper layer's topic to the one it holds up, so the
 * layers read as roots under the basics. Not while a topic is in focus: its own lines say more.
 */
export function paintFoundationLines(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  if (f.lens !== 'foundations' || f.focus || (f.scopeTopics && f.scopeTopics.size > 0)) return;
  ctx.lineWidth = 0.8 / f.scale;
  ctx.strokeStyle = f.palette.accent;
  for (const node of model.nodes) {
    if (!node.basisDepth || !node.basisFor) continue;
    const up = model.byId.get(node.basisFor);
    if (!up) continue;
    const x0 = node.x ?? 0, y0 = node.y ?? 0, x1 = up.x ?? 0, y1 = up.y ?? 0;
    if (Math.max(x0, x1) < f.view.x0 || Math.min(x0, x1) > f.view.x1 || Math.max(y0, y1) < f.view.y0 || Math.min(y0, y1) > f.view.y1) continue;
    const d = Math.hypot(x1 - x0, y1 - y0);
    if (d < 1e-3) continue;
    // Clear of both points, like a topic's own lines.
    const gap = Math.min(d / 3, 5 / f.scale);
    const ux = (x1 - x0) / d, uy = (y1 - y0) / d;
    const outside = f.scope && (!f.scope.has(node.clusterId) || !f.scope.has(up.clusterId)) ? 0.3 : 1;
    ctx.globalAlpha = (0.42 * (LAYER_EMPHASIS[node.basisDepth] ?? 0.3)) * outside;
    ctx.beginPath();
    ctx.moveTo(x0 + ux * gap, y0 + uy * gap);
    ctx.lineTo(x1 - ux * gap, y1 - uy * gap);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** The drawn relief is kept in square tiles of this many device pixels (the 2D fallback). */
const TILE = 512;

interface Tile {
  canvas: HTMLCanvasElement;
  tx: number;
  ty: number;
}

/** The GPU's moves follow every change; the 2D fallback lets slow drifts and big crowds catch up. */
const GPU_SYNC: SyncOptions = { slack: () => 0.01, cap: Infinity, massMs: 0 };
const syncFor2d = (scale: number): SyncOptions => {
  // Less than about two screen pixels of movement is not worth redrawing for; a topic that holds nothing only shifts the faint outline, which can lag a little.
  const visible = Math.min(6, Math.max(1.2, 2 / scale));
  return { slack: (holds) => (holds ? visible : 7), cap: 28, massMs: 200 };
};

/**
 * The relief traced on the CPU, where WebGL2 is missing (ADR 0005). The lines are kept the way maps
 * keep theirs, in small square tiles at the current zoom: a moving topic redraws a patch of the one
 * or two tiles under it. A small picture of the whole map stands in while zooming and wherever a
 * tile is not drawn yet. Zoomed in, the few cells in view are traced straight from the field.
 */
class Relief2d {
  private field!: HeightField;
  private glow: HTMLCanvasElement | null = null;
  private glowImage: ImageData | null = null;
  private tiles = new Map<string, Tile>();
  private spare: HTMLCanvasElement[] = [];
  /** Device pixels per map unit, and screen pixels per map unit, that the tiles were drawn at. */
  private tilePx = 0;
  private tileScale = 1;
  private base: HTMLCanvasElement | null = null;
  private basePx = 1;
  private baseStale = false;
  private tone = '';
  private lastView = '';
  private movedAt = 0;
  private changedAt = 0;
  private liveKey = '';
  private liveLines: ReturnType<Relief2d['lines']> = [];

  private paintGlow(f: Frame, i0: number, j0: number, i1: number, j1: number): void {
    const img = this.glowImage!;
    const { cols, land } = this.field;
    const n = parseInt(f.palette.contour.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const cap = f.palette.name === 'dark' ? 46 : 42;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = (j * cols + i) * 4;
        img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b;
        img.data[k + 3] = Math.min(cap, Math.max(0, land[j * cols + i]! - 0.05) * 30);
      }
    }
    this.glow!.getContext('2d')!.putImageData(img, 0, 0, i0, j0, i1 - i0 + 1, j1 - j0 + 1);
  }

  /**
   * The contour of a field inside a block of cells, as loose segments: quick, for redrawing a patch.
   * With `crowd` set, the line is left out wherever the ground is so steep that it would come closer
   * than `crowd.gap` map units to the line below it (`crowd.step` height away). Maps thin their
   * contours on cliffs the same way. With `coast` set (the pencil outline), the line is left out
   * where known ground reaches it: the coastline already runs there.
   */
  private segments(source: Float32Array, level: number, i0: number, j0: number, i1: number, j1: number, crowd?: { step: number; gap: number }, coast?: number, known = 0): Path2D {
    const path = new Path2D();
    const { cols, gx, gy, land } = this.field;
    // The line is dropped where |gradient| > step / gap.
    const steep = crowd ? ((crowd.step / crowd.gap) * 2 * CELL) ** 2 : Infinity;
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const p = j * cols + i, q = (j + 1) * cols + i;
        const a = source[p]! - known * land[p]!, b = source[p + 1]! - known * land[p + 1]!;
        const c = source[q + 1]! - known * land[q + 1]!, d = source[q]! - known * land[q]!;
        const code = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
        if (code === 0 || code === 15) continue;
        // Twice the gradient, times the cell size, squared: compared without a square root.
        if (steep !== Infinity && (b - a + c - d) ** 2 + (d - a + c - b) ** 2 > steep) continue;
        if (coast !== undefined && land[j * cols + i]! + land[(j + 1) * cols + i + 1]! > coast) continue;
        const x = gx + i * CELL, y = gy + j * CELL;
        const tx = x + ((level - a) / (b - a)) * CELL, ry = y + ((level - b) / (c - b)) * CELL;
        const bx = x + ((level - d) / (c - d)) * CELL, ly = y + ((level - a) / (d - a)) * CELL;
        switch (code) {
          case 1: case 14: path.moveTo(x, ly); path.lineTo(bx, y + CELL); break;
          case 2: case 13: path.moveTo(bx, y + CELL); path.lineTo(x + CELL, ry); break;
          case 3: case 12: path.moveTo(x, ly); path.lineTo(x + CELL, ry); break;
          case 4: case 11: path.moveTo(tx, y); path.lineTo(x + CELL, ry); break;
          case 6: case 9: path.moveTo(tx, y); path.lineTo(bx, y + CELL); break;
          case 7: case 8: path.moveTo(x, ly); path.lineTo(tx, y); break;
          case 5: path.moveTo(x, ly); path.lineTo(tx, y); path.moveTo(bx, y + CELL); path.lineTo(x + CELL, ry); break;
          default: path.moveTo(x, ly); path.lineTo(bx, y + CELL); path.moveTo(tx, y); path.lineTo(x + CELL, ry);
        }
      }
    }
    return path;
  }

  /** The glow of known ground. It is one small image, so it is simply drawn afresh every frame. */
  private inkGlow(ctx: CanvasRenderingContext2D): void {
    const box = this.field.box;
    ctx.imageSmoothingEnabled = true;
    // Plain bilinear scaling: the field is smooth already, and the finer filters redo their work on every change.
    ctx.imageSmoothingQuality = 'low';
    // The image has one pixel per grid point, so it is laid half a cell wider on each side.
    ctx.drawImage(this.glow!, box.x - CELL / 2, box.y - CELL / 2, box.w + CELL, box.h + CELL);
  }

  /** The lines of a block of cells, as seen at `scale` screen pixels per map unit: the pencil outline of unlearned ground and the contours of the land. */
  private lines(f: Frame, scale: number, i0: number, j0: number, i1: number, j1: number): Array<{ path: Path2D; alpha: number; width: number; pencil: boolean }> {
    const dark = f.palette.name === 'dark';
    const { land, dens } = this.field;
    // The pencil gives way where the land is about half way to its coastline (two corners summed).
    const out = [{ path: this.segments(dens, GROUND_LEVEL, i0, j0, i1, j1, undefined, LEVELS[0]!, PENCIL_KNOWN), alpha: dark ? 0.2 : 0.34, width: 0.7, pencil: true }];
    const gap = lineGap(scale);
    LEVELS.forEach((level, i) => {
      const alpha = (dark ? 0.44 : 0.5) * levelFade(i, scale);
      if (alpha < 0.02) return;
      // The coastline is always whole; higher lines give way where they would crowd the line below.
      const crowd = i === 0 ? undefined : { step: level - LEVELS[i - 1]!, gap };
      out.push({ path: this.segments(land, level, i0, j0, i1, j1, crowd), alpha, width: 0.9, pencil: false });
    });
    return out;
  }

  private strokeLines(ctx: CanvasRenderingContext2D, f: Frame, unit: number, dim: number, lines: ReturnType<Relief2d['lines']>): void {
    // Plain ends: at these widths a round end changes nothing visible and costs several times as much.
    ctx.lineCap = 'butt';
    for (const line of lines) {
      ctx.globalAlpha = line.alpha * dim;
      ctx.strokeStyle = line.pencil ? f.palette.pencil : f.palette.contour;
      ctx.lineWidth = line.width * unit;
      ctx.stroke(line.path);
    }
    ctx.globalAlpha = 1;
  }

  private ink(ctx: CanvasRenderingContext2D, f: Frame, unit: number, i0: number, j0: number, i1: number, j1: number): void {
    this.strokeLines(ctx, f, unit, 1, this.lines(f, 1 / unit, i0, j0, i1, j1));
  }

  /** The block of cells that covers a map rectangle, with a cell to spare on each side. */
  private cellsOf(x: number, y: number, w: number, h: number): Cells {
    const { gx, gy, cols, rows } = this.field;
    return [
      Math.max(0, Math.floor((x - gx) / CELL) - 1),
      Math.max(0, Math.floor((y - gy) / CELL) - 1),
      Math.min(cols - 1, Math.ceil((x + w - gx) / CELL) + 1),
      Math.min(rows - 1, Math.ceil((y + h - gy) / CELL) + 1),
    ];
  }

  private paintBase(f: Frame): void {
    const box = this.field.box;
    this.basePx = Math.min(1, 1500 / Math.max(box.w, box.h));
    const canvas = (this.base ??= document.createElement('canvas'));
    canvas.width = Math.ceil(box.w * this.basePx);
    canvas.height = Math.ceil(box.h * this.basePx);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(this.basePx, 0, 0, this.basePx, -box.x * this.basePx, -box.y * this.basePx);
    this.ink(ctx, f, 1 / this.basePx, 0, 0, this.field.cols - 1, this.field.rows - 1);
    this.baseStale = false;
  }

  /** Draws one tile, or with `cells` only that block of it (pixel-aligned, so it leaves no seam). */
  private paintTile(f: Frame, tile: Tile, cells?: Cells): void {
    const { gx, gy } = this.field;
    const size = TILE / this.tilePx;
    const x = gx + tile.tx * size, y = gy + tile.ty * size;
    const ctx = tile.canvas.getContext('2d')!;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    let block = this.cellsOf(x, y, size, size);
    if (cells) {
      const px0 = Math.max(0, Math.ceil((gx + cells[0] * CELL - x) * this.tilePx)), py0 = Math.max(0, Math.ceil((gy + cells[1] * CELL - y) * this.tilePx));
      const px1 = Math.min(TILE, Math.floor((gx + cells[2] * CELL - x) * this.tilePx)), py1 = Math.min(TILE, Math.floor((gy + cells[3] * CELL - y) * this.tilePx));
      if (px1 <= px0 || py1 <= py0) {
        ctx.restore();
        return;
      }
      ctx.beginPath();
      ctx.rect(px0, py0, px1 - px0, py1 - py0);
      ctx.clip();
      ctx.clearRect(px0, py0, px1 - px0, py1 - py0);
      block = [Math.max(block[0], cells[0]), Math.max(block[1], cells[1]), Math.min(block[2], cells[2]), Math.min(block[3], cells[3])];
    } else {
      ctx.clearRect(0, 0, TILE, TILE);
    }
    ctx.setTransform(this.tilePx, 0, 0, this.tilePx, -x * this.tilePx, -y * this.tilePx);
    this.ink(ctx, f, 1 / this.tileScale, block[0], block[1], block[2], block[3]);
    ctx.restore();
  }

  private dropTiles(): void {
    for (const tile of this.tiles.values()) if (this.spare.length < 80) this.spare.push(tile.canvas);
    this.tiles.clear();
  }

  /** Starts over from the field: the glow image and the small picture of the whole map. */
  private rebuild(f: Frame): void {
    const glow = document.createElement('canvas');
    glow.width = this.field.cols;
    glow.height = this.field.rows;
    this.glow = glow;
    this.glowImage = glow.getContext('2d')!.createImageData(glow.width, glow.height);
    this.paintGlow(f, 0, 0, glow.width - 1, glow.height - 1);
    this.tone = f.palette.contour + f.palette.name;
    this.dropTiles();
    this.paintBase(f);
  }

  draw(ctx: CanvasRenderingContext2D, field: HeightField, sync: Sync, f: Frame): void {
    const now = performance.now();
    this.field = field;
    if (sync.fresh || !this.glow || this.glow.width !== field.cols || this.glow.height !== field.rows || this.tone !== f.palette.contour + f.palette.name) {
      this.rebuild(f);
      this.changedAt = now;
    } else if (sync.rects.length > 0) {
      if (sync.mass) {
        // Everything is on the move: redo the glow and let the tiles be drawn again as time allows.
        this.paintGlow(f, 0, 0, field.cols - 1, field.rows - 1);
        this.dropTiles();
      } else {
        const size = TILE / (this.tilePx || 1);
        for (const r of sync.rects) {
          const cells: Cells = [Math.max(0, r[0] - 2), Math.max(0, r[1] - 2), Math.min(field.cols - 1, r[2] + 2), Math.min(field.rows - 1, r[3] + 2)];
          this.paintGlow(f, cells[0], cells[1], cells[2], cells[3]);
          // Only the tiles under this block are touched, and only this block of each.
          const tx0 = Math.floor((cells[0] * CELL) / size), tx1 = Math.floor((cells[2] * CELL) / size);
          const ty0 = Math.floor((cells[1] * CELL) / size), ty1 = Math.floor((cells[3] * CELL) / size);
          for (let ty = ty0; ty <= ty1; ty++) {
            for (let tx = tx0; tx <= tx1; tx++) {
              const tile = this.tiles.get(`${tx},${ty}`);
              if (tile) this.paintTile(f, tile, cells);
            }
          }
        }
      }
      this.baseStale = true;
      this.changedAt = now;
    }

    const view = `${f.scale.toFixed(4)}|${Math.round(f.origin.x * f.scale)}|${Math.round(f.origin.y * f.scale)}`;
    if (view !== this.lastView) { this.lastView = view; this.movedAt = now; }
    const still = now - this.movedAt > 120;
    const box = field.box;
    const dim = f.focus ? 0.6 : 1;
    ctx.save();
    // The glow goes on last, over the lines, so that tiles can replace the stand-in picture cleanly.
    const glowOn = () => {
      ctx.globalAlpha = dim;
      this.inkGlow(ctx);
    };

    // Zoomed in, the view holds few enough cells that its lines are simply drawn as lines, straight
    // from the fields: nothing is cached, so the land follows a dragged topic exactly.
    const cells = this.cellsOf(f.view.x0, f.view.y0, f.view.x1 - f.view.x0, f.view.y1 - f.view.y0);
    if ((cells[2] - cells[0]) * (cells[3] - cells[1]) <= 18000) {
      if (this.tiles.size > 0) this.dropTiles();
      this.tilePx = 0;
      // Lines are thinned for the zoom they are seen at, so they are traced again when it changes by a step.
      const key = `${cells.join()}|${field.version}|${f.palette.name}|${Math.round(Math.log2(f.scale) * 4)}`;
      if (key !== this.liveKey) {
        this.liveKey = key;
        this.liveLines = this.lines(f, f.scale, cells[0], cells[1], cells[2], cells[3]);
      }
      this.strokeLines(ctx, f, 1 / f.scale, dim, this.liveLines);
      glowOn();
      ctx.restore();
      if (this.baseStale && still && now - this.changedAt > 400) this.paintBase(f);
      return;
    }

    // From further away the lines are kept in tiles. They belong to one zoom; after a zoom comes to
    // rest they are drawn again at the new one.
    const px = f.scale * f.dpr;
    let matched = this.tilePx > 0 && Math.abs(this.tilePx / px - 1) < 0.02;
    if (!matched && (still || this.tilePx === 0)) {
      this.dropTiles();
      this.tilePx = px;
      this.tileScale = f.scale;
      matched = true;
    }
    // The small picture of the whole map catches up once things rest.
    if (this.baseStale && still && now - this.changedAt > 400) this.paintBase(f);
    ctx.globalAlpha = dim;
    if (!matched) {
      // Mid-zoom: the whole-map picture stands in.
      ctx.drawImage(this.base!, box.x, box.y, box.w, box.h);
      glowOn();
      ctx.restore();
      return;
    }
    const size = TILE / this.tilePx;
    const tx0 = Math.max(0, Math.floor((f.view.x0 - field.gx) / size)), tx1 = Math.min(Math.floor(box.w / size), Math.floor((f.view.x1 - field.gx) / size));
    const ty0 = Math.max(0, Math.floor((f.view.y0 - field.gy) / size)), ty1 = Math.min(Math.floor(box.h / size), Math.floor((f.view.y1 - field.gy) / size));
    // Draw the tiles that are missing, for as long as this frame can afford.
    let missing = 0;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${tx},${ty}`;
        if (this.tiles.has(key)) continue;
        if (performance.now() - now > 5) { missing++; continue; }
        const canvas = this.spare.pop() ?? document.createElement('canvas');
        if (canvas.width !== TILE) { canvas.width = TILE; canvas.height = TILE; }
        const tile = { canvas, tx, ty };
        this.paintTile(f, tile);
        this.tiles.set(key, tile);
        reliefStats.renders++;
      }
    }
    if (missing > 0) ctx.drawImage(this.base!, box.x, box.y, box.w, box.h);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const tile = this.tiles.get(`${tx},${ty}`);
        if (!tile) continue;
        const x = field.gx + tx * size, y = field.gy + ty * size;
        // Where the stand-in picture was drawn underneath, the tile replaces it instead of adding to it.
        if (missing > 0) ctx.clearRect(x, y, size, size);
        ctx.drawImage(tile.canvas, x, y, size, size);
      }
    }
    glowOn();
    ctx.restore();
    // Tiles far from the view are let go.
    if (this.tiles.size > 140) {
      for (const [key, tile] of this.tiles) {
        if (tile.tx < tx0 - 2 || tile.tx > tx1 + 2 || tile.ty < ty0 - 2 || tile.ty > ty1 + 2) {
          this.tiles.delete(key);
          if (this.spare.length < 80) this.spare.push(tile.canvas);
        }
      }
    }
  }
}

/** One field per map model, and one way of drawing it: on the GPU when the map has a relief canvas that takes WebGL2, else in 2D. */
const reliefs = new WeakMap<GraphModel, { field: HeightField; flat: Relief2d | null }>();
const gpus = new WeakMap<HTMLCanvasElement, GlRelief | null>();

function drawRelief(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  let relief = reliefs.get(model);
  if (!relief) reliefs.set(model, (relief = { field: new HeightField(), flat: null }));
  let gpu: GlRelief | null = null;
  if (f.reliefCanvas) {
    if (!gpus.has(f.reliefCanvas)) gpus.set(f.reliefCanvas, GlRelief.create(f.reliefCanvas));
    gpu = gpus.get(f.reliefCanvas) ?? null;
    if (gpu?.dead) {
      // The GPU took the context back: draw in 2D until the map is opened again.
      gpu = null;
      gpus.set(f.reliefCanvas, null);
    }
    // An unused layer over the whole screen still costs the compositor.
    f.reliefCanvas.hidden = !gpu;
  }
  // ADR 0029: a scene's ground is drawn by the GPU in place of the relief; without one the scene steps aside.
  if (gpu) gpu.setScene(f.scene?.ground ?? null);
  else f.scene?.fail();
  const sync = relief.field.sync(model, f.fog, gpu ? GPU_SYNC : syncFor2d(f.scale));
  if (relief.field.empty) return gpu?.clear();
  if (gpu && f.reliefCanvas) {
    relief.flat = null;
    try {
      gpu.draw(relief.field, sync, {
        origin: f.origin,
        scale: f.scale,
        dpr: f.dpr,
        width: f.width,
        height: f.height,
        dark: f.palette.name === 'dark',
        contour: f.palette.contour,
        pencil: f.palette.pencil,
        dim: f.focus ? 0.6 : 1,
      });
      return;
    } catch (error) {
      // A driver error or a failed upload: this frame and the rest are drawn in 2D, and a scene steps aside.
      console.warn('The relief falls back to 2D:', error);
      gpus.set(f.reliefCanvas, null);
      f.reliefCanvas.hidden = true;
      f.scene?.fail();
    }
  }
  reliefStats.gpu = false;
  // A 2D renderer that starts now begins from the whole field.
  if (!relief.flat) {
    relief.flat = new Relief2d();
    relief.flat.draw(ctx, relief.field, { fresh: true, mass: false, rects: [] }, f);
  } else relief.flat.draw(ctx, relief.field, sync, f);
}

/**
 * A faint hairline joining a course's topics, nearest to nearest (a spanning tree), so the set reads
 * as one even where it is spread over several clusters (S-181 review). Drawn under the points.
 */
export function paintCourseThread(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  if (!f.lit || f.lit.size < 2 || f.lit.size > 120) return;
  const pts = [...f.lit].map((id) => model.byId.get(id)).filter((n): n is GNode => Boolean(n));
  if (pts.length < 2) return;
  const inTree = new Array<boolean>(pts.length).fill(false);
  const best = new Array<number>(pts.length).fill(Infinity);
  const from = new Array<number>(pts.length).fill(-1);
  best[0] = 0;
  ctx.globalAlpha = f.palette.name === 'dark' ? 0.32 : 0.38;
  ctx.strokeStyle = f.palette.accent;
  ctx.lineWidth = 1 / f.scale;
  ctx.setLineDash([2 / f.scale, 3 / f.scale]);
  ctx.beginPath();
  for (let k = 0; k < pts.length; k++) {
    let i = -1;
    for (let j = 0; j < pts.length; j++) if (!inTree[j] && (i < 0 || best[j]! < best[i]!)) i = j;
    inTree[i] = true;
    const a = pts[i]!;
    if (from[i]! >= 0) {
      const b = pts[from[i]!]!;
      ctx.moveTo(a.x ?? 0, a.y ?? 0);
      ctx.lineTo(b.x ?? 0, b.y ?? 0);
    }
    for (let j = 0; j < pts.length; j++) {
      if (inTree[j]) continue;
      const d = Math.hypot((pts[j]!.x ?? 0) - (a.x ?? 0), (pts[j]!.y ?? 0) - (a.y ?? 0));
      if (d < best[j]!) {
        best[j] = d;
        from[j] = i;
      }
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

/** The layer under everything: the relief, plus the outline of a cluster being pointed at or moved. */
export function paintRegions(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  drawRelief(ctx, model, f);
  if (f.scope && !f.quietLit) paintVeil(ctx, model, f);

  for (const region of model.regions) {
    const grabbed = f.activeGroup === region.id || f.activeGroup === region.domainId;
    // A focused cluster is already set apart by the veil; pointing into it needs no outline.
    if (!grabbed && (f.hoverRegion !== region.id || f.scope?.has(region.id))) continue;
    // S-211: no dashes. A cluster pointed at is rimmed by a soft band of light, a little stronger while it is held;
    // three wide, faint strokes fade into each other, so there is no edge to it.
    // S-252: up close, where the cluster fills the screen, the rim pointed at gives way (it was the loudest line there).
    const fade = grabbed ? 1 : Math.max(0, Math.min(1, (260 - region.r * f.scale) / 100));
    if (fade <= 0) continue;
    ctx.strokeStyle = f.palette.contour;
    for (const [width, alpha] of [[14, 0.035], [7, 0.06], [1.2, 0.3]] as const) {
      ctx.beginPath();
      ctx.arc(region.x, region.y, region.r, 0, TAU);
      // On paper the rim needs more ink than on the night ground to show at all.
      ctx.globalAlpha = Math.min(1, alpha * fade * (grabbed ? 1.9 : 1) * (f.palette.name === 'dark' ? 1 : 1.6));
      ctx.lineWidth = width / f.scale;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

/** A screen-sized veil, with the clusters in focus cut out of it. Redrawn only when the view or the focus moves. */
const veil = { canvas: null as HTMLCanvasElement | null, key: '' };

function paintVeil(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  const regions = model.regions.filter((r) => f.scope!.has(r.id));
  const w = Math.ceil(f.width * f.dpr);
  const h = Math.ceil(f.height * f.dpr);
  const key = `${w}|${h}|${f.scale.toFixed(4)}|${f.origin.x.toFixed(1)}|${f.origin.y.toFixed(1)}|${f.palette.bg}|${f.scopeTopics ? 1 : 0}|${regions.map((r) => `${r.id}${r.x.toFixed(0)},${r.y.toFixed(0)}`).join()}`;
  const canvas = (veil.canvas ??= document.createElement('canvas'));
  if (key !== veil.key) {
    veil.key = key;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const v = canvas.getContext('2d')!;
    v.setTransform(1, 0, 0, 1, 0, 0);
    v.globalCompositeOperation = 'source-over';
    v.clearRect(0, 0, w, h);
    v.globalAlpha = (f.palette.name === 'dark' ? 0.74 : 0.7) + (f.scopeTopics ? 0.12 : 0);
    v.fillStyle = f.palette.bg;
    v.fillRect(0, 0, w, h);
    // The cut-out has a soft edge, the way a lamp lights part of a table.
    v.globalCompositeOperation = 'destination-out';
    const k = f.dpr * f.scale;
    v.setTransform(k, 0, 0, k, -f.origin.x * k, -f.origin.y * k);
    for (const r of regions) {
      // S-211: light that falls off slowly, with no edge to see: full over the cluster, gone well past it.
      const reach = r.r * 1.35 + 90;
      const g = v.createRadialGradient(r.x, r.y, r.r * 0.55, r.x, r.y, reach);
      const inner = (r.r * 0.45) / (reach - r.r * 0.55);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(Math.min(0.5, inner), 'rgba(0,0,0,1)');
      g.addColorStop(Math.min(0.72, inner + 0.22), 'rgba(0,0,0,0.62)');
      g.addColorStop(Math.min(0.88, inner + 0.42), 'rgba(0,0,0,0.2)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      v.globalAlpha = 1;
      v.fillStyle = g;
      v.beginPath();
      v.arc(r.x, r.y, reach, 0, TAU);
      v.fill();
    }
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}

/**
 * The lines of the topic in focus: what it builds on comes in, what it opens goes out, each with a
 * small arrowhead where it arrives. Only the capped set in `f.routes` is drawn, never a web.
 */
export function paintRoutes(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  const routes = f.routes;
  const node = routes ? model.byId.get(routes.id) : undefined;
  if (!routes || !node) return;
  const width = 1 / f.scale;
  const head = 5 / f.scale;
  const line = (from: GNode, to: GNode, color: string, alpha: number) => {
    const x0 = from.x ?? 0, y0 = from.y ?? 0, x1 = to.x ?? 0, y1 = to.y ?? 0;
    const d = Math.hypot(x1 - x0, y1 - y0);
    if (d < 1e-3) return;
    const ux = (x1 - x0) / d, uy = (y1 - y0) / d;
    // Start and stop clear of both stars.
    const a = Math.min(d / 3, 3.2 + from.level * 0.5 + 6 / f.scale);
    const b = Math.min(d / 3, 3.2 + to.level * 0.5 + 6 / f.scale);
    const sx = x0 + ux * a, sy = y0 + uy * a, ex = x1 - ux * b, ey = y1 - uy * b;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - ux * head - uy * head * 0.45, ey - uy * head + ux * head * 0.45);
    ctx.lineTo(ex - ux * head + uy * head * 0.45, ey - uy * head - ux * head * 0.45);
    ctx.closePath();
    ctx.fill();
  };
  for (const id of routes.before) {
    const other = model.byId.get(id);
    if (!other) continue;
    const blocked = f.missing?.has(id);
    line(other, node, blocked ? f.palette.missing : f.palette.ink, blocked ? 0.9 : 0.55);
  }
  for (const id of routes.after) {
    const other = model.byId.get(id);
    if (other) line(node, other, f.palette.ink, 0.38);
  }
  ctx.globalAlpha = 1;
}

/** One topic: a point on the land, larger and brighter with each level; an open point where nothing is known yet. */
/** S-224: how bright Known's dots are, against 1 for a view's lit answer. */
const KNOWN_DIM = 0.66;

export function paintNode(node: GNode, ctx: CanvasRenderingContext2D, f: Frame): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const margin = 40 / f.scale;
  if (x < f.view.x0 - margin || x > f.view.x1 + margin || y < f.view.y0 - margin || y > f.view.y1 + margin) return;
  if (f.ghost?.topics.has(node.id)) return paintGhostNode(node, ctx, f);

  const dark = f.palette.name === 'dark';
  const special = node.id === f.hoverId || node.id === f.selectedId;
  const highlighted = special || Boolean(f.focus?.has(node.id));
  // S-224: in Known the dots sit a little quieter (between Known's old brightness and Next's), so the land reads first.
  const strength = emphasis(node, f) * (f.lens === 'mastery' && !highlighted && !f.focus && !f.lit?.has(node.id) ? KNOWN_DIM : 1);
  // Stars keep a readable size on screen from far away and grow a little up close.
  const unit = Math.max(1 / f.scale, 0.62 + 0.38 * f.detail);
  const hidden = f.fog && node.fogged && !highlighted;

  // ADR 0029: in a scene every point sits on a thin halo of its own, so no dot blends into the ground, and the
  // scene may draw the point in its own style.
  const look = f.scene?.look;
  const halo = (radius: number, alpha: number) => {
    if (!look) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = look.halo;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();
  };
  if (hidden || (node.level === 0 && !node.edge)) {
    // Far past anything known (or seen from far away): a speck in the dark.
    const alpha = (hidden ? 0.5 : 1) * (dark ? 0.24 : 0.55) * Math.max(0.45, strength);
    const r = (highlighted ? 1.5 : 0.85) * unit;
    const color = dark ? f.palette.ink : f.palette.pencil;
    // A speck is meant to be faint: only a hairline of halo.
    const hr = r + 0.45 / f.scale;
    if (!look?.point(ctx, node.id, 'speck', x, y, r, alpha, color, 0, hr, alpha, f.scale, f.dpr)) {
      halo(hr, alpha);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
  } else if (node.level === 0) {
    // Unexplored, next to known ground: an open survey point, room to grow rather than a gap.
    const alpha = (dark ? 0.34 : 0.6) * Math.max(0.4, strength);
    const r = (highlighted ? 2.1 : 1.6) * unit;
    const color = dark ? f.palette.ink : f.palette.pencil;
    const hr = r + 0.35 * unit + 1 / f.scale, ha = Math.min(1, alpha + 0.35);
    if (!look?.point(ctx, node.id, 'ring', x, y, r, alpha, color, 0.7 * unit, hr, ha, f.scale, f.dpr)) {
      halo(hr, ha);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.7 * unit;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.stroke();
    }
  } else {
    const r = (1.35 + node.level * 0.5 + node.importance * 0.7) * unit;
    const lit = (0.35 + 0.65 * node.recall) * strength;
    if (dark && node.level === 3) {
      // The only glow on the map: a tight halo around what is fluent. S-252: smaller and softer from far
      // away, where the points crowd together and the halos would run into one bright disc.
      const reach = r * (1.9 + 0.9 * f.detail);
      const glowing = ctx.createRadialGradient(x, y, r * 0.6, x, y, reach);
      glowing.addColorStop(0, withAlpha(f.palette.ink, (0.09 + 0.06 * f.detail) * lit));
      glowing.addColorStop(1, withAlpha(f.palette.ink, 0));
      ctx.globalAlpha = 1;
      ctx.fillStyle = glowing;
      ctx.beginPath();
      ctx.arc(x, y, reach, 0, TAU);
      ctx.fill();
    }
    const alpha = Math.min(1, (0.45 + 0.18 * node.level) * lit + 0.03);
    const hr = r + 1.2 / f.scale, ha = Math.min(1, alpha + 0.35);
    if (!look?.point(ctx, node.id, 'dot', x, y, r, alpha, f.palette.ink, 0, hr, ha, f.scale, f.dpr)) {
      halo(hr, ha);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = f.palette.ink;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
  }

  const ring = (2.4 + node.level * 0.5 + node.importance * 0.7) * unit + 4 / f.scale;
  // A topic the previewed change adds to, or moves: an accent ring, so the change reads at a glance.
  if (f.ghost && (f.ghost.updated.has(node.id) || f.ghost.moved.has(node.id))) {
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = f.palette.accent;
    ctx.lineWidth = 1.2 / f.scale;
    ctx.beginPath();
    ctx.arc(x, y, ring, 0, TAU);
    ctx.stroke();
  }
  // A course's topic (pinned or pointed at in My courses): its own mark, an ink dot in a soft accent
  // halo, so it never reads as a Foundations ring (S-181 review). The one pointed at in the course
  // card pulses.
  if (f.lit?.has(node.id)) {
    ctx.globalAlpha = f.palette.markHalo * (f.litStrong ? 1.35 : 1);
    ctx.fillStyle = f.palette.accent;
    ctx.beginPath();
    ctx.arc(x, y, ring + (f.litStrong ? 3.5 : 1.5) / f.scale, 0, TAU);
    ctx.fill();
    if (f.litStrong) {
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = f.palette.accent;
      ctx.lineWidth = 1.4 / f.scale;
      ctx.beginPath();
      ctx.arc(x, y, ring + 5.5 / f.scale, 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = f.palette.ink;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.6 * unit, 2.2 / f.scale), 0, TAU);
    ctx.fill();
    if (f.pointed === node.id) {
      const t = f.reducedMotion ? 0.5 : (f.time * 0.9) % 1;
      ctx.globalAlpha = f.palette.markPulse * (1 - t);
      ctx.strokeStyle = f.palette.accent;
      ctx.lineWidth = (f.palette.name === 'dark' ? 2.2 : 1.6) / f.scale;
      ctx.beginPath();
      ctx.arc(x, y, ring + (4 + t * 16) / f.scale, 0, TAU);
      ctx.stroke();
    }
  }
  // The level-up moment: the star flares and one ripple leaves it. Once, about a second.
  if (node.raisedAt !== undefined) {
    const age = (performance.now() - node.raisedAt) / 1100;
    if (age >= 1 || f.reducedMotion) node.raisedAt = undefined;
    else {
      const out = 1 - (1 - age) ** 3;
      ctx.globalAlpha = (1 - age) * 0.9;
      ctx.strokeStyle = f.palette.accent;
      ctx.lineWidth = (1.6 * (1 - age) + 0.4) / f.scale;
      ctx.beginPath();
      ctx.arc(x, y, ring + (out * 34) / f.scale, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = (1 - age) * 0.5;
      ctx.fillStyle = f.palette.ink;
      ctx.beginPath();
      ctx.arc(x, y, ring * (1 + 0.8 * Math.sin(Math.min(1, age * 2.2) * Math.PI)), 0, TAU);
      ctx.fill();
    }
  }
  // The best next steps carry a small accent mark; it breathes very slightly.
  // Only in Next (S-187 review); around a course they step back with everything else.
  if (f.lens === 'frontier' && node.pick !== null && !hidden) {
    const breath = f.reducedMotion ? 1 : 1 + 0.06 * Math.sin(f.time * 1.6 + node.phase * TAU);
    const s = (ring + 1.5 / f.scale) * breath;
    ctx.globalAlpha = 0.95 * strength;
    ctx.strokeStyle = f.palette.accent;
    ctx.lineWidth = (node.pick === 0 ? 2 : 1.4) / f.scale;
    ctx.beginPath();
    ctx.moveTo(x, y - s);
    ctx.lineTo(x + s * 0.9, y + s * 0.62);
    ctx.lineTo(x - s * 0.9, y + s * 0.62);
    ctx.closePath();
    ctx.stroke();
  }

  // In the Foundations view each basis it points at carries a ring, wider the more it holds back;
  // S-225: a weak topic under one carries a tighter, thinner ring, fainter with each layer down.
  const marked = f.lens === 'foundations' && node.basisDepth !== null;
  if (marked && !f.missing?.has(node.id) && !special) {
    const deep = node.basisDepth!;
    const extra = deep === 0 ? Math.min(6, Math.sqrt(node.gap ?? 0) * 1.4) / f.scale : -1 / f.scale;
    ctx.globalAlpha = 0.85 * strength;
    ctx.lineWidth = (deep === 0 ? 1.3 : 1.1 - deep * 0.15) / f.scale;
    ctx.strokeStyle = f.palette.accent;
    ctx.beginPath();
    ctx.arc(x, y, ring + extra, 0, TAU);
    ctx.stroke();
  }

  if (f.missing?.has(node.id)) {
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.4 / f.scale;
    ctx.strokeStyle = f.palette.missing;
    ctx.beginPath();
    ctx.arc(x, y, ring, 0, TAU);
    ctx.stroke();
  } else if (special) {
    ctx.globalAlpha = node.id === f.selectedId ? 1 : 0.6;
    ctx.lineWidth = 1 / f.scale;
    ctx.strokeStyle = f.palette.ink;
    ctx.beginPath();
    ctx.arc(x, y, ring + 2 / f.scale, 0, TAU);
    ctx.stroke();
  }

  if (node.pinned && f.detail > 0.5) {
    // A pinned topic carries a small square tick at two o'clock.
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = f.palette.ink;
    ctx.fillRect(x + ring * 0.8, y - ring * 0.8 - 2.2 / f.scale, 2.2 / f.scale, 2.2 / f.scale);
  }
  ctx.globalAlpha = 1;
}

/** The pointer hit area: a little larger than the node so small nodes are easy to grab. */
/** A proposed topic: drawn like a plan, an open dashed point in the accent colour; in pencil, fainter, when left out. */
function paintGhostNode(node: GNode, ctx: CanvasRenderingContext2D, f: Frame): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const unit = Math.max(1 / f.scale, 0.62 + 0.38 * f.detail);
  const left = f.ghost!.left.has(node.id);
  const special = node.id === f.hoverId || node.id === f.selectedId;
  ctx.globalAlpha = left ? 0.35 : 0.95;
  ctx.strokeStyle = left ? f.palette.pencil : f.palette.accent;
  ctx.lineWidth = (special ? 1.5 : 1.1) * unit;
  ctx.setLineDash([1.5 * unit, 1 * unit]);
  ctx.beginPath();
  ctx.arc(x, y, (2.6 + node.level * 0.5) * unit, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

/** The outline of each proposed or moved cluster, and the proposed prerequisite lines, dashed in the accent colour. */
export function paintGhosts(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  const ghost = f.ghost;
  if (!ghost) return;
  ctx.save();
  ctx.strokeStyle = f.palette.accent;
  ctx.lineWidth = 1.2 / f.scale;
  ctx.setLineDash([5 / f.scale, 4 / f.scale]);
  for (const region of model.regions) {
    if (!ghost.clusters.has(region.id) && !ghost.moved.has(region.id)) continue;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.arc(region.x, region.y, region.r, 0, TAU);
    ctx.stroke();
  }
  ctx.lineWidth = 0.9 / f.scale;
  ctx.setLineDash([3 / f.scale, 3 / f.scale]);
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  for (const key of ghost.edges) {
    const [from, to] = key.split('|');
    const a = model.byId.get(from!);
    const b = model.byId.get(to!);
    if (!a || !b) continue;
    ctx.moveTo(a.x ?? 0, a.y ?? 0);
    ctx.lineTo(b.x ?? 0, b.y ?? 0);
  }
  ctx.stroke();
  ctx.restore();
}

export function paintHitArea(node: GNode, color: string, ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(node.x ?? 0, node.y ?? 0, node.radius + 5, 0, TAU);
  ctx.fill();
}

/**
 * Helpful links and bridges of the selected topic, drawn as dashed lines in the other topic's colour.
 * They belong to "show all": a hover never draws them.
 */
export function paintSecondaryLinks(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
  const id = f.hoverId ? null : f.selectedId;
  const node = id ? model.byId.get(id) : undefined;
  if (!node) return;
  ctx.lineWidth = 1 / f.scale;
  for (const link of model.secondaryOf.get(node.id) ?? []) {
    const other = model.byId.get(link.id);
    if (!other) continue;
    ctx.setLineDash(link.kind === 'bridge' ? [5 / f.scale, 4 / f.scale] : [1.5 / f.scale, 4 / f.scale]);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = f.palette.domain(other.domainId);
    ctx.beginPath();
    ctx.moveTo(node.x ?? 0, node.y ?? 0);
    ctx.lineTo(other.x ?? 0, other.y ?? 0);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Lettering
// ---------------------------------------------------------------------------

type Box = [x0: number, y0: number, x1: number, y1: number];

interface Label {
  key: string;
  kind: 'domain' | 'region' | 'topic';
  id: string;
  text: string;
  /** Second line (domains only). */
  sub?: string;
  /** Rank shown before a frontier topic's name. */
  rank?: number;
  /** A word or two after a topic's name: why the Foundations view points at it (S-187). */
  note?: string;
  /** A pick's name keeps this place from its point, in pixels, and may hang on a hairline (`leader`). */
  offset?: { dx: number; dy: number };
  leader?: { x1: number; y1: number; x2: number; y2: number };
  x: number;
  y: number;
  box: Box;
  strong: boolean;
  color?: string;
  /** A topic's name sits under its point, or beside or above it when that is the free side. */
  side?: Side;
  /** Text width, so the name can follow its topic between placements. */
  w?: number;
  /** A domain's or cluster's name keeps this place from its anchor (the domain's top centre, the cluster's top), in pixels. */
  anchor?: { dx: number; dy: number };
}

type Side = 'below' | 'right' | 'left' | 'above';
const SIDES: Side[] = ['below', 'right', 'left', 'above'];

/** Where a topic's name goes on screen: its centre x and top y, on the given side of the point. */
function nameSpot(node: GNode, f: Frame, side: Side, w: number): { x: number; y: number } {
  const r = Math.max(node.radius, 2.3 / f.scale) * f.scale;
  const cx = ((node.x ?? 0) - f.origin.x) * f.scale;
  const cy = ((node.y ?? 0) - f.origin.y) * f.scale;
  if (side === 'below') return { x: cx, y: cy + r * 1.6 + 5 };
  if (side === 'above') return { x: cx, y: cy - r * 1.6 - 20 };
  return { x: cx + (side === 'right' ? 1 : -1) * (r * 1.6 + 9 + w / 2), y: cy - 7 };
}

const FONT = {
  domain: '700 11.5px "Hanken Grotesk Variable", system-ui, sans-serif',
  domainSub: '400 10.5px "IBM Plex Mono", ui-monospace, monospace',
  region: '500 12.5px "Hanken Grotesk Variable", system-ui, sans-serif',
  topic: '400 12px "Hanken Grotesk Variable", system-ui, sans-serif',
  topicStrong: '600 12.5px "Hanken Grotesk Variable", system-ui, sans-serif',
  rank: '500 12px "IBM Plex Mono", ui-monospace, monospace',
};

/** S-244: how many of a course's topics (the most built-on first) are always named at a zoom: a few from afar, a dozen up close. */
export function courseNameBudget(scale: number): number {
  return scale < 0.55 ? 3 : scale < 1.2 ? 4 : 6;
}

/** A lit mark's ring on screen, in pixels: the mark the view's answer carries (see `paintNode`). */
function ringPx(node: GNode, f: Frame): number {
  const unit = Math.max(1 / f.scale, 0.62 + 0.38 * f.detail);
  const ring = ((2.4 + node.level * 0.5 + node.importance * 0.7) * unit + 4 / f.scale) * f.scale;
  // A Foundations ring widens with what it holds back; a triangle reaches a little past the ring.
  const extra = f.lens === 'foundations' && node.basis !== null ? Math.min(6, Math.sqrt(node.gap ?? 0) * 1.4) : f.lens === 'frontier' ? 2.5 : 1.5;
  return ring + extra + 2;
}

/**
 * The marks that answer what the map is showing now (S-187, S-181): a course's topics while one is
 * pinned or pointed at, else the best next steps in Next or the basics in Foundations. Their names
 * are placed first, beside their rings, and nothing else may cover those rings.
 */
export function litMarks(model: GraphModel, f: Frame): GNode[] {
  if (f.scopeTopics && f.scopeTopics.size > 0) return [...f.scopeTopics].map((id) => model.byId.get(id)).filter((n): n is GNode => Boolean(n));
  if (f.focus) return [];
  if (f.lens === 'frontier') return model.nodes.filter((n) => n.pick !== null).sort((a, b) => a.pick! - b.pick!);
  if (f.lens === 'foundations') return model.nodes.filter((n) => n.basis !== null).sort((a, b) => a.basis! - b.basis!);
  return [];
}

/** Where a pick's name may go, nearest first: beside its ring, then further out on a hairline. */
const PICK_DIRS: Array<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.8, -0.6],
  [0.8, 0.6],
  [-0.8, -0.6],
  [-0.8, 0.6],
];
const PICK_GAPS = [8, 26, 46, 70, 100, 140, 190, 250];

/** Where the view switch and My courses sit over the map (see `.views` in map.css). */
const LENSBAR = { right: 470, bottom: 104 };

/** S-304: up to this width the screen is a phone's (the styles' own breakpoint): the map opens closer there, and a domain's name keeps to its own land. */
export const NARROW = 640;

/** Screen boxes the map's own chrome covers; names are placed around them. */
function chromeBoxes(f: Frame): Box[] {
  return [
    [0, 0, f.width, 54],
    [0, 54, LENSBAR.right, LENSBAR.bottom],
    f.keyOpen ? [0, f.height - 400, 330, f.height] : [0, f.height - 56, 110, f.height],
    [f.width - 240, f.height - 64, f.width, f.height],
    // A topic's card, or a draft's, stands on the right: no name runs under its edge.
    ...(f.selectedId || f.ghost ? [[f.width - 452, 54, f.width, f.height] as Box] : []),
    ...f.panels,
  ];
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/**
 * Chooses which names to show and where, in screen space. Names are placed in
 * order of importance and a name that would touch one already placed is left
 * out, so more of them appear, gradually, as the view gets closer. The boxes
 * of domain and cluster names double as handles for dragging a whole group.
 */
export class Lettering {
  private labels: Label[] = [];
  private alpha = new Map<string, number>();
  private widths = new Map<string, number>();
  private lastScale = 0;
  private lastOrigin = { x: 0, y: 0 };
  private age = 99;
  private lastKey = '';

  private width(ctx: CanvasRenderingContext2D, font: string, text: string, spacing = 0): number {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w + spacing * text.length;
  }

  /** Every name placed, with its box and hairline (a test hook: `__brainMap.labels()`). */
  get placed(): ReadonlyArray<{ kind: string; id: string; text: string; box: Box; leader: boolean }> {
    return this.labels.map((l) => ({ kind: l.kind, id: l.id, text: l.text, box: l.box, leader: Boolean(l.leader) }));
  }

  /** The domain or cluster whose name is under a screen point, if any. */
  hit(sx: number, sy: number): { kind: 'domain' | 'region'; id: string } | null {
    // S-211: a name is a small target: it is taken a few pixels around its letters, and the nearest name wins.
    const PAD = 7;
    let best: { kind: 'domain' | 'region'; id: string } | null = null;
    let bestD = Infinity;
    for (const l of this.labels) {
      if (l.kind === 'topic') continue;
      if (sx < l.box[0] - PAD || sx > l.box[2] + PAD || sy < l.box[1] - PAD || sy > l.box[3] + PAD) continue;
      const d = Math.hypot(sx - (l.box[0] + l.box[2]) / 2, (sy - (l.box[1] + l.box[3]) / 2) * 3);
      if (d < bestD) {
        bestD = d;
        best = { kind: l.kind, id: l.id };
      }
    }
    return best;
  }

  private place(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
    const sx = (x: number) => (x - f.origin.x) * f.scale;
    const sy = (y: number) => (y - f.origin.y) * f.scale;
    const placed: Label[] = [];
    const taken: Box[] = [];
    const onScreen = (x: number, y: number, pad = 40) => x > -pad && x < f.width + pad && y > -pad && y < f.height + pad;
    const shownBefore = new Set(this.labels.map((l) => l.key));
    const fits = (box: Box, pad = 0) => {
      const wide: Box = pad ? [box[0] - pad, box[1] - pad / 2, box[2] + pad, box[3] + pad / 2] : box;
      return !taken.some((b) => overlaps(b, wide));
    };
    const add = (label: Label, force = false, pad = 0): boolean => {
      if (!force && !fits(label.box, pad)) return false;
      placed.push(label);
      taken.push(label.box);
      return true;
    };
    // The chrome over the map (top bar, view scale and its caption, key, zoom) keeps its place: no name goes under it.
    const chrome = chromeBoxes(f);
    for (const box of chrome) taken.push(box);
    // The view's answer: its rings stay clear of every name but their own (S-187, S-181).
    const lit = litMarks(model, f);
    const litIds = new Set(lit.map((n) => n.id));
    for (const n of lit) {
      const x = sx(n.x ?? 0);
      const y = sy(n.y ?? 0);
      if (!onScreen(x, y, 0)) continue;
      const r = ringPx(n, f);
      taken.push([x - r, y - r, x + r, y + r]);
    }

    // The points drawn on screen, in a coarse grid: a name never lies over another topic's point,
    // so it is always clear which topic a name belongs to (S-133).
    const DOT = 28;
    const dots = new Map<string, Array<{ id: string; x: number; y: number; r: number }>>();
    for (const n of model.nodes) {
      if (n.level === 0 && !n.edge && f.detail < 0.6) continue;
      const x = sx(n.x ?? 0);
      const y = sy(n.y ?? 0);
      if (!onScreen(x, y, 20)) continue;
      const key = `${Math.floor(x / DOT)},${Math.floor(y / DOT)}`;
      // The point as drawn: a small speck far out, its full size up close.
      const dot = { id: n.id, x, y, r: n.level === 0 ? 2 : Math.max(2, (1.35 + n.level * 0.5 + n.importance * 0.7) * Math.max(1, (0.62 + 0.38 * f.detail) * f.scale)) };
      const list = dots.get(key);
      if (list) list.push(dot);
      else dots.set(key, [dot]);
    }
    const coversDot = (box: Box, self: string): boolean => {
      for (let gx = Math.floor((box[0] - 14) / DOT); gx <= Math.floor((box[2] + 14) / DOT); gx++) {
        for (let gy = Math.floor((box[1] - 14) / DOT); gy <= Math.floor((box[3] + 14) / DOT); gy++) {
          for (const d of dots.get(`${gx},${gy}`) ?? []) {
            const m = d.r + 2;
            if (d.id !== self && d.x > box[0] - m && d.x < box[2] + m && d.y > box[1] - m && d.y < box[3] + m) return true;
          }
        }
      }
      return false;
    };
    // A name is never cut by the edge of the screen: it goes to another side, or waits.
    const inView = (box: Box) => box[0] >= 6 && box[2] <= f.width - 6 && box[1] >= 56 && box[3] <= f.height - 4;

    // 1. The topic in focus and what it builds on: always named.
    const topicLabel = (node: GNode, strong: boolean, rank?: number, side: Side = 'below', note?: string): Label => {
      const font = strong ? FONT.topicStrong : FONT.topic;
      const prefix = rank !== undefined ? this.width(ctx, FONT.rank, String(rank)) + 6 : 0;
      const suffix = note ? this.width(ctx, FONT.topic, note) + 7 : 0;
      const w = this.width(ctx, font, node.title) + prefix + suffix;
      const { x, y } = nameSpot(node, f, side, w);
      return {
        key: `t:${node.id}`,
        kind: 'topic',
        id: node.id,
        text: node.title,
        rank,
        note,
        x,
        y,
        box: [x - w / 2 - 4, y - 2, x + w / 2 + 4, y + 15],
        strong,
        side,
        w,
      };
    };
    /** Names a topic on the first side that is free of other names and other points. A forced name goes below when no side is free. */
    /** `pick`: a view's answer (S-187); its name may cover other points, never other names. */
    const name = (node: GNode, strong: boolean, rank?: number, force = false, pad = 0, note?: string, pick = false): boolean => {
      // A name that was up stays on its side, so names do not hop about while the map moves.
      const before = this.labels.find((l) => l.kind === 'topic' && l.id === node.id)?.side;
      const order = before ? [before, ...SIDES.filter((x) => x !== before)] : SIDES;
      for (const side of order) {
        const label = topicLabel(node, strong, rank, side, note);
        if (inView(label.box) && fits(label.box, pad) && (pick || !coversDot(label.box, node.id))) return add(label, true);
        // Among the many names of a close view, only the place under the point is tried.
        if (!force && !strong && pad > 0 && pad < 14) break;
      }
      if (!force) return false;
      // The topic in focus is always named, on a side that stays on screen when there is one.
      const side = SIDES.find((x) => inView(topicLabel(node, strong, rank, x, note).box)) ?? 'below';
      return add(topicLabel(node, strong, rank, side, note), true);
    };
    /**
     * Names one of the view's picks beside its ring, 8 px out; when that is taken, further out on a
     * hairline, nearest first. It never covers another name or a lit ring, and it is never dropped
     * while its point is on screen: the last resort is the farthest spot tried.
     */
    const pickBoxes: Box[] = [];
    const placePick = (node: GNode, o: { rank?: number; note?: string }) => {
      const cx = sx(node.x ?? 0);
      const cy = sy(node.y ?? 0);
      if (!onScreen(cx, cy, 0)) return;
      // S-224: a view's answer is named exactly as Known names its topics: no patch behind it, no heavier first.
      const font = FONT.topicStrong;
      const prefix = o.rank !== undefined ? this.width(ctx, FONT.rank, String(o.rank)) + 6 : 0;
      const suffix = o.note ? this.width(ctx, FONT.topic, o.note) + 7 : 0;
      const w = this.width(ctx, font, node.title) + prefix + suffix;
      const H = 15;
      const R = ringPx(node, f);
      const make = (ux: number, uy: number, gap: number): Label => {
        const ax = cx + ux * (R + gap);
        const ay = cy + uy * (R + gap);
        const left = ux > 0.3 ? ax : ux < -0.3 ? ax - w : ax - w / 2;
        const top = Math.abs(uy) < 0.3 ? cy - H / 2 : uy > 0 ? ay : ay - H;
        return {
          key: `t:${node.id}`,
          kind: 'topic',
          id: node.id,
          text: node.title,
          rank: o.rank,
          note: o.note,
          x: left + w / 2,
          y: top,
          box: [left - 4, top - 2, left + w + 4, top + H],
          strong: true,
          w,
          offset: { dx: left + w / 2 - cx, dy: top - cy },
          leader: gap > 8 ? { x1: ux * R, y1: uy * R, x2: ax - cx, y2: ay - cy } : undefined,
        };
      };
      // A hairline may not run under any name (topic, cluster or domain) or across another lit ring.
      const along = (label: Label) => {
        const l = label.leader!;
        const steps = Math.ceil(Math.hypot(l.x2 - l.x1, l.y2 - l.y1) / 4);
        const points: Array<[number, number]> = [];
        for (let i = 1; i < steps; i++) points.push([cx + l.x1 + ((l.x2 - l.x1) * i) / steps, cy + l.y1 + ((l.y2 - l.y1) * i) / steps]);
        return points;
      };
      // Its own ring and the few pixels round it, where a neighbouring ring may also sit, are its own ground.
      const own = (px: number, py: number) => Math.hypot(px - cx, py - cy) < R + 14;
      const clear = (label: Label) =>
        !label.leader || along(label).every(([px, py]) => own(px, py) || !taken.some((b) => px > b[0] - 5 && px < b[2] + 5 && py > b[1] - 5 && py < b[3] + 5));
      // Placed, a hairline is kept clear too: no name placed after it may run across it.
      const keep = (label: Label) => {
        add(label, true);
        pickBoxes.push(label.box);
        if (label.leader) {
          for (const [px, py] of along(label)) {
            if (own(px, py)) continue;
            const dot: Box = [px - 2, py - 2, px + 2, py + 2];
            taken.push(dot);
            pickBoxes.push(dot);
          }
        }
      };
      // The place it had stays first, so names do not hop about while the map moves.
      const before = this.labels.find((l) => l.key === `t:${node.id}` && l.offset);
      if (before?.offset && before.w === w) {
        const at: Label = { ...before, x: cx + before.offset.dx, y: cy + before.offset.dy };
        at.box = [at.x - w / 2 - 4, at.y - 2, at.x + w / 2 + 4, at.y + H];
        if (inView(at.box) && fits(at.box, 2) && clear(at)) {
          keep(at);
          return;
        }
      }
      // Nearest first: every side at one distance before a longer hairline.
      let last: Label | null = null;
      for (const gap of PICK_GAPS) {
        for (const [ux, uy] of PICK_DIRS) {
          const label = make(ux, uy, gap);
          if (!inView(label.box)) continue;
          last ??= label;
          if (fits(label.box, 2) && clear(label)) {
            keep(label);
            return;
          }
        }
      }
      keep(last ?? make(0, 1, 8));
    };

    for (const id of [f.hoverId, f.selectedId]) {
      const node = id ? model.byId.get(id) : undefined;
      if (node && !placed.some((l) => l.id === node.id)) name(node, true, undefined, true);
    }
    for (const id of f.named ?? []) {
      const node = model.byId.get(id);
      // A course's topics are named with the view's picks, below (S-181).
      if (node && !litIds.has(id) && !placed.some((l) => l.id === node.id)) name(node, false);
    }

    // 2. The view's answer, named at every zoom (S-187, S-181): a course's topics (the most built-on
    // first), the basics with why in a word or two, the best next steps numbered. They come before
    // the domain names: the answer is what the view is for, and a domain name can step aside.
    if (f.scopeTopics && f.scopeTopics.size > 0) {
      // S-244: from afar only the few a course rests on most are named, more as you come closer; the rest are
      // named only where they fit (never over another name), and the one under the pointer always is.
      const always = courseNameBudget(f.scale);
      let n = 0;
      for (const id of f.named ?? []) {
        const node = litIds.has(id) ? model.byId.get(id) : undefined;
        if (!node || placed.some((l) => l.id === id)) continue;
        // The few always named take a free spot near their mark; every other is named only where it fits.
        if (n++ < always || node.id === f.hoverId) placePick(node, {});
        else if (f.scale >= 0.5) name(node, true, undefined, false, 6, undefined, true);
      }
    } else {
      for (const node of lit) {
        if (placed.some((l) => l.id === node.id)) continue;
        // S-211: plain names: Next keeps only its number (Today's order), Foundations says nothing after the name.
        if (f.lens === 'foundations') placePick(node, {});
        else placePick(node, { rank: node.pick! + 1 });
      }
    }

    // 3. Domain names: above each territory, pinned below the top bar while the territory is in view.
    // One that would cover a pick's name or hairline steps up (or down) a line; only when no line is
    // free is it left out for now. Otherwise it is always shown.
    const narrow = f.width <= NARROW;
    // S-304: a domain in view whose name found no room (a narrow screen, zoomed far out). While there is one, the
    // clusters' names wait: a few cluster names over unnamed lands said less than nothing.
    let unnamed = false;
    if (f.scale < 1.7) {
      // S-304: 46 px above is a whole land's height on a narrow screen, where the name then lay on the domain above:
      // there it stands right above its own land, or on its top edge, and waits rather than lie on another's.
      const lift = narrow ? 24 : 46;
      const steps = narrow ? [0, 18] : [0, -18, -36, 18];
      for (const d of model.domains) {
        const b = domainBounds(d);
        const cx = sx(b.x);
        const top = sy(b.top);
        const bottom = sy(b.y + b.r);
        if (cx < -80 || cx > f.width + 80 || bottom < 110 || top > f.height) continue;
        const name = d.name.toUpperCase();
        // The count and share come with a closer look or the pointer; from afar the name is enough.
        const sub = f.scale >= 0.62 || f.activeGroup === d.id ? `${d.count} topics · ${Math.round(d.known * 100)}% known` : '';
        const w = Math.max(this.width(ctx, FONT.domain, name, 1.7), this.width(ctx, FONT.domainSub, sub));
        // Never cut by the edge of the screen: the name slides in, over its land.
        const x = Math.min(Math.max(cx, w / 2 + 20), f.width - w / 2 - 20);
        const y0 = Math.max(x - w / 2 < LENSBAR.right + 12 ? LENSBAR.bottom + 8 : 66, top - lift);
        const boxAt = (y: number): Box => [x - w / 2 - 8, y - 4, x + w / 2 + 8, y + (sub ? 36 : 20)];
        if (chrome.some((c) => overlaps(c, boxAt(y0)))) continue;
        const clearOfPicks = (box: Box) => !pickBoxes.some((p) => overlaps(p, box));
        // On another domain's land: the box reaches into one of its clusters' discs.
        const foreign = (box: Box) =>
          narrow &&
          model.regions.some((r) => {
            if (r.domainId === d.id) return false;
            const dx = Math.max(box[0] - sx(r.x), 0, sx(r.x) - box[2]);
            const dy = Math.max(box[1] - sy(r.y), 0, sy(r.y) - box[3]);
            return Math.hypot(dx, dy) < r.r * f.scale + 4;
          });
        const y =
          steps.map((step) => y0 + step).find((v) => v >= 66 && !chrome.some((c) => overlaps(c, boxAt(v))) && fits(boxAt(v)) && !foreign(boxAt(v))) ??
          (clearOfPicks(boxAt(y0)) && !foreign(boxAt(y0)) ? y0 : null);
        const inside = narrow && cx > 40 && cx < f.width - 40 && top > 110 && top < f.height - 80;
        if (y === null) {
          unnamed ||= inside;
          continue;
        }
        const box = boxAt(y);
        const named = add(
          {
            key: `d:${d.id}`,
            kind: 'domain',
            id: d.id,
            text: name,
            sub,
            x,
            y,
            box,
            strong: true,
            color: f.palette.domain(d.id),
            anchor: { dx: x - cx, dy: y - top },
          },
          // S-216: on a narrow screen the names that would lie on one another wait until you zoom in.
          !narrow,
          narrow ? 4 : 0,
        );
        if (!named) unnamed ||= inside;
      }
    }

    // 4. Cluster names ride the top edge of their region. The region under the pointer is always named.
    const regions = [...model.regions].sort(
      (a, b) =>
        Number(b.id === f.hoverRegion) - Number(a.id === f.hoverRegion) ||
        Number(shownBefore.has(`r:${b.id}`)) - Number(shownBefore.has(`r:${a.id}`)) ||
        b.count - a.count,
    );
    // R2b: no domain is a blank shape from afar: its largest cluster is named at every zoom.
    const lead = new Map<string, GRegion>();
    for (const region of model.regions) if ((lead.get(region.domainId)?.count ?? -1) < region.count) lead.set(region.domainId, region);
    for (const region of regions) {
      const x = sx(region.x);
      const cy = sy(region.y);
      const r = region.r * f.scale;
      if (!onScreen(x, cy, r)) continue;
      const pointed = region.id === f.hoverRegion || region.id === f.activeGroup;
      if (unnamed && !pointed) continue;
      const hovered = pointed || lead.get(region.domainId) === region;
      const w = this.width(ctx, FONT.region, region.name);
      // A name much wider than its region waits for a closer view.
      if (!hovered && w > r * 2 + 30) continue;
      const y = cy - r - 19;
      // Never cut by the edge of the screen; one half off waits until it is in view. S-304: on a narrow screen, which
      // opens on a part of the map, a domain's largest cluster waits too when the edge would cut its name.
      if (!(narrow ? pointed : hovered) && !inView([x - w / 2 - 6, y - 2, x + w / 2 + 6, y + 18])) continue;
      add(
        {
          key: `r:${region.id}`,
          kind: 'region',
          id: region.id,
          text: region.name,
          x,
          y,
          box: [x - w / 2 - 6, y - 2, x + w / 2 + 6, y + 18],
          strong: pointed,
          anchor: { dx: 0, dy: y - (cy - r) },
        },
        pointed,
        10,
      );
    }

    // 4b. S-225: the layers under the basics are named only close up, each layer a little closer than the
    // one above, and only where a name fits: after every other name of the view's answer, so they may wait.
    // A hovered basic names what lies under it through its own lines (`f.named`).
    if (f.lens === 'foundations' && !f.focus && !(f.scopeTopics && f.scopeTopics.size > 0)) {
      const deeper = model.nodes
        .filter((n) => n.basisDepth && f.scale >= (LAYER_NAMED_AT[n.basisDepth] ?? Infinity) && onScreen(sx(n.x ?? 0), sy(n.y ?? 0), 0))
        .sort((a, b) => a.basisDepth! - b.basisDepth! || b.importance - a.importance);
      for (const node of deeper) if (!placed.some((l) => l.id === node.id)) name(node, false);
    }

    // 5. Topic names by importance: the more hangs off a topic, the earlier it is named.
    if (f.scale >= 0.95) {
      const candidates = model.nodes
        .filter((n) => {
          if (f.fog && n.fogged) return false;
          if (emphasis(n, f) < 0.5) return false;
          if (f.scale < 0.98 + (1 - n.importance) * 1.05) return false;
          return onScreen(sx(n.x ?? 0), sy(n.y ?? 0), 0);
        })
        .sort(
          (a, b) =>
            Number(shownBefore.has(`t:${b.id}`)) - Number(shownBefore.has(`t:${a.id}`)) || b.importance - a.importance,
        );
      // Never a wall of text: about one name per 160 by 160 pixels of map, each with air around it.
      const limit = Math.round((f.width * f.height) / 34000);
      let count = placed.filter((l) => l.kind === 'topic').length;
      for (const node of candidates) {
        if (count >= limit) break;
        if (placed.some((l) => l.kind === 'topic' && l.id === node.id)) continue;
        if (name(node, false, undefined, false, 8)) count++;
      }
    }

    this.labels = placed;
  }

  /**
   * Places the names when the view has changed (or a few times a second), then moves every name to where
   * its subject is on this frame: a topic's point, a cluster's top, a domain's top centre. Called before
   * anything that reads the boxes (the scene's layers, hit tests), so names, washes and points never part.
   */
  update(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
    const moved =
      Math.abs(f.scale - this.lastScale) > this.lastScale * 0.004 ||
      Math.abs(f.origin.x - this.lastOrigin.x) * f.scale > 1.5 ||
      Math.abs(f.origin.y - this.lastOrigin.y) * f.scale > 1.5;
    const key = `${f.lens}|${f.hoverId}|${f.selectedId}|${f.fog}|${f.hoverRegion}|${model.nodes.length}|${f.scope?.size ?? 0}|${f.scopeTopics?.size ?? 0}|${f.width}|${f.named?.size ?? 0}|${f.ghost?.left.size ?? -1}|${f.keyOpen}|${f.panels.map((b) => b.map(Math.round).join(',')).join(';')}`;
    // Placement is the costly part: redo it when the view changes, otherwise a few times a second.
    if (moved || key !== this.lastKey || ++this.age > 20) {
      this.place(ctx, model, f);
      this.lastScale = f.scale;
      this.lastOrigin = { ...f.origin };
      this.lastKey = key;
      this.age = 0;
    }
    this.follow(model, f);
  }

  private follow(model: GraphModel, f: Frame): void {
    const sx = (x: number) => (x - f.origin.x) * f.scale;
    const sy = (y: number) => (y - f.origin.y) * f.scale;
    let regions: Map<string, GRegion> | null = null;
    for (const label of this.labels) {
      let x = label.x;
      let y = label.y;
      if (label.kind === 'topic') {
        const node = model.byId.get(label.id);
        if (!node) continue;
        if (label.offset) {
          x = sx(node.x ?? 0) + label.offset.dx;
          y = sy(node.y ?? 0) + label.offset.dy;
        } else ({ x, y } = nameSpot(node, f, label.side ?? 'below', label.w ?? 0));
      } else if (label.anchor && label.kind === 'region') {
        regions ??= new Map(model.regions.map((r) => [r.id, r]));
        const region = regions.get(label.id);
        if (!region) continue;
        x = sx(region.x) + label.anchor.dx;
        y = sy(region.y - region.r) + label.anchor.dy;
      } else if (label.anchor) {
        const domain = model.domains.find((d) => d.id === label.id);
        if (!domain) continue;
        const b = domainBounds(domain);
        x = sx(b.x) + label.anchor.dx;
        y = sy(b.top) + label.anchor.dy;
      }
      const dx = x - label.x;
      const dy = y - label.y;
      if (dx === 0 && dy === 0) continue;
      label.x = x;
      label.y = y;
      label.box = [label.box[0] + dx, label.box[1] + dy, label.box[2] + dx, label.box[3] + dy];
    }
  }

  /** Draws the names where `update` put them on this frame. */
  draw(ctx: CanvasRenderingContext2D, model: GraphModel, f: Frame): void {
    ctx.save();
    ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    // ADR 0029: a scene may give the names its own halo, or none.
    const halo = f.scene ? (f.scene.halo ?? 'rgba(0,0,0,0)') : f.palette.bg;
    const live = new Set<string>();
    const sx = (x: number) => (x - f.origin.x) * f.scale;
    const sy = (y: number) => (y - f.origin.y) * f.scale;

    for (const label of this.labels) {
      live.add(label.key);
      const current = this.alpha.get(label.key) ?? 0;
      const next = f.reducedMotion ? 1 : Math.min(1, current + 0.14);
      this.alpha.set(label.key, next);

      // `update` has moved every name to its subject on this frame.
      const { x, y } = label;
      const node = label.kind === 'topic' ? model.byId.get(label.id) : undefined;

      ctx.textAlign = 'center';
      // Outside a focused domain or cluster, names step back with the land.
      const veiled =
        f.scope !== null &&
        (label.kind === 'domain'
          ? !model.domains.find((d) => d.id === label.id)?.regions.some((r) => f.scope!.has(r.id))
          : label.kind === 'region'
            ? !f.scope.has(label.id)
            : !f.scope.has(model.byId.get(label.id)?.clusterId ?? '') || (f.scopeTopics !== null && !f.scopeTopics.has(label.id)));
      const fade = veiled ? 0.3 : 1;
      if (label.kind === 'domain') {
        const active = f.activeGroup === label.id;
        ctx.globalAlpha = next * fade;
        ctx.font = FONT.domain;
        ctx.letterSpacing = '3px';
        ctx.lineWidth = 5;
        ctx.strokeStyle = halo;
        ctx.strokeText(label.text, x, y);
        ctx.fillStyle = f.palette.ink;
        ctx.fillText(label.text, x, y);
        ctx.letterSpacing = '0px';
        if (active) ctx.fillRect(x - 16, y + 17, 32, 1);
        ctx.font = FONT.domainSub;
        ctx.lineWidth = 4;
        ctx.strokeText(label.sub ?? '', x, y + 20);
        // Quiet under its name; on a scene's textured ground the half ink left only the halo's outline (Grass), so it steps up.
        ctx.globalAlpha = next * (f.scene ? 0.85 : 0.5) * fade;
        ctx.fillText(label.sub ?? '', x, y + 20);
      } else if (label.kind === 'region') {
        const active = f.activeGroup === label.id;
        const lit = active || label.strong;
        ctx.globalAlpha = next * fade * (f.focus && !lit ? 0.4 : 1);
        ctx.font = FONT.region;
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = halo;
        ctx.strokeText(label.text, x, y);
        // Quiet until you are close or pointing at it. S-304: from afar only on the dark grounds; on a light one
        // the quieter ink was about 3.3:1, too faint to read.
        ctx.fillStyle = f.palette.ink;
        ctx.globalAlpha *= lit ? 1 : f.scale < 0.8 && f.palette.name === 'dark' ? 0.5 : 0.66;
        // /jury (Phase 9, option 5b): on a scene that draws names with no halo, a soft glow of the ground under a
        // region's name, so it stays clear of the dots and contours it sits on.
        if (f.scene && !f.scene.halo) {
          ctx.shadowColor = f.palette.bg;
          ctx.shadowBlur = 6 * f.dpr;
          ctx.fillText(label.text, x, y);
          ctx.shadowBlur = 0;
          ctx.shadowColor = 'transparent';
        }
        ctx.fillText(label.text, x, y);
      } else {
        // A name set apart from its point hangs on a hairline from the ring.
        if (label.leader && node) {
          const px = sx(node.x ?? 0);
          const py = sy(node.y ?? 0);
          ctx.globalAlpha = next * fade * 0.45;
          ctx.strokeStyle = f.palette.ink;
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(px + label.leader.x1, py + label.leader.y1);
          ctx.lineTo(px + label.leader.x2, py + label.leader.y2);
          ctx.stroke();
        }
        ctx.globalAlpha = next * fade;
        ctx.font = label.strong ? FONT.topicStrong : FONT.topic;
        const textWidth = this.width(ctx, ctx.font, label.text);
        const noteWidth = label.note ? this.width(ctx, FONT.topic, label.note) + 7 : 0;
        let left = x - (textWidth + noteWidth) / 2;
        if (label.rank !== undefined) {
          const rankWidth = this.width(ctx, FONT.rank, String(label.rank)) + 6;
          left = x - (textWidth + rankWidth + noteWidth) / 2;
          ctx.textAlign = 'left';
          ctx.font = FONT.rank;
          ctx.lineWidth = 4;
          ctx.strokeStyle = halo;
          ctx.strokeText(String(label.rank), left, y + 0.5);
          // Numbers in ink; the accent is the triangle's alone.
          ctx.fillStyle = f.palette.ink;
          ctx.fillText(String(label.rank), left, y + 0.5);
          left += rankWidth;
          ctx.font = label.strong ? FONT.topicStrong : FONT.topic;
        }
        ctx.textAlign = 'left';
        ctx.lineWidth = 4;
        ctx.strokeStyle = halo;
        ctx.strokeText(label.text, left, y);
        ctx.fillStyle = f.palette.ink;
        ctx.globalAlpha = next * fade * (label.strong ? 1 : 0.62);
        ctx.fillText(label.text, left, y);
        if (label.note) {
          // The reason in quiet ink: the accent on paper is too light for small words.
          const at = left + textWidth + 7;
          ctx.font = FONT.topic;
          ctx.globalAlpha = next * fade;
          ctx.strokeText(label.note, at, y + 0.5);
          ctx.fillStyle = f.palette.ink;
          ctx.globalAlpha = next * fade * 0.68;
          ctx.fillText(label.note, at, y + 0.5);
        }
      }
    }
    for (const key of this.alpha.keys()) if (!live.has(key)) this.alpha.delete(key);
    ctx.restore();
    ctx.globalAlpha = 1;
  }
}

/** The region under a map point, if any. */
export function regionAt(model: GraphModel, x: number, y: number): GRegion | null {
  for (const region of model.regions) {
    if (Math.hypot(x - region.x, y - region.y) <= region.r) return region;
  }
  return null;
}
