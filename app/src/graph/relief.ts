import type { GNode, GraphModel } from './model';

/**
 * The relief (ADR 0005, ADR 0025): the land the learner holds. Every known topic raises the ground
 * around it by its level, dimmed by forgetting; a second field, from every topic, outlines the
 * ground the map covers in pencil. Both live on one grid, kept up to date topic by topic, and are
 * drawn by the GPU (`GlRelief`) or, where WebGL2 is missing, traced on the CPU (`paint.ts`).
 */

/** Map units between grid points. */
export const CELL = 10;
export const LAND_SIGMA = 36;
export const GROUND_SIGMA = 30;
/** The pencil outline of the ground the map covers. */
export const GROUND_LEVEL = 0.42;
/**
 * S-252: the pencil outlines unlearned ground only: known land is taken out of the covered ground this many
 * times over, so known topics leave no loose pencil curls beside their coast (the coast outlines them).
 */
export const PENCIL_KNOWN = 1.5;
/**
 * Contour heights: five, spaced wider as the land rises, so even the highest ground carries only a
 * handful. The first is the coastline of known ground.
 */
export const LEVELS = [0.08, 0.67, 2.0, 4.2, 7.2];
/**
 * S-252: closer in, the upper lines give way (fewer contours as you zoom in, never more): each is
 * drawn in full up to this scale and has faded out at `LEVEL_FADE_SPAN` times it.
 */
const LEVEL_FADE = [Infinity, Infinity, 2.4, 1.5, 0.95];
const LEVEL_FADE_SPAN = 1.6;
/** Contour lines never come closer than this many screen pixels... */
export const MIN_LINE_GAP = 7;
/** ...nor closer than this many map units, so zooming in does not bring more of them out. */
export const MIN_LINE_GAP_MAP = 14;

/** How strongly contour `i` shows at a zoom, 0..1. */
export function levelFade(i: number, scale: number): number {
  const at = LEVEL_FADE[i] ?? Infinity;
  if (!Number.isFinite(at)) return 1;
  return Math.max(0, Math.min(1, (at * LEVEL_FADE_SPAN - scale) / (at * (LEVEL_FADE_SPAN - 1))));
}

/** The smallest gap between two contour lines, in map units, at a zoom. */
export const lineGap = (scale: number): number => Math.max(MIN_LINE_GAP / scale, MIN_LINE_GAP_MAP);

/**
 * How much a level counts towards the height of the land. A level shown in a
 * session or set by the learner counts in full; one only guessed from the
 * profile, or inferred, raises a little less land. This stays inside the
 * drawing: the marks and the words show the level alone (S-128).
 */
export const trust = (evidence: string): number => (evidence === 'estimated' ? 0.6 : evidence === 'inferred' ? 0.85 : 1);

/** What a topic holds right now: its level, dimmed by forgetting, a little more for load-bearing ones, and only partly while the level is a guess. */
export function held(n: GNode, fog: boolean): number {
  if (n.fogged && fog) return 0;
  return Math.round((n.level / 3) * trust(n.evidence) * (0.35 + 0.65 * n.recall) * (0.75 + n.importance * 0.5) * 1000) / 1000;
}

/** Cost of the relief, readable from tests and the console. */
export const reliefStats = { builds: 0, buildMs: 0, patches: 0, patchMs: 0, renders: 0, renderMs: 0, gpu: false, scene: 0 };
(globalThis as { __reliefStats?: typeof reliefStats }).__reliefStats = reliefStats;

/** A block of cells, inclusive: [i0, j0, i1, j1]. */
export type Cells = [number, number, number, number];

export interface SyncOptions {
  /** Map units a topic may drift before its contribution is moved (0: every change, for the GPU). */
  slack: (holds: boolean) => number;
  /** At most this many topics are moved per call, those that moved furthest first; the rest catch up. */
  cap: number;
  /** When more than this many topics move at once, the fields are only brought up to date this often (ms). */
  massMs: number;
}

/** The result of a sync: rebuilt from scratch, or the blocks of cells that changed (none when nothing did). */
export interface Sync {
  fresh: boolean;
  mass: boolean;
  rects: Cells[];
}

export class HeightField {
  gx = 0;
  gy = 0;
  cols = 0;
  rows = 0;
  land = new Float32Array(0);
  dens = new Float32Array(0);
  /** Counts every change to the fields, so whatever is drawn from them knows when it is out of date. */
  version = 0;
  /** Where each topic's contribution currently sits in the fields. */
  private placed = new Map<string, { x: number; y: number; a: number }>();
  private count = -1;
  private fog = false;
  private patchedAt = 0;

  get box() {
    return { x: this.gx, y: this.gy, w: (this.cols - 1) * CELL, h: (this.rows - 1) * CELL };
  }

  get empty(): boolean {
    return this.cols === 0;
  }

  /** Adds `a` times a bell around (x, y) to a field and returns the cells it touched. */
  private splat(field: Float32Array, x: number, y: number, a: number, sigma: number): Cells {
    const s = sigma / CELL;
    const reach = Math.ceil(s * 3);
    const cx = (x - this.gx) / CELL;
    const cy = (y - this.gy) / CELL;
    const i0 = Math.max(0, Math.floor(cx - reach)), i1 = Math.min(this.cols - 1, Math.ceil(cx + reach));
    const j0 = Math.max(0, Math.floor(cy - reach)), j1 = Math.min(this.rows - 1, Math.ceil(cy + reach));
    const k = 1 / (2 * s * s);
    const wx = new Float32Array(i1 - i0 + 1);
    for (let i = i0; i <= i1; i++) wx[i - i0] = Math.exp(-((i - cx) ** 2) * k);
    for (let j = j0; j <= j1; j++) {
      const wy = a * Math.exp(-((j - cy) ** 2) * k);
      const row = j * this.cols;
      for (let i = i0; i <= i1; i++) field[row + i]! += wy * wx[i - i0]!;
    }
    return [i0, j0, i1, j1];
  }

  /** Starts over: a grid around every topic and both fields. */
  private rebuild(model: GraphModel, fog: boolean): void {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of model.nodes) {
      x0 = Math.min(x0, n.x ?? 0); y0 = Math.min(y0, n.y ?? 0); x1 = Math.max(x1, n.x ?? 0); y1 = Math.max(y1, n.y ?? 0);
    }
    const pad = 280;
    this.gx = x0 - pad; this.gy = y0 - pad;
    this.cols = Math.ceil((x1 - x0 + 2 * pad) / CELL) + 1;
    this.rows = Math.ceil((y1 - y0 + 2 * pad) / CELL) + 1;
    this.land = new Float32Array(this.cols * this.rows);
    this.dens = new Float32Array(this.cols * this.rows);
    this.placed.clear();
    for (const n of model.nodes) {
      const at = { x: n.x ?? 0, y: n.y ?? 0, a: held(n, fog) };
      if (at.a > 0) this.splat(this.land, at.x, at.y, at.a, LAND_SIGMA);
      this.splat(this.dens, at.x, at.y, 1, GROUND_SIGMA);
      this.placed.set(n.id, at);
    }
    this.count = model.nodes.length;
    this.fog = fog;
    this.version++;
  }

  /** Brings the fields up to date with the topics: only the contribution of those that moved or changed is taken out and put back. */
  sync(model: GraphModel, fog: boolean, options: SyncOptions): Sync {
    const now = performance.now();
    if (model.nodes.length === 0) return { fresh: false, mass: false, rects: [] };
    let fresh = this.empty || this.count !== model.nodes.length || this.fog !== fog;
    let moved: GNode[] = [];
    const far = new Map<GNode, number>();
    if (!fresh) {
      const margin = 3 * LAND_SIGMA + CELL;
      const box = this.box;
      for (const n of model.nodes) {
        const at = this.placed.get(n.id);
        const x = n.x ?? 0, y = n.y ?? 0;
        if (!at || x < box.x + margin || y < box.y + margin || x > box.x + box.w - margin || y > box.y + box.h - margin) {
          fresh = true;
          break;
        }
        const a = held(n, fog);
        const d = Math.max(Math.abs(x - at.x), Math.abs(y - at.y));
        if (a !== at.a || d > options.slack(a > 0 || at.a > 0)) {
          moved.push(n);
          far.set(n, a !== at.a ? Infinity : d);
        }
      }
    }
    if (fresh) {
      this.rebuild(model, fog);
      reliefStats.builds++;
      reliefStats.buildMs += performance.now() - now;
      return { fresh: true, mass: false, rects: [] };
    }
    if (moved.length === 0) return { fresh: false, mass: false, rects: [] };
    const mass = moved.length > 320;
    if (mass && now - this.patchedAt < options.massMs) return { fresh: false, mass: true, rects: [] };
    if (!mass && moved.length > options.cap) moved = moved.sort((p, q) => far.get(q)! - far.get(p)!).slice(0, options.cap);
    const rects: Cells[] = [];
    for (const n of moved) {
      const at = this.placed.get(n.id)!;
      const next = { x: n.x ?? 0, y: n.y ?? 0, a: held(n, fog) };
      const r: Cells = [Infinity, Infinity, -Infinity, -Infinity];
      const grow = (q: Cells) => {
        r[0] = Math.min(r[0], q[0]); r[1] = Math.min(r[1], q[1]); r[2] = Math.max(r[2], q[2]); r[3] = Math.max(r[3], q[3]);
      };
      if (at.a > 0) grow(this.splat(this.land, at.x, at.y, -at.a, LAND_SIGMA));
      if (next.a > 0) grow(this.splat(this.land, next.x, next.y, next.a, LAND_SIGMA));
      if (at.x !== next.x || at.y !== next.y) {
        grow(this.splat(this.dens, at.x, at.y, -1, GROUND_SIGMA));
        grow(this.splat(this.dens, next.x, next.y, 1, GROUND_SIGMA));
      }
      this.placed.set(n.id, next);
      if (r[0] <= r[2]) rects.push(r);
    }
    this.version++;
    this.patchedAt = now;
    reliefStats.patches++;
    reliefStats.patchMs += performance.now() - now;
    return { fresh: false, mass, rects: mass ? [[0, 0, this.cols - 1, this.rows - 1]] : joinRects(rects) };
  }
}

/** Joins blocks of cells that touch, so no cell is handled twice. */
export function joinRects(rects: Cells[]): Cells[] {
  const out = rects.map((r): Cells => [...r]);
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const p = out[i]!, q = out[j]!;
        if (p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3]) {
          out[i] = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])];
          out.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return out;
}

/** What the GPU needs to know about the frame. */
export interface ReliefView {
  origin: { x: number; y: number };
  scale: number;
  dpr: number;
  /** CSS pixels. */
  width: number;
  height: number;
  dark: boolean;
  contour: string;
  pencil: string;
  /** 0..1, everything dims while a topic is in focus. */
  dim: number;
}

/**
 * ADR 0029: an animated scene's ground, drawn by `GlRelief` in place of the relief, on the same canvas and from the
 * same field texture (`scenes/ground.ts`). The relief's own program comes back when the scene leaves.
 */
export interface GroundScene {
  /** Draws the whole canvas (opaque) from the field; `field` is bound on texture unit 0. */
  draw(gl: WebGL2RenderingContext, field: HeightField, fieldTexture: WebGLTexture, view: ReliefView): void;
  /** The ground changes by itself this frame (an animation, a healing disturbance, an easing level). */
  wants(): boolean;
  /** Frees what it made on this context. */
  release(gl: WebGL2RenderingContext): void;
}

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

// One pass over the screen: the height at each pixel from the grid (a cubic B-spline through four
// linear taps, so the land is smooth at any zoom and moves without steps), a glow that rises with it,
// the contour lines and the pencil outline as anti-aliased isolines of constant screen width.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uField;
uniform vec2 uOrigin;
uniform float uScale;
uniform float uDpr;
uniform float uHeight;
uniform vec2 uGrid;
uniform float uCell;
uniform float uLevels[5];
uniform float uAlpha[5];
uniform float uStep[5];
uniform float uGap;
uniform float uWidth;
uniform float uPencilWidth;
uniform float uPencilAlpha;
uniform float uGround;
uniform float uCoast;
uniform float uKnown;
uniform vec3 uContour;
uniform vec3 uPencil;
uniform float uGlowCap;
uniform float uDim;
out vec4 outColor;

vec4 cubic(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x;
  float y = s.y - 4.0 * s.x;
  float z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0);
}

vec2 sampleField(vec2 t) {
  vec2 size = vec2(textureSize(uField, 0));
  t -= 0.5;
  vec2 f = fract(t);
  t -= f;
  vec4 xc = cubic(f.x);
  vec4 yc = cubic(f.y);
  vec4 c = t.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 o = (c + vec4(xc.yw, yc.yw) / s) / size.xxyy;
  vec2 s0 = texture(uField, o.xz).rg;
  vec2 s1 = texture(uField, o.yz).rg;
  vec2 s2 = texture(uField, o.xw).rg;
  vec2 s3 = texture(uField, o.yw).rg;
  float sx = s.x / (s.x + s.y);
  float sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}

// Coverage of an isoline of 'h' at 'level', 'width' device pixels wide; 'g' is how much h changes per pixel.
float isoline(float h, float level, float g, float width) {
  float d = abs(h - level) / max(g, 1e-7);
  return clamp(max(width, 1.0) * 0.5 + 0.5 - d, 0.0, 1.0) * min(width, 1.0);
}

void main() {
  vec2 css = vec2(gl_FragCoord.x, uHeight - gl_FragCoord.y) / uDpr;
  vec2 map = uOrigin + css / uScale;
  // Grid point i sits at the middle of texel i.
  vec2 v = sampleField((map - uGrid) / uCell + 0.5);
  float land = v.x;
  float dens = v.y;
  float g = length(vec2(dFdx(land), dFdy(land)));
  // How fast the land rises per map unit.
  float rise = g * uDpr * uScale;

  float glow = min(uGlowCap, max(0.0, land - 0.05) * 30.0) / 255.0;
  // Half a step of noise, so the soft ground shows no bands of one shade up close.
  glow = max(0.0, glow + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0 * step(0.001, glow));
  vec4 col = vec4(uContour * glow, glow);

  float line = 0.0;
  for (int i = 0; i < 5; i++) {
    if (uAlpha[i] <= 0.0) continue;
    float c = isoline(land, uLevels[i], g, uWidth) * uAlpha[i];
    // Where the ground is so steep that the next line would come closer than the gap, this one gives way, softly.
    if (i > 0) c *= smoothstep(uGap * 0.75, uGap * 1.1, uStep[i] / max(rise, 1e-7));
    // Lines that meet never add up.
    line = max(line, c);
  }
  // The pencil outline of unlearned ground, left out where the coast of known ground runs beside it.
  float ground = dens - uKnown * land;
  float gd = length(vec2(dFdx(ground), dFdy(ground)));
  float pencil = isoline(ground, uGround, gd, uPencilWidth) * uPencilAlpha * (1.0 - smoothstep(uCoast * 0.2, uCoast * 0.75, land));

  col = vec4(uPencil * pencil, pencil) + col * (1.0 - pencil);
  col = vec4(uContour * line, line) + col * (1.0 - line);
  outColor = col * uDim;
}`;

/** WebGL renderers that run on the CPU. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/**
 * S-252, ADR 0025: the relief drawn by the GPU on its own canvas under the map. The fields go up as one
 * small two-channel texture, and only the blocks that changed are sent again, so a drag costs a few
 * kilobytes a frame; nothing is drawn when neither the land nor the view changed.
 */
export class GlRelief {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private size = { cols: 0, rows: 0 };
  private staging = new Float32Array(0);
  private version = -1;
  private key = '';
  private scene: GroundScene | null = null;
  lost = false;

  private constructor(private canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl;
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
    this.program = program;
    gl.useProgram(program);
    // One triangle over the whole screen.
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.BLEND);
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.lost = true;
    });
  }

  /**
   * A renderer on this canvas, or null where WebGL2 is missing or only emulated on the CPU
   * (`failIfMajorPerformanceCaveat`): there a shader over the whole screen is slower than the 2D tiles.
   */
  static create(canvas: HTMLCanvasElement): GlRelief | null {
    try {
      const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: true });
      if (!gl) return null;
      // Some browsers hand out a CPU-emulated context anyway; it names itself.
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      if (SOFTWARE.test(renderer)) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return null;
      }
      return new GlRelief(canvas, gl);
    } catch {
      return null;
    }
  }

  /** The context is gone, whether or not its (asynchronous) lost event has arrived yet. */
  get dead(): boolean {
    return this.lost || this.gl.isContextLost();
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name)!;
  }

  /** Sends the fields, whole or only the blocks that changed. */
  private upload(field: HeightField, sync: Sync): void {
    const gl = this.gl;
    const { cols, rows } = field;
    const whole = sync.fresh || this.size.cols !== cols || this.size.rows !== rows || this.version < 0;
    const blocks: Cells[] = whole ? [[0, 0, cols - 1, rows - 1]] : sync.rects;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    for (const [i0, j0, i1, j1] of blocks) {
      const w = i1 - i0 + 1;
      const h = j1 - j0 + 1;
      if (this.staging.length < w * h * 2) this.staging = new Float32Array(w * h * 2);
      const data = this.staging;
      for (let j = 0; j < h; j++) {
        const row = (j0 + j) * cols + i0;
        for (let i = 0; i < w; i++) {
          data[(j * w + i) * 2] = field.land[row + i]!;
          data[(j * w + i) * 2 + 1] = field.dens[row + i]!;
        }
      }
      if (whole) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, w, h, 0, gl.RG, gl.FLOAT, data.subarray(0, w * h * 2));
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, i0, j0, w, h, gl.RG, gl.FLOAT, data.subarray(0, w * h * 2));
    }
    this.size = { cols, rows };
    this.version = field.version;
  }

  /** ADR 0029: an animated scene's ground instead of the relief (null: the relief again). */
  setScene(scene: GroundScene | null): void {
    if (scene === this.scene) return;
    if (this.scene && !this.dead) this.scene.release(this.gl);
    this.scene = scene;
    this.key = '';
  }

  draw(field: HeightField, sync: Sync, view: ReliefView): void {
    const gl = this.gl;
    if (this.dead) return;
    const start = performance.now();
    if (sync.fresh || sync.rects.length > 0 || this.version < 0 || this.size.cols !== field.cols) this.upload(field, sync);
    const w = Math.max(1, Math.round(view.width * view.dpr));
    const h = Math.max(1, Math.round(view.height * view.dpr));
    const key = `${field.version}|${w}|${h}|${view.scale}|${view.origin.x}|${view.origin.y}|${view.dim}|${view.contour}|${view.pencil}|${view.dark}`;
    // A scene's ground also redraws while it changes by itself; a still one only with the land or the view.
    if (key === this.key && !this.scene?.wants()) return;
    this.key = key;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.scene) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      this.scene.draw(gl, field, this.texture, view);
      reliefStats.gpu = true;
      reliefStats.renders++;
      reliefStats.scene++;
      reliefStats.renderMs += performance.now() - start;
      return;
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    gl.uniform1i(this.u('uField'), 0);
    gl.uniform2f(this.u('uOrigin'), view.origin.x, view.origin.y);
    gl.uniform1f(this.u('uScale'), view.scale);
    gl.uniform1f(this.u('uDpr'), view.dpr);
    gl.uniform1f(this.u('uHeight'), h);
    gl.uniform2f(this.u('uGrid'), field.gx, field.gy);
    gl.uniform1f(this.u('uCell'), CELL);
    gl.uniform1fv(this.u('uLevels'), LEVELS);
    const strength = view.dark ? 0.44 : 0.5;
    gl.uniform1fv(this.u('uAlpha'), LEVELS.map((_, i) => strength * levelFade(i, view.scale)));
    gl.uniform1fv(this.u('uStep'), LEVELS.map((level, i) => (i === 0 ? 1 : level - LEVELS[i - 1]!)));
    gl.uniform1f(this.u('uGap'), lineGap(view.scale));
    gl.uniform1f(this.u('uWidth'), 0.9 * view.dpr);
    gl.uniform1f(this.u('uPencilWidth'), 0.7 * view.dpr);
    gl.uniform1f(this.u('uPencilAlpha'), view.dark ? 0.2 : 0.34);
    gl.uniform1f(this.u('uGround'), GROUND_LEVEL);
    gl.uniform1f(this.u('uCoast'), LEVELS[0]!);
    gl.uniform1f(this.u('uKnown'), PENCIL_KNOWN);
    gl.uniform3fv(this.u('uContour'), rgb(view.contour));
    gl.uniform3fv(this.u('uPencil'), rgb(view.pencil));
    gl.uniform1f(this.u('uGlowCap'), view.dark ? 46 : 42);
    gl.uniform1f(this.u('uDim'), view.dim);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    reliefStats.gpu = true;
    reliefStats.renders++;
    reliefStats.renderMs += performance.now() - start;
  }

  /** Leaves the canvas empty (the 2D fallback draws instead, or the map is empty). */
  clear(): void {
    if (this.dead || this.key === '') return;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.key = '';
  }
}
