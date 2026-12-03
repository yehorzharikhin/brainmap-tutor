import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** S-159: axe (WCAG A and AA) on every screen in both modes (and in Lime and Brown), and the keyboard walk through Today. */
/** An optional fourth part limits the check to one block of the page. */
const screens: [string, string, (page: Page) => Promise<void>, string?][] = [
  ['Today', '/', async () => {}],
  ['Map', '/graph', async (page) => { await expect(page.locator('.map .force-graph-container canvas')).toBeVisible(); }],
  ['Topic card', '/graph?topic=virtual-memory', async (page) => { await expect(page.locator('.map .force-graph-container canvas')).toBeVisible(); }],
  ['Learn start', '/learn', async () => {}],
  ['Learn topic', '/learn?topic=graph-traversal', async () => {}],
  ['Settings', '/settings', async () => {}],
  ['Add dialog', '/', async (page) => { await expect(page.locator('.tdy-title')).toBeVisible(); await page.keyboard.press('a'); await expect(page.getByRole('dialog')).toBeVisible(); }],
  ['Review topics', '/', async (page) => {
    const open = page.getByRole('button', { name: 'Review topics' });
    if (await open.count()) { await open.click(); await expect(page.getByRole('dialog', { name: 'Review topics' })).toBeVisible(); }
  }],
  ['Connect', '/connect', async () => {}],
  ['Send feedback', '/settings', async (page) => { await page.getByRole('button', { name: 'Send feedback' }).click(); await expect(page.getByRole('dialog', { name: 'Send feedback' })).toBeVisible(); }],
  // ADR 0026: the theme picker on the style guide, with both rows and the Motion choice.
  ['Design: theme picker', '/design', async (page) => { await expect(page.getByRole('radiogroup', { name: 'Motion' }).first()).toBeVisible(); }, '.ds-themes'],
];

/**
 * The default palette in both modes, the earth palette (Lime, Brown; ADR 0026), Paper (ADR 0029: Warm light's
 * animated twin, whose screens carry its backdrop over the paper grain) and the other built twins, each with its own
 * quiet backdrop, on the same screens. One entry per line: every new scene adds its own.
 */
const themes: [label: string, mode: string, palette: string, animated?: boolean][] = [
  ['light', 'light', 'chart'],
  ['dark', 'dark', 'chart'],
  ['lime', 'light', 'earth'],
  ['brown', 'dark', 'earth'],
  ['paper', 'light', 'chart', true],
  ['mirrors', 'dark', 'graphite', true],
  ['space', 'dark', 'chart', true],
  ['sea', 'light', 'graphite', true],
  ['grass', 'light', 'earth', true],
  ['wood', 'dark', 'earth', true],
];

// Every check stands alone (its own page and theme), so CI's shards may split this file between them.
test.describe.configure({ mode: 'parallel' });

/** The key set (`pnpm check:ci` locally): the main screens in the two default themes. */
const KEY_SCREENS = new Set(['Today, light', 'Today, dark', 'Map, light', 'Learn topic, dark', 'Settings, light']);

for (const [theme, mode, palette, animated] of themes) {
  for (const [name, path, ready, only] of screens) {
    test(`axe: ${name}, ${theme}`, KEY_SCREENS.has(`${name}, ${theme}`) ? { tag: '@key' } : {}, async ({ page }) => {
      await page.addInitScript(([t, p, a]) => { localStorage.setItem('brain.theme', t); localStorage.setItem('brain.palette', p); localStorage.setItem('brain.animated', a); localStorage.setItem('brain.settings.advanced', '1'); }, [mode, palette, animated ? '1' : '0']);
      await page.goto(path);
      await ready(page);
      // Colours are read once the page has settled (fonts loaded, finite transitions and animations done), at most 600 ms.
      await page.evaluate(async () => {
        const settled = (async () => {
          await document.fonts.ready;
          await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
        })();
        await Promise.race([settled, new Promise((done) => setTimeout(done, 600))]);
      });
      const axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).exclude('canvas');
      const { violations } = await (only ? axe.include(only) : axe).analyze();
      const bad = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      const lines = bad.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} -- ${(n.any[0] ?? n.all[0] ?? n.none[0])?.message.replace(/ \(foreground.*\)/, '')}`));
      expect(lines, lines.join('\n')).toEqual([]);
    });
  }
}

test('keyboard: Today is reachable with Tab, focus is visible, Escape closes Add', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tdy-title')).toBeVisible();
  await page.keyboard.press('Tab');
  const ring = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return { visible: r.width > 0 && r.height > 0, ring: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none', name: el.textContent };
  });
  const first = await ring();
  expect(first.visible && first.ring).toBe(true);
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    reached = (await page.evaluate(() => document.activeElement?.textContent ?? '')).trim().startsWith('Start session');
    if (!reached) await page.keyboard.press('Tab');
  }
  expect(reached).toBe(true);
  expect((await ring()).ring).toBe(true);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('a');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !document.activeElement?.closest('[role=dialog]'))).toBe(true);
});
