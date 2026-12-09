import { LEVEL_NAMES } from '@brain/core';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatTutor } from './ai/chat';
import * as t from './db/schema';
import type { Store } from './store';

/**
 * S-231: materials for extra learning. The tutor searches the web for 3-6 resources that fit the learner's level
 * on a topic; Brain keeps a link only when the model really saw it this turn (where the provider reports what it
 * saw) and Brain itself could open it. A model that cannot browse gives search terms instead, never links.
 */

export const MATERIAL_KINDS = ['video', 'playlist', 'course', 'lecture notes', 'book chapter', 'worksheet', 'problem set', 'article'] as const;
export const VERDICTS = ['done', 'useful', 'not-useful'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface MaterialView {
  id: string;
  title: string;
  url: string;
  source: string;
  kind: string;
  length: string;
  why: string;
  paid: boolean;
  verdict: Verdict | null;
}

export interface MaterialsView {
  items: MaterialView[];
  /** When the model in use cannot browse: what to search for instead. */
  searchTerms: string[];
  /** A plain sentence when something needs saying (no web access, nothing could be verified). */
  note: string | null;
  browses: boolean;
}

export const MATERIALS_SYSTEM = `You recommend materials for extra learning on one topic, for one learner. Search the web, open what you consider, and choose 3 to 6 resources that fit the learner's level: YouTube videos or playlists, MIT OpenCourseWare, Stanford or other university course pages, Coursera or edX courses, free chapters of textbooks, worksheets and problem sets.
Rules:
- Only give a link you found with your web search or opened with web fetch in this conversation. Never write a link from memory, never guess or shorten one.
- Prefer free resources. Mark anything that costs money as paid.
- Mix kinds when you can (something to watch, something to read, something to practise).
- Follow the learner's verdicts on earlier recommendations: more like what they found useful, less like what they did not.
- Do not repeat a link listed as already shown.
Answer with one JSON object and nothing else:
{"items": [{"title": "...", "url": "https://...", "source": "who publishes it, e.g. MIT OpenCourseWare or YouTube · channel", "kind": "${MATERIAL_KINDS.join(' | ')}", "length": "rough length: 18 min, 12 lectures, 40 pages", "why": "one line on why it fits this learner's level now", "paid": false}]}`;

export const SEARCH_TERMS_SYSTEM = `You suggest what to search for to find materials for extra learning on one topic, for one learner. You cannot browse the web, so do not give any links. Answer with one JSON object and nothing else:
{"searchTerms": ["3 to 5 precise search queries, e.g. 'MIT OCW linear algebra lecture 3 elimination', 'Khan Academy dot product exercises'"]}`;

const ItemSchema = z.object({
  title: z.string().trim().min(2).max(200),
  url: z.string().trim().max(2000),
  source: z.string().trim().max(120).default(''),
  kind: z.string().trim().max(40).default('article'),
  length: z.string().trim().max(60).default(''),
  why: z.string().trim().max(300).default(''),
  paid: z.boolean().default(false),
});

/** Whether Brain itself can open a page: a plain http(s) address that answers without an error. */
export type Verify = (url: string, signal: AbortSignal) => Promise<boolean>;

export const verifyByFetch: Verify = async (url, signal) => {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  const headers = { 'user-agent': 'Mozilla/5.0 (Brain study app; link check)', accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  try {
    let res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: timeout, headers });
    // Some hosts refuse HEAD; ask for the page itself before deciding.
    if (res.status === 405 || res.status === 403 || res.status === 400) res = await fetch(url, { method: 'GET', redirect: 'follow', signal: timeout, headers });
    void res.body?.cancel().catch(() => {});
    return res.status < 400;
  } catch {
    return false;
  }
};

/** A link worth checking at all: http(s), a real host, no credentials, not this machine or its own network. */
export function plausibleUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (!/\./.test(url.hostname) || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/.test(url.hostname) || /\.(local|localhost|internal)$/.test(url.hostname)) return null;
  return url.toString();
}

/** The same page, whatever the trailing slash, case of the host or tracking bits. */
export function sameUrl(a: string, b: string): boolean {
  const norm = (s: string) => {
    try {
      const u = new URL(s);
      for (const k of [...u.searchParams.keys()]) if (/^utm_|^fbclid$|^si$/.test(k)) u.searchParams.delete(k);
      return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/$/, '')}${u.search}`;
    } catch {
      return s;
    }
  };
  return norm(a) === norm(b);
}

export class Materials {
  constructor(
    private readonly store: Store,
    private readonly chat: ChatTutor,
    private readonly verify: Verify = verifyByFetch,
  ) {}

  private get db() {
    return this.store.db;
  }

  list(topicId: string): MaterialView[] {
    return this.db
      .select()
      .from(t.topicMaterials)
      .where(and(eq(t.topicMaterials.topicId, topicId), eq(t.topicMaterials.current, true)))
      .orderBy(t.topicMaterials.createdAt)
      .all()
      .map(view);
  }

  async view(topicId: string): Promise<MaterialsView> {
    const access = await this.chat.webAccess();
    return { items: this.list(topicId), searchTerms: [], note: null, browses: access.browses };
  }

  /** S-241: the learner takes a source away: gone from the list, kept as "removed" so it steers the next search and never comes back. */
  remove(id: string): boolean {
    const row = this.db.select().from(t.topicMaterials).where(eq(t.topicMaterials.id, id)).get();
    if (!row) return false;
    this.db.update(t.topicMaterials).set({ current: false, verdict: row.verdict ?? 'removed' }).where(eq(t.topicMaterials.id, id)).run();
    return true;
  }

  mark(id: string, verdict: Verdict | null): MaterialView | null {
    this.db.update(t.topicMaterials).set({ verdict }).where(eq(t.topicMaterials.id, id)).run();
    const row = this.db.select().from(t.topicMaterials).where(eq(t.topicMaterials.id, id)).get();
    return row ? view(row) : null;
  }

  /** New recommendations for a topic. Unrated ones are replaced; rated ones stay as history and steer the search. */
  async refresh(topicId: string, signal: AbortSignal): Promise<MaterialsView> {
    const graph = this.store.graph();
    const topic = graph.topics.find((x) => x.id === topicId);
    if (!topic) throw new Error('No such topic.');
    const access = await this.chat.webAccess();
    const user = this.brief(topicId);
    if (!access.browses) {
      const reply = await this.chat.complete({ system: SEARCH_TERMS_SYSTEM, user, tier: 'light', purpose: 'materials', signal });
      const terms = z.object({ searchTerms: z.array(z.string().trim().min(2).max(160)).max(6) }).safeParse(parseJson(reply.text));
      return {
        items: this.list(topicId),
        searchTerms: terms.success ? terms.data.searchTerms : [],
        note: `${access.provider ?? 'Your AI'} can't search the web from Brain, so here is what to search for instead of links.`,
        browses: false,
      };
    }
    const reply = await this.chat.complete({ system: MATERIALS_SYSTEM, user, tier: 'strong', purpose: 'materials', web: true, signal });
    const parsed = z.object({ items: z.array(z.unknown()) }).safeParse(parseJson(reply.text));
    const candidates = (parsed.success ? parsed.data.items : []).map((x) => ItemSchema.safeParse(x)).filter((x) => x.success).map((x) => x.data);
    const shown = this.shownUrls(topicId);
    const kept: z.infer<typeof ItemSchema>[] = [];
    // A link the model never saw this turn (where the provider tells us) is dropped, and so is one Brain cannot open.
    const checks = await Promise.all(
      candidates.map(async (item) => {
        const url = plausibleUrl(item.url);
        if (!url) return null;
        if (reply.sources.length > 0 && !reply.sources.some((s) => sameUrl(s, url))) return null;
        if (shown.some((s) => sameUrl(s, url))) return null;
        return (await this.verify(url, signal)) ? { ...item, url } : null;
      }),
    );
    for (const item of checks) if (item && kept.length < 6 && !kept.some((k) => sameUrl(k.url, item.url))) kept.push(item);
    if (kept.length === 0) {
      return { items: this.list(topicId), searchTerms: [], note: 'No link could be checked this time, so nothing new is shown. Try Refresh again in a moment.', browses: true };
    }
    const now = new Date().toISOString();
    this.db.transaction((tx) => {
      tx.delete(t.topicMaterials).where(and(eq(t.topicMaterials.topicId, topicId), eq(t.topicMaterials.current, true), isNull(t.topicMaterials.verdict))).run();
      tx.update(t.topicMaterials).set({ current: false }).where(and(eq(t.topicMaterials.topicId, topicId), eq(t.topicMaterials.current, true))).run();
      for (const item of kept) {
        tx.insert(t.topicMaterials)
          .values({ id: randomUUID(), topicId, title: item.title, url: item.url, source: item.source || hostOf(item.url), kind: kindOf(item.kind), length: item.length, why: item.why, paid: item.paid, verdict: null, current: true, createdAt: now })
          .run();
      }
    });
    return { items: this.list(topicId), searchTerms: [], note: null, browses: true };
  }

  /** What the model is told: the topic, the learner's level on it, and how earlier recommendations went. */
  private brief(topicId: string): string {
    const graph = this.store.graph();
    const topic = graph.topics.find((x) => x.id === topicId)!;
    const cluster = graph.clusters.find((c) => c.id === topic.clusterId);
    const level = this.db.select({ level: t.mastery.level }).from(t.mastery).where(eq(t.mastery.topicId, topicId)).get()?.level ?? 0;
    const next = Math.min(3, level + 1);
    const goal = topic.levels[next - 1];
    const rated = this.db
      .select()
      .from(t.topicMaterials)
      .where(isNotNull(t.topicMaterials.verdict))
      .orderBy(desc(t.topicMaterials.createdAt))
      .limit(30)
      .all();
    const lines = [
      `Topic: ${topic.title}${cluster ? ` (in ${cluster.name})` : ''}`,
      `The learner is at ${LEVEL_NAMES[level]} (${level} of 3) and is working towards ${LEVEL_NAMES[next]}.`,
      goal ? `What ${LEVEL_NAMES[next]} means here: ${goal.objectives.join('; ')}` : '',
      rated.length ? `Their verdicts on earlier recommendations (this topic and others):\n${rated.map((r) => `- ${r.verdict}: ${r.title} · ${r.source} · ${r.kind}${r.topicId === topicId ? ' (this topic)' : ''}`).join('\n')}` : '',
      this.shownUrls(topicId).length ? `Already shown for this topic (do not repeat):\n${this.shownUrls(topicId).join('\n')}` : '',
    ];
    return lines.filter(Boolean).join('\n\n');
  }

  private shownUrls(topicId: string): string[] {
    return this.db.select({ url: t.topicMaterials.url }).from(t.topicMaterials).where(eq(t.topicMaterials.topicId, topicId)).all().map((r) => r.url);
  }
}

function view(row: typeof t.topicMaterials.$inferSelect): MaterialView {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    source: row.source,
    kind: row.kind,
    length: row.length,
    why: row.why,
    paid: row.paid,
    verdict: (VERDICTS as readonly string[]).includes(row.verdict ?? '') ? (row.verdict as Verdict) : null,
  };
}

const kindOf = (kind: string) => (MATERIAL_KINDS as readonly string[]).find((k) => k === kind.toLowerCase()) ?? 'article';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The JSON object in a reply, whether bare or in a fence. */
export function parseJson(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/.exec(text)?.[1];
  const raw = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
