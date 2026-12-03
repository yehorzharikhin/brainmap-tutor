// =====================================================================
//  CAMERAS (and no bridges: every scene boundary is a hard cut on the beat) — brain-demo
//  A push leans in on what the scene is about and keeps it left of the caption sheet.
// =====================================================================
const ERA_BG = SHOT_LIST.map(() => '#f5f2ea');
const LEAN = (lx, ly, z, to = [660, 540]) => ({ z, p: at(lx, ly), to });
function baseCam(era, t) {
  const key = SHOT_LIST[era][1], t0 = SHOT_LIST[era][0], cu = TIMELINE.cues;
  switch (key) {
    case 'build': return push(t, cu.type - 0.4, cu.type + 0.6, LEAN(690, 330, 2.0));
    case 'map': return push(t, t0 + 1.8, t0 + 6, LEAN(760, 420, 1.15, [700, 560]));
    case 'next': return push(t, t0 + 0.4, t0 + 1.6, LEAN(952, 344, 2.0, [680, 540]));
    case 'topic': return push(t, t0 + 0.3, t0 + 1.4, LEAN(560, 380, 1.4));
    case 'ask': return push(t, t0 + 0.4, t0 + 1.5, LEAN(720, 400, 1.45));
    case 'show': return push(t, t0 + 0.3, t0 + 1.5, LEAN(600, 430, 1.75, [640, 560]));
    case 'steps': { const u = EZ.io(seg(t, t0 + 2.6, t0 + 5.6)); return camMix(camOf(LEAN(640, 400, 1.6)), camOf(LEAN(640, 600, 1.6)), u); }
    case 'fits': return push(t, t0 + 0.3, t0 + 1.6, LEAN(700, 420, 1.55, [640, 560]));
    case 'onemap': { const u = EZ.io(seg(t, t0, t0 + 2.4)); return camMix(camOf(LEAN(760, 420, 1.2, [700, 560])), CAM0, u); }
    default: return null;
  }
}
// a slow drift in on every taped screen once its push has landed, so a held beat still breathes
const DRIFT = new Set(['build', 'map', 'next', 'topic', 'ask', 'show', 'fits']);
function pieceCam(era, t) {
  const c = baseCam(era, t), key = SHOT_LIST[era][1];
  if (!DRIFT.has(key)) return c;
  const [t0, t1] = ERA_LIST[era], k = 1 + 0.07 * EZ.io(seg(t, t0 + 1.2, t1)), b = c || CAM0, S = [660, 540];
  return { z: b.z * k, tx: S[0] - k * (S[0] - b.tx), ty: S[1] - k * (S[1] - b.ty) };
}
const BRIDGES = [];
