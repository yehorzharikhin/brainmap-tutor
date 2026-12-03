/**
 * S-288: the blind pairs page, built from `blind-shots.ts` pictures: for each
 * pair, sessions A and B side by side, one learner turn per row (the learner's
 * words as text, the tutor's reply as Brain draws it), and a choice
 * "A better / Same / B better" with a comment. A and B follow `runs/blind-key.json`
 * (A = X, B = Y); the key never reaches the page.
 *
 *   pnpm --filter @brain/server exec tsx eval/tutor/blind-page.ts --shots <dir> --out <dir>/index.html
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { SCENARIOS } from './scenarios';
import { NAMES, type Mode } from './metrics';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const here = import.meta.dirname;
const shotsDir = opt('--shots')!;
const out = opt('--out')!;
const key = JSON.parse(readFileSync(join(here, 'runs', 'blind-key.json'), 'utf8')) as { pair: number; scenario: string; mode: Mode }[];
const shots = JSON.parse(readFileSync(join(shotsDir, 'shots.json'), 'utf8')) as Record<string, { learner: string[]; tutor: string[] }>;
// KaTeX from the app's own dependency: the learner's $…$ typeset at build time, its stylesheet inline and its fonts beside the page.
const katexDir = dirname(createRequire(join(here, '..', '..', '..', 'app', 'package.json')).resolve('katex/package.json'));
const katex = createRequire(join(katexDir, 'package.json'))('katex') as { renderToString(tex: string, o: object): string };
const katexCss = readFileSync(join(katexDir, 'dist', 'katex.min.css'), 'utf8').replace(/url\(fonts\//g, 'url(katex/fonts/');
const pageDir = dirname(out);
mkdirSync(join(pageDir, 'katex', 'fonts'), { recursive: true });
for (const f of readdirSync(join(katexDir, 'dist', 'fonts')).filter((f) => f.endsWith('.woff2'))) copyFileSync(join(katexDir, 'dist', 'fonts', f), join(pageDir, 'katex', 'fonts', f));
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SESSION: Record<string, string> = { learn: 'Learn', relearn: 'Relearn', review: 'Review', practice: 'Practice', quiz: 'Quiz' };

/** Plain text with its $…$ and $$…$$ typeset. */
function math(text: string): string {
  return text
    .split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/)
    .map((part) => {
      const display = part.startsWith('$$');
      if (part.length > 2 && part.startsWith('$') && part.endsWith('$')) {
        return katex.renderToString(part.slice(display ? 2 : 1, display ? -2 : -1), { throwOnError: false, displayMode: display, output: 'html' });
      }
      return esc(part);
    })
    .join('');
}

function cell(side: 'A' | 'B', said: string | undefined, img: string | undefined, end: boolean): string {
  return `<div class="cell"><span class="side">${side}</span>${said ? `<p class="said">${math(said)}</p>` : end ? '<p class="said ended">The learner pressed End.</p>' : ''}${img ? `<img src="shots/${img}" alt="Tutor reply in session ${side}" loading="lazy">` : '<p class="none">No reply.</p>'}</div>`;
}

const sections = key.map((k) => {
  const a = shots[`${k.pair}-A`]!;
  const b = shots[`${k.pair}-B`]!;
  const s = SCENARIOS.find((x) => x.id === k.scenario)!;
  const rows = Math.max(a.tutor.length, b.tutor.length);
  const body = Array.from({ length: rows }, (_, i) => {
    const end = i === rows - 1;
    const label = i === 0 ? 'Start' : end ? 'End' : `Turn ${i}`;
    return `<div class="row"><div class="turn">${label}</div>${cell('A', i > 0 ? a.learner[i - 1] : undefined, a.tutor[i], end)}${cell('B', i > 0 ? b.learner[i - 1] : undefined, b.tutor[i], end)}</div>`;
  }).join('');
  return `<section id="pair-${k.pair}"><header><h2>Pair ${k.pair}</h2><p class="meta">${NAMES[k.mode]} · ${SESSION[s.mode]} · ${esc(s.topicId.replace(/-/g, ' '))}</p><p class="why">${esc(s.purpose)} The learner: ${esc(s.learner)}</p></header>
<div class="heads"><div></div><div>Session A</div><div>Session B</div></div>${body}
<fieldset><legend>Pair ${k.pair}: which session teaches better?</legend><div class="choices">${['A better', 'Same', 'B better'].map((c) => `<label><input type="radio" name="p${k.pair}" value="${c}"> ${c}</label>`).join('')}</div><input type="text" id="c${k.pair}" placeholder="A word on why (optional)"></fieldset></section>`;
});

const html = `<title>Blind tutor pairs</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>${katexCss}</style>
<style>
/* VOICE work. IDEA the Learn screen itself, twice, side by side. PICTURE each reply as Brain draws it.
   COLOUR Brain's warm paper and ink. TYPE system sans for the frame; the replies carry Brain's own type.
   LAYOUT laptop: a turn label, A, B in one row; phone: A above B. */
:root{color-scheme:light dark;--bg:light-dark(#f4f1ea,#16181b);--ink:light-dark(#1d1c1a,#ebe7df);--mute:light-dark(#6b665e,#a7a298);--card:#f5f2ec;--rule:light-dark(#dcd6cb,#363a40);--said:light-dark(#e8eef4,#25303b);--accent:light-dark(#c4561c,#e8834a)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
.wrap{max-width:1500px;margin:0 auto;padding-block:28px 64px;padding-left:max(4vw,16px,env(safe-area-inset-left,0px));padding-right:max(4vw,16px,env(safe-area-inset-right,0px))}
h1{font-size:clamp(28px,4vw,40px);line-height:1.1;letter-spacing:-.02em;margin:0 0 8px}
.lede{max-width:70ch;color:var(--mute);margin:0 0 20px}
nav{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
nav a{color:var(--ink);text-decoration:none;border:1px solid var(--rule);border-radius:999px;padding:4px 12px;font-size:14px}
section{margin-top:48px;border-top:2px solid var(--ink);padding-top:16px}
h2{font-size:24px;margin:0}
.meta{margin:2px 0 6px;font-weight:600}
.why{color:var(--mute);margin:0 0 16px;max-width:90ch}
.heads,.row{display:grid;grid-template-columns:72px minmax(0,1fr) minmax(0,1fr);gap:16px}
.heads{position:sticky;top:env(safe-area-inset-top,0px);z-index:1;background:var(--bg);padding:8px 0;border-bottom:1px solid var(--rule);font-weight:700}
.row{padding:14px 0;border-bottom:1px solid var(--rule);align-items:start}
.turn{font-size:13px;color:var(--mute);padding-top:4px}
.cell{display:flex;flex-direction:column;gap:8px}
.side{display:none;font-weight:700}
.said{margin:0;background:var(--said);border-radius:8px;padding:8px 12px;font-size:15px;overflow-wrap:anywhere}
.said.ended{font-style:italic;color:var(--mute);background:none;padding:0}
.cell img{width:100%;height:auto;border-radius:6px;background:var(--card);border:1px solid var(--rule)}
.none{color:var(--mute);margin:0}
fieldset{margin-top:16px;border:1px solid var(--rule);border-radius:8px;padding:12px 16px}
legend{font-weight:700;padding:0 6px}
.choices{display:flex;flex-wrap:wrap;gap:8px 20px;margin-bottom:10px}
.choices label{display:flex;align-items:center;gap:8px;min-height:44px;font-size:16px;cursor:pointer}
.choices input{width:20px;height:20px;accent-color:var(--accent)}
input[type=text]{width:100%;font:16px system-ui,sans-serif;padding:10px 12px;border:1px solid var(--rule);border-radius:6px;background:transparent;color:var(--ink)}
.send{margin-top:48px;border-top:2px solid var(--ink);padding-top:16px}
.send button{font:600 16px system-ui,sans-serif;padding:12px 20px;border-radius:8px;border:0;background:var(--accent);color:#fff;cursor:pointer;min-height:44px}
#out{width:100%;min-height:8em;margin-top:12px;font:14px/1.45 ui-monospace,monospace;padding:10px;border:1px solid var(--rule);border-radius:6px;background:transparent;color:var(--ink)}
@media(max-width:820px){.heads{display:none}.row{grid-template-columns:minmax(0,1fr)}.side{display:block}.turn{padding-top:0;font-weight:600}}
</style>
<div class="wrap">
<h1>Which tutor session teaches better?</h1>
<p class="lede">Five pairs. In each, the same scripted learner studies the same topic in the same learning mode, once with the tutor before Phase 8B and once after; which one is A was drawn by chance per pair. Every reply is shown as Brain draws it (both sides with today's app). The learner's words differ a little because the learner is simulated. Pick a side or "Same" for each pair, then copy your answers at the bottom.</p>
<nav>${key.map((k) => `<a href="#pair-${k.pair}">Pair ${k.pair}</a>`).join('')}<a href="#send">Send</a></nav>
${sections.join('\n')}
<div class="send" id="send"><h2>Send your ratings</h2><p class="lede">Press the button, then paste the text into a message to the person who asked (if copying does not work, select it in the box).</p><button id="copy" type="button">Copy my ratings</button> <span id="done"></span><textarea id="out" readonly aria-label="Your ratings"></textarea></div>
</div>
<script>{
const n = ${key.length};
document.getElementById('copy').addEventListener('click', () => {
  const lines = ['BLIND-PAIRS 8B'];
  for (let i = 1; i <= n; i++) {
    const v = document.querySelector('input[name=p' + i + ']:checked');
    const c = document.getElementById('c' + i).value.trim();
    lines.push('Pair ' + i + ': ' + (v ? v.value : '-') + (c ? ' (' + c + ')' : ''));
  }
  const text = lines.join('\\n');
  document.getElementById('out').value = text;
  const done = document.getElementById('done');
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => { done.textContent = 'Copied.'; }).catch(() => { done.textContent = 'Copy it from the box below.'; });
  else done.textContent = 'Copy it from the box below.';
});
}</script>`;
writeFileSync(out, html);
console.log(`Wrote ${out}`);
