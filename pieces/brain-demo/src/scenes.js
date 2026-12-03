// =====================================================================
//  SCENES — brain-demo. World = screen at camera rest (1920x1080). One sketchbook page in Brain's Paper colours;
//  each scene tapes one real screen of a demo Brain on it (assets/, 1440x900 logical, shot at 1.5x).
// =====================================================================
// Brain's own palette (app/src/styles/tokens.css, warm light): the page, the ink, the one accent.
SK.paper = '#f5f2ea'; SK.ink = '#2a2622'; SK.terra = '#dc5d0e'; SK.terraD = '#b44a08'; SK.hilite = '#f8c9a2'; SK.red = '#dc5d0e';
STYLE.paper = SK.paper;
{ const own = smudgeOn; smudgeOn = (g, ...a) => { if (g === ctx) own(g, ...a); }; }

// Caveat drawn glyph by glyph sits too tight ("Tell" collides): a little air between letters (measured too)
const HAND_GAP = '3px';
function spaced(f) { ctx.save(); ctx.letterSpacing = HAND_GAP; f(); ctx.restore(); }

// the screen card: a sheet taped on the page; logical screen coords -> world
const CARD = { x: 96, y: 150, w: 1216, h: 760 };
const SCR = CARD.w / 1440;
const at = (lx, ly) => [CARD.x + lx * SCR, CARD.y + ly * SCR];
const CAP = { x: 1360, y: 370, size: 74 };   // the caption column, right of the card

function card(name, o = {}) {
  const { x, y, w, h } = CARD, reveal = o.reveal ?? 1;
  smudge(x + w / 2 + 14, y + h / 2 + 22, w * 0.56, h * 0.62, 0.16);
  gfill(sketchBox(x - 6, y - 6, w + 12, h + 12, 10, 0), SK.sheet, { off: [0, 0], key: 'cardf', amp: 1 });
  if (reveal > 0) {
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w * reveal, h); ctx.clip();
    drawAsset(name, x, y, w, h, { fit: 'cover' });
    if (o.over) o.over();
    ctx.restore();
  }
  gpencil(sketchBox(x - 6, y - 6, w + 12, h + 12, 10, 0.03), { key: 'cardo', w: 2.6, a: 0.75, amp: 1.6 });
  tapeStrip(x + 70, y - 4, 150, -0.08, 'tape1');
  tapeStrip(x + w - 70, y - 2, 150, 0.06, 'tape2');
  if (reveal > 0 && reveal < 1) pencilTool(x + w * reveal, y + h * (0.3 + 0.4 * Math.abs(Math.sin(B * 0.7))), -0.75, 0.9);
}
// a pencil ring around a logical point, written on from time t; the pencil follows it
function ring(lx, ly, rx, ry, t, key, d = 0.5, z = 1) {   // z = the beat's push, so every mark is ~4.5 px on screen
  const [x, y] = at(lx, ly), P = loopPts(x, y, rx, ry, 0.1, -2.4), part = ev(t, d);
  gline(P, { key, w: 4.5 / z, col: SK.ink, part, amp: 1.4 / z, second: false });
  if (part > 0 && part < 1) { const e = writeEnd(P, part); pencilTool(e[0], e[1], -0.7, 0.75 / z); }
}
function scrawl(P, t, key, d = 0.45, z = 1) {   // an ink underline, written on, with the pencil on it
  const part = ev(t, d);
  gline(P.map(([lx, ly]) => at(lx, ly)), { key, w: 4 / z, part, amp: 1.2 / z, second: false });
  if (part > 0 && part < 1) { const e = writeEnd(P.map(([lx, ly]) => at(lx, ly)), part); pencilTool(e[0], e[1], -0.7, 0.75 / z); }
}
// the caption: hand lettering in the right column, written on at E0 + delay; one word highlighted
function capDraw(lines, hi, delay) {
  ctx.save(); ctx.letterSpacing = HAND_GAP;
  const { x, y, size } = CAP, lh = size * 1.25, t0 = E0 + delay;
  if (!CAP.bare) {   // the column is a sheet of its own, so a pushed-in screen passes under it
    gfill(sketchBox(1340, 190, 548, 700, 10, 0), SK.paper, { off: [0, 0], key: 'capsheet', amp: 1.2 });
    ctx.save(); ctx.globalAlpha = 0.5; ctx.drawImage(pageTex('dots'), 1340 + SK_M, 190 + SK_M, 548, 700, 1340, 190, 548, 700); ctx.restore();
  }
  lines.forEach((line, li) => {
    const yy = y + li * lh;
    if (hi && hi[0] === li) {
      const xs = glyphX(line, skFont(size, 'hand')), k = line.indexOf(hi[1]);
      if (k >= 0) highlight(x + xs[k], x + xs[k + hi[1].length], yy - size * 0.28, size * 0.55, ev(t0 + 0.45 + li * 0.3, 0.3), { key: 'ch' + line, a: 0.9 });
    }
    handLetter(line, x, yy, size, { align: 'left', reveal: ev(t0 + li * 0.3, 0.45), key: 'c' + li + line, jit: 0.6 });
  });
  ctx.restore();
}
const caption = (lines, hi, delay = 0.25) => { const f = () => capDraw(lines, hi, delay); if (DEFER) DEFER.push(f); else f(); };
function page() { sketchPage({ grid: 'dots' }); }

// the empty text box's colour, read once from the screen itself (so the placeholder can be covered)
let BOX_COL = null;
function boxColour() {
  if (BOX_COL) return BOX_COL;
  const img = asset('build-typed.jpg'); if (!img) return SK.sheet;
  const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d');
  g.drawImage(img, img.naturalWidth * 700 / 1440, img.naturalHeight * 330 / 900, 1, 1, 0, 0, 1, 1);
  const d = g.getImageData(0, 0, 1, 1).data; BOX_COL = `rgb(${d[0]},${d[1]},${d[2]})`; return BOX_COL;
}

// ---- 0. every new chat starts from zero (0-5)
function bubble(x, y, w, h, key, part) {
  const P = sketchBox(x, y, w, h, 26, 0.02);
  P.push([x + 70, y + h], [x + 40, y + h + 40], [x + 110, y + h]);
  gpencil(P, { key, w: 3, a: 0.85, part });
  for (let i = 0; i < 3; i++) gpencil([[x + 36, y + 40 + i * 34], [x + w * (0.45 + 0.4 * RNG('bl', key, i).f()), y + 40 + i * 34]], { key: key + i, w: 2.6, a: 0.7, part: seg(part, 0.5 + i * 0.15, 0.75 + i * 0.1), passes: 1 });
}
function sceneHook() {
  const cu = TIMELINE.cues;
  page();
  const bubbles = [[180, 230, 520, 150, 'b1'], [520, 470, 560, 150, 'b2'], [240, 710, 480, 150, 'b3']];
  const er = ev(cu.erase, 1.3);
  bubbles.forEach(([x, y, w, h, k], i) => {
    const part = ev(cu.bubbles + i * 0.7, 0.8);
    bubble(x, y, w, h, k, part);
    spaced(() => handLetter(['What is an eigenvector?', 'I already know some linear algebra…', 'Can you draw it again?'][i], x + 36, y + h + 80, 44, { align: 'left', col: SK.graph, reveal: ev(cu.bubbles + i * 0.7 + 0.5, 0.5), key: 'bt' + i, jit: 0.6 }));
  });
  if (er > 0) {   // the eraser rubs them out, left to right; clean paper behind it, crumbs in its wake
    const ex = lerp(120, 1220, EZ.io(er));
    ctx.save(); ctx.beginPath(); ctx.rect(100, 180, ex - 100, 800); ctx.clip(); sketchPage({ grid: 'dots' }); ctx.restore();
    for (let i = 0; i < 7; i++) { const R = RNG('crumb', i); gfill(loopPts(ex - 40 - R.f() * 160, 300 + R.f() * 600, 6, 4, 0), '#e8b9c0', { key: 'cr' + i, off: [0, 0] }); }
    if (er < 1) eraserTool(ex, 560 + 120 * Math.sin(B * 1.3), 0.3, 1.2);
  }
  { const f = () => { CAP.bare = true; capDraw(['Every new chat', 'starts from zero.'], [1, 'zero'], 0.6); CAP.bare = false; }; if (DEFER) DEFER.push(f); else f(); }
}

// ---- 1. tell it what you know and study (5-12): Build your map, typed
function sceneBuild() {
  const cu = TIMELINE.cues;
  page();
  const p = ev(cu.type, cu.typeEnd - cu.type), l1 = clamp(p / 0.62), l2 = clamp((p - 0.62) / 0.38);
  card('build-empty.jpg', {
    over: () => {   // the typed text, revealed as it is typed (the typed screen, line by line); the placeholder goes at the first key
      if (p <= 0) return;
      const [x0, y0] = at(388, 288), [, y1] = at(0, 312), [, y2] = at(0, 336), [x1] = at(1058, 0);
      ctx.save(); ctx.fillStyle = boxColour(); ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.restore();
      ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, (x1 - x0) * l1, y1 - y0); ctx.rect(x0, y1, (x1 - x0) * 0.42 * l2, y2 - y1); ctx.clip();
      drawAsset('build-typed.jpg', CARD.x, CARD.y, CARD.w, CARD.h, { fit: 'cover' }); ctx.restore();
    },
  });
  ring(439, 470, 72, 32, cu.press, 'rbuild', 0.5, 2.0);
  caption(['Tell it what you', 'know and study.'], [1, 'study'], 0.3);
}

// ---- 2. it draws your map (12-18.5)
function sceneMap() {
  const cu = TIMELINE.cues;
  page();
  const r = EZ.o3(ev(cu.mapDraw, 1.6));
  card('map-paper.jpg', {
    over: () => { if (r < 1) { const [cx, cy] = at(760, 400); ctx.save(); ctx.beginPath(); ctx.rect(CARD.x, CARD.y, CARD.w, CARD.h); ctx.arc(cx, cy, 30 + r * 1100, 0, TAU, true); ctx.fillStyle = SK.sheet; ctx.fill('evenodd'); ctx.restore(); } },
  });
  caption(['It draws', 'your map.'], [1, 'map'], 0.9);
}

// ---- 3. and what you're ready for next (18.5-24)
function sceneNext() {
  const cu = TIMELINE.cues;
  page();
  card('map-next.jpg');
  ring(1000, 553, 150, 32, cu.pick, 'rpick', 0.6, 2.0);
  ring(905, 134, 170, 32, cu.pick + 0.9, 'rpick2', 0.6, 2.0);
  caption(['and what you are', 'ready for next.'], [1, 'next'], 0.3);
}

// ---- 4. one topic: what Mastered will mean (24-30)
function sceneTopic() {
  const cu = TIMELINE.cues;
  page();
  card('learn-start.jpg');
  ring(432, 278, 100, 36, cu.button, 'rlearn', 0.5, 1.4);
  scrawl([[362, 536], [570, 541], [792, 533]], cu.objectives, 'uobj', 0.6, 1.4);
  caption(['Pick a topic.', 'See what Mastered', 'will mean.'], [1, 'Mastered'], 0.3);
}

// ---- 5. it asks before it explains (30-36.5)
function sceneAsk() {
  const cu = TIMELINE.cues;
  page();
  card('s1-top.jpg');
  scrawl([[352, 486], [495, 490], [636, 485]], cu.question, 'uq', 0.5, 1.45);
  ring(731, 384, 72, 36, cu.question + 1.2, 'rmat', 0.5, 1.45);
  caption(['It asks before', 'it explains.'], [0, 'asks'], 0.3);
}

// ---- 6. then it shows you: a picture you can drag (36.5-44)
function sceneShow() {
  const cu = TIMELINE.cues;
  page();
  card('s4-vz0.jpg');
  arrowPencil([at(900, 470), at(800, 440), at(698, 344)], ev(cu.eigen, 0.6), { key: 'aeig', col: SK.ink, w: 2.3 });
  ring(530, 679, 64, 14, cu.drag, 'rdrag', 0.5, 1.75);
  caption(['Then it shows you,', 'with pictures', 'you can drag.'], [2, 'drag'], 0.3);
}

// ---- 7. step by step (44-50)
function sceneSteps() {
  const cu = TIMELINE.cues;
  page();
  card('s3-end.jpg');
  ring(738, 476, 70, 15, cu.derive, 'rlam', 0.5, 1.6);
  caption(['Step by step,', 'the maths', 'written out.'], [0, 'step'], 0.3);
}

// ---- 8. and where it fits (50-57)
function sceneFits() {
  const cu = TIMELINE.cues;
  page();
  card('s5-vz1.jpg');
  ring(630, 560, 68, 25, cu.here, 'rhere', 0.5, 1.55);
  caption(['and where it fits', 'in what you know.'], [0, 'fits'], 0.3);
}

// ---- 9. one map, one question at a time (57-63): the hush, then the payoff
function sceneOneMap() {
  const cu = TIMELINE.cues;
  page();
  card('map-paper.jpg');
  caption(['One map.'], null, 0.6);
  if (TT >= cu.payoff - 0.1) { const f = () => { const save = E0; E0 = cu.payoff; capDrawAt(['One question', 'at a time.'], [0, 'question'], 0, CAP.y + 150); E0 = save; }; if (DEFER) DEFER.push(f); else f(); }
}
function capDrawAt(lines, hi, delay, y) { const keep = CAP.y; CAP.y = y; CAP.bare = true; capDraw(lines, hi, delay); CAP.bare = false; CAP.y = keep; }

// ---- 10. get it (63-70)
function sceneEnd() {
  const cu = TIMELINE.cues;
  page();
  ctx.save(); ctx.font = `700 150px ${UI_FONT}`; ctx.fillStyle = SK.ink; ctx.textAlign = 'center'; ctx.globalAlpha = ev(E0 + 0.1, 0.5);
  const bw = ctx.measureText('Brain').width; ctx.fillText('Brain', 960, 330); ctx.restore();
  underline(960 - bw / 2, 960 + bw / 2, 362, { col: SK.terra, w: 7, key: 'ubrand', part: ev(E0 + 0.6, 0.35) });
  spaced(() => handLetter('A map of what you know, and a tutor for what comes next.', 960, 460, 58, { reveal: ev(E0 + 1.0, 1.0), key: 'tagl', col: SK.graph, jit: 0.6 }));
  const lines = ['git clone https:/' + '/github.com/yehorzharikhin/brainmap-tutor.git', 'cd brainmap-tutor', 'node brain.mjs'];
  gfill(sketchBox(300, 560, 1320, 250, 12, 0), SK.sheet, { off: [0, 0], key: 'termf' });
  gpencil(sketchBox(300, 560, 1320, 250, 12, 0.03), { key: 'termo', w: 2.6, a: 0.75 });
  lines.forEach((l, i) => {
    ctx.save(); ctx.font = `400 33px ${MONO_FONT}`; ctx.fillStyle = SK.ink;
    const n = Math.floor(l.length * ev(cu.install + i * 0.8, 0.7)); ctx.fillText(l.slice(0, n), 344, 630 + i * 64);
    if (n < l.length && n > 0 && B % 2) ctx.fillRect(344 + ctx.measureText(l.slice(0, n)).width + 4, 600 + i * 64, 16, 36);
    ctx.restore();
  });
  spaced(() => handLetter('Open source. Runs on your computer, with the AI you already have.', 960, 900, 54, { reveal: ev(cu.install + 2.8, 0.9), key: 'oss', col: SK.graph, jit: 0.6 }));
}

const SCENES = { hook: sceneHook, build: sceneBuild, map: sceneMap, next: sceneNext, topic: sceneTopic, ask: sceneAsk, show: sceneShow, steps: sceneSteps, fits: sceneFits, onemap: sceneOneMap, end: sceneEnd };
