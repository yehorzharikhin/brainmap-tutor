  // SCORE BODY — brain-demo (inside buildScore(); see kit/score-head.js). 120 BPM. Thin at the start, fullest
  // in the tutor act, a hard hush at 57 s, the loudest chord on the payoff at 59.5 s, then a decay.
  const T = TIMELINE, cu = T.cues, cuts = T.cuts;
  to = 'm';
  const motif = ['D5', 'E5', 'A5', 'Fs5'];
  pad(0.0, 5.0, ['D3', 'A3'], 0.018, { type: 'triangle', cut: 700, att: 0.4, rel: 0.2 });
  pad(5.0, 24.0, ['D3', 'A3', 'E4'], 0.026, { type: 'triangle', cut: 900, att: 0.3, rel: 0.3 });
  pad(24.0, 56.8, ['B2', 'Fs3', 'D4', 'A4'], 0.02, { cut: 1100, att: 0.3, rel: 0.15, send: 0.35 });
  // a pluck on every cut, and the motif climbing through the tutor act
  cuts.filter((t) => t < cu.hush).forEach((t, i) => pluck(t, nz(motif[i % 4]), 0.1 + 0.006 * Math.min(i, 6), (i % 2 ? 0.2 : -0.2), 0.45, 3600, 0.3));
  for (let t = 24.0; t < 56.5; t += BEAT * 2) pluck(t + E8, nz(['A4', 'D5', 'Fs5', 'E5'][Math.round((t - 24) / (BEAT * 2)) % 4]), 0.045, 0.25, 0.3, 2800, 0.2);
  for (let t = 36.5; t < 56.5; t += BEAT) bass(t, nz(['D2', 'D2', 'B1', 'A1'][Math.round((t - 36.5) / BEAT) % 4]), 0.05);
  // regions drawing in on the map, the picks on Next
  for (let i = 0; i < 6; i++) pluck(cu.mapDraw + i * E8, nz(['D5', 'Fs5', 'A5', 'B5', 'D6', 'E6'][i]), 0.07, -0.3 + i * 0.12, 0.4, 4200, 0.4);
  [cu.pick, cu.pick + 0.9].forEach((t) => pluck(t, nz('A5'), 0.12, 0.1, 0.5, 4200, 0.4));
  // the payoff: silence from the hush, then a chord stab with a sub, a flat chord after it
  for (const k of [0, 1, 2, 3]) { const t = cu.payoff + k * BEAT; const v = k ? 0.4 : 0.7;
    pluck(t, nz('D4'), v, 0, 0.7, 3000, 0.4); pluck(t, nz('A4'), v * 0.85, -0.2, 0.7, 3000, 0.4); pluck(t, nz('Fs5'), v * 0.75, 0.2, 0.7, 3400, 0.4); }
  sub(cu.payoff, 0.8); sub(cu.payoff + 2 * BEAT, 0.4);
  pad(cu.payoff + 0.1, 63.2, ['D3', 'A3', 'D4', 'Fs4'], 0.045, { cut: 1400, att: 0.3, rel: 0.4, send: 0.4 });
  pad(63.0, 69.6, ['D3', 'A3', 'Fs4'], 0.012, { cut: 700, att: 0.4, rel: 1.6, send: 0.4 });
  chime(cu.install, [nz('D5'), nz('A5'), nz('E6')], 0.03, 0);
  to = 's';
  // pencil: the bubbles, every ring and underline; typing ticks; the eraser
  for (let i = 0; i < 18; i++) noiseHit(cu.bubbles + i * E16, 0.06, 'bandpass', 3600 + (i % 3) * 300, 2, 0.035, -0.2);
  for (let i = 0; i < 10; i++) noiseHit(cu.erase + i * E16, 0.09, 'bandpass', 1800, 1.2, 0.04, 0.1);
  for (let t = cu.type; t < cu.typeEnd; t += E16) blip(t, 1900 + ((t * 37) % 5) * 90, 1700, 0.02, 0.018, 0.15);
  [cu.press, cu.pick, cu.pick + 0.9, cu.button, cu.objectives, cu.question, cu.question + 1.2, cu.drag, cu.eigen, cu.derive, cu.derive + 1.4, cu.here]
    .forEach((t, j) => { for (let i = 0; i < 4; i++) noiseHit(t + i * E16, 0.06, 'bandpass', 3200 + ((i + j) % 3) * 300, 2, 0.03, 0.1); });
