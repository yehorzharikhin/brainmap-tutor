// Measures one theme on the map (ADR 0029): frames per second, the slowest frame gaps and the script's work per
// frame while idle, during a main fly-by, panning, wheel-zooming, and panning during a fly-by, at one window size,
// pixel ratio and motion level. Starts its own demo server (test routes on, so it can call a fly-by) on port 4872
// and stops it at the end; needs a built app/dist.
//
//   [THEME=paper] [MOTION=high|low] [W=1853] [H=1081] [DPR=2] [GPU=1] [MS=3000] [FLY=0.2] [STARTS=0] [TRACE=file]
//   node scripts/fps-theme.mjs
//
// THEME is a still theme (warm-light, warm-dark, white, black, lime, brown) or a scene (paper, space, sea, mirrors,
// grass, wood). GPU=1 (the default) asks for hardware rendering, as a desktop browser has. FLY is how far along its
// path a called fly-by starts: 0.2 has its body on screen at once, 0 starts it off screen as the schedule does.
// Every fly-by also reports `start`: the worst frame gap in the two seconds after it was called (and the frame it
// fell on). STARTS=n measures only that, n times over (a fly-by, then a small agent's visit when the scene has
// one), and prints the spread. TRACE=file writes a Chrome trace (GPU process, compositor, renderer) of the first
// start, for chrome://tracing or ui.perfetto.dev.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chromium } from '@playwright/test';

const THEMES = {
  'warm-light': ['light', 'chart'], 'warm-dark': ['dark', 'chart'], white: ['light', 'graphite'], black: ['dark', 'graphite'], lime: ['light', 'earth'], brown: ['dark', 'earth'],
};
const SCENES = { paper: 'warm-light', space: 'warm-dark', sea: 'white', mirrors: 'black', grass: 'lime', wood: 'brown' };
const theme = process.env.THEME ?? 'paper';
const scene = SCENES[theme] ? theme : null;
const [mode, palette] = THEMES[scene ? SCENES[theme] : theme] ?? (() => { throw new Error(`unknown THEME ${theme}`); })();
const motion = process.env.MOTION === 'low' ? 'low' : 'high';
const W = Number(process.env.W ?? 1853), H = Number(process.env.H ?? 1081), DPR = Number(process.env.DPR ?? 2);
const MS = Number(process.env.MS ?? 3000);
const gpu = process.env.GPU !== '0';
const PORT = Number(process.env.FPS_PORT ?? 4872);
const FLY = Number(process.env.FLY ?? 0.2);
const STARTS = Number(process.env.STARTS ?? 0);
const TRACE = process.env.TRACE ?? '';
if (PORT === 4747) throw new Error('fps-theme.mjs runs its own demo server: not on the port of your own Brain');
const BASE = `http://127.0.0.1:${PORT}`;

const data = '.demo-data/fps-theme';
rmSync(data, { recursive: true, force: true });
const server = spawn('pnpm', ['brain', '--demo', '--no-open'], {
  stdio: 'ignore', detached: true,
  env: { ...process.env, PORT: String(PORT), BRAIN_LAUNCH: 'off', BRAIN_DEMO_DATA: data, BRAIN_TEST_ROUTES: '1', BRAIN_NO_FEEDBACK_FORM: '1' },
});
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
process.on('exit', stop);
let browser;
try {
  for (const t0 = Date.now(); ; ) {
    if (Date.now() - t0 > 120_000) throw new Error('the demo server did not start');
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({ args: ['--enable-gpu-rasterization', '--ignore-gpu-blocklist', ...(gpu ? ['--use-angle=gl', '--enable-gpu', '--enable-accelerated-2d-canvas'] : [])] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
  await ctx.addInitScript(([mode, palette, animated, motion]) => {
    localStorage.setItem('brain.theme', mode);
    localStorage.setItem('brain.palette', palette);
    localStorage.setItem('brain.animated', animated ? '1' : '0');
    localStorage.setItem('brain.motion', motion);
    // The script's share of each frame: time inside animation-frame callbacks.
    const raf = window.requestAnimationFrame.bind(window);
    window.__work = [];
    window.requestAnimationFrame = (cb) => raf((t) => { const s = performance.now(); cb(t); window.__work.push(performance.now() - s); });
  }, [mode, palette, Boolean(scene), motion]);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/graph`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__brainMap !== undefined);
  await page.waitForTimeout(4000);
  const info = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown', dpr: devicePixelRatio, scene: document.documentElement.dataset.scene ?? null, live: window.__brainScene?.state().live ?? null, gpu: window.__reliefStats.gpu };
  });
  if (scene && !info.live) throw new Error(`the scene is not running: ${JSON.stringify(info)}`);

  /** Frames per second, the slowest 5% of frame gaps, and the script's work per frame (median, 95th percentile). */
  const measure = (ms) => page.evaluate((ms) => new Promise((done) => {
    window.__work = [];
    let n = 0, last = performance.now();
    const t0 = last, gaps = [];
    const tick = (t) => {
      n++; gaps.push(t - last); last = t;
      if (t - t0 < ms) return requestAnimationFrame(tick);
      gaps.sort((a, b) => a - b);
      const work = window.__work.filter((x) => x > 0.05).sort((a, b) => a - b);
      const q = (a, p) => +(a[Math.floor(a.length * p)] ?? 0).toFixed(1);
      done({ fps: Math.round((n / (t - t0)) * 1000), p95gap: q(gaps, 0.95), maxGap: q(gaps, 0.999), workMed: q(work, 0.5), work95: q(work, 0.95) });
    };
    requestAnimationFrame(tick);
  }), ms);
  /** A slow loop of drags on empty paper (the map pans) for `ms`. */
  const pan = async (ms) => {
    const x = W * 0.06, y = H * 0.55;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
      const a = (Date.now() - t0) / 700;
      await page.mouse.move(x + Math.sin(a) * 120, y + (1 - Math.cos(a)) * 70, { steps: 2 });
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  };
  const zoom = async (ms) => {
    await page.mouse.move(W / 2, H / 2);
    for (let i = 0, t0 = Date.now(); Date.now() - t0 < ms; i++) { await page.mouse.wheel(0, (Math.floor(i / 6) % 2 ? 1 : -1) * 200); await page.waitForTimeout(110); }
  };
  /**
   * As on the schedule: the agents' layers are shown a moment before the fly-by. Calls it on a frame and returns the
   * worst frame gap in the two seconds after (and which frame after the call it fell on).
   */
  const fly = async () => {
    await page.evaluate(() => window.__brainScene?.warm());
    await page.waitForTimeout(700);
    return startGap(`window.__brainScene.fly(${FLY})`);
  };
  /** Runs `call` on a frame and returns the worst frame gap in the `ms` after (and the frame after the call it fell on). */
  const startGap = (call, ms = 2000) => page.evaluate(([call, ms]) => new Promise((done) => {
    let last = 0, n = -1, worst = 0, at = 0, t0 = 0;
    const tick = (t) => {
      if (n < 0) { new Function(call)(); t0 = t; n = 0; }
      else { n++; const g = t - last; if (g > worst) { worst = g; at = n; } }
      last = t;
      if (t - t0 < ms) requestAnimationFrame(tick);
      else done({ worst: +worst.toFixed(1), frame: at, small: window.__brainScene.state().agents.filter((a) => !a.main).length });
    };
    requestAnimationFrame(tick);
  }), [call, ms]);
  /**
   * A small agents' visit, as the schedule opens one: the clock is moved to 1 s before the next visit (the layers
   * show at once, as they do 1.5 s before it) and the gaps are watched for the 2 s after it opens.
   */
  const visit = async () => {
    await page.evaluate(() => window.__brainScene.clear());
    let st = await page.evaluate(() => window.__brainScene.state());
    if (st.time >= st.visit[0]) {
      await page.evaluate((t) => window.__brainScene.setClock(t), st.visit[1] + 0.01);
      await page.waitForTimeout(100);
      st = await page.evaluate(() => window.__brainScene.state());
    }
    await page.waitForTimeout(1500);
    return startGap(`window.__brainScene.setClock(${st.visit[0] - 1})`, 3000);
  };
  const traced = async (fn) => {
    if (!TRACE) return fn();
    await browser.startTracing(page, { path: TRACE, screenshots: false, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'viz', 'gpu', 'cc', 'blink', 'benchmark', 'toplevel', 'blink.user_timing'] });
    try { return await fn(); } finally { await browser.stopTracing(); }
  };

  if (STARTS > 0) {
    if (!scene) throw new Error('STARTS needs a scene');
    const flies = [], visits = [];
    let small = motion === 'high';
    for (let i = 0; i < STARTS; i++) {
      await page.evaluate(() => window.__brainScene.clear());
      await page.waitForTimeout(2500);
      flies.push(await (i === 0 ? traced(fly) : fly()));
      if (!small) continue;
      const v = await visit();
      // A scene with no small agents (or none in the window) reports no visits.
      if (v.small) visits.push(v);
      else if (i === 0) small = false;
    }
    const spread = (a) => { const w = a.map((x) => x.worst).sort((x, y) => x - y); return w.length ? { min: w[0], median: w[Math.floor(w.length / 2)], max: w[w.length - 1], over20: w.filter((x) => x > 20).length, all: a.map((x) => `${x.worst}@${x.frame}`).join(' ') } : null; };
    console.log(JSON.stringify({ theme, motion, window: `${W}x${H}@${DPR}`, fly: FLY, renderer: info.renderer, flyStart: spread(flies), visitStart: spread(visits) }));
  } else {
  const report = { theme, motion: scene ? motion : 'still', window: `${W}x${H}@${DPR}`, ...info };
  report.idle = await measure(MS);
  if (scene) { report.flyStart = await traced(fly); report.flyby = await measure(MS); }
  let m = measure(MS); await pan(MS - 200); report.pan = await m;
  await page.waitForTimeout(400);
  m = measure(MS); await zoom(MS - 300); report.zoom = await m;
  await page.waitForTimeout(600);
  if (scene) { report.flyPanStart = await fly(); m = measure(MS); await pan(MS - 200); report.flyPan = await m; }
  console.log(JSON.stringify(report));
  }
} finally {
  await browser?.close();
  stop();
}
