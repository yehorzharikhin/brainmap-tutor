#!/usr/bin/env node
// The captures and the rendered detector scan of a polish pass (docs/DESIGN_TOOLS.md, ADR 0033): starts a demo Brain
// of this checkout on its own port, shoots each screen in each theme at desktop and phone width, runs Impeccable's
// detector on each rendered screen, and stops the server. Run it inside a browser turn:
//
//   node scripts/browser-turn.mjs node scripts/polish-shots.mjs [name=path ...]
//   THEMES=warm-light,warm-dark,black OUT=.impeccable/polish PORT=4861 ...     (these are the defaults)
//
// Without arguments: today=/ map=/graph learn=/learn?topic=virtual-memory settings=/settings (the demo runs on the
// scripted model, as the browser tests do, so Learn shows a session and nothing asks for an AI). Files: <OUT>/<name>-<theme>-<desktop|phone>.png
// and <OUT>/detect-<name>-<desktop|phone>.json (the detector's findings; it loads the page in the default theme).
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEMES = { 'warm-light': ['light', 'chart'], 'warm-dark': ['dark', 'chart'], white: ['light', 'graphite'], black: ['dark', 'graphite'], lime: ['light', 'earth'], brown: ['dark', 'earth'] };
const SIZES = { desktop: [1440, 900], phone: [390, 844] };
const themes = (process.env.THEMES ?? 'warm-light,warm-dark,black').split(',').filter((t) => THEMES[t]);
const out = resolve(root, process.env.OUT ?? '.impeccable/polish');
const PORT = Number(process.env.PORT ?? 4861);
if (PORT === 4747) throw new Error('polish-shots.mjs starts its own demo Brain: not on the port of your own');
const BASE = `http://127.0.0.1:${PORT}`;
// name=path, cut at the first "=" only: a path may carry its own (?topic=...).
const given = process.argv.slice(2).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]);
const screens = given.length ? given : [['today', '/'], ['map', '/graph'], ['learn', '/learn?topic=virtual-memory'], ['settings', '/settings']];

const data = '.demo-data/polish';
rmSync(join(root, data), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const server = spawn('pnpm', ['brain', '--demo', '--no-open'], {
  cwd: root, stdio: 'ignore', detached: true,
  env: { ...process.env, PORT: String(PORT), BRAIN_LAUNCH: 'off', BRAIN_DEMO_DATA: data, BRAIN_TEST_ROUTES: '1', BRAIN_NO_FEEDBACK_FORM: '1', BRAIN_CODEX_BIN: '/nonexistent/codex', BRAIN_CURSOR_BIN: '/nonexistent/agent', BRAIN_GEMINI_BIN: '/nonexistent/gemini' },
});
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
process.on('exit', stop);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));

let up = false;
for (let i = 0; i < 180 && !up; i++) {
  up = await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false);
  if (!up) await new Promise((r) => setTimeout(r, 1000));
}
if (!up) { console.error(`polish-shots: no demo Brain on ${PORT} after 3 minutes`); process.exit(1); }

const browser = await chromium.launch();
for (const theme of themes) {
  const [mode, palette] = THEMES[theme];
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: mode, reducedMotion: 'reduce', isMobile: size === 'phone', hasTouch: size === 'phone' });
    await ctx.addInitScript(([m, p]) => { try { localStorage.setItem('brain.theme', m); localStorage.setItem('brain.palette', p); localStorage.setItem('brain.animated', '0'); } catch { /* no storage */ } }, [mode, palette]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    for (const [name, path] of screens) {
      await page.goto(BASE + path, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(out, `${name}-${theme}-${size}.png`) });
    }
    if (errors.length) console.log(`console errors (${theme}, ${size}):`, [...new Set(errors)].slice(0, 4));
    await ctx.close();
  }
}
await browser.close();
console.log(`polish-shots: ${screens.length * themes.length * 2} captures in ${out}`);

// The detector on the rendered screens (its own browser, one after the other; the default theme).
for (const [name, path] of screens) {
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    const run = spawnSync('node', ['scripts/impeccable.mjs', 'detect', '--json', BASE + path, '--viewport', `${width}x${height}`], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    writeFileSync(join(out, `detect-${name}-${size}.json`), run.stdout || '[]');
    let count = '?';
    try { count = JSON.parse(run.stdout).length; } catch { /* not JSON: the scan did not run */ }
    console.log(`detect ${name} ${size}: exit ${run.status}, ${count} findings${run.status === 1 ? ` (${run.stderr.trim().split('\n').find((l) => /error|fatal/i.test(l))?.slice(0, 200) ?? 'no scan'})` : ''}`);
  }
}
stop();
process.exit(0);
