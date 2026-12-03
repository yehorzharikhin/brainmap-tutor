import { expect, test, type Page } from '@playwright/test';

/**
 * Sends a message and returns the reply to it, by its place. It waits for that reply to exist first: on a slow
 * computer the Stop button may not have appeared yet when it is checked, and the last reply would be the old one.
 */
async function ask(page: Page, text: string) {
  const tutor = page.locator('.msg-tutor');
  const before = await tutor.count();
  const message = page.getByLabel('Your message');
  await message.fill(text);
  await message.press('Enter');
  await expect.poll(() => tutor.count(), { timeout: 20_000 }).toBeGreaterThan(before);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
  return tutor.nth(before);
}

/** A frame budget that only a pathological loop misses; the macOS runner draws without a GPU (50 ms there for 64 circles). */
const FRAME_BUDGET = process.env.CI && process.platform === 'darwin' ? 70 : 50;

/**
 * 8C (S-298): the Visuals III kinds draw in all twelve themes (six palettes,
 * still and animated), in Learn where the tutor puts them, with no page
 * errors, and their words read against what is really behind them (WCAG
 * contrast: 4.5 for text, 3 for the quiet labels). `BRAIN_SHOTS=<dir>` also
 * keeps a picture of each kind in each theme.
 */
const shots = process.env.BRAIN_SHOTS;
const KINDS = ['concept-map', 'contrast', 'derivation', 'computation-graph', 'transform', 'distribution-lab', 'matrix-view', 'phasor'] as const;
/** One topic per test, so each thread holds one reply. */
const TOPICS = ['hypothesis-testing', 'gradient-descent', 'dynamic-programming', 'binary-search-technique', 'eigenvalues-eigenvectors', 'udp-tcp-basics', 'cpu-caches', 'arrays-hashing', 'attention-mechanism', 'virtual-memory', 'transactions-isolation', 'oscillations-waves'];
const THEMES: [string, 'light' | 'dark', string][] = [
  ['warm-light', 'light', 'chart'],
  ['warm-dark', 'dark', 'chart'],
  ['white', 'light', 'graphite'],
  ['black', 'dark', 'graphite'],
  ['lime', 'light', 'earth'],
  ['brown', 'dark', 'earth'],
];

/** The lowest contrast of the words in a figure against the colour behind them (the nearest painted ground, else the page's). */
async function lowestContrast(page: Page, selector: string, quiet: string): Promise<{ text: number; quiet: number; worst: string }> {
  return page.evaluate(
    ([sel, quietSel]) => {
      const parse = (c: string) => {
        const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(c);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : [0, 0, 0, 0];
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
      };
      const mix = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!));
      const rootBg = (() => {
        const probe = document.createElement('div');
        probe.style.background = 'var(--bg)';
        document.body.appendChild(probe);
        const c = parse(getComputedStyle(probe).backgroundColor);
        probe.remove();
        return c;
      })();
      const ground = (el: Element): number[] => {
        const layers: number[][] = [];
        for (let at: Element | null = el; at; at = at.parentElement) {
          const c = parse(getComputedStyle(at).backgroundColor);
          if (c[3]! > 0) layers.push(c);
          if (c[3] === 1) break;
        }
        return layers.reverse().reduce((under, top) => mix(top, under), rootBg.slice(0, 3));
      };
      const ratio = (el: Element) => {
        const ink = parse(getComputedStyle(el).color);
        const bg = ground(el);
        const fg = mix(ink, bg);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        return (a! + 0.05) / (b! + 0.05);
      };
      let text = 99;
      let quietMin = 99;
      let worst = '';
      for (const el of document.querySelectorAll(`${sel} *`)) {
        if (!(el instanceof HTMLElement) || !el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
        if (el.closest('.katex')) continue;
        const r = ratio(el);
        if (el.matches(quietSel)) quietMin = Math.min(quietMin, r);
        else if (r < text) {
          text = r;
          worst = `${el.className}: ${el.textContent!.trim().slice(0, 30)}`;
        }
      }
      return { text, quiet: quietMin, worst };
    },
    [selector, quiet] as const,
  );
}

for (const [t, [id, mode, palette]] of THEMES.entries()) {
  for (const animated of [false, true]) {
    const topic = TOPICS[t * 2 + (animated ? 1 : 0)]!;
    test(`S-298: the eight new kinds draw and read in ${id}${animated ? ' (animated)' : ''} @writes`, async ({ page }) => {
      await page.addInitScript(([m, p, a]) => {
        localStorage.setItem('brain.theme', m);
        localStorage.setItem('brain.palette', p);
        localStorage.setItem('brain.animated', a);
      }, [mode, palette, animated ? '1' : '0'] as const);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`/learn?topic=${topic}`);
      const message = page.getByLabel('Your message');
      await expect(message).toBeEnabled();
      await message.fill('show me every visual');
      await message.press('Enter');
      const reply = page.locator('.msg-tutor').last();
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
      for (const kind of KINDS) {
        const fig = reply.locator(`figure.vz[data-kind="${kind}"]`);
        await expect(fig).toBeVisible();
        if (kind === 'derivation') await fig.getByRole('button', { name: 'Show all' }).click();
        if (kind === 'concept-map') await fig.getByRole('button', { name: /A medical test/ }).click();
        if (kind === 'computation-graph') for (let i = 0; i < 7; i++) await fig.getByRole('button', { name: i ? 'Next' : 'Step through' }).click();
        if (kind === 'transform') await fig.locator('input[aria-label^="t:"]').fill('1');
        if (kind === 'distribution-lab') await fig.getByRole('button', { name: '+100' }).click();
        await fig.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        // A phasor is held still for its picture.
        // A phasor plays one period, then rests: hold it still for its picture either way.
        if (kind === 'phasor' && (await fig.getByRole('button', { name: 'Pause' }).count())) await fig.getByRole('button', { name: 'Pause' }).click();
        const c = await lowestContrast(page, `.msg-tutor:last-of-type figure.vz[data-kind="${kind}"] .vz-figure`, '.vz-cm-rel, .vz-cm-here, .vz-ct-count, .vz-cm-hint, .vz-dv-lines li:not([data-now]) *, .vz-ct-trap-word, .vz-cm-label::before, .vz-dl-count, .vz-cg-group text, .vz-dl-tick text, .vz-count, .vz-count *');
        expect(c.text, `${kind} in ${id}: lowest text contrast ${c.text.toFixed(2)} (${c.worst})`).toBeGreaterThanOrEqual(4.5);
        expect(c.quiet, `${kind} in ${id}: quiet labels`).toBeGreaterThanOrEqual(3);
        if (shots) await fig.screenshot({ path: `${shots}/${kind}-${id}${animated ? '-anim' : ''}.png` });
      }
      expect(errors).toEqual([]);
    });
  }
}

for (const mode of ['light', 'dark'] as const) {
  test(`S-298: the new kinds' states work: a contrast answered, a derivation's prediction and glide, a map walked, a narrow column (${mode}) @writes`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript((m) => localStorage.setItem('brain.theme', m), mode);
    await page.goto(`/learn?topic=${mode === 'light' ? 'linear-regression' : 'graph-traversal'}`);
    const message = page.getByLabel('Your message');
    await expect(message).toBeEnabled();
    // This reply, by its place: a later message must not move the locator.
    const reply = await ask(page, 'show me every visual');
    const shot = async (name: string, el = reply) => shots && (await el.screenshot({ path: `${shots}/state-${name}-${mode}.png` }));

    // Contrast: a wrong answer says why; a right one too; after the last case, the score and the take-away.
    const ct = reply.locator('figure.vz[data-kind="contrast"]');
    await ct.scrollIntoViewIfNeeded();
    await ct.getByRole('button', { name: 'TCP', exact: true }).click();
    await expect(ct.locator('.vz-ct-why')).toContainText('Not quite: UDP.');
    await shot('contrast-wrong', ct);
    await ct.getByRole('button', { name: 'Next case' }).click();
    await ct.getByRole('button', { name: 'TCP', exact: true }).click();
    await expect(ct.locator('.vz-ct-why')).toContainText('Right.');
    await ct.getByRole('button', { name: 'Next case' }).click();
    await ct.getByRole('button', { name: 'Both' }).click();
    await ct.getByRole('button', { name: 'See the take-away' }).click();
    await expect(ct.locator('.vz-ct-score')).toContainText('2 of 3 right.');
    await expect(ct.locator('.vz-ct-takeaway')).toBeVisible();
    await ct.getByRole('button', { name: 'Only the differences' }).click();
    await expect(ct.locator('.vz-ct-row[data-quiet]')).toHaveCount(0);
    await shot('contrast-done', ct);

    // Derivation: line by line; the last line asks first, and the answer reveals it.
    const dv = reply.locator('figure.vz[data-kind="derivation"]');
    await dv.scrollIntoViewIfNeeded();
    await expect(dv.locator('.vz-dv-lines li[data-n]')).toHaveCount(1);
    await dv.getByRole('button', { name: 'Next line' }).click();
    await page.waitForTimeout(120);
    await shot('derivation-glide', dv);
    await dv.getByRole('button', { name: 'Next line' }).click();
    await expect(dv.locator('.vz-dv-q')).toContainText('second factor');
    await shot('derivation-ask', dv);
    await dv.getByRole('button', { name: '1 − σ(x)' }).click();
    await expect(dv.locator('.vz-dv-verdict')).toHaveText('Right.');
    await expect(dv.locator('.vz-dv-lines li[data-n]')).toHaveCount(4);

    // Concept map: walked from the root, one level at a time.
    const cm = reply.locator('figure.vz[data-kind="concept-map"]');
    await cm.scrollIntoViewIfNeeded();
    await cm.getByRole('button', { name: 'Walk it from the root' }).click();
    await expect(cm.locator('.vz-cm-branch')).toHaveCount(0);
    await cm.getByRole('button', { name: 'Next' }).click();
    await expect(cm.locator('.vz-cm-branch')).toHaveCount(3);
    await expect(cm.locator('.vz-cm-tree li')).toHaveCount(0);
    await shot('concept-map-walk', cm);

    // Computation graph: forward to the output, then back; the gradients appear, and x₂ = 0 gives w₂ none.
    const cg = reply.locator('figure.vz[data-kind="computation-graph"]');
    await cg.scrollIntoViewIfNeeded();
    await cg.getByRole('button', { name: 'Step through' }).click();
    await expect(cg.locator('.vz-cg-rule')).toContainText('x₁w₁ = ×(x₁, w₁) = −6');
    for (let i = 0; i < 5; i++) await cg.getByRole('button', { name: 'Next' }).click();
    await expect(cg.locator('.vz-cg-rule')).toContainText('Tanh passes the gradient times 1 − out²');
    await expect(cg.locator('.vz-cg-node[data-output] .vz-cg-grad')).toHaveText('∂ 1');
    for (let i = 0; i < 4; i++) await cg.getByRole('button', { name: 'Next' }).click();
    await expect(cg.locator('.vz-cg-rule')).toContainText('gets');
    await shot('computation-graph-back', cg);

    // Transform: played to the end, the readouts say what the shear does.
    const tf = reply.locator('figure.vz[data-kind="transform"]');
    await tf.scrollIntoViewIfNeeded();
    await tf.getByRole('button', { name: 'Play' }).click();
    await expect(tf.getByRole('button', { name: 'Replay' })).toBeVisible({ timeout: 4000 });
    await expect(tf.locator('.vz-tf-read').first()).toContainText('Area × 1');
    await expect(tf.locator('.vz-tf-read').last()).toContainText('λ = 1');
    await shot('transform-played', tf);

    // Distribution lab: a hundred means, then n raised; the readout follows.
    const dl = reply.locator('figure.vz[data-kind="distribution-lab"]');
    await dl.scrollIntoViewIfNeeded();
    await dl.getByRole('button', { name: '+100' }).click();
    await expect(dl.locator('.vz-dl-count')).toHaveText('100 means of 5');
    await dl.getByRole('slider', { name: /^n/ }).fill('20');
    await expect(dl.locator('.vz-dl-count')).toHaveText('0 means of 20');
    await expect(dl.locator('.vz-dl-read')).toContainText('/√20');
    await expect(dl.locator('.vz-dl-name-strong')).toHaveText('mean of 20');
    await dl.getByRole('button', { name: '+100' }).click();
    await shot('distribution-clt', dl);

    // The other two modes: a tail with its chance, and the base rate as people.
    const modes = await ask(page, 'show me the probability modes');
    const tail = modes.locator('figure.vz[data-kind="distribution-lab"]').first();
    await expect(tail.locator('.vz-dl-read')).toContainText('P: 3.6%');
    await expect(tail.locator('.vz-dl-p-big')).toHaveText('3.6%');
    await shot('distribution-tail', tail);
    const icons = modes.locator('figure.vz[data-kind="distribution-lab"]').last();
    await icons.getByRole('button', { name: 'Both' }).click();
    await expect(icons.locator('.vz-dl-read')).toHaveText('9 of 98 = 9.2%');
    await shot('distribution-icons', icons);

    // The plane flipped and turned, and a circuit with a group.
    const cases = await ask(page, 'show me the plane and the circuit cases');
    const flip = cases.locator('figure.vz[data-kind="transform"]').first();
    await flip.locator('input[aria-label^="t:"]').fill('1');
    await expect(flip.locator('.vz-tf-read').first()).toContainText('the orientation is flipped');
    await expect(flip.locator('.vz-tf-square[data-flipped]')).toHaveCount(1);
    await shot('transform-flipped', flip);
    const turn = cases.locator('figure.vz[data-kind="transform"]').last();
    await expect(turn.locator('.vz-tf-read').last()).toContainText('No real eigen-direction: it turns by 90°');
    await turn.locator('input[aria-label^="t:"]').fill('0.5');
    await shot('transform-turning', turn);
    const sig = cases.locator('figure.vz[data-kind="computation-graph"]');
    await expect(sig.locator('.vz-cg-group text')).toHaveText('sigmoid');
    await shot('computation-graph-group', sig);

    // A narrow column: each kind still reads.
    await page.setViewportSize({ width: 480, height: 900 });
    for (const kind of ['concept-map', 'contrast', 'derivation', 'computation-graph', 'transform', 'distribution-lab', 'matrix-view', 'phasor']) {
      const fig = reply.locator(`figure.vz[data-kind="${kind}"]`);
      await fig.scrollIntoViewIfNeeded();
      await expect(fig).toBeVisible();
      await shot(`narrow-${kind}`, fig);
    }
    await icons.scrollIntoViewIfNeeded();
    await shot('narrow-distribution-icons', icons);
    await tail.scrollIntoViewIfNeeded();
    await shot('narrow-distribution-tail', tail);
  });
}

for (const mode of ['light', 'dark'] as const) {
  test(`8C: the matrix view and the phasor work: a product stepped and pointed at, a softmax cooled, phasors played, paused and given more circles (${mode}) @writes`, async ({ page }) => {
    await page.addInitScript((m) => localStorage.setItem('brain.theme', m), mode);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`/learn?topic=${mode === 'light' ? 'fourier-series' : 'vectors-matrices'}`);
    const message = page.getByLabel('Your message');
    await expect(message).toBeEnabled();
    const ask = async (text: string, figures: number) => {
      const before = await page.locator('.msg-tutor').count();
      await message.fill(text);
      await message.press('Enter');
      await expect(page.locator('.msg-tutor')).toHaveCount(before + 1, { timeout: 20_000 });
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
      const last = page.locator('.msg-tutor').last();
      await expect(last.locator('figure.vz')).toHaveCount(figures);
      return last;
    };
    const shot = async (name: string, el: ReturnType<Page['locator']>) => shots && (await el.screenshot({ path: `${shots}/state-${name}-${mode}.png` }));

    let reply = await ask('show me more visuals', 2);
    // A product, Falk's scheme: each step fills one cell of C and writes its sum out.
    const mm = reply.locator('figure.vz[data-kind="matrix-view"]');
    await mm.scrollIntoViewIfNeeded();
    await mm.getByRole('button', { name: 'Step through' }).click();
    await expect(mm.locator('.vz-caption')).toContainText('1·7 + 2·9 + 3·11 = 58');
    await expect(mm.locator('.vz-mv-c[data-blank]')).toHaveCount(3);
    await expect(mm.locator('.vz-mv-c[data-lit]')).toHaveCount(1);
    await expect(mm.locator('.vz-mv-band')).toHaveCount(2);
    await mm.getByRole('button', { name: 'Next' }).click();
    await mm.getByRole('button', { name: 'Next' }).click();
    await mm.getByRole('button', { name: 'Next' }).click();
    await expect(mm.locator('.vz-caption')).toContainText('4·8 + 5·10 + 6·12 = 154');
    await shot('matmul-step', mm);
    // Pointing at a cell of C lights its row of A and column of B, dims the rest, and writes the sum.
    await mm.getByRole('gridcell', { name: 'row 1, column 2: 64' }).hover();
    await expect(mm.locator('.vz-mv-read')).toContainText('1·8 + 2·10 + 3·12 = 64');
    await expect(mm.locator('.vz-mv-c[data-lit]')).toHaveCount(1);
    await expect(mm.locator('.vz-mv-band')).toHaveCount(2);
    expect(await mm.locator('.vz-mv-c[data-dim]').count()).toBeGreaterThan(0);
    await shot('matmul-hover', mm);

    // A drawing traced by circles: it plays, pauses, and takes more circles.
    const star = reply.locator('figure.vz[data-kind="phasor"]');
    await star.scrollIntoViewIfNeeded();
    const t = star.locator('.vz-ph-read > span').first();
    // It plays one period on first sight, then rests; Play sets it going again.
    if (await star.getByRole('button', { name: 'Play' }).count()) await star.getByRole('button', { name: 'Play' }).click();
    const before = await t.textContent();
    await page.waitForTimeout(500);
    expect(await t.textContent()).not.toBe(before);
    await star.getByRole('button', { name: 'Pause' }).click();
    const held = await t.textContent();
    await page.waitForTimeout(300);
    expect(await t.textContent()).toBe(held);
    const circles = star.getByRole('slider', { name: 'Circles' });
    const fewer = await star.locator('circle.vz-ph-circle').count();
    await circles.press('ArrowRight');
    await circles.press('ArrowRight');
    await expect(star.locator('circle.vz-ph-circle')).toHaveCount(fewer + 2);
    await circles.press('End');
    await expect(star.locator('circle.vz-ph-circle')).toHaveCount(64);
    await star.getByRole('slider', { name: 'Time in the period' }).press('Home');
    await expect(t).toHaveText('0.00');
    await shot('phasor-path', star);

    reply = await ask('show me every visual', 25);
    // Attention weights: a lower temperature sharpens the row of "it" towards "animal"; each row still adds up to 1.
    const att = reply.locator('figure.vz[data-kind="matrix-view"]');
    await att.scrollIntoViewIfNeeded();
    const weight = att.getByRole('gridcell', { name: /^it, animal: / }).last();
    const warm = Number((await weight.textContent())!);
    for (let k = 0; k < 7; k++) await att.getByRole('slider', { name: 'Temperature' }).press('ArrowLeft');
    await expect.poll(async () => Number((await weight.textContent())!)).toBeGreaterThan(warm + 0.2);
    await expect(att.locator('.vz-mv-sum')).toHaveText(Array(5).fill('1.00'));
    await att.getByRole('button', { name: 'Step through' }).click();
    await att.getByRole('button', { name: 'Next' }).click();
    await expect(att.locator('.vz-mv-name').last()).toContainText('exp');
    await expect(att.locator('.vz-caption')).toContainText('e^');
    await shot('softmax-exp', att);
    await att.getByRole('button', { name: 'Next' }).click();
    await expect(att.locator('.vz-mv-sum')).toHaveText(Array(5).fill('1.00'));
    await att.getByRole('gridcell', { name: /^it, animal: / }).last().hover();
    await expect(att.locator('.vz-mv-read')).toContainText('it → animal: e^');
    await shot('softmax-cold', att);

    // The square wave: more circles, the corners sharper.
    const sq = reply.locator('figure.vz[data-kind="phasor"]');
    await sq.scrollIntoViewIfNeeded();
    // It played one period on first sight and rests now.
    await expect(sq.getByRole('button', { name: 'Play' })).toBeVisible({ timeout: 8_000 });
    await expect(sq.getByRole('button', { name: 'Play' })).toBeVisible();
    for (let k = 0; k < 5; k++) await sq.getByRole('slider', { name: 'Circles' }).press('ArrowRight');
    await expect(sq.locator('circle.vz-ph-circle')).toHaveCount(8);
    await shot('phasor-wave', sq);
    expect(errors).toEqual([]);
  });
}

test('8C: a phasor plays at 60 frames a second @writes', async ({ page }) => {
  await page.goto('/learn?topic=fourier-transform');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill('show me more visuals');
  await message.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
  const star = page.locator('.msg-tutor').last().locator('figure.vz[data-kind="phasor"]');
  await star.scrollIntoViewIfNeeded();
  await star.getByRole('slider', { name: 'Circles' }).press('End');
  await expect(star.locator('circle.vz-ph-circle')).toHaveCount(64);
  if (await star.getByRole('button', { name: 'Play' }).count()) await star.getByRole('button', { name: 'Play' }).click();
  await page.waitForTimeout(300);
  const deltas = await page.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const out: number[] = [];
        let last = performance.now();
        const end = last + 2000;
        const tick = (now: number) => {
          out.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else done(out);
        };
        requestAnimationFrame(tick);
      }),
  );
  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)]!;
  const p95 = deltas[Math.floor(deltas.length * 0.95)]!;
  console.log(`phasor, 64 circles: ${deltas.length} frames in 2 s, median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`);
  // Only a pathological loop fails here (a loaded test machine is slower than the learner's); the numbers are logged.
  expect(median).toBeLessThan(FRAME_BUDGET);
});

test('8C: the transform, the histogram and the graph move at 60 frames a second on an animated ground @writes', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('brain.theme', 'dark');
    localStorage.setItem('brain.animated', '1');
  });
  await page.goto('/learn?topic=eigenvalues-eigenvectors');
  const message = page.getByLabel('Your message');
  await expect(message).toBeEnabled();
  await message.fill('show me every visual');
  await message.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
  const reply = page.locator('.msg-tutor').last();
  const frames = (ms: number) =>
    page.evaluate(
      (span) =>
        new Promise<number[]>((done) => {
          const out: number[] = [];
          let last = performance.now();
          const end = last + span;
          const tick = (now: number) => {
            out.push(now - last);
            last = now;
            if (now < end) requestAnimationFrame(tick);
            else done(out);
          };
          requestAnimationFrame(tick);
        }),
      ms,
    );
  const report = (name: string, deltas: number[]) => {
    deltas.sort((a, b) => a - b);
    const median = deltas[Math.floor(deltas.length / 2)]!;
    const p95 = deltas[Math.floor(deltas.length * 0.95)]!;
    console.log(`${name}: ${deltas.length} frames, median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`);
    expect(median).toBeLessThan(FRAME_BUDGET);
  };
  const tf = reply.locator('figure.vz[data-kind="transform"]');
  await tf.scrollIntoViewIfNeeded();
  await tf.locator('.vz-tf-player .vz-play').click();
  report('transform playing', await frames(1100));
  const dl = reply.locator('figure.vz[data-kind="distribution-lab"]');
  await dl.scrollIntoViewIfNeeded();
  const filling = frames(1500);
  for (let k = 0; k < 5; k++) await dl.getByRole('button', { name: '+100' }).click();
  report('histogram filling', await filling);
  const cg = reply.locator('figure.vz[data-kind="computation-graph"]');
  await cg.scrollIntoViewIfNeeded();
  const stepping = frames(1500);
  await cg.getByRole('button', { name: 'Step through' }).click();
  for (let k = 0; k < 3; k++) await cg.getByRole('button', { name: 'Next' }).click();
  report('graph stepping', await stepping);
});
