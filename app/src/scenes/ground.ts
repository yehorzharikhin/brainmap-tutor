import { CELL, GROUND_LEVEL, LEVELS, PENCIL_KNOWN, levelFade, lineGap, type GroundScene, type HeightField, type ReliefView } from '../graph/relief';
import { paperNoise } from '../lib/grain';
import type { Scene, ScenePalette } from './types';

/**
 * ADR 0029: a scene's ground on the GPU. `GlRelief` hands over its context and its field texture; this draws one
 * full-screen pass of PRELUDE + HELPERS + the scene's `fragment` + MAIN, after a tiny pass that heals the
 * disturbance texture and adds this frame's stamps. The prelude and helpers are the design prototypes' harness
 * (so a prototype's GLSL ports unchanged), with `terrain()` added and the boil gone.
 */

/** What the ground needs from the runtime each draw. */
export interface GroundState {
  readonly time: number;
  readonly dt: number;
  readonly level: number;
  readonly palette: ScenePalette;
  /** The newest main fly-by: its progress (-1 none) and where it is (map units). */
  readonly fly: { t: number; x: number; y: number } | null;
  readonly pointer: { x: number; y: number };
  readonly uniforms: ReadonlyMap<string, number[]>;
  /** This frame's stamps, taken (at most 16 a frame). */
  takeStamps(): Stamp[];
  /** The disturbance has healed (no pass needed) when this is past. */
  healUntil: number;
  /** The field last drawn from, kept for `api.field` and the agents that follow the land. */
  field: HeightField | null;
  /** Px per map unit for agents and effects drawn by the ground (`uFxScale`): taps, a fly-by's light, a ray; they keep their size on the map. */
  readonly fxScale: number;
}

export interface Stamp {
  x: number;
  y: number;
  radius: number;
  r: number;
  g: number;
  add: boolean;
  edge: number;
}

const VERTEX = `#version 300 es
layout(location = 0) in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const PRELUDE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uField, uDisturb, uNoise;
uniform vec2 uOrigin, uGrid, uPointer, uFlyPos;
uniform float uScale, uFxScale, uDpr, uHeight, uCell, uTime, uFly, uMotion, uDim;
uniform vec4 uDisturbBox;
uniform vec3 uBg, uSurface, uInk, uContour, uPencil;
uniform float uLevels[5], uLevelFade[5], uStep[5];
uniform float uGap, uGroundLevel, uKnownCut;
`;

/** The design prototypes' helpers, unchanged, plus `terrain()`. */
export const HELPERS = `
// ---- the land: a cubic B-spline through four linear taps of the field texture (relief.ts) ----
vec4 cubic_(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v; vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0);
}
// x: known land (0 at sea, LEVELS up the hills), y: covered ground. 4 texture reads.
vec2 field(vec2 map) {
  vec2 t = (map - uGrid) / uCell + 0.5;
  vec2 size = vec2(textureSize(uField, 0));
  t -= 0.5; vec2 f = fract(t); t -= f;
  vec4 xc = cubic_(f.x), yc = cubic_(f.y);
  vec4 c = t.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 o = (c + vec4(xc.yw, yc.yw) / s) / size.xxyy;
  vec2 s0 = texture(uField, o.xz).rg, s1 = texture(uField, o.yz).rg, s2 = texture(uField, o.xw).rg, s3 = texture(uField, o.yw).rg;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}
float rate(float v) { return length(vec2(dFdx(v), dFdy(v))); }
vec2 fieldGrad(float v) { return vec2(dFdx(v), -dFdy(v)) * uDpr * uScale; }
float isolineG(float v, float level, float g, float widthPx) {
  float w = widthPx * uDpr, d = abs(v - level) / max(g, 1e-7);
  return clamp(max(w, 1.0) * 0.5 + 0.5 - d, 0.0, 1.0) * min(w, 1.0);
}
float isoline(float v, float level, float widthPx) { return isolineG(v, level, rate(v), widthPx); }
float contourLine(int i, float land, float g, float widthPx) {
  float c = isolineG(land, uLevels[i], g, widthPx) * uLevelFade[i];
  if (i > 0) c *= smoothstep(uGap * 0.75, uGap * 1.1, uStep[i] / max(g * uDpr * uScale, 1e-7));
  return c;
}
float contours(float land, float g, float widthPx) {
  float l = 0.0;
  for (int i = 0; i < 5; i++) l = max(l, contourLine(i, land, g, widthPx));
  return l;
}
float groundValue(vec2 f) { return f.y - uKnownCut * f.x; }
float groundLineG(vec2 f, float gv, float g, float widthPx) {
  return isolineG(gv, uGroundLevel, g, widthPx) * (1.0 - smoothstep(uLevels[0] * 0.2, uLevels[0] * 0.75, f.x));
}
float groundLine(vec2 f, float widthPx) { float gv = groundValue(f); return groundLineG(f, gv, rate(gv), widthPx); }
// ADR 0029, the owner's rule for every scene: known land, then weak ground (covered but not known), then the
// background, in one smooth step. x: how much this is known land (it rises across the coast), y: weak ground
// (covered: the density of topics past the pencil outline's level), z: the background; x + y + z = 1.
vec3 terrain(vec2 f) {
  float known = smoothstep(uLevels[0] * 0.6, uLevels[0] * 1.4, f.x);
  float weak = smoothstep(uGroundLevel * 0.75, uGroundLevel * 1.1, f.y) * (1.0 - known);
  return vec3(known, weak, 1.0 - known - weak);
}
// Known land's terraces, as Grass's lawn steps (the owner: well known, medium and weak must read apart in every
// scene): x how many contour steps above the coast this point stands (0..4, each step crisp over a device pixel), y
// how near it is to the inside of the step below it (1 at the step, 0 by px CSS px in), for a shade along each step.
// They keep their tone at every zoom; only the step lines give way, as the contours do.
vec2 terraces(float land, float g, float px) {
  float tier = 0.0, edge = 0.0;
  for (int i = 1; i < 5; i++) {
    if (land < uLevels[i] - 3.0 * g) break;
    float d = (land - uLevels[i]) / max(g, 1e-7);
    float on = clamp(d + 0.5, 0.0, 1.0);
    tier += on;
    edge = max(edge, on * (1.0 - smoothstep(0.0, px * uDpr, d)));
  }
  return vec2(tier, edge);
}
// ---- noise: hash() takes a lattice cell (it floors its argument); noise() is smooth value noise ----
float hash(vec2 p) { vec3 q = fract(floor(p).xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), u.x), u.y);
}
float fbm(vec2 p, int octaves) {
  float a = 0.5, s = 0.0, n = 0.0;
  for (int i = 0; i < 3; i++) { if (i >= octaves) break; s += a * noise(p); n += a; p = p * 2.03 + 17.1; a *= 0.5; }
  return s / n;
}
// The tiling paper noise (lib/grain.ts), 256 px: r fine, g medium, b fibres, a white. 1 read.
vec4 noiseTex(vec2 px) { return texture(uNoise, px / 256.0); }
// The disturbance at a map point (r, g in 0..1), stamped from JS, healing at the scene's rate. 1 read.
vec2 disturb(vec2 map) { return texture(uDisturb, (map - uDisturbBox.xy) / uDisturbBox.zw).rg; }
`;

// The page dims while a topic is in focus, as the relief does: the ground eases towards the open background.
const MAIN = `
out vec4 outColor;
void main() {
  vec2 css = vec2(gl_FragCoord.x, uHeight - gl_FragCoord.y) / uDpr;
  vec3 col = ground(uOrigin + css / uScale, css);
  outColor = vec4(mix(uBg, col, uDim), 1.0);
}`;

const DISTURB = `#version 300 es
precision highp float;
uniform sampler2D uPrev;
uniform vec2 uSize, uKeep;
uniform vec4 uBox;
uniform int uCount;
uniform vec4 uA[16], uB[16];
uniform float uSeed;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 v = texture(uPrev, uv).rg * uKeep;
  vec2 map = uBox.xy + uv * uBox.zw;
  for (int i = 0; i < 16; i++) {
    if (i >= uCount) break;
    float w = 1.0 - smoothstep(1.0 - uA[i].w, 1.0, length(map - uA[i].xy) / uA[i].z);
    vec2 s = uB[i].rg * w;
    v = uB[i].b > 0.5 ? v + s : max(v, s);
  }
  float h = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
  o = vec4(floor(clamp(v, 0.0, 1.0) * 255.0 + h) / 255.0, 0.0, 1.0);
}`;

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const cap = (k: string) => `u${k[0]!.toUpperCase()}${k.slice(1)}`;

interface Program {
  program: WebGLProgram;
  loc: Map<string, WebGLUniformLocation | null>;
}

/** The full GLSL source of a scene's ground pass (exported for the shader test). */
export function groundSource(scene: Pick<Scene, 'colors' | 'uniforms' | 'fragment'>): string {
  const colors = Object.keys(scene.colors ?? {}).map((k) => `uniform vec3 ${cap(k)};\n`).join('');
  const own = Object.entries(scene.uniforms ?? {})
    .map(([k, type]) => {
      const m = /^(\w+)\[(\d+)\]$/.exec(type);
      return m ? `uniform ${m[1]} ${k}[${m[2]}];\n` : `uniform ${type} ${k};\n`;
    })
    .join('');
  return PRELUDE + colors + own + HELPERS + scene.fragment + MAIN;
}

export class SceneGround implements GroundScene {
  private gl: WebGL2RenderingContext | null = null;
  private ground: Program | null = null;
  private heal: Program | null = null;
  private noise: WebGLTexture | null = null;
  private own: Array<[string, WebGLTexture]> = [];
  private dist = { w: 0, h: 0, tex: [] as WebGLTexture[], fbo: [] as WebGLFramebuffer[], cur: 0, box: { x: 0, y: 0, w: 1, h: 1 }, key: '' };
  private frameNo = 0;
  /** Set by the runtime: the ground changes by itself this frame. */
  wanted = false;
  /** Set while the disturbance still heals. */
  private healing = false;

  constructor(
    private scene: Scene,
    private state: GroundState,
  ) {}

  wants(): boolean {
    return this.wanted || this.healing || this.state.healUntil > this.state.time;
  }

  private compile(gl: WebGL2RenderingContext, fragment: string): Program {
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`scene ${this.scene.id}: ${gl.getShaderInfoLog(s) ?? 'shader'}`);
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`scene ${this.scene.id}: ${gl.getProgramInfoLog(program) ?? 'program'}`);
    return { program, loc: new Map() };
  }

  private u(p: Program, name: string): WebGLUniformLocation | null {
    if (!p.loc.has(name)) p.loc.set(name, this.gl!.getUniformLocation(p.program, name));
    return p.loc.get(name)!;
  }

  private texture(gl: WebGL2RenderingContext, mipmap: boolean, repeat: boolean): WebGLTexture {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    return t;
  }

  private init(gl: WebGL2RenderingContext): void {
    this.gl = gl;
    this.ground = this.compile(gl, groundSource(this.scene));
    this.heal = this.compile(gl, DISTURB);
    this.noise = this.texture(gl, true, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, paperNoise());
    gl.generateMipmap(gl.TEXTURE_2D);
    for (const [name, make] of Object.entries(this.scene.textures ?? {})) {
      const t = this.texture(gl, true, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, make());
      gl.generateMipmap(gl.TEXTURE_2D);
      this.own.push([name, t]);
    }
  }

  /** The disturbance texture: ~512 texels across the field's box (about 7 map units each), made again when the box changes. */
  private sizeDisturb(gl: WebGL2RenderingContext, field: HeightField): void {
    const box = field.box;
    const key = `${box.x}|${box.y}|${box.w}|${box.h}`;
    if (key === this.dist.key) return;
    for (const t of this.dist.tex) gl.deleteTexture(t);
    for (const f of this.dist.fbo) gl.deleteFramebuffer(f);
    this.dist = { w: 512, h: Math.max(64, Math.round((512 * box.h) / Math.max(1, box.w))), tex: [], fbo: [], cur: 0, box, key };
    for (let k = 0; k < 2; k++) {
      const t = this.texture(gl, false, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.dist.w, this.dist.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.dist.tex.push(t);
      this.dist.fbo.push(fb);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Tests: the disturbance (r, g in 0..1: how freshly marked) at a map point, read back from the GPU; null before the first draw. */
  disturbAt(x: number, y: number): [number, number] | null {
    const gl = this.gl, d = this.dist;
    if (!gl || !d.fbo.length) return null;
    const u = Math.floor(((x - d.box.x) / d.box.w) * d.w), v = Math.floor(((y - d.box.y) / d.box.h) * d.h);
    if (u < 0 || v < 0 || u >= d.w || v >= d.h) return [0, 0];
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo[d.cur]!);
    gl.readPixels(u, v, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return [px[0]! / 255, px[1]! / 255];
  }

  /** Heals the disturbance and adds this frame's stamps; skipped once everything has healed. */
  private stepDisturb(gl: WebGL2RenderingContext): void {
    const stamps = this.state.takeStamps();
    if (!stamps.length && this.state.healUntil <= this.state.time && !this.healing) return;
    this.healing = stamps.length > 0 || this.state.healUntil > this.state.time;
    const heal = this.scene.decay ?? [2, 2];
    const A = new Float32Array(64), B = new Float32Array(64);
    stamps.forEach((s, i) => {
      A.set([s.x, s.y, s.radius, s.edge], i * 4);
      B.set([s.r, s.g, s.add ? 1 : 0, 0], i * 4);
    });
    const P = this.heal!, d = this.dist, next = 1 - d.cur, dt = this.state.dt;
    gl.useProgram(P.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo[next]!);
    gl.viewport(0, 0, d.w, d.h);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, d.tex[d.cur]!);
    gl.uniform1i(this.u(P, 'uPrev'), 1);
    gl.uniform2f(this.u(P, 'uSize'), d.w, d.h);
    gl.uniform2f(this.u(P, 'uKeep'), Math.exp((-3 * dt) / heal[0]), Math.exp((-3 * dt) / heal[1]));
    gl.uniform4f(this.u(P, 'uBox'), d.box.x, d.box.y, d.box.w, d.box.h);
    gl.uniform1i(this.u(P, 'uCount'), stamps.length);
    gl.uniform4fv(this.u(P, 'uA'), A);
    gl.uniform4fv(this.u(P, 'uB'), B);
    gl.uniform1f(this.u(P, 'uSeed'), (this.frameNo % 997) * 1.37);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    d.cur = next;
  }

  draw(gl: WebGL2RenderingContext, field: HeightField, fieldTexture: WebGLTexture, view: ReliefView): void {
    if (this.gl !== gl) this.init(gl);
    this.frameNo++;
    this.state.field = field;
    this.sizeDisturb(gl, field);
    this.stepDisturb(gl);
    const P = this.ground!, u = (n: string) => this.u(P, n), st = this.state, pal = st.palette;
    const w = Math.max(1, Math.round(view.width * view.dpr)), h = Math.max(1, Math.round(view.height * view.dpr));
    gl.useProgram(P.program);
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.dist.tex[this.dist.cur]!);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(u('uField'), 0);
    gl.uniform1i(u('uDisturb'), 1);
    gl.uniform1i(u('uNoise'), 2);
    this.own.forEach(([name, t], i) => {
      gl.activeTexture(gl.TEXTURE3 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(u(name), 3 + i);
    });
    gl.uniform2f(u('uOrigin'), view.origin.x, view.origin.y);
    gl.uniform1f(u('uScale'), view.scale);
    gl.uniform1f(u('uFxScale'), st.fxScale || view.scale);
    gl.uniform1f(u('uDpr'), view.dpr);
    gl.uniform1f(u('uHeight'), h);
    gl.uniform2f(u('uGrid'), field.gx, field.gy);
    gl.uniform1f(u('uCell'), CELL);
    gl.uniform4f(u('uDisturbBox'), this.dist.box.x, this.dist.box.y, this.dist.box.w, this.dist.box.h);
    gl.uniform1f(u('uTime'), st.time);
    gl.uniform1f(u('uMotion'), st.level);
    gl.uniform1f(u('uDim'), view.dim);
    gl.uniform2f(u('uPointer'), st.pointer.x, st.pointer.y);
    gl.uniform1f(u('uFly'), st.fly ? st.fly.t : -1);
    gl.uniform2f(u('uFlyPos'), st.fly ? st.fly.x : -1e6, st.fly ? st.fly.y : -1e6);
    for (const k of ['bg', 'surface', 'ink', 'contour', 'pencil'] as const) gl.uniform3fv(u(cap(k)), rgb(pal[k]));
    for (const [k, v] of Object.entries(this.scene.colors ?? {})) gl.uniform3fv(u(cap(k)), rgb(v));
    gl.uniform1fv(u('uLevels'), LEVELS);
    gl.uniform1fv(u('uLevelFade'), LEVELS.map((_, i) => levelFade(i, view.scale)));
    gl.uniform1fv(u('uStep'), LEVELS.map((l, i) => (i === 0 ? 1 : l - LEVELS[i - 1]!)));
    gl.uniform1f(u('uGap'), lineGap(view.scale));
    gl.uniform1f(u('uGroundLevel'), GROUND_LEVEL);
    gl.uniform1f(u('uKnownCut'), PENCIL_KNOWN);
    for (const [name, v] of st.uniforms) {
      const type = (this.scene.uniforms?.[name] ?? 'float').replace(/\[.*/, ''), l = u(name);
      if (type === 'float') gl.uniform1fv(l, v);
      else if (type === 'vec2') gl.uniform2fv(l, v);
      else if (type === 'vec3') gl.uniform3fv(l, v);
      else if (type === 'vec4') gl.uniform4fv(l, v);
      else if (type === 'int') gl.uniform1iv(l, v);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  release(gl: WebGL2RenderingContext): void {
    if (this.gl !== gl) return;
    if (this.ground) gl.deleteProgram(this.ground.program);
    if (this.heal) gl.deleteProgram(this.heal.program);
    if (this.noise) gl.deleteTexture(this.noise);
    for (const [, t] of this.own) gl.deleteTexture(t);
    for (const t of this.dist.tex) gl.deleteTexture(t);
    for (const f of this.dist.fbo) gl.deleteFramebuffer(f);
    this.gl = null;
    this.ground = this.heal = this.noise = null;
    this.own = [];
    this.dist.key = '';
  }
}
