// Records a short clip of the running app for the checkpoint, so new features
// can be reviewed in two minutes without running anything. Writes a WebM
// video and, when ffmpeg is installed, a GIF next to it.
//
//   SHOTS=<dir> [BASE=http://127.0.0.1:4747] node scripts/record.mjs <name> <path> [theme] [actions...]
//
// Actions, in order (the same as screenshot.mjs, plus a pause between steps
// so the clip is readable): key:<Key>  type:<text>  click:<selector>
// hover:<x>,<y>  mclick:<x>,<y>  wheel:<x>,<y>,<deltaY>  wait:<ms>
// For a longer flow, write a scenario next to this one with the same calls.
import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [name, path, theme = 'light', ...actions] = process.argv.slice(2);
const out = process.env.SHOTS;
if (!name || !path || !out) {
  console.error('Usage: SHOTS=<dir> node scripts/record.mjs <name> <path> [theme] [actions...]');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const size = { width: 1280, height: 800 };
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: size, colorScheme: theme, recordVideo: { dir: out, size } });
await ctx.addInitScript((t) => {
  try {
    localStorage.setItem('brain.theme', t);
  } catch {}
}, theme);
const page = await ctx.newPage();
await page.goto(`${process.env.BASE ?? 'http://127.0.0.1:4747'}${path}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
for (const a of actions) {
  const [kind, ...rest] = a.split(':');
  const arg = rest.join(':');
  if (kind === 'key') await page.keyboard.press(arg);
  else if (kind === 'type') await page.keyboard.type(arg, { delay: 45 });
  else if (kind === 'click') await page.click(arg);
  else if (kind === 'hover') await page.mouse.move(...arg.split(',').map(Number), { steps: 12 });
  else if (kind === 'mclick') await page.mouse.click(...arg.split(',').map(Number));
  else if (kind === 'wheel') {
    const [x, y, d] = arg.split(',').map(Number);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, d);
  } else if (kind === 'wait') await page.waitForTimeout(+arg);
  await page.waitForTimeout(700);
}
await page.waitForTimeout(1200);
const video = page.video();
await ctx.close();
await browser.close();
const webm = join(out, `${name}.webm`);
renameSync(await video.path(), webm);
// A GIF for places that do not play video; 10 fps, 960 px wide, one shared palette.
const gif = join(out, `${name}.gif`);
const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-vf', 'fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', gif]);
console.log(ff.status === 0 ? `saved ${webm} and ${gif}` : `saved ${webm} (no GIF: ffmpeg is not installed)`);
