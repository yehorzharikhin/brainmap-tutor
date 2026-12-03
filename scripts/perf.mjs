// Performance budget: bundle size, server start, load times and map smoothness, against perf-budget.json.
//   pnpm build && node scripts/perf.mjs [--json] [--strict]
// Sizes fail the check when over budget; times and frame rates only with --strict (they follow the machine's load).
// Needs a built app/dist. One server on port 4870 and one browser, both stopped at the end.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';

const PORT = 4870;
const BASE = `http://127.0.0.1:${PORT}`;
const json = process.argv.includes('--json');
const budget = JSON.parse(readFileSync(new URL('../perf-budget.json', import.meta.url), 'utf8'));
const dist = new URL('../app/dist/', import.meta.url);
const gz = (file) => gzipSync(readFileSync(new URL(file, dist))).length;
const kb = (n) => Math.round(n / 102.4) / 10;
// 'max' measures must stay under their budget, 'min' ones (fps) above it.
const results = {};
const note = (name, value, unit) => { results[name] = { value, unit, budget: budget[name], kind: name.startsWith('fps') ? 'min' : 'max' }; };

// a. Bundle: what the first page load needs, and the biggest chunk loaded later.
const html = readFileSync(new URL('index.html', dist), 'utf8');
const refs = (re) => [...html.matchAll(re)].map((m) => m[1].replace(/^\//, ''));
const jsFirst = [...new Set([...refs(/<script[^>]+src="([^"]+)"/g), ...refs(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)])];
const cssFirst = refs(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g);
note('bundleJsKb', kb(jsFirst.reduce((n, f) => n + gz(f), 0)), 'kB gzip');
note('bundleCssKb', kb(cssFirst.reduce((n, f) => n + gz(f), 0)), 'kB gzip');
const lazy = readdirSync(new URL('assets/', dist)).filter((f) => /\.(m?js)$/.test(f) && !jsFirst.includes(`assets/${f}`) && !/^ort-wasm|whisper\.worker/.test(f));
note('lazyChunkKb', kb(Math.max(0, ...lazy.map((f) => gz(`assets/${f}`)))), 'kB gzip');

// b. Server start.
rmSync('.demo-data/perf', { recursive: true, force: true });
const t0 = Date.now();
const server = spawn('pnpm', ['brain', '--demo', '--no-open'], {
  stdio: 'ignore', detached: true,
  env: { ...process.env, PORT: String(PORT), BRAIN_LAUNCH: 'off', BRAIN_DEMO_DATA: '.demo-data/perf', BRAIN_TEST_ROUTES: '1' },
});
let browser;
try {
  for (;;) {
    if (Date.now() - t0 > 120_000) throw new Error('server did not start');
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  note('serverStartMs', Date.now() - t0, 'ms');

  // c. Load times, one browser.
  browser = await chromium.launch({ args: ['--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  let t = Date.now();
  await page.goto(`${BASE}/`);
  await page.locator('.tdy-title').waitFor({ state: 'visible' });
  note('todayMs', Date.now() - t, 'ms');
  t = Date.now();
  await page.goto(`${BASE}/graph`);
  await page.locator('.map .force-graph-container canvas').waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.__brainMap !== undefined);
  note('mapMs', Date.now() - t, 'ms');

  // d. Map smoothness, as scripts/fps.mjs measures it.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(4000);
  const fps = (ms) => page.evaluate((ms) => new Promise((res) => {
    let n = 0; const t0 = performance.now();
    const tick = (t) => { n++; if (t - t0 < ms) requestAnimationFrame(tick); else res(Math.round((n / (t - t0)) * 1000)); };
    requestAnimationFrame(tick);
  }), ms);
  note('fpsIdle', await fps(3000), 'fps');
  await page.mouse.move(600, 450);
  const zooming = fps(3000);
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, i < 6 ? -260 : 260); await page.waitForTimeout(220); }
  note('fpsZoom', await zooming, 'fps');
  await page.mouse.wheel(0, -700); await page.waitForTimeout(600);
  await page.mouse.wheel(0, 700); await page.waitForTimeout(600);
  const dragging = fps(3000);
  await page.mouse.move(790, 470); await page.mouse.down();
  for (let i = 0; i < 40; i++) { await page.mouse.move(790 + Math.sin(i / 4) * 120, 470 + Math.cos(i / 4) * 90, { steps: 2 }); await page.waitForTimeout(50); }
  await page.mouse.up();
  note('fpsDrag', await dragging, 'fps');
} finally {
  // e. Always stop the browser and the server (the whole process group).
  await browser?.close().catch(() => {});
  try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already gone */ }
  spawnSync('sleep', ['0.5']);
  try { process.kill(-server.pid, 'SIGKILL'); } catch { /* gone */ }
}

// Sizes are the same on every run, so they are a hard gate. Times and frame rates depend on what else
// this computer is doing (a loaded machine doubles them), so they are reported and fail only with --strict.
const strict = process.argv.includes('--strict');
let over = 0;
let slow = 0;
for (const [name, r] of Object.entries(results)) {
  const bad = r.budget !== undefined && (r.kind === 'min' ? r.value < r.budget : r.value > r.budget);
  const hard = name.startsWith('bundle') || name.startsWith('lazy') || strict;
  if (bad && hard) over++;
  if (bad && !hard) slow++;
  r.over = bad;
  if (!json) console.log(`${bad ? (hard ? 'OVER' : 'slow') : 'ok  '} ${name.padEnd(14)} ${String(r.value).padStart(7)} ${r.unit.padEnd(8)} budget ${r.kind === 'min' ? '>=' : '<='} ${r.budget ?? 'none'}`);
}
if (json) console.log(JSON.stringify(results, null, 2));
else if (slow && !over) console.log(`${slow} time or frame-rate ${slow === 1 ? 'measure is' : 'measures are'} past budget. Is the computer busy? Run again when it is quiet, or with --strict to fail on them.`);
process.exit(over ? 1 : 0);
