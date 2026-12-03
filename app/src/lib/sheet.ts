/**
 * S-229: the cheat sheet as files. Markdown as written; plain text without
 * Markdown's marks; Word built by the server (`/api/export/docx`); PDF by the
 * print dialog, scaled so it fills no more than the pages asked for.
 */

/** Markdown without its marks: headings and bullets as lines, emphasis and code marks dropped, links as "text (address)". */
export function plainText(markdown: string): string {
  const out: string[] = [];
  let fence = false;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      out.push(raw);
      continue;
    }
    let line = raw.replace(/\s+$/, '');
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      const text = inline(heading[2]!);
      out.push(heading[1]!.length === 1 ? text.toUpperCase() : text);
      continue;
    }
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-') && line.includes('|')) continue; // a table's rule
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) continue;
    line = line.replace(/^(\s*)[-*+]\s+/, '$1• ').replace(/^(\s*)>\s?/, '$1');
    if (/^\s*\|/.test(line)) line = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).join('    ');
    out.push(inline(line));
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

const inline = (s: string) =>
  s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(?<![\w*])[*_](?![\s*_])(.+?)(?<![\s*_])[*_](?![\w*])/g, '$1');

/**
 * The printed page's writing area, in CSS pixels (96 per inch), with 11 mm
 * margins: the narrower and shorter of A4 and US Letter, so a sheet that fits
 * here fits on either.
 */
export const PRINT_AREA = { width: (188 / 25.4) * 96, height: (257 / 25.4) * 96 };

/** What can be wider than a column: a formula (displayed or in a line), a code block, a table. */
const WIDE = '.katex-display, pre, table, .katex:not(.katex-display > .katex)';

/**
 * S-242: nothing may run into the next column. Text wraps (CSS); a displayed formula, a code block or a table that is
 * still wider than its column is set smaller until it fits, through a CSS variable (`--fit` on screen, `--print-fit`
 * in the print layout). Returns the scale of each wide element, in document order.
 */
export function fitWide(root: HTMLElement, prop: '--fit' | '--print-fit' = '--fit'): number[] {
  return [...root.querySelectorAll<HTMLElement>(WIDE)].map((el) => {
    el.style.removeProperty(prop);
    let k = 1;
    // A formula in a line is measured against the block it sits in.
    const inline = getComputedStyle(el).display.startsWith('inline');
    for (let i = 0; i < 3; i++) {
      const room = inline ? (el.parentElement?.clientWidth ?? 0) : el.clientWidth;
      const need = inline ? el.getBoundingClientRect().width / (zoomOf(el) || 1) : el.scrollWidth;
      if (room <= 0 || need <= room + 1) break;
      k = Math.max(0.4, Math.floor(k * (room / need) * 100) / 100);
      el.style.setProperty(prop, String(k));
    }
    return k;
  });
}

/** The CSS zoom an element is drawn at (the print layout zooms the sheet), so a measured box compares with clientWidth. */
function zoomOf(el: HTMLElement): number {
  let z = 1;
  for (let at: HTMLElement | null = el; at; at = at.parentElement) z *= parseFloat(getComputedStyle(at).zoom || '1') || 1;
  return z;
}

/** How many printed pages a sheet takes at a zoom, measured on a copy laid out as it prints (two columns that fill a page, then the next). */
export function pagesAt(measure: HTMLElement, zoom: number): number {
  measure.style.width = `${PRINT_AREA.width / zoom}px`;
  measure.style.height = `${PRINT_AREA.height / zoom}px`;
  fitWide(measure, '--print-fit');
  const style = getComputedStyle(measure);
  const gap = parseFloat(style.columnGap) || 0;
  const column = (PRINT_AREA.width / zoom - gap) / 2;
  const columns = Math.max(1, Math.round((measure.scrollWidth + gap) / (column + gap)));
  return Math.ceil(columns / 2);
}

/** The largest zoom (at most 1) at which the sheet fills no more than `pages` printed pages. */
export function fitZoom(page: HTMLElement, pages: number): number {
  const measure = page.cloneNode(true) as HTMLElement;
  measure.classList.add('sheet-measure');
  measure.setAttribute('aria-hidden', 'true');
  document.body.append(measure);
  try {
    let zoom = 1;
    if (pagesAt(measure, 1) > pages) {
      let lo = 0.3;
      let hi = 1;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (pagesAt(measure, mid) <= pages) lo = mid;
        else hi = mid;
      }
      zoom = Math.floor(lo * 100) / 100;
    }
    // The wide pieces as the print lays them out at that zoom: their scale goes on the sheet itself, for print only.
    pagesAt(measure, zoom);
    const scales = fitWide(measure, '--print-fit');
    [...page.querySelectorAll<HTMLElement>(WIDE)].forEach((el, i) => {
      if ((scales[i] ?? 1) < 1) el.style.setProperty('--print-fit', String(scales[i]));
      else el.style.removeProperty('--print-fit');
    });
    return zoom;
  } finally {
    measure.remove();
  }
}

/** Print the sheet as a PDF: scaled to its pages, everything else taken off the page (`body[data-print=sheet]`). */
export function printSheet(page: HTMLElement, pages: number): number {
  const zoom = fitZoom(page, pages);
  document.body.style.setProperty('--sheet-zoom', String(zoom));
  document.body.dataset.print = 'sheet';
  const done = () => {
    delete document.body.dataset.print;
    document.body.style.removeProperty('--sheet-zoom');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  return zoom;
}
