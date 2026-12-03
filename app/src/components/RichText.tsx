import { stripReplyBlocks } from '@brain/core';
import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { marked } from 'marked';
import type { VisualSpec } from '@brain/core';
import { Fragment, useMemo, type MouseEvent, type ReactNode } from 'react';
import { codeBlock } from '../lib/code';
import { VisualBlock } from '../visuals/Visual';
import { PageCard, parsePageRef, type PageRef } from './TutorPages';

/**
 * The tutor's messages and notes: Markdown, LaTeX math typeset by KaTeX, and
 * ```visual blocks drawn by the visual registry. Math is lifted out before
 * Markdown runs (so `_` and `*` inside it survive), the Markdown is sanitised,
 * and the KaTeX output goes back in afterwards.
 */

type Part =
  | { kind: 'md'; text: string }
  | { kind: 'visual'; source: string }
  | { kind: 'drawing' }
  | { kind: 'page'; ref: PageRef | null }
  | { kind: 'writing-page' };

/**
 * Splits off ```visual blocks and the tutor's pages (S-230: ```page-ref once kept, ```page while it is still being
 * written); an unfinished visual or page at the end (still streaming) becomes a placeholder.
 */
export function splitVisuals(text: string): Part[] {
  const parts: Part[] = [];
  const re = /```(visual|page-ref|page)[^\n]*\n([\s\S]*?)\n?```/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push({ kind: 'md', text: text.slice(last, m.index) });
    if (m[1] === 'visual') parts.push({ kind: 'visual', source: m[2]!.trim() });
    else if (m[1] === 'page-ref') parts.push({ kind: 'page', ref: parsePageRef(m[2]!.trim()) });
    else parts.push({ kind: 'writing-page' });
    last = m.index + m[0].length;
  }
  const rest = text.slice(last);
  const open = /```(visual|page)/.exec(rest);
  if (open) {
    if (open.index > 0) parts.push({ kind: 'md', text: rest.slice(0, open.index) });
    parts.push(open[1] === 'page' ? { kind: 'writing-page' } : { kind: 'drawing' });
  } else if (rest) parts.push({ kind: 'md', text: rest });
  return parts;
}

// S-153: fenced code is highlighted and carries a Copy button.
marked.use({ renderer: { code: ({ text, lang }) => codeBlock(text, lang) } });

const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\w$])/g;

export function renderMarkdown(text: string): string {
  const math: string[] = [];
  // Keep code spans and fences as they are: a $ inside code is not math.
  const code: string[] = [];
  let src = text.replace(/```[\s\S]*?(```|$)|`[^`\n]+`/g, (m) => `\uE000C${code.push(m) - 1}\uE001`);
  src = src.replace(MATH, (_m, block, bracket, paren, inline) => {
    const display = block !== undefined || bracket !== undefined;
    const tex = (block ?? bracket ?? paren ?? inline) as string;
    const html = katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore' });
    const token = `\uE000M${math.push(display ? `<div class="math-block">${html}</div>` : html) - 1}\uE001`;
    return display ? `\n\n${token}\n\n` : token;
  });
  src = src.replace(/\uE000C(\d+)\uE001/g, (_m, i) => code[Number(i)]!);
  const html = DOMPurify.sanitize(marked.parse(src, { async: false, gfm: true, breaks: false }), { ADD_ATTR: ['data-copy'] });
  return html
    .replace(/<p>\uE000M(\d+)\uE001<\/p>/g, (_m, i) => math[Number(i)]!)
    .replace(/\uE000M(\d+)\uE001/g, (_m, i) => math[Number(i)]!);
}

/**
 * Plain text that may hold inline math ($…$, \\(…\\), $$…$$): the math typeset by KaTeX, everything else as text.
 * For short fields (a summary, an objective, a step) where Markdown would be too much.
 */
export function mathHtml(text: string): string | null {
  if (!/\$|\\\(|\\\[/.test(text)) return null;
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let out = '';
  let last = 0;
  let found = false;
  for (const m of text.matchAll(MATH)) {
    const [whole, block, bracket, paren, inline] = m;
    const tex = (block ?? bracket ?? paren ?? inline) as string;
    out += esc(text.slice(last, m.index));
    out += katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false, output: 'html', strict: 'ignore' });
    last = m.index! + whole.length;
    found = true;
  }
  return found ? out + esc(text.slice(last)) : null;
}

export function MathText({ text }: { text: string }) {
  const html = useMemo(() => mathHtml(text), [text]);
  return html === null ? <>{text}</> : <span className="math-text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Copy on a code block: the code as written, then a word of confirmation on the button. */
function copyCode(event: MouseEvent<HTMLDivElement>) {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]');
  const code = button?.closest('pre')?.querySelector('code');
  if (!button || !code) return;
  void navigator.clipboard.writeText(code.textContent ?? '').then(
    () => {
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1600);
    },
    () => (button.textContent = 'Could not copy'),
  );
}

function Md({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="rich-md" onClick={copyCode} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** `visualFoot` adds a line under each drawn visual (the verdict); it gets the spec and the visual's position in the text. */
export function RichText({ text, className, visualFoot }: { text: string; className?: string; visualFoot?: (spec: VisualSpec, index: number) => ReactNode }) {
  // The tutor's list of topics missing from the map (S-72) is for the app, not the page.
  const parts = useMemo(() => splitVisuals(stripReplyBlocks(text)), [text]);
  let visual = -1;
  return (
    <div className={`rich ${className ?? ''}`}>
      {parts.map((part, i) => {
        if (part.kind === 'visual') visual++;
        const at = visual;
        return (
          <Fragment key={i}>
            {part.kind === 'md' ? (
              <Md text={part.text} />
            ) : part.kind === 'visual' ? (
              <VisualBlock source={part.source} foot={visualFoot ? (spec) => visualFoot(spec, at) : undefined} />
            ) : part.kind === 'page' ? (
              part.ref ? <PageCard page={part.ref} /> : null
            ) : part.kind === 'writing-page' ? (
              <p className="vz-drawing mono">Writing a page…</p>
            ) : (
              <p className="vz-drawing mono">Drawing a visual…</p>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
