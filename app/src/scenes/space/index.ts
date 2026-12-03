import type { Agent, AgentView, PointInfo, Scene, ScenePalette, SceneView } from '../types';
import { arcPath, meteorPath, rng, rocketPath, smooth, type MeteorPath, type Puff, type RocketPath } from './paths';

/**
 * Pencil space (ADR 0029), the animated twin of Warm dark: a dark slate sky with small drawn four-point stars, all
 * still, none on covered ground; today's terrain as clean white-chalk contour lines (uneven pressure, the paper's
 * tooth breaking them) and nothing drawn inside the regions but chalk dust: a faint haze over weak ground and a
 * little more, rubbed even, over known land, so the chart steps smoothly known, weak, sky. Unknown topics are small
 * chalk points on a dark halo. The main fly-by is a big satellite with one soft light
 * and a very short quiet trail. Lively adds life behind the topics on visits: a small rocket far off, crossing much
 * slower than the satellite, that usually puffs its thrusters and turns right round on a wide slow arc to go back,
 * and now and then a thin shooting star that crosses the whole screen or fades out. A click on empty sky: a small
 * four-point chalk star twinkles up there and fades.
 */

const TAU = Math.PI * 2;

/** `#rrggbb` as `rgba(r,g,b,a)`. */
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1, 7), 16) || 0;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
};

/** `#rrggbb` mixed: a + (b - a) * t. */
const mixHex = (a: string, b: string, t: number) => {
  const p = parseInt(a.slice(1, 7), 16), q = parseInt(b.slice(1, 7), 16);
  const c = (sh: number) => Math.round(((p >> sh) & 255) + (((q >> sh) & 255) - ((p >> sh) & 255)) * t);
  return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, '0')}`;
};

// Budget: field() 4 reads + noiseTex() 1; a star's own field() (4 more reads) only within 6 px of a star (well
// under 1% of the pixels); noise() once near a line.
const fragment = `
// A tiny four-point star at d (device px from its centre), arms 'len' px long, tapering.
float star4(vec2 d, float len) {
  vec2 a = abs(d);
  float h = clamp(0.5 + 0.55 * uDpr * (1.0 - a.x / len) - a.y, 0.0, 1.0) * step(a.x, len);
  float v = clamp(0.5 + 0.55 * uDpr * (1.0 - a.y / len) - a.x, 0.0, 1.0) * step(a.y, len);
  return max(max(h, v), clamp(0.9 * uDpr + 0.5 - length(d), 0.0, 1.0));
}

// Far behind: small four-point stars, fixed in map space and still (nothing twinkles or re-seeds). A star is
// drawn only where its centre lies well clear of covered ground (its own field() lookup), so no star sits on a
// region or touches its outline; zoomed far out they fade away.
vec3 sky(vec2 map, vec3 col) {
  float C = 130.0;
  vec2 cell = floor(map / C);
  float h = hash(cell + 3.0);
  if (h <= 0.84) return col;
  vec2 c = (cell + 0.15 + 0.7 * vec2(hash(cell + 5.0), hash(cell + 9.0))) * C;
  vec2 d = (map - c) * uScale * uDpr;
  if (max(abs(d.x), abs(d.y)) > 6.0 * uDpr) return col;
  vec2 fc = field(c);
  float clear = (1.0 - smoothstep(-0.34, -0.12, groundValue(fc) - uGroundLevel)) * (1.0 - smoothstep(0.0, 0.03, fc.x));
  float big = fract(h * 37.0);
  float s = big > 0.55 ? star4(d, (2.2 + 2.0 * big) * uDpr) : clamp(0.6 * uDpr + 0.5 - length(d), 0.0, 1.0);
  return mix(col, uInk, s * (0.38 + 0.42 * big) * clear * smoothstep(16.0, 45.0, C * uScale));
}

// The click's answer: a small four-point chalk star twinkles up (0.2 s), turns a hair and fades by ~0.95 s.
// uTap: x, y (map), the time of the click, a seed. Its arms reach ~13 px at the default zoom (map space, ADR 0031).
float tapStar(vec2 map) {
  float age = uTime - uTap.z;
  if (age < 0.0 || age > 1.0) return 0.0;
  vec2 d = (map - uTap.xy) * uFxScale;
  if (dot(d, d) > 400.0) return 0.0;
  float a = (uTap.w - 0.5) * 0.5 + age * 0.3, ca = cos(a), sa = sin(a);
  vec2 r = vec2(ca * d.x + sa * d.y, -sa * d.x + ca * d.y) * uDpr;
  float up = smoothstep(0.0, 0.2, age), down = 1.0 - smoothstep(0.3, 0.95, age);
  float len = mix(3.0, 13.0, up) * mix(0.7, 1.0, down) * uDpr;
  float glow = exp(-dot(r, r) / (26.0 * uDpr * uDpr)) * 0.3;
  return max(star4(r, len), glow) * up * down;
}

vec3 ground(vec2 map, vec2 css) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gv = groundValue(f), gg = rate(gv);
  vec4 nz = noiseTex(css);
  // The sky: dark slate, a little mottled, the paper's tooth.
  vec3 col = uBg * (1.0 + (nz.g - 0.5) * 0.08 + (nz.r - 0.5) * 0.05);
  vec3 chalk = mix(uInk, uContour, 0.3);
  col = sky(map, col);
  float chalky = mix(0.35, 1.0, smoothstep(0.2, 0.8, mix(nz.a, nz.r, 0.5)));
  // Weak ground (covered, not known): chalk dust rubbed thin over it, the tooth showing through, so it reads
  // clearly against the open sky. Known land: more dust, rubbed even (no marks, nothing stippled), in terraces: each
  // contour step up (better known) a clearly denser coat of chalk, a little brighter along the inside of its step.
  vec3 t = terrain(f);
  vec2 tr = terraces(land, g, 8.0);
  float known = 0.1 + 0.075 * tr.x - 0.004 * tr.x * tr.x + 0.04 * tr.y;
  col = mix(col, chalk, t.y * 0.055 * mix(0.55, 1.0, chalky) + t.x * known * mix(0.85, 1.0, chalky));

  // White-chalk lines: clean, the tooth breaking them, pressure rising and falling along them.
  float near = abs(gv - uGroundLevel) / max(gg * uDpr, 1e-7);
  for (int i = 0; i < 5; i++) near = min(near, abs(land - uLevels[i]) / max(g * uDpr, 1e-7));
  if (near < 4.0) {
    float press = noise(map / 46.0);
    col = mix(col, uPencil, groundLineG(f, gv, gg, 0.9) * (0.4 + 0.4 * press) * chalky);
    float coast = contourLine(0, land, g, 1.5);
    float upper = 0.0;
    for (int i = 1; i < 5; i++) upper = max(upper, contourLine(i, land, g, 1.05));
    float lines = max(coast, upper * 0.7) * (0.5 + 0.5 * press) * chalky;
    col = mix(col, mix(uContour, uInk, 0.55), lines * 0.85);
  }

  // The satellite's soft light on the chart around it.
  vec2 lp = (map - uFlyPos) * uFxScale;
  col += chalk * 0.06 * exp(-dot(lp, lp) / 1800.0) * step(0.0, uFly);
  return mix(col, chalk, tapStar(map) * 0.9);
}`;

// ---------------------------------------------------------------- the satellite

type Shape = Array<[number, number]>;
const DRUM: Shape = [[-5, -4], [5, -4], [6, -2], [6, 2], [5, 4], [-5, 4], [-6, 2], [-6, -2]];
const PANEL_A: Shape = [[-3, -6], [3, -6], [3, -17], [-3, -17]];
const PANEL_B: Shape = PANEL_A.map(([u, v]) => [u, -v]);
const DISH: Shape = [[6, -5.5], [10.5, -4], [12, 0], [10.5, 4], [6, 5.5]];
/** The satellite's size on screen (it spans ~46 px panel to panel). */
const PROBE = 1.35;

/** A very short, quiet trail: a fine chalk line ~45 px behind the satellite, taken from its path, fading to nothing. */
function drawTrail(under: CanvasRenderingContext2D, view: SceneView, a: Agent) {
  const L = a.path.length * view.scale, back = 14 / L, span = 46 / L, n = 10;
  const u1 = a.t - back, u0 = Math.max(0, u1 - span);
  if (u1 <= 0) return;
  under.strokeStyle = view.palette.ink;
  under.lineCap = 'round';
  under.lineWidth = 0.9;
  const q0 = a.path.at(u0);
  let prev = view.toScreen(q0.x, q0.y);
  for (let i = 1; i <= n; i++) {
    const q = a.path.at(u0 + ((u1 - u0) * i) / n), p = view.toScreen(q.x, q.y);
    under.globalAlpha = a.alpha * 0.2 * Math.pow(i / n, 1.6);
    under.beginPath();
    under.moveTo(prev[0], prev[1]);
    under.lineTo(p[0], p[1]);
    under.stroke();
    prev = p;
  }
}

/**
 * The satellite: a small drum with a dish and two thin panels, turning slowly, white pencil over an opaque slate
 * fill, with one soft light (its glow under the points, a bright point on top).
 */
function drawProbe(ctx: CanvasRenderingContext2D, view: AgentView, p: { x: number; y: number; angle: number }, alpha: number, s: number, clock: number) {
  if (alpha <= 0.003) return;
  const pal = view.palette, [x, y] = view.toScreen(p.x, p.y);
  const ang = p.angle + Math.sin(clock * 0.25) * 0.5;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const T = (u: number, v: number): [number, number] => [x + (u * ca - v * sa) * s, y + (u * sa + v * ca) * s];
  const trace = (pts: Shape, close: boolean) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => {
      const [px, py] = T(u, v);
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    });
    if (close) ctx.closePath();
  };
  const [lx, ly] = T(13, 0);
  const pulse = 0.85 + 0.15 * Math.sin(clock * 1.2);
  const under = view.under, R = 28 * s, gr = under.createRadialGradient(lx, ly, 0, lx, ly, R);
  gr.addColorStop(0, rgba(pal.ink, 0.22 * alpha * pulse));
  gr.addColorStop(1, rgba(pal.ink, 0));
  under.fillStyle = gr;
  under.fillRect(lx - R, ly - R, 2 * R, 2 * R);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pal.surface;
  for (const sh of [PANEL_A, PANEL_B, DRUM, DISH]) {
    trace(sh, true);
    ctx.fill();
  }
  ctx.strokeStyle = pal.ink;
  ctx.lineWidth = 0.9 * Math.max(0.8, s);
  ctx.globalAlpha = alpha * 0.9;
  for (const sh of [PANEL_A, PANEL_B, DRUM]) {
    trace(sh, true);
    ctx.stroke();
  }
  trace(DISH, false);
  ctx.stroke();
  ctx.globalAlpha = alpha * 0.5;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (const sg of [1, -1])
    for (const v of [9.5, 13]) {
      const [a0, b0] = T(-3, v * sg), [a1, b1] = T(3, v * sg);
      ctx.moveTo(a0, b0);
      ctx.lineTo(a1, b1);
    }
  const [d0, e0] = T(0, -4), [d1, e1] = T(0, 4);
  ctx.moveTo(d0, e0);
  ctx.lineTo(d1, e1);
  ctx.stroke();
  ctx.globalAlpha = alpha * (0.75 + 0.25 * pulse);
  ctx.fillStyle = pal.ink;
  ctx.beginPath();
  ctx.arc(lx, ly, 1.6 * Math.max(0.7, s), 0, TAU);
  ctx.fill();
}

// ---------------------------------------------------------------- the far rocket

/** The thrusters' puff: a small soft cloud that swells a little, drifts outwards and fades (~3.5 s). */
function drawPuff(c: CanvasRenderingContext2D, view: SceneView, P: Puff, age: number, alpha: number) {
  if (age < 0 || age > 3.5 || alpha <= 0.003) return;
  const f = age / 3.5, e = 1 - (1 - f) * (1 - f);
  const [x, y] = view.toScreen(P.x + P.dx * e, P.y + P.dy * e), r = 3 + 7 * e;
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(view.palette.ink, 0.42 * alpha * smooth(0, 0.25, age) * Math.pow(1 - f, 1.5)));
  g.addColorStop(1, rgba(view.palette.ink, 0));
  c.globalAlpha = 1;
  c.fillStyle = g;
  c.fillRect(x - r, y - r, 2 * r, 2 * r);
}

const BODY: Shape = [[20, 0], [15, -3.8], [6, -5.4], [-12, -5.4], [-16, -4.2], [-16, 4.2], [-12, 5.4], [6, 5.4], [15, 3.8]];
const FIN_A: Shape = [[-6, -5.4], [-15, -11], [-17, -10.5], [-14, -5]];
const FIN_B: Shape = FIN_A.map(([u, v]) => [u, -v]);

/**
 * The pencil rocket, small and far off (on the layer under the points): an opaque slate body under faint
 * white-pencil lines, two fins, a porthole, a short scribbled exhaust that wavers slowly and shortens as it slows.
 */
function drawRocket(c: CanvasRenderingContext2D, view: SceneView, p: { x: number; y: number; angle: number }, alpha: number, s: number, clock: number, v = 1) {
  if (alpha <= 0.003) return;
  const pal = view.palette, [x, y] = view.toScreen(p.x, p.y);
  const ang = p.angle + Math.sin(clock * 0.6) * 0.02, ca = Math.cos(ang), sa = Math.sin(ang);
  const T = (u: number, w: number): [number, number] => [x + (u * ca - w * sa) * s, y + (u * sa + w * ca) * s];
  const trace = (pts: Shape, close: boolean) => {
    c.beginPath();
    pts.forEach(([u, w], i) => {
      const [px, py] = T(u, w);
      if (i) c.lineTo(px, py);
      else c.moveTo(px, py);
    });
    if (close) c.closePath();
  };
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = pal.contour;
  c.lineWidth = 0.7;
  for (let k = 0; k < 2; k++) {
    c.globalAlpha = alpha * (0.45 - k * 0.15);
    c.beginPath();
    for (let i = 0; i <= 8; i++) {
      const f = i / 8, len = (15 + k * 8 + Math.sin(clock * 1.3 + k) * 2) * (0.45 + 0.55 * v);
      const [px, py] = T(-17 - f * len, Math.sin(f * 8 + clock * (1.7 + k * 0.4) + k * 2) * (2 + f * 4) * (1 - f * 0.3));
      if (i) c.lineTo(px, py);
      else c.moveTo(px, py);
    }
    c.stroke();
  }
  c.globalAlpha = alpha;
  c.fillStyle = pal.surface;
  for (const sh of [FIN_A, FIN_B, BODY]) {
    trace(sh, true);
    c.fill();
  }
  c.strokeStyle = pal.ink;
  c.lineWidth = 0.8;
  c.globalAlpha = alpha * 0.6;
  for (const sh of [FIN_A, FIN_B]) {
    trace(sh, false);
    c.stroke();
  }
  trace(BODY, true);
  c.stroke();
  const [px, py] = T(5, 0);
  c.beginPath();
  c.arc(px, py, 2.4 * s, 0, TAU);
  c.stroke();
}

// ---------------------------------------------------------------- shooting stars

/**
 * A shooting star, a thin chalk stroke behind the topics and the names. A crossing one runs its head from past one
 * edge to past the other with its tail behind it; a short one slows, and the whole stroke fades out smoothly. The
 * names have no halo in this scene, so the stroke leaves out a small margin round each name: it passes behind them.
 */
function drawMeteor(c: CanvasRenderingContext2D, view: AgentView, a: Agent) {
  const t = a.t, P = a.path as MeteorPath;
  let head: number, tail: number, env: number;
  if (P.cross) {
    const tl = 0.2;
    head = t * (1 + tl);
    tail = head - tl;
    env = smooth(0, 0.08, t);
  } else {
    head = 1 - Math.pow(1 - t, 2.4);
    tail = Math.max(0, head - 0.45 * (0.4 + 0.6 * Math.min(1, t * 2)));
    env = smooth(0, 0.12, t) * (1 - smooth(0.3, 1, t));
  }
  head = Math.min(1, Math.max(0, head));
  tail = Math.min(1, Math.max(0, tail));
  if (head - tail < 1e-4 || env <= 0.003) return;
  const n = 14;
  c.save();
  if (view.names.length) {
    // Everything but the names (even-odd): the stroke is cut a few pixels round each one.
    const m = 3;
    c.beginPath();
    c.rect(-10, -10, view.width + 20, view.height + 20);
    for (const [x0, y0, x1, y1] of view.names) c.rect(x0 - m, y0 - m, x1 - x0 + 2 * m, y1 - y0 + 2 * m);
    c.clip('evenodd');
  }
  c.strokeStyle = view.palette.ink;
  c.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const u0 = tail + ((head - tail) * i) / n, u1 = tail + ((head - tail) * (i + 1)) / n;
    const p0 = P.at(u0), p1 = P.at(u1), [x0, y0] = view.toScreen(p0.x, p0.y), [x1, y1] = view.toScreen(p1.x, p1.y);
    const k = (i + 1) / n;
    c.globalAlpha = a.alpha * env * 0.6 * k * k;
    c.lineWidth = 0.35 + 0.65 * k;
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.stroke();
  }
  c.restore();
}

// ---------------------------------------------------------------- points and the backdrop

/** The chalk the specks are drawn in and the slate of their halo, set in `init`. */
const look = { chalk: '#ebdfc8', slate: '#14181d' };

/**
 * An unknown topic's speck: a small chalk point on its thin dark halo, as plain paths (they are hundreds, every
 * frame: no stamp). Its size has a floor so each stays countable at the fit view, and it stays fainter and smaller
 * than a known topic's dot. `alpha` is the app's strength (0.16 on Known, half that fogged).
 */
function drawSpeck(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number, _color: string, scale: number): void {
  const a = Math.min(1, Math.pow(alpha / 0.16, 0.45)), R = Math.max(1.1 / scale, r * 1.1), h = 0.8 / scale;
  ctx.fillStyle = look.slate;
  ctx.globalAlpha = 0.85 * a;
  ctx.beginPath();
  ctx.arc(x, y, R + h, 0, TAU);
  ctx.fill();
  ctx.fillStyle = look.chalk;
  ctx.globalAlpha = SPECK * a;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.fill();
}
/** How bright a speck's chalk is drawn. */
const SPECK = 0.46;

/** Topics in white chalk: known ones a chalky filled dot with a little dust, new ones an open ring; specks `drawSpeck`. */
function drawPoint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, info: PointInfo): boolean | void {
  if (info.kind === 'speck') return false;
  const rnd = rng(Math.imul(info.variant + 1, 2654435761));
  const j = () => rnd() - 0.5;
  ctx.strokeStyle = info.color;
  ctx.fillStyle = info.color;
  if (info.kind === 'ring') {
    const a0 = rnd() * TAU;
    ctx.globalAlpha = info.alpha;
    ctx.lineWidth = Math.max(0.8, info.lineWidth);
    ctx.beginPath();
    ctx.ellipse(x + j() * 0.3, y + j() * 0.3, r, r * (0.9 + rnd() * 0.12), rnd() * TAU, a0, a0 + TAU * 0.93);
    ctx.stroke();
    return;
  }
  ctx.globalAlpha = info.alpha * 0.45;
  ctx.beginPath();
  ctx.arc(x, y, r * 1.08, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = info.alpha;
  ctx.beginPath();
  ctx.ellipse(x + j() * 0.3, y + j() * 0.3, r * 0.84, r * (0.78 + rnd() * 0.1), rnd() * TAU, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = info.alpha * 0.7;
  for (let k = 0; k < 4; k++) {
    const a = rnd() * TAU, d = r * (1.05 + rnd() * 0.3);
    ctx.fillRect(x + Math.cos(a) * d - 0.35, y + Math.sin(a) * d - 0.35, 0.7, 0.7);
  }
}

/**
 * The backdrop's tile, CSS px: larger than most of a window's height and more than half its width, so a star
 * repeats at most once or twice on a screen, far apart, and no lattice shows.
 */
const TILE = 1152;

/**
 * A few faint still stars for the other screens, sparse and irregular: scattered with a minimum distance (no clumps,
 * no rows), each its own size and strength: pinpricks and a single small four-point one (a shape the eye would
 * find again a tile away), far back.
 */
function drawBackdrop(ctx: CanvasRenderingContext2D, size: number, palette: ScenePalette) {
  const rnd = rng(4111), stars: Array<[number, number]> = [];
  ctx.fillStyle = ctx.strokeStyle = palette.ink;
  ctx.lineCap = 'round';
  for (let tries = 0; stars.length < 14 && tries < 4000; tries++) {
    const x = 8 + rnd() * (size - 16), y = 8 + rnd() * (size - 16);
    if (stars.some(([u, v]) => Math.hypot(u - x, v - y) < 170)) continue;
    stars.push([x, y]);
    if (stars.length === 6) {
      const len = 1.6 + 1.6 * rnd();
      ctx.globalAlpha = 0.08 + 0.05 * rnd();
      ctx.lineWidth = 0.6 + 0.2 * rnd();
      ctx.beginPath();
      ctx.moveTo(x - len, y);
      ctx.lineTo(x + len, y);
      ctx.moveTo(x, y - len);
      ctx.lineTo(x, y + len);
      ctx.stroke();
    } else {
      ctx.globalAlpha = 0.06 + 0.11 * rnd();
      ctx.beginPath();
      ctx.arc(x, y, 0.4 + 0.5 * rnd(), 0, TAU);
      ctx.fill();
    }
  }
}

/** Whether the satellite lived last frame, per running scene. */
const lit = new WeakMap<object, boolean>();

const space: Scene = {
  id: 'space',
  fragment,
  uniforms: { uTap: 'vec4' },
  decay: [1, 1],
  // Nothing in the ground changes by itself (the stars are still): it redraws only when the view changes, while
  // the satellite's light moves over it or the click's star is alive.
  stillHz: 0,
  spriteVariants: 8,
  // The open rings a little stronger than the app's (their halo with them), so none fades into the chalk dust.
  pointStrength: { ring: 1.5 },
  drawSpeck,
  agents: [
    // The satellite, one at a time at both levels; it drifts across in 26 s, its light on the ground.
    { kind: 'flyby', duration: [26, 26], path: (api, seed) => arcPath(api, seed), ground: true },
    // Lively, behind the topics, on visits: the far rocket (its duration comes from its route, about 70-90 s) and
    // a rare thin shooting star.
    { kind: 'rocket', high: { every: 60, max: 1 }, duration: [80, 80], path: (api, seed, a) => rocketPath(api, seed, a) },
    { kind: 'meteor', high: { every: 21, max: 1 }, duration: [2.4, 3.4], path: (api, seed) => meteorPath(api, seed) },
  ],

  init(api) {
    look.chalk = mixHex(api.palette.ink, api.palette.contour, 0.3);
    look.slate = api.palette.bg;
    api.set('uTap', [0, 0, -100, 0]);
  },

  // The satellite's light is in the ground, which follows it only while it lives: the frame after it has gone
  // (past the edge, or ended early) the ground is drawn once more without it, so no light is left behind.
  frame(api) {
    const flying = api.fly !== null;
    if (lit.get(api) && !flying) api.animate(0.05);
    lit.set(api, flying);
  },

  // A click on empty sky: the chalk star twinkles in the shader; the ground redraws every frame meanwhile.
  tap(api, x, y) {
    api.set('uTap', [x, y, api.time, Math.random()]);
    api.animate(1.05);
  },

  drawPoint,
  drawAgent(ctx, a, view) {
    if (a.kind === 'flyby') {
      if (a.t >= 1) return;
      drawTrail(view.under, view, a);
      drawProbe(ctx, view, a.path.at(a.t), a.alpha, PROBE, view.time + a.seed);
    } else if (a.kind === 'rocket') {
      // Far off, behind the topics: small, its lines faint. It starts and ends off screen.
      const path = a.path as RocketPath, p = path.at(a.t), P = path.puff;
      if (P) drawPuff(view.under, view, P, a.age - P.time, a.alpha * 0.8);
      drawRocket(view.under, view, p, a.alpha * 0.8, 0.5, view.time + a.seed, p.v);
    } else if (a.kind === 'meteor') drawMeteor(view.under, view, a);
  },

  backdrop: { size: TILE, draw: drawBackdrop },
};

export default space;
