import type { MapPlan } from '@brain/core';
import type { ProposalView, StartItem, TopicMark } from '@brain/server/mapedit';
import { create } from 'zustand';
import { needsConnection } from './connect';
import { useApp } from './store';
import type { GraphView } from './api';
import { isImage, readDocument, readImage, type ImageType, fetchPage, TokenNeeded } from './files';

export type { ProposalView, StartItem };

/**
 * Map editing on the client (A16, A17): the composer (words, voice, files),
 * a streamed draft by the learner's model, the preview on the Map with parts
 * left out, Apply with Undo, and "Where to start" afterwards.
 */

export type DraftKind = 'build' | 'add' | 'grow' | 'course';

export interface Attachment {
  id: number;
  name: string;
  status: 'reading' | 'ready' | 'failed';
  text?: string;
  chars?: number;
  pages?: number;
  truncated?: boolean;
  error?: string;
  /** `image`: a picture the model looks at (a screenshot of a syllabus, a photo of notes); otherwise text read from a file or a page. */
  kind?: 'text' | 'image';
  image?: { mime: ImageType; data: string; url: string };
  /** S-111: for a web page, one line on what was found there. */
  note?: string;
  /** S-182: the page's address, and the Canvas site that needs a token before it can be read. */
  url?: string;
  needsToken?: string;
  /** Where the token is made (the school's Canvas settings). */
  tokenUrl?: string;
}

export interface Drafting {
  provider: string | null;
  model: string | null;
  topics: number;
  startedAt: number;
  /** A refinement of the open proposal, not a new draft. */
  refining: boolean;
}

export interface Applied {
  label: string;
  undoId: number;
  start: StartItem[];
  added: number;
  updated: number;
  /** A25: the course just added, for its view on the Map. */
  courseId?: string;
}

/** What the map draws differently while a proposal is previewed. */
export interface Ghost {
  topics: Set<string>;
  clusters: Set<string>;
  domains: Set<string>;
  /** Existing clusters (or topics) that change domain (or cluster). */
  moved: Set<string>;
  /** Existing topics the proposal adds to. */
  updated: Set<string>;
  /** New prerequisite lines, as `from|to`. */
  edges: Set<string>;
  /** Topics left out by the learner: drawn faintly, still there to bring back. */
  left: Set<string>;
}

interface MapEditState {
  /** `topicId`: drafting topics that came up while learning it (S-72). */
  composer: { kind: DraftKind; clusterId?: string; clusterName?: string; topicId?: string; courseTitle?: string } | null;
  /** A25: switches the open composer between adding to the map and adding a course. */
  setCourse(on: boolean, title?: string): void;
  text: string;
  files: Attachment[];
  drafting: Drafting | null;
  error: string | null;
  /** R2b: the model's answer when it found nothing to add (not a failure). */
  note: string | null;
  budgetAsk: { used: number; budget: number } | null;
  proposal: ProposalView | null;
  leaveOut: string[];
  /** S-64: the learner's marks on proposed topics, by plan key (t: or u:). */
  marks: Record<string, TopicMark>;
  applying: boolean;
  applied: Applied | null;

  /** Opens the composer, or "Connect your AI" first when no model is connected (false). */
  openComposer(kind?: DraftKind, cluster?: { id: string; name: string }): boolean;
  /** S-134: opens Add with a request for what lies just past what the learner knows; nothing is added before Apply. */
  exploreFurther(): void;
  closeComposer(): void;
  setText(text: string): void;
  addFiles(files: Iterable<File>): Promise<void>;
  /** S-111: reads one public web page as a source. */
  addLink(url: string, token?: string, replace?: number): Promise<void>;
  removeFile(id: number): void;
  /** Sends the composer's words and files to the learner's model. */
  draft(options?: { confirm?: boolean; request?: string }): Promise<boolean>;
  refine(feedback: string): Promise<boolean>;
  stop(): void;
  toggle(key: string): void;
  /** S-152: opens Add with the names filled in (anchored on the topic, when given), for the learner to add context and draft. */
  openFromChat(names: string[], topicId?: string): void;
  /** Marks a proposed topic Know it / New to me, or clears the mark. Marking brings a left-out topic back. */
  mark(key: string, mark: TopicMark | null): void;
  apply(): Promise<Applied | null>;
  discard(): Promise<void>;
  dismissApplied(): void;
  /** Loads the proposal being previewed (after a reload, or when the tutor sent one). */
  loadOpen(id?: string | null): Promise<void>;
}

let controller: AbortController | null = null;
let fileIds = 0;

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Brain answered ${res.status}.`);
  return data;
}

export const useMapEdit = create<MapEditState>((set, get) => ({
  composer: null,
  text: '',
  files: [],
  drafting: null,
  error: null,
  note: null,
  budgetAsk: null,
  proposal: null,
  leaveOut: [],
  marks: {},
  applying: false,
  applied: null,

  openComposer(kind = 'add', cluster) {
    // R2b: Add opens without an AI (to look, to switch on a course); Draft asks for one.
    if (kind === 'build' && needsConnection('Build my map', () => get().openComposer(kind, cluster))) return false;
    // S-212: Add opens clean every time: no words or files left from the last time. (Build is its own screen and keeps its box.)
    set({ composer: { kind, clusterId: cluster?.id, clusterName: cluster?.name }, error: null, note: null, budgetAsk: null, applied: null, ...(kind === 'build' ? {} : { text: '', files: [] }) });
    return true;
  },

  exploreFurther() {
    // S-199: while the map still has steps nobody has taken, they are the answer, and they are already there:
    // the Next view shows them, without asking the model (and spending tokens) for more.
    const app = useApp.getState();
    const ready = Object.keys(app.graph?.frontier ?? {}).length;
    const untouched = app.graph ? app.graph.topics.filter((t) => (app.graph!.mastery[t.id]?.level ?? 0) === 0).length : 0;
    if (ready >= 5 && untouched >= 10) {
      set({ composer: null });
      app.select(null);
      app.setScope(null);
      app.setLens('frontier');
      app.navigate('graph');
      app.showToast('Your next steps are already on the map: these are the best ones to take.');
      return;
    }
    // Inside Add (S-186) the composer is already open; from anywhere else it opens.
    if (!get().composer && !get().openComposer('add')) return;
    set({ text: 'Suggest topics I could explore next, just past what I already know.' });
  },

  closeComposer() {
    if (get().drafting) return;
    set({ composer: null, error: null, note: null, budgetAsk: null });
  },

  setText: (text) => set({ text }),

  setCourse(on, title) {
    const composer = get().composer;
    if (!composer || composer.kind === 'build' || composer.kind === 'grow') return;
    set({ composer: { kind: on ? 'course' : 'add', courseTitle: on ? (title ?? composer.courseTitle ?? '') : undefined }, error: null });
  },

  async addFiles(list) {
    for (const file of list) {
      const id = ++fileIds;
      set({ files: [...get().files, { id, name: file.name, status: 'reading' }] });
      const update = (patch: Partial<Attachment>) => set({ files: get().files.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
      try {
        if (isImage(file)) update({ status: 'ready', kind: 'image', image: await readImage(file) });
        else {
          const out = await readDocument(file);
          update({ status: 'ready', text: out.text, chars: out.chars, pages: out.pages, truncated: out.truncated });
        }
      } catch (e) {
        update({ status: 'failed', error: (e as Error).message });
      }
    }
  },

  async addLink(url, token, replace) {
    const address = url.trim();
    if (!address) return;
    const id = replace ?? ++fileIds;
    const bare = address.replace(/^https?:\/\//, '');
    const entry: Attachment = { id, name: bare.length > 48 ? `${bare.slice(0, 30)}…${bare.slice(-14)}` : bare, status: 'reading', url: address };
    set({ files: replace ? get().files.map((f) => (f.id === id ? entry : f)) : [...get().files, entry] });
    const update = (patch: Partial<Attachment>) => set({ files: get().files.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
    try {
      const out = await fetchPage(address, token);
      update({ status: 'ready', name: out.name, text: out.text, chars: out.chars, truncated: out.truncated, note: out.note });
    } catch (e) {
      update({ status: 'failed', error: (e as Error).message, ...(e instanceof TokenNeeded ? { needsToken: e.host, tokenUrl: e.tokenUrl } : {}) });
    }
  },

  removeFile: (id) => set({ files: get().files.filter((f) => f.id !== id) }),

  async draft(options = {}) {
    const { composer, text, files } = get();
    const kind = composer?.kind ?? 'add';
    // The dialog steps aside for the setup and comes back after Continue with what was typed; Draft is pressed again.
    if (kind !== 'build' && composer && needsConnection('Add', () => set({ composer }))) {
      set({ composer: null });
      return false;
    }
    const request = options.request ?? text;
    const sources = files.filter((f) => f.status === 'ready' && f.text).map((f) => ({ name: f.name, text: f.text! }));
    const images = files.filter((f) => f.status === 'ready' && f.image).map((f) => ({ mime: f.image!.mime, data: f.image!.data }));
    if (kind === 'add' && !request.trim() && sources.length + images.length === 0) {
      set({ error: 'Say what to add, or attach a file or a link.' });
      return false;
    }
    // S-212: a course may also be described in words alone, when there are enough of them to draw topics from.
    if (kind === 'course' && sources.length + images.length === 0) {
      if (request.trim().length < 40) {
        set({ error: 'A course needs its syllabus: attach it, give its link, paste a screenshot, or write what it covers.' });
        return false;
      }
      sources.push({ name: 'What you wrote about the course', text: request.trim() });
    }
    return stream({ kind, request, sources, images, clusterId: composer?.clusterId, topicId: composer?.topicId, courseTitle: composer?.courseTitle, confirm: options.confirm }, false);
  },

  openFromChat(names, topicId) {
    if (!get().openComposer('add')) return;
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!;
    set({ composer: { kind: 'add', ...(topicId ? { topicId } : {}) }, text: `Add to my map: ${list}. `, files: [] });
  },

  async refine(feedback) {
    const proposal = get().proposal;
    if (!proposal || !feedback.trim()) return false;
    const marked = describeMarks(proposal.plan, get().leaveOut, get().marks);
    return stream({ kind: proposal.origin === 'tutor' ? 'add' : proposal.origin, refine: { proposalId: proposal.id, feedback, ...(marked ? { marked } : {}) } }, true);
  },

  stop() {
    controller?.abort();
  },

  toggle(key) {
    const { leaveOut, marks } = get();
    const out = !leaveOut.includes(key);
    const { [key]: _gone, ...rest } = marks;
    set({ leaveOut: out ? [...leaveOut, key] : leaveOut.filter((k) => k !== key), marks: out ? rest : marks });
  },

  mark(key, mark) {
    const { [key]: _old, ...rest } = get().marks;
    set({ marks: mark ? { ...rest, [key]: mark } : rest, leaveOut: get().leaveOut.filter((k) => k !== key) });
  },

  async apply() {
    const proposal = get().proposal;
    if (!proposal || get().applying) return null;
    set({ applying: true, error: null });
    try {
      const reply = await post<Applied & { ok: true }>(`/api/map/proposals/${proposal.id}/apply`, { leaveOut: get().leaveOut, marks: get().marks });
      const applied = { label: reply.label, undoId: reply.undoId, start: reply.start, added: reply.added, updated: reply.updated, courseId: reply.courseId };
      // A move or a rename adds nothing to start on: the toast with Undo is enough.
      const learnable = applied.added + applied.updated > 0;
      set({ applied: learnable ? applied : null, proposal: null, leaveOut: [], marks: {}, applying: false, composer: null, text: '', files: [] });
      return applied;
    } catch (e) {
      set({ error: (e as Error).message, applying: false });
      return null;
    }
  },

  async discard() {
    const proposal = get().proposal;
    set({ proposal: null, leaveOut: [], marks: {}, error: null });
    if (proposal) await post(`/api/map/proposals/${proposal.id}/drop`, {}).catch(() => {});
  },

  dismissApplied: () => set({ applied: null }),

  async loadOpen(id) {
    try {
      if (id === null) {
        // The proposal was applied or dropped elsewhere.
        if (!get().drafting) set({ proposal: null, leaveOut: [], marks: {} });
        return;
      }
      const res = await fetch(id ? `/api/map/proposals/${encodeURIComponent(id)}` : '/api/map/state');
      if (!res.ok) return;
      const data = (await res.json()) as ProposalView | { proposal: ProposalView | null };
      const proposal = 'plan' in data ? data : data.proposal;
      if (proposal?.status === 'open' && proposal.id !== get().proposal?.id) set({ proposal, ...carried(proposal, refinedFrom(proposal)), applied: null });
      if (!proposal && !id) set({ proposal: null });
    } catch {
      // The preview simply does not come back; nothing is lost.
    }
  },
}));

/** Runs one draft request and reads its streamed events. */
async function stream(body: Record<string, unknown>, refining: boolean): Promise<boolean> {
  const set = useMapEdit.setState;
  set({ drafting: { provider: null, model: null, topics: 0, startedAt: Date.now(), refining }, error: null, note: null, budgetAsk: null });
  controller = new AbortController();
  let ok = false;
  try {
    const res = await fetch('/api/map/draft', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Brain answered ${res.status}.`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line) as { type: string; provider?: string; model?: string; topics?: number; proposal?: ProposalView; message?: string; nothing?: boolean; used?: number; budget?: number };
        const drafting = useMapEdit.getState().drafting;
        if (ev.type === 'start' && drafting) set({ drafting: { ...drafting, provider: ev.provider ?? null, model: ev.model ?? null } });
        else if (ev.type === 'progress' && drafting) set({ drafting: { ...drafting, topics: ev.topics ?? 0 } });
        else if (ev.type === 'proposal' && ev.proposal) {
          ok = true;
          // A redraft keeps the learner's marks and left-out lines wherever the same topics come back.
          set({ proposal: ev.proposal, ...carried(ev.proposal, refining), composer: null, applied: null });
        } else if (ev.type === 'budget') set({ budgetAsk: { used: ev.used!, budget: ev.budget! } });
        else if (ev.type === 'error') set(ev.nothing ? { note: ev.message ?? null } : { error: ev.message ?? 'Drafting stopped.' });
      }
    }
  } catch (e) {
    if ((e as Error).name !== 'AbortError') set({ error: (e as Error).message });
  } finally {
    controller = null;
    set({ drafting: null });
  }
  return ok;
}

/** Keys of the parts a learner can leave out, matching the server's `planKey`. */
/** Every key a plan can be trimmed or marked by. */
function keysOf(plan: MapPlan): Set<string> {
  return new Set([
    ...plan.domains.map((d) => keyOf.domain(d.id)),
    ...plan.clusters.map((c) => keyOf.cluster(c.id)),
    ...plan.topics.map((t) => keyOf.topic(t.id)),
    ...plan.updates.map((u) => keyOf.update(u.topicId)),
    ...plan.moves.map((m) => keyOf.move(m.id)),
    ...plan.renames.map((r) => keyOf.rename(r.id)),
    ...(plan.course?.existing ?? []).map((e) => keyOf.covers(e.topicId)),
  ]);
}

/** What carries over to a new proposal: nothing for a fresh draft, the still-valid marks and left-out lines for a redraft. */
function carried(next: ProposalView, keep: boolean): { leaveOut: string[]; marks: Record<string, TopicMark> } {
  if (!keep) return { leaveOut: [], marks: {} };
  const keys = keysOf(next.plan);
  const { leaveOut, marks } = useMapEdit.getState();
  return { leaveOut: leaveOut.filter((k) => keys.has(k)), marks: Object.fromEntries(Object.entries(marks).filter(([k]) => keys.has(k))) };
}

/** A proposal arriving live is a redraft of the open one when it carries one more round. */
function refinedFrom(next: ProposalView): boolean {
  const open = useMapEdit.getState().proposal;
  return Boolean(open && next.rounds.length === open.rounds.length + 1);
}

/** The marks in words, for the model redrafting (S-64). */
export function describeMarks(plan: MapPlan, leaveOut: string[], marks: Record<string, TopicMark>): string {
  const title = (key: string) => plan.topics.find((t) => keyOf.topic(t.id) === key)?.title ?? plan.updates.find((u) => keyOf.update(u.topicId) === key)?.title ?? null;
  const named = (keys: string[]) => keys.map(title).filter((x): x is string => Boolean(x));
  const know = named(Object.keys(marks).filter((k) => marks[k] === 'know'));
  const fresh = named(Object.keys(marks).filter((k) => marks[k] === 'new'));
  const out = named(leaveOut);
  return [know.length ? `Already knows ${know.join(', ')}.` : '', fresh.length ? `New to ${fresh.join(', ')}.` : '', out.length ? `Left out ${out.join(', ')}.` : ''].filter(Boolean).join(' ');
}

export const keyOf = {
  domain: (id: string) => `d:${id}`,
  cluster: (id: string) => `c:${id}`,
  topic: (id: string) => `t:${id}`,
  update: (id: string) => `u:${id}`,
  move: (id: string) => `m:${id}`,
  rename: (id: string) => `r:${id}`,
  /** A25: an existing topic a course covers. */
  covers: (id: string) => `k:${id}`,
};

/** Which parts are out once the learner's choices cascade (a domain takes its clusters, a cluster its topics). */
export function leftOut(plan: MapPlan, leaveOut: string[]): Set<string> {
  const out = new Set(leaveOut);
  for (const c of plan.clusters) if (out.has(keyOf.domain(c.domainId))) out.add(keyOf.cluster(c.id));
  for (const t of plan.topics) if (out.has(keyOf.cluster(t.clusterId))) out.add(keyOf.topic(t.id));
  return out;
}

/**
 * The map as it would look with the proposal applied: the real graph plus
 * ghost topics, clusters and domains, moves and renames. Left-out parts are
 * still drawn (faintly) so they can be brought back.
 */
export function previewGraph(graph: GraphView, plan: MapPlan, leaveOut: string[]): { graph: GraphView; ghost: Ghost } {
  const out = leftOut(plan, leaveOut);
  const ghost: Ghost = { topics: new Set(), clusters: new Set(), domains: new Set(), moved: new Set(), updated: new Set(), edges: new Set(), left: new Set() };
  const renamed = new Map(plan.renames.filter((r) => !out.has(keyOf.rename(r.id))).map((r) => [r.id, r.to]));
  const clusterMove = new Map(plan.moves.filter((m) => m.kind === 'cluster' && !out.has(keyOf.move(m.id))).map((m) => [m.id, m.to]));
  const topicMove = new Map(plan.moves.filter((m) => m.kind === 'topic' && !out.has(keyOf.move(m.id))).map((m) => [m.id, m.to]));
  for (const id of [...clusterMove.keys(), ...topicMove.keys()]) ghost.moved.add(id);

  const domains = [...graph.domains.map((d) => (renamed.has(d.id) ? { ...d, name: renamed.get(d.id)! } : d)), ...plan.domains.map((d) => ({ id: d.id, name: d.name, hue: d.hue, description: d.description }))];
  plan.domains.forEach((d) => ghost.domains.add(d.id));
  const clusters = [
    ...graph.clusters.map((c) => ({ ...c, name: renamed.get(c.id) ?? c.name, domainId: clusterMove.get(c.id) ?? c.domainId })),
    ...plan.clusters.map((c) => ({ id: c.id, domainId: c.domainId, name: c.name, description: c.description })),
  ];
  plan.clusters.forEach((c) => ghost.clusters.add(c.id));

  const topics = [
    ...graph.topics.map((t) => ({ ...t, title: renamed.get(t.id) ?? t.title, clusterId: topicMove.get(t.id) ?? t.clusterId })),
    ...plan.topics.map((t) => ({
      id: t.id,
      title: t.title,
      clusterId: t.clusterId,
      kind: t.kind,
      tier: t.tier,
      summary: t.summary,
      tags: t.draft ? ['draft'] : [],
      interestWeight: 0.7,
      hours: t.levels.map((l) => l.estHours),
    })),
  ];
  const mastery = { ...graph.mastery };
  for (const t of plan.topics) {
    ghost.topics.add(t.id);
    if (out.has(keyOf.topic(t.id))) ghost.left.add(t.id);
    mastery[t.id] = { level: t.level, evidence: 'estimated', confidence: 0.4, r: 1, eff: t.level, memory: 'fresh' };
  }
  for (const u of plan.updates) if (!out.has(keyOf.update(u.topicId))) ghost.updated.add(u.topicId);
  // A course's existing topics are ringed too: they join the course.
  for (const e of plan.course?.existing ?? []) if (!out.has(keyOf.covers(e.topicId))) ghost.updated.add(e.topicId);

  const edges = [...graph.edges];
  for (const e of plan.edges) {
    if (ghost.left.has(e.from) || ghost.left.has(e.to)) continue;
    ghost.edges.add(`${e.from}|${e.to}`);
    edges.push({ from: e.from, to: e.to, type: 'prereq', requiredLevel: 1, targetLevel: 1 });
  }

  const domainStats = { ...graph.domainStats };
  for (const d of plan.domains) domainStats[d.id] = { total: 0, known: 0, working: 0, verified: 0 };
  for (const t of plan.topics) {
    const domainId = clusters.find((c) => c.id === t.clusterId)?.domainId;
    if (!domainId) continue;
    const s = (domainStats[domainId] = { ...(domainStats[domainId] ?? { total: 0, known: 0, working: 0, verified: 0 }) });
    s.total++;
    if (t.level > 0) s.known++;
  }

  return { graph: { ...graph, domains, clusters, topics, mastery, edges, domainStats }, ghost };
}
