/**
 * S-288: blind before/after pairs for the owner to rate by hand.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/blind.ts --a ref-p8 --b final-holdout --n 5 --out <file.html>
 *
 * Picks `n` sessions run in both (held-out scenarios first, spread over the
 * learning modes and learner types), puts each pair side by side as Session X
 * and Session Y in an order drawn per pair, and writes one self-contained HTML
 * page with a rating per pair and a button that copies the ratings as text.
 * Which side is which goes to `runs/blind-key.json` (ignored), never into the page.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCENARIOS } from './scenarios';
import { hashRandom, visible } from './helpers';
import { NAMES, type SessionResult } from './metrics';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
const a = opt('--a')!;
const b = opt('--b')!;
const n = Number(opt('--n') ?? 5);
const out = opt('--out') ?? join(here, 'runs', 'blind-pairs.html');
const load = (label: string) => JSON.parse(readFileSync(join(here, 'runs', label, 'sessions.json'), 'utf8')) as SessionResult[];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function html(r: SessionResult): string {
  return r.turns
    .map((t) => {
      if (t.role === 'learner') return `<div class="l"><b>Learner</b><p>${esc(t.text)}</p></div>`;
      const text = visible(t.candidate ?? t.text).replace(/\[picture: ([^\]]*)\]/g, '⟦picture: $1⟧');
      return `<div class="t"><b>Tutor${t.kind === 'end' ? ' (end of session)' : ''}</b>${esc(text)
        .split(/\n{2,}/)
        .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
        .join('')}</div>`;
    })
    .join('');
}

const runA = load(a);
const runB = load(b);
const both = runA.filter((x) => runB.some((y) => y.scenario === x.scenario && y.mode === x.mode));
// Held-out first, then one per mode and learner style in turn.
const order = [...both].sort((x, y) => {
  const sx = SCENARIOS.find((s) => s.id === x.scenario)!;
  const sy = SCENARIOS.find((s) => s.id === y.scenario)!;
  return (sx.set === 'holdout' ? 0 : 1) - (sy.set === 'holdout' ? 0 : 1) || hashRandom(`${x.scenario}${x.mode}`) - hashRandom(`${y.scenario}${y.mode}`);
});
const picked: SessionResult[] = [];
for (const r of order) {
  if (picked.length >= n) break;
  if (picked.some((p) => p.scenario === r.scenario) || picked.filter((p) => p.mode === r.mode).length >= Math.ceil(n / 3)) continue;
  picked.push(r);
}
const key: { pair: number; scenario: string; mode: string; X: string; Y: string }[] = [];
const sections = picked.map((ra, i) => {
  const rb = runB.find((y) => y.scenario === ra.scenario && y.mode === ra.mode)!;
  const flip = hashRandom(`blind:${ra.scenario}:${ra.mode}`) < 0.5;
  const [x, y] = flip ? [rb, ra] : [ra, rb];
  key.push({ pair: i + 1, scenario: ra.scenario, mode: ra.mode, X: flip ? b : a, Y: flip ? a : b });
  const s = SCENARIOS.find((z) => z.id === ra.scenario)!;
  return `<section><h2>Pair ${i + 1} · ${NAMES[ra.mode]} · ${esc(s.mode)} · ${esc(s.topicId)}</h2><p class="why">${esc(s.purpose)}</p>
<div class="cols"><article><h3>Session X</h3>${html(x)}</article><article><h3>Session Y</h3>${html(y)}</article></div>
<fieldset><legend>Which teaches better?</legend>${['X much better', 'X a bit better', 'Same', 'Y a bit better', 'Y much better'].map((l, j) => `<label><input type="radio" name="p${i + 1}" value="${j - 2}"> ${l}</label>`).join(' ')}<input type="text" name="c${i + 1}" placeholder="A word on why (optional)"></fieldset></section>`;
});
writeFileSync(join(here, 'runs', 'blind-key.json'), JSON.stringify(key, null, 1));
writeFileSync(
  out,
  `<title>Blind tutor pairs</title><meta name="claude:viewport-fit-sides" content="cover"><style>
:root{color-scheme:light dark;--bg:light-dark(#faf8f3,#15171a);--ink:light-dark(#1d1d1f,#e9e6df);--card:light-dark(#fff,#1e2125);--rule:light-dark(#ddd,#3a3d42);--l:light-dark(#eef3f8,#232a33);--mute:light-dark(#666,#a5a29b)}:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}*{box-sizing:border-box;min-width:0}
body{font:16px/1.55 system-ui,sans-serif;margin:0 auto;max-width:1400px;padding-block:24px;padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px));color:var(--ink);background:var(--bg);overflow-x:clip}h1{font-size:22px}h2{font-size:17px;margin-top:40px}.why{color:var(--mute);margin:0 0 12px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px}article{background:var(--card);border:1px solid var(--rule);border-radius:6px;padding:12px 16px;max-height:80vh;overflow:auto;overflow-wrap:anywhere}
.l{background:var(--l);border-radius:4px;padding:6px 10px;margin:10px 0}.t{margin:10px 0}.l p,.t p{margin:4px 0}fieldset{margin-top:12px;border:1px solid var(--rule);border-radius:6px}label{margin-right:14px;display:inline-block;padding:6px 0}input[type=text]{width:100%;margin-top:8px;padding:4px}
button{margin-top:24px;padding:8px 16px;font-size:15px}#out{width:100%;min-height:7em;margin-top:12px;font:14px/1.4 ui-monospace,monospace}</style>
<h1>Five blind pairs: which tutor session teaches better?</h1><p>Each pair is the same scripted learner on the same topic in the same learning mode, once with the tutor before Phase 8B and once after; which one is X is drawn by chance per pair. Pictures are named, not drawn. Rate each pair, then press the button and paste the text back.</p>
${sections.join('\n')}
<button id="copy">Copy my ratings</button> <span id="done"></span><textarea id="out" readonly placeholder="Your ratings appear here when you press the button; copy them from here if the button cannot."></textarea>
<script>document.getElementById('copy').onclick=()=>{const lines=[];for(let i=1;i<=${picked.length};i++){const v=document.querySelector('input[name=p'+i+']:checked');const c=document.querySelector('input[name=c'+i+']').value;lines.push('Pair '+i+': '+(v?v.value:'-')+(c?' ('+c+')':''));}navigator.clipboard.writeText(lines.join('\\n')).then(()=>{document.getElementById('done').textContent='Copied.'}).catch(()=>{document.getElementById('done').textContent='Copy them from the box below.'});document.getElementById('out').value=lines.join('\\n');};</script>`,
);
console.log(`Wrote ${out} (${picked.length} pairs); the key is in runs/blind-key.json.`);
