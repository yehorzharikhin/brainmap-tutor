import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import * as t from './db/schema';
import type { Store } from './store';

/**
 * S-230: HTML pages the tutor writes for a topic. A reply carries a page as a ```page title="…" block; the page is
 * kept with the topic and the reply keeps only a reference (```page-ref {id, title}), so threads stay small and
 * the page can be opened again from the topic. Pages are served with a CSP that sandboxes them: an opaque origin
 * with no network, so a page can never read or change the learner's data.
 */

export const MAX_PAGE_CHARS = 400_000;

/** Where a page may reach: nothing outside itself, except video players embedded in it. */
export const PAGE_EMBED_HOSTS = ['https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://player.vimeo.com'];

export const PAGE_CSP = [
  // An opaque origin even when opened on its own in a browser tab: no cookies, no storage, no same-origin requests.
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  `frame-src ${PAGE_EMBED_HOSTS.join(' ')}`,
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

export interface PageRef {
  id: string;
  title: string;
}
export interface PageView extends PageRef {
  topicId: string;
  createdAt: string;
}

const PAGE_BLOCK = /```page(?:[ \t]+([^\n]*))?\n([\s\S]*?)\n```(?=\s|$)/g;

/** The pages written in a reply, with their titles (from the block's title="…" or the page's own <title>). */
export function parsePages(text: string): { title: string; html: string; raw: string }[] {
  const out: { title: string; html: string; raw: string }[] = [];
  for (const m of text.matchAll(PAGE_BLOCK)) {
    const html = m[2]!.trim();
    if (!/<(html|body|div|canvas|svg|main|section|script)\b/i.test(html)) continue;
    const info = m[1] ?? '';
    const title = (/title\s*=\s*"([^"]+)"/.exec(info)?.[1] ?? /<title>([^<]+)<\/title>/i.exec(html)?.[1] ?? 'A page from your tutor').trim().slice(0, 120);
    out.push({ title, html: html.slice(0, MAX_PAGE_CHARS), raw: m[0] });
  }
  return out;
}

export class Pages {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  /** Keeps the reply's pages with the topic and returns the reply with references in their place. */
  extract(text: string, topicId: string): string {
    let out = text;
    for (const page of parsePages(text)) {
      const ref = this.save(topicId, page.title, page.html);
      out = out.replace(page.raw, `\`\`\`page-ref\n${JSON.stringify(ref)}\n\`\`\``);
    }
    return out;
  }

  save(topicId: string, title: string, html: string): PageRef {
    const id = randomUUID();
    this.db.insert(t.topicPages).values({ id, topicId, title, html: wrap(html, title), createdAt: new Date().toISOString() }).run();
    return { id, title };
  }

  list(topicId: string): PageView[] {
    return this.db
      .select({ id: t.topicPages.id, title: t.topicPages.title, topicId: t.topicPages.topicId, createdAt: t.topicPages.createdAt })
      .from(t.topicPages)
      .where(eq(t.topicPages.topicId, topicId))
      .orderBy(desc(t.topicPages.createdAt))
      .all();
  }

  html(id: string): string | null {
    return this.db.select({ html: t.topicPages.html }).from(t.topicPages).where(eq(t.topicPages.id, id)).get()?.html ?? null;
  }

  remove(id: string): boolean {
    return this.db.delete(t.topicPages).where(eq(t.topicPages.id, id)).run().changes > 0;
  }
}

/** A fragment becomes a whole document; a whole document gets a charset and viewport if it lacks them. */
function wrap(html: string, title: string): string {
  if (/<html[\s>]/i.test(html)) return html;
  const safe = title.replace(/[<>&"]/g, '');
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safe}</title></head>\n<body>\n${html}\n</body></html>`;
}
