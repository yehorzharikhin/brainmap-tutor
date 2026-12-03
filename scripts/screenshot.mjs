// Takes a screenshot of the running app, for reviewing UI changes in both themes.
//
//   SHOTS=<dir> [BASE=http://127.0.0.1:4747] node scripts/screenshot.mjs <name> <path> [theme] [width] [height] [waitMs] [actions...]
//
// Actions run in order before the capture: key:<Key>  type:<text>  click:<selector>
// hover:<x>,<y>  mclick:<x>,<y>  wheel:<x>,<y>,<deltaY>  wait:<ms>  hoversel:<selector>
// shot:<name> (a capture on the way)  theme:<dark|light>  eval:<js>
import { chromium } from '@playwright/test';
const [name, path, theme = 'dark', w = '1440', h = '900', wait = '2500', ...actions] = process.argv.slice(2);
const out = process.env.SHOTS;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1, colorScheme: theme });
await ctx.addInitScript((t) => { try { localStorage.setItem('brain.theme', t); } catch {} }, theme);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto(`${process.env.BASE ?? 'http://127.0.0.1:4747'}${path}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(+wait);
for (const a of actions) {
  const [kind, ...rest] = a.split(':'); const arg = rest.join(':');
  if (kind === 'key') await page.keyboard.press(arg);
  else if (kind === 'type') await page.keyboard.type(arg, { delay: 30 });
  else if (kind === 'click') await page.click(arg);
  else if (kind === 'hover') { const [x, y] = arg.split(',').map(Number); await page.mouse.move(x, y); }
  else if (kind === 'mclick') { const [x, y] = arg.split(',').map(Number); await page.mouse.click(x, y); }
  else if (kind === 'wheel') { const [x, y, d] = arg.split(',').map(Number); await page.mouse.move(x, y); await page.mouse.wheel(0, d); }
  else if (kind === 'wait') await page.waitForTimeout(+arg);
  else if (kind === 'hoversel') await page.hover(arg);
  else if (kind === 'shot') await page.screenshot({ path: `${out}/${arg}.png` });
  else if (kind === 'theme') await page.evaluate((t) => { document.documentElement.dataset.theme = t; localStorage.setItem('brain.theme', t); }, arg);
  else if (kind === 'eval') await page.evaluate(arg);
}
await page.screenshot({ path: `${out}/${name}.png` });
if (errors.length) console.log('console errors:', errors.slice(0, 6));
console.log('saved', name);
await browser.close();
