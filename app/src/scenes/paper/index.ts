import { softShadow } from '../draw';
import type { Agent, AgentView, PointInfo, Scene, ScenePalette } from '../types';

/**
 * Paper (ADR 0029), the animated twin of Warm light: a sketchbook on faintly squared paper. Graphite contours
 * that never boil; known land shaded in soft pencil, an even smudged tone with the paper's tooth showing
 * through, light, a little deeper on higher ground and along the inside of the outline; weak ground (covered, not known) in a lighter wash of the same
 * graphite, so the page steps smoothly from shaded land to lightly shaded ground to bare paper. The squares are
 * printed in map space, far back, and fade out before any covered ground. Topics are pencil marks. The only
 * agent is the main fly-by: a folded paper dart gliding on a lazy S-curve, its soft shadow and a short dashed
 * trail on the page under the points. A click on empty paper leaves a soft graphite smudge that fades.
 */

const TAU = Math.PI * 2;
const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, v: number) => {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};
/** `#rrggbb` mixed: a + (b - a) * t. */
const mixHex = (a: string, b: string, t: number) => {
  const p = parseInt(a.slice(1, 7), 16), q = parseInt(b.slice(1, 7), 16);
  const c = (sh: number) => Math.round(((p >> sh) & 255) + (((q >> sh) & 255) - ((p >> sh) & 255)) * t);
  return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, '0')}`;
};
/** The plane's pencil: the ink and the pencil mixed to a dark graphite grey (Warm light: #484543). */
const graphite = (p: ScenePalette) => mixHex(p.ink, p.pencil, 0.35);

/** The printed squares' cool grey. */
const RULE = '#8e99a6';
/** One square on screen at the fit view, CSS px. */
const SQUARE_PX = 19;

/** Weak ground's graphite wash (the known fill is 0.14 of the same graphite, deeper on each terrace, to ~0.45). */
const WEAK = 0.095;

// Budget: field() 4 reads + noiseTex() 1; noise() a few times, more only near a line.
const fragment = `
const float WEAK = ${WEAK.toFixed(3)};
// The printed squares: 19 CSS px at the fit view, uSquare map units. Zoomed in, a line between two lines fades in
// as the squares pass 19 px, so they stay 19-38 px; zoomed out they fade away below ~6 px.
float squares(vec2 map) {
  float px = uSquare * uScale;
  float k = max(0.0, floor(log2(px / 19.0)));
  float L = uSquare / exp2(k), pxL = L * uScale;
  float fine = k > 0.0 ? smoothstep(0.0, 0.85, log2(pxL / 19.0)) : 1.0;
  vec2 q = map / L;
  vec2 d = abs(fract(q + 0.5) - 0.5) * pxL * uDpr;
  vec2 odd = mod(floor(q + 0.5), 2.0);
  float w = 0.75 * uDpr;
  vec2 cov = clamp(max(w, 1.0) * 0.5 + 0.5 - d, 0.0, 1.0) * min(w, 1.0);
  cov *= mix(vec2(1.0), vec2(fine), odd);
  return max(cov.x, cov.y) * smoothstep(5.0, 8.0, pxL);
}

// The click's answer: a soft graphite smudge about 14 px across at the default zoom (map space, ADR 0031), a little oval, that comes in a tenth of a
// second and is gone within a second. uTap: x, y (map), the time of the click, a seed.
float smudge(vec2 map) {
  float age = uTime - uTap.z;
  if (age < 0.0 || age > 0.95) return 0.0;
  vec2 d = (map - uTap.xy) * uFxScale;
  if (dot(d, d) > 120.0) return 0.0;
  float a = uTap.w * 6.2831853;
  vec2 q = vec2(dot(d, vec2(cos(a), sin(a))), dot(d, vec2(-sin(a), cos(a)))) * vec2(0.9, 1.15);
  float body = 1.0 - smoothstep(1.5, 7.5, length(q));
  float rub = 0.7 + 0.3 * noise(d * 0.5 + uTap.w * 61.0);
  return body * rub * smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.3, 0.95, age));
}

vec3 page(vec2 map, vec2 css, vec4 nz, float tooth, vec3 lead) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gv = groundValue(f), gg = rate(gv);
  vec3 col = uBg * (1.0 + (nz.r - 0.5) * 0.035 + (noise(css / 190.0) - 0.5) * 0.022) + nz.b * 0.016;
  // The squares, under everything drawn by hand; gone well before the outline of covered ground.
  float open_ = (1.0 - smoothstep(-0.32, -0.08, gv - uGroundLevel)) * (1.0 - smoothstep(0.0, 0.03, land));
  if (open_ > 0.0) col = mix(col, uRule, squares(map) * open_ * 0.13 * (0.75 + 0.25 * tooth));
  float near = abs(gv - uGroundLevel) / max(gg * uDpr, 1e-7);
  for (int i = 0; i < 5; i++) near = min(near, abs(land - uLevels[i]) / max(g * uDpr, 1e-7));
  vec3 t = terrain(f);
  if (near > 4.0 && t.x + t.y < 0.002) return col;
  // Soft pencil shading: an even graphite tone rubbed smooth (a slow smudge in map space), caught by the paper's
  // tooth; known land a little deeper on higher ground, weak ground a lighter wash of the same graphite.
  float rubbed = 0.82 + 0.36 * fbm(map / 64.0 + 3.7, 2);
  // The owner's pick: a light graphite, about half the first strength, with only a hint of deeper shading hugging
  // the inside of the outline, as a pencil laid along an edge leaves.
  float inPx = (land - uLevels[0]) / max(g * uDpr, 1e-7) / uDpr;
  float edge = t.x * 0.07 * (1.0 - smoothstep(0.0, 14.0, inPx));
  // Weak ground: a clearly visible light wash of the same graphite, well below the known fill. Known land is shaded
  // in terraces: each contour step up (better known) a clearly deeper layer of graphite, a little darker still
  // along the inside of its step, as a pencil laid along an edge leaves.
  vec2 tr = terraces(land, g, 10.0);
  float known = 0.14 + 0.11 * tr.x - 0.008 * tr.x * tr.x;
  float tone = (t.x * known + t.y * WEAK) * rubbed + edge + t.x * tr.y * 0.05;
  col = mix(col, lead, tone * mix(0.55, 1.0, tooth));
  if (near < 4.0) {
    // No boil (owner: no jitter anywhere): the wobble of the lines keeps one fixed seed.
    float wob = noise(map * uScale / 26.0 + vec2(41.0, 67.0)) - 0.5;
    float press = noise(map / 42.0);
    col = mix(col, uPencil * 0.88, groundLineG(f, gv + wob * 1.6 * gg * uDpr, gg, 0.85) * (0.35 + 0.5 * press) * tooth);
    float lw = land + wob * 1.7 * g * uDpr;
    float coast = contourLine(0, lw, g, 1.35);
    float upper = 0.0;
    for (int i = 1; i < 5; i++) upper = max(upper, contourLine(i, lw, g, 1.0));
    float lines = max(coast, upper * 0.75) * (0.55 + 0.45 * press) * tooth;
    col = mix(col, mix(uContour, uInk, 0.35), lines * 0.85);
  }
  return col;
}

vec3 ground(vec2 map, vec2 css) {
  vec4 nz = noiseTex(css);
  float tooth = mix(0.45, 1.0, smoothstep(0.15, 0.85, mix(nz.a, nz.r, 0.55)));
  vec3 lead = mix(uPencil, uContour, 0.55);
  vec3 col = page(map, css, nz, tooth, lead);
  return mix(col, lead * 0.92, smudge(map) * 0.6 * (0.55 + 0.45 * tooth));
}`;

// ---------------------------------------------------------------- the dart
// A classic dart seen from above and a little behind, CSS px at size 1, nose along +u, the right wing along +v:
// a sharp nose, straight leading edges sweeping back to two wingtips well behind the middle, and a V notch at the
// tail where the centre fold ends.
const NOSE = 34, TIP_U = -24, HALF = 22, NOTCH = -13;
const MAX_BANK = 0.3, DIHEDRAL = 0.22;
// The light: from the top left and above (the shadow falls below-right).
const LIGHT = (() => {
  const v = [-0.45, -0.55, 0.75], l = Math.hypot(...v);
  return v.map((c) => c / l) as [number, number, number];
})();
// On screen: ~54 px nose to tips.
const SIZE = 0.94;
/** The half-widths of the left and right wing on the page at a bank (a dipped wing looks a little shorter). */
const wings = (bank: number): [number, number] => [HALF * (Math.cos(bank) + DIHEDRAL * Math.sin(bank)), HALF * (Math.cos(bank) - DIHEDRAL * Math.sin(bank))];
/** The top-down outline for the soft shadow, quantised to quarter px so the shadow sprites stay few. */
const outline = (bank: number): Array<[number, number]> => {
  const [l, r] = wings(bank).map((w) => Math.round(w * 4) / 4) as [number, number];
  return [[NOSE, 0], [TIP_U, -l], [NOTCH, 0], [TIP_U, r]];
};

/**
 * The dart's body at (x, y): an opaque paper fill; the wing turned from the light shaded with pencil; the keel a
 * narrow mid-grey wedge along the fold; graphite outlines gone over twice by a hand not quite steady; one firm
 * fold line from the nose to the notch. bank > 0 dips the right wing.
 */
function drawDart(ctx: CanvasRenderingContext2D, x: number, y: number, heading: number, bank: number, s: number, pal: ScenePalette, alpha: number, seed: number, lineColor: string) {
  bank = clamp(bank, -MAX_BANK, MAX_BANK);
  const ch = Math.cos(heading), sh = Math.sin(heading), cb = Math.cos(bank), sb = Math.sin(bank);
  const T = (u: number, v: number): [number, number] => [x + (u * ch - v * sh) * s, y + (u * sh + v * ch) * s];
  const [wl, wr] = wings(bank);
  // The keel swings a little to the side away from the dipped wing.
  const ks = -sb * 5;
  const pts: Record<'N' | 'L' | 'R' | 'T', [number, number]> = { N: [NOSE, 0], L: [TIP_U, -wl], R: [TIP_U, wr], T: [NOTCH, 0] };
  // How lit each wing is: its normal (tilted by the dihedral towards the fold, then banked and turned) against the light.
  const lit = (side: number) => {
    const ny0 = -side * DIHEDRAL, nz0 = 1;
    const ny = ny0 * cb + nz0 * sb, nz = -ny0 * sb + nz0 * cb;
    const X = -ny * sh, Y = ny * ch, l = Math.hypot(X, Y, nz);
    return (X * LIGHT[0] + Y * LIGHT[1] + nz * LIGHT[2]) / l;
  };
  const t = smooth(-0.12, 0.12, lit(-1) - lit(1)); // 1: the left wing is the lighter one
  const P = (k: keyof typeof pts) => T(...pts[k]);
  const jr = rng(seed * 31 + 7);
  const J = {} as Record<keyof typeof pts, [number, number]>;
  for (const k of ['N', 'L', 'R', 'T'] as const) J[k] = [(jr() - 0.5) * 1.2, (jr() - 0.5) * 1.2];
  const poly = (names: Array<keyof typeof pts>, jit = false) => {
    ctx.beginPath();
    names.forEach((k, i) => {
      const [px, py] = P(k), j = jit ? J[k] : [0, 0];
      if (i) ctx.lineTo(px + j[0]!, py + j[1]!);
      else ctx.moveTo(px + j[0]!, py + j[1]!);
    });
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Paper.
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pal.surface;
  poly(['N', 'L', 'T', 'R']);
  ctx.fill();
  // The wing turned from the light: a light pencil grey; the other stays paper white.
  ctx.fillStyle = pal.pencil;
  ctx.globalAlpha = alpha * (0.05 + 0.3 * (1 - t));
  poly(['N', 'T', 'R']);
  ctx.fill();
  ctx.globalAlpha = alpha * (0.05 + 0.3 * t);
  poly(['N', 'L', 'T']);
  ctx.fill();
  // The keel: a narrow wedge along the fold, widening to the tail and filling the notch.
  const keel: Array<[number, number]> = [[16, 0], [NOTCH, -2.4 + ks * 0.5], [NOTCH - 7, -0.8 + ks], [NOTCH - 7, 0.8 + ks], [NOTCH, 2.4 + ks * 0.5]];
  const kp = keel.map(([u, v]) => T(u, v));
  ctx.beginPath();
  kp.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
  ctx.closePath();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pal.surface;
  ctx.fill();
  ctx.fillStyle = pal.pencil;
  ctx.globalAlpha = alpha * 0.75;
  ctx.fill();
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 0.8;
  ctx.globalAlpha = alpha * 0.6;
  ctx.beginPath();
  for (let i = 1; i <= 3; i++) {
    const [a0, b0] = kp[i]!, [a1, b1] = kp[(i + 1) % 5]!;
    ctx.moveTo(a0, b0);
    ctx.lineTo(a1, b1);
  }
  ctx.stroke();
  // The outline in graphite, gone over twice.
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.1;
  ctx.globalAlpha = alpha * 0.9;
  poly(['N', 'L', 'T', 'R']);
  ctx.stroke();
  ctx.lineWidth = 0.8;
  ctx.globalAlpha = alpha * 0.3;
  poly(['N', 'L', 'T', 'R'], true);
  ctx.stroke();
  // The fold, pressed firmer, from the nose to the notch.
  ctx.lineWidth = 1.05;
  ctx.globalAlpha = alpha * 0.85;
  const [nx, ny] = P('N'), [tx, ty] = P('T');
  ctx.beginPath();
  ctx.moveTo(nx, ny);
  ctx.lineTo(tx, ty);
  ctx.stroke();
}

/**
 * A short dashed pencil trail behind the tail, from the path itself (no history): each dash was laid when the tail
 * passed it and fades over ~2.6 s; dashes keep their place along the path. The same at both levels.
 */
function drawTrail(under: CanvasRenderingContext2D, a: Agent, view: AgentView) {
  const strength = 0.4 * a.alpha;
  if (strength < 0.005) return;
  const L = a.path.length * view.scale, speed = L / a.duration, back = 29, life = 2.6, P = 8.5, Dl = 3.4;
  const head = Math.min(1, a.t) * L - back, from = Math.max(0, Math.min(head, a.age * speed - back) - life * speed);
  if (head <= 0) return;
  under.strokeStyle = view.palette.contour;
  under.lineWidth = 0.85;
  under.lineCap = 'round';
  for (let k = Math.ceil(from / P); k * P < head; k++) {
    const s0 = k * P, s1 = Math.min(s0 + Dl, head);
    const age = a.age - (s0 + back) / speed;
    const fade = clamp(age / 0.4, 0, 1) * Math.pow(clamp(1 - age / life, 0, 1), 1.4);
    if (fade < 0.01) continue;
    const p0 = a.path.at(s0 / L), p1 = a.path.at(s1 / L), [x0, y0] = view.toScreen(p0.x, p0.y), [x1, y1] = view.toScreen(p1.x, p1.y);
    under.globalAlpha = strength * fade;
    under.beginPath();
    under.moveTo(x0, y0);
    under.lineTo(x1, y1);
    under.stroke();
  }
}

/** The plane: its trail and soft shadow under the points, its body on top. */
function drawPlane(ctx: CanvasRenderingContext2D, a: Agent, view: AgentView) {
  const now = view.time, t = a.t;
  drawTrail(view.under, a, view);
  if (t >= 1) return;
  const p = a.path.at(t), [x, y] = view.toScreen(p.x, p.y), lv = view.level;
  // It banks with the curve (turn: the change of heading per unit of the path) and sways a hair.
  const bank = clamp(p.turn * 0.1 + Math.sin(now * 0.7 + a.seed) * (0.02 + 0.03 * lv), -MAX_BANK, MAX_BANK);
  const heading = p.angle + Math.sin(now * 1.1 + a.seed * 1.7) * (0.006 + 0.012 * lv);
  // Higher mid-flight: the shadow lies further off.
  const lift = 0.75 + 0.25 * Math.sin(t * Math.PI);
  softShadow(view.under, outline(bank), x + 10 * lift, y + 13.5 * lift, heading, SIZE, 2.25, 0.15 * a.alpha);
  drawDart(ctx, x, y, heading, bank, SIZE, view.palette, a.alpha, a.seed, graphite(view.palette));
}

/** The graphite every speck and ring is drawn in (the plane's: Warm light's ink and pencil mixed), set in `init`. */
let lead = '#484543';
/** The paper-white halo under every point (Warm light's surface), set in `init`. */
let halo = '#fbf9f4';
/** How dark a speck's graphite is drawn. */
const SPECK = 0.6;

/**
 * An unknown topic's speck: a small graphite pencil dot on a thin paper-white halo, as plain paths (they are hundreds,
 * every frame: no stamp). Its size has a floor so each stays countable at the fit view, and it stays lighter and
 * smaller than a known topic's mark. `alpha` is the app's strength (0.36 on Known, half that fogged).
 */
function drawSpeck(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, _color: string, scale: number): void {
  const a = Math.min(1, Math.pow(alpha / 0.36, 0.45)), R = Math.max(1.2 / scale, r * 1.15), h = 0.8 / scale;
  ctx.fillStyle = halo;
  ctx.globalAlpha = 0.9 * a;
  ctx.beginPath();
  ctx.arc(x, y, R + h, 0, TAU);
  ctx.fill();
  ctx.fillStyle = lead;
  ctx.globalAlpha = SPECK * a;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.fill();
}

/** Topics as pencil marks: known ones scribble-filled, new ones open graphite rings; specks `drawSpeck`. */
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, info: PointInfo): boolean | void {
  if (info.kind === 'speck') return false;
  const rnd = rng(Math.imul(info.variant + 1, 2654435761));
  const j = () => rnd() - 0.5;
  ctx.strokeStyle = info.kind === 'ring' ? lead : info.color;
  if (info.kind === 'ring') {
    const a0 = rnd() * TAU, rr = r * (1 + j() * 0.15);
    ctx.globalAlpha = info.alpha;
    ctx.lineWidth = Math.max(0.75, info.lineWidth);
    ctx.beginPath();
    ctx.ellipse(x + j() * 0.3, y + j() * 0.3, rr, rr * (0.88 + rnd() * 0.16), rnd() * TAU, a0, a0 + TAU * 0.92);
    ctx.stroke();
    return;
  }
  ctx.globalAlpha = info.alpha * 0.3;
  ctx.fillStyle = info.color;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.92, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = info.alpha;
  ctx.lineWidth = 0.8;
  ctx.lineJoin = 'round';
  const a = 0.52 + j() * 0.35, dx = Math.cos(a), dy = -Math.sin(a);
  const rows = Math.max(3, Math.round((2 * r) / 1.05));
  ctx.beginPath();
  for (let k = 0; k < rows; k++) {
    const o = -r + ((k + 0.5) * 2 * r) / rows, h = Math.sqrt(Math.max(0, r * r - o * o)) * (0.85 + rnd() * 0.25) * (k % 2 ? -1 : 1);
    ctx.lineTo(x - dy * o + dx * h + j() * 0.3, y + dx * o + dy * h + j() * 0.3);
  }
  const a0 = rnd() * TAU;
  ctx.moveTo(x + Math.cos(a0) * r, y + Math.sin(a0) * r);
  ctx.ellipse(x + j() * 0.25, y + j() * 0.25, r * (1 + j() * 0.1), r * (1 + j() * 0.1), 0, a0, a0 + TAU * 1.06);
  ctx.stroke();
}

const paper: Scene = {
  id: 'paper',
  fragment,
  colors: { rule: RULE },
  uniforms: { uTap: 'vec4', uSquare: 'float' },
  decay: [1, 1],
  // Nothing changes by itself: the page is still at both levels. Only the plane, its shadow and trail move, on
  // their own layers, so the ground is not redrawn while it flies.
  stillHz: 0,
  spriteVariants: 8,
  // The halo every point sits on: the paper's lighter white, a thin clean ring against the graphite.
  pointHalo: (p) => p.surface,
  // The marks a little stronger than the app's (the halo with them), so none fades into the graphite washes.
  pointStrength: { ring: 1.2, dot: 1.15 },
  drawSpeck,
  // The plane only, one at a time at both levels; it takes 17 s to cross, and the last 3 s let its trail fade.
  agents: [{ kind: 'flyby', duration: [17, 17], linger: 3 }],

  init(api) {
    lead = graphite(api.palette);
    halo = api.palette.surface;
    api.set('uTap', [0, 0, -100, 0]);
    api.set('uSquare', SQUARE_PX / api.cam.fit);
  },

  // A click on empty paper: the smudge is drawn in the shader; the ground redraws every frame for a second.
  tap(api, x, y) {
    api.set('uTap', [x, y, api.time, Math.random()]);
    api.animate(1);
  },

  drawPoint,
  drawAgent(ctx, a, view) {
    if (a.kind === 'flyby') drawPlane(ctx, a, view);
  },

  // The other screens: the printed squares alone, fainter still, over Warm light's paper.
  backdrop: {
    size: SQUARE_PX * 8,
    draw(ctx, size) {
      ctx.strokeStyle = RULE;
      ctx.globalAlpha = 0.1;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let k = 0; k < size; k += SQUARE_PX) {
        ctx.moveTo(k + 0.5, 0);
        ctx.lineTo(k + 0.5, size);
        ctx.moveTo(0, k + 0.5);
        ctx.lineTo(size, k + 0.5);
      }
      ctx.stroke();
    },
  },
};

export default paper;
