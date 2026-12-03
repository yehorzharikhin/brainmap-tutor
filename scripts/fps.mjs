// Measures the Graph screen's smoothness: frames per second and the work done inside each frame, while
// idle, zooming, dragging a topic and dragging a cluster, zoomed out and zoomed in. Then, after a cluster
// is let go and after a whole domain is dropped onto another, how far topics far from it moved (they should
// stay still), the frame rate while it slides, and how long the map took to rest.
//
//   [BASE=http://127.0.0.1:4860] [GPU=1] [DPR=2] node scripts/fps.mjs
//
// Use a demo server: dragging saves the layout. GPU=1 asks for hardware rendering, as a desktop browser
// has; without it the headless browser draws in software. DPR=2 is a high-density screen.
import { chromium } from '@playwright/test';
const gpu = process.env.GPU === '1';
const base = process.env.BASE ?? 'http://127.0.0.1:4860';
if (/:4747\b/.test(base)) throw new Error('fps.mjs drags the map and saves the layout: point BASE at a demo server, not your own Brain');
const browser = await chromium.launch({ args: ['--enable-gpu-rasterization', '--ignore-gpu-blocklist', ...(gpu ? ['--use-angle=gl', '--enable-gpu', '--enable-accelerated-2d-canvas'] : [])] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
// Time spent inside animation-frame callbacks: the script's share of each frame, whatever the screen's rate.
await ctx.addInitScript(() => {
  const raf = window.requestAnimationFrame.bind(window);
  const w = window;
  w.__work = [];
  window.requestAnimationFrame = (cb) => raf((t) => { const t0 = performance.now(); cb(t); w.__work.push(performance.now() - t0); });
});
const page = await ctx.newPage();
await page.goto(`${base}/graph`, { waitUntil: 'networkidle' });
await page.waitForTimeout(4000);
console.log('renderer:', await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl'); const ext = gl?.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'; }), 'dpr', await page.evaluate(() => devicePixelRatio));

/** Frames per second, the slowest 5% of frame gaps, and the script's work per frame (median and 95th percentile). */
const measure = (ms) => page.evaluate((ms) => new Promise((res) => {
  window.__work = [];
  let n = 0; const t0 = performance.now(); const gaps = []; let last = t0;
  const tick = (t) => {
    n++; gaps.push(t - last); last = t;
    if (t - t0 < ms) return requestAnimationFrame(tick);
    gaps.sort((a, b) => a - b);
    // Every frame runs two callbacks (the map's and this one); the map's is the larger.
    const work = window.__work.filter((x) => x > 0.05).sort((a, b) => a - b);
    const q = (a, p) => +(a[Math.floor(a.length * p)] ?? 0).toFixed(1);
    res({ fps: Math.round((n / (t - t0)) * 1000), p95gap: q(gaps, 0.95), workMed: q(work, 0.5), work95: q(work, 0.95), workMax: q(work, 0.999) });
  };
  requestAnimationFrame(tick);
}), ms);
const label = (kind, id) => page.evaluate(([kind, id]) => window.__brainMap.labelOf(kind, id), [kind, id]);
const screenOf = (id) => page.evaluate((id) => window.__brainMap.screenOf(id), id);

const report = {};
report.idle = await measure(2500);
await page.mouse.move(720, 450);
const zooming = measure(3000);
for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, i < 7 ? -240 : 240); await page.waitForTimeout(200); }
report.zooming = await zooming;
await page.waitForTimeout(600);

/** Drags from (x, y) in a slow loop, then lets go. */
const drag = async (x, y, rx, ry) => {
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 0; i < 50; i++) { await page.mouse.move(x + Math.sin(i / 5) * rx, y + (1 - Math.cos(i / 5)) * ry, { steps: 2 }); await page.waitForTimeout(30); }
  await page.mouse.up();
};

// A topic near the middle, zoomed out.
const topicId = await page.evaluate(() => { const ns = window.__brainMap.nodes(); const c = ns.reduce((a, n) => ({ x: a.x + n.x / ns.length, y: a.y + n.y / ns.length }), { x: 0, y: 0 }); return ns.sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0].id; });
let p = await screenOf(topicId);
let m = measure(2500); await drag(p.x, p.y, 90, 60); report.dragTopicFar = await m;
await page.waitForTimeout(3000);

// The Topology cluster by its name, zoomed out.
const topo = await label('region', 'topology');
if (topo) { m = measure(2500); await drag(topo.x, topo.y, 120, 70); report.dragClusterFar = await m; }
await page.waitForTimeout(5000);

// Zoomed in on Topology: wheel in at its centre.
const sc = await page.evaluate(() => { const n = window.__brainMap.nodes().find((n) => n.clusterId === 'topology'); return window.__brainMap.screenOf(n.id); });
await page.mouse.move(sc.x, sc.y);
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(120); }
await page.waitForTimeout(800);
report.scaleIn = +(await page.evaluate(() => window.__brainMap.scale())).toFixed(2);
report.idleIn = await measure(2000);
const inner = await page.evaluate(() => window.__brainMap.nodes().find((n) => n.clusterId === 'topology').id);
p = await screenOf(inner);
m = measure(2500); await drag(p.x, p.y, 120, 80); report.dragTopicIn = await m;
await page.waitForTimeout(3000);
const topoIn = await label('region', 'topology');
if (topoIn) { m = measure(2500); await drag(topoIn.x, topoIn.y, 160, 90); report.dragClusterIn = await m; }
await page.waitForTimeout(5000);
console.log(report);

// After a group is let go: who moved, how far, how smoothly (fps during the slide) and how long until the map rests.
await page.mouse.wheel(0, 1800); await page.waitForTimeout(1500);
const byId = (list) => new Map(list.map((n) => [n.id, n]));
/** Drags a name from `from` towards `to` in `steps` moves, lets go, and follows every topic for 4 s. */
const release = async (from, to, steps, group, farOf) => {
  const before = await page.evaluate(() => window.__brainMap.nodes());
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  const dragging = measure(steps * 25);
  for (let i = 1; i <= steps; i++) { await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await page.waitForTimeout(25); }
  const drag = await dragging;
  const held = await page.evaluate(() => window.__brainMap.nodes());
  await page.mouse.up();
  const sliding = measure(1500);
  // Sample positions every frame for 4 s.
  const track = await page.evaluate(() => new Promise((res) => {
    const frames = []; const t0 = performance.now();
    const tick = () => { frames.push({ t: performance.now() - t0, n: window.__brainMap.nodes() }); if (performance.now() - t0 < 4000) requestAnimationFrame(tick); else res(frames); };
    requestAnimationFrame(tick);
  }));
  const slide = await sliding;
  const regions = await page.evaluate(() => window.__brainMap.regions());
  const h = byId(held);
  const last = byId(track.at(-1).n);
  let farMoved = 0, farMax = 0, nearMoved = 0, reversals = 0, restAt = 0;
  const movedDomains = {};
  for (const n of before) {
    if (group(n)) continue;
    const a = h.get(n.id), z = last.get(n.id);
    const d = Math.hypot(z.x - a.x, z.y - a.y);
    if (d > 0.5) movedDomains[n.domainId] = (movedDomains[n.domainId] ?? 0) + 1;
    if (farOf(a, regions)) { if (d > 0.5) farMoved++; farMax = Math.max(farMax, d); } else if (d > 0.5) nearMoved++;
  }
  // Jitter: a topic whose motion reverses direction from one frame to the next, by more than a tenth of a unit.
  for (let i = 2; i < track.length; i++) {
    const p0 = byId(track[i - 2].n), p1 = byId(track[i - 1].n);
    let moving = false;
    for (const n of track[i].n) {
      const a = p0.get(n.id), b = p1.get(n.id);
      const vx1 = b.x - a.x, vy1 = b.y - a.y, vx2 = n.x - b.x, vy2 = n.y - b.y;
      if (Math.abs(vx2) + Math.abs(vy2) > 0.02) moving = true;
      if (vx1 * vx2 + vy1 * vy2 < 0 && Math.hypot(vx1, vy1) > 0.1 && Math.hypot(vx2, vy2) > 0.1) reversals++;
    }
    if (moving) restAt = track[i].t;
  }
  // Overlaps left at rest: clusters of different domains closer than their radii.
  let overlaps = 0;
  for (const a of regions) for (const b of regions) if (a.id < b.id && a.domainId !== b.domainId && Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r) overlaps++;
  return { drag, slide, farMoved, farMax: +farMax.toFixed(1), nearMoved, movedDomains, reversals, restMs: Math.round(restAt), overlaps };
};
const topo2 = await label('region', 'topology');
if (topo2) {
  const near = (a, regions) => { const r = regions.find((x) => x.id === 'topology'); return Math.hypot(a.x - r.x, a.y - r.y) > r.r + 180; };
  console.log({ release: await release(topo2, { x: topo2.x + 80, y: topo2.y + 40 }, 20, (n) => n.clusterId === 'topology', near) });
}
await page.waitForTimeout(3000);
// A whole domain dropped onto the middle of another: Mathematics onto Computer Science.
const math = await label('domain', 'math');
const centre = (id) => page.evaluate((id) => { const rs = window.__brainMap.regions().filter((r) => r.domainId === id); const n = rs.length; return rs.reduce((a, r) => ({ x: a.x + r.x / n, y: a.y + r.y / n }), { x: 0, y: 0 }); }, id);
const csAt = await centre('cs');
const mathAt = await centre('math');
if (math) {
  const k = await page.evaluate(() => window.__brainMap.scale());
  const to = { x: math.x + (csAt.x - mathAt.x) * k, y: math.y + (csAt.y - mathAt.y) * k };
  // Far: a topic of a domain other than the two, more than 180 units from every cluster of either.
  const far = (a, regions) => a.domainId !== 'math' && a.domainId !== 'cs' && regions.every((r) => (r.domainId !== 'math' && r.domainId !== 'cs') || Math.hypot(a.x - r.x, a.y - r.y) > r.r + 180);
  console.log({ domainDrop: await release(math, to, 40, (n) => n.domainId === 'math', far) });
}
await browser.close();
