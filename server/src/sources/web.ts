import { extractSource, MAX_SOURCE_CHARS, SourceError, type SourceText } from './index';

/**
 * A website as a learning source (S-111): one public page by its address,
 * read once, as text. No crawling and no signed-in pages: a page behind a
 * login comes back as its login form, which is said plainly.
 */

const MAX_BYTES = 6 * 1024 * 1024;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

const decode = (text: string) =>
  text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });

/** The readable text of an HTML page: its main part when it has one, headings and list items on their own lines. */
export function pageText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  let body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = /<(main|article)\b[\s\S]*<\/\1>/i.exec(body)?.[0];
  if (main && main.length > 600) body = main;
  else body = body.replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const text = decode(
    body
      .replace(/<h[1-6][^>]*>/gi, '\n\n## ')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/ul|\/ol|\/section)[^>]*>/gi, "\n")
      .replace(/<\/t[dh]>/gi, ' | ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

export interface PageSource extends SourceText {
  url: string;
  /** One line for the learner: what was found there. */
  note: string;
}

export async function fetchPage(address: string, doFetch: typeof fetch = fetch): Promise<PageSource> {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  } catch {
    throw new SourceError('That does not look like a web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SourceError('Only http and https addresses can be read.');
  let res: Response;
  try {
    res = await doFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; Brain local learning app)', accept: 'text/html,application/pdf,text/plain;q=0.9,*/*;q=0.5' } });
  } catch {
    throw new SourceError(`${url.host} could not be reached. Check the address and the internet connection.`);
  }
  if (res.status === 401 || res.status === 403) throw new SourceError(`${url.host} is behind a sign-in, which Brain cannot pass. Open the page in your browser, save it as a PDF (Ctrl+P) or take a screenshot, and attach or paste that here.`);
  if (!res.ok) throw new SourceError(`${url.host} answered ${res.status}.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new SourceError('That page is larger than 6 MB. Save the part you need and attach it.');
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  // A stray % in the address ("100%_done") cannot be decoded: the name is then taken as written.
  const last = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
  let fileName = last || url.host;
  try {
    fileName = decodeURIComponent(last) || url.host;
  } catch {
    // kept as written
  }

  if (type === 'application/pdf' || /\.pdf$/i.test(url.pathname)) {
    const out = await extractSource({ name: /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`, type: 'application/pdf', bytes });
    return { ...out, url: url.href, note: `A PDF, ${out.pages ?? '?'} pages, from ${url.host}` };
  }
  const raw = bytes.toString('utf8');
  if (type && !type.startsWith('text/') && !type.includes('html') && !type.includes('xml') && !type.includes('json')) throw new SourceError(`${url.host} sent a file Brain cannot read (${type}).`);
  const html = type.includes('html') || /<html[\s>]/i.test(raw.slice(0, 2000));
  const page = html ? pageText(raw) : { title: '', text: raw.replace(/\r\n?/g, '\n').trim() };
  // A sign-in page, or a page that only fills in with scripts, has almost no text of its own.
  if (page.text.length < 200) {
    throw new SourceError(
      /type=["']?password/i.test(raw)
        ? `${url.host} shows a sign-in page, which Brain cannot pass. Open the page in your browser, save it as a PDF (Ctrl+P) or take a screenshot, and attach or paste that here.`
        : `Brain found almost no text at that address (the page may need a sign-in, or it builds itself in the browser). Open the page in your browser, save it as a PDF (Ctrl+P) or take a screenshot, and attach or paste that here.`,
    );
  }
  const truncated = page.text.length > MAX_SOURCE_CHARS;
  const text = truncated ? page.text.slice(0, MAX_SOURCE_CHARS) : page.text;
  const words = text.split(/\s+/).length;
  const name = page.title || fileName;
  return { name, kind: 'web', text, truncated, url: url.href, note: `about ${words >= 1000 ? `${Math.round(words / 100) / 10}k` : words} words from ${url.host}` };
}
