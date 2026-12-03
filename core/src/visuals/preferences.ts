import { VISUAL_LABELS } from './prompt';
import { VISUAL_KINDS, type VisualKind } from './schema';

/**
 * A3: what kinds of visual work for this learner, per kind × domain. Every
 * visual takes a four-way verdict; domain evidence is shrunk toward the
 * learner's overall view of a kind, so one rating cannot flip a ranking, and
 * the learner's own overrides always win.
 */

export const VISUAL_VERDICTS = ['helped', 'unhelpful', 'complex', 'simple'] as const;
export type VisualVerdict = (typeof VISUAL_VERDICTS)[number];
export type VisualOverride = 'prefer' | 'avoid';

export const VERDICT_LABELS: Record<VisualVerdict, string> = {
  helped: 'Helped',
  unhelpful: "Didn't help",
  complex: 'Too much',
  simple: 'Too simple',
};

export interface VisualRating {
  kind: string;
  verdict: VisualVerdict;
  domainId?: string | null;
  /** The visual it is about; its use signals then no longer count (A23). */
  key?: string;
}

/**
 * A23: what using a visual said, without a rating. Counted by the app and the
 * server, never interpreted by a model.
 */
export interface VisualUse {
  kind: string;
  domainId?: string | null;
  key?: string;
  /** Sliders moved, steps taken, layouts switched, the camera turned. */
  interactions: number;
  /** Time on screen while the page was visible. */
  viewMs: number;
  /** The learner's next message asked a question. */
  followup: boolean;
  /** How the next answer went, from the tutor's feedback. */
  nextAnswer: 'right' | 'wrong' | null;
  /** Moved on with little time on it and no interaction. */
  skipped: boolean;
}

/** How much one visual's use counts next to one explicit verdict (which counts 1). */
export const USE_WEIGHT = 0.3;

/**
 * One visual's use as a value from -1 (skipped, or followed by a wrong
 * answer) to 1 (worked with, then answered right); null when it says nothing
 * yet (barely seen, nothing done, no answer).
 */
export function useValue(use: VisualUse): number | null {
  if (use.skipped) return -0.6;
  let value = 0;
  let evidence = false;
  if (use.interactions > 0) {
    value += Math.min(0.5, 0.2 + 0.1 * use.interactions);
    evidence = true;
  }
  if (use.viewMs >= 10_000) {
    value += 0.15;
    evidence = true;
  }
  if (use.followup) {
    value += 0.1;
    evidence = true;
  }
  if (use.nextAnswer) {
    value += use.nextAnswer === 'right' ? 0.4 : -0.4;
    evidence = true;
  }
  return evidence ? Math.max(-1, Math.min(1, value)) : null;
}

export interface KindScore {
  kind: VisualKind;
  /** About -1 (never helps) to 1 (always helps); 0 = no evidence. */
  score: number;
  /** Ratings in this domain, and overall. */
  inDomain: number;
  overall: number;
  counts: Record<VisualVerdict, number>;
  /** A23: visuals of this kind whose use counted, in this domain. */
  used: number;
  /** Where the evidence in this domain comes from. */
  source: 'ratings' | 'use' | 'both' | null;
  override?: VisualOverride;
}

export interface VisualRanking {
  domainId: string | null;
  kinds: KindScore[];
  /** Ratings lean "too much" or "too simple". */
  tilt: 'simpler' | 'deeper' | null;
  rated: number;
}

const VALUE: Record<VisualVerdict, number> = { helped: 1, unhelpful: -1, complex: -0.4, simple: -0.2 };
/** How many domain ratings it takes to count as much as the overall view. */
const SHRINK = 3;
/** Pseudo-ratings at 0 for the overall view, so a single rating stays tentative. */
const PRIOR = 2;

const isKind = (k: string): k is VisualKind => (VISUAL_KINDS as readonly string[]).includes(k);

/**
 * Ranks every kind for a domain (or overall with `domainId` null): overrides
 * first, then by score, avoided last. Explicit verdicts count 1 each; the use
 * of a visual nobody rated counts `USE_WEIGHT` (A23).
 */
export function rankVisuals(
  ratings: readonly VisualRating[],
  opts: { domainId?: string | null; overrides?: Partial<Record<string, VisualOverride>>; uses?: readonly VisualUse[] } = {},
): VisualRanking {
  const domainId = opts.domainId ?? null;
  const rated = new Set(ratings.map((r) => r.key).filter(Boolean));
  const observations = [
    ...ratings.map((r) => ({ kind: r.kind, domainId: r.domainId ?? null, value: VALUE[r.verdict], weight: 1, use: false })),
    ...(opts.uses ?? [])
      .filter((u) => !(u.key && rated.has(u.key)))
      .map((u) => ({ kind: u.kind, domainId: u.domainId ?? null, value: useValue(u), weight: USE_WEIGHT, use: true }))
      .filter((o): o is typeof o & { value: number } => o.value !== null),
  ];
  const kinds = VISUAL_KINDS.map((kind, order) => {
    const all = observations.filter((o) => o.kind === kind);
    const here = domainId ? all.filter((o) => o.domainId === domainId) : all;
    const sum = (list: typeof all) => list.reduce((s, o) => s + o.weight * o.value, 0);
    const weight = (list: typeof all) => list.reduce((s, o) => s + o.weight, 0);
    const overall = sum(all) / (weight(all) + PRIOR);
    const score = domainId ? (sum(here) + SHRINK * overall) / (weight(here) + SHRINK) : overall;
    const hereRatings = ratings.filter((r) => r.kind === kind && (!domainId || r.domainId === domainId));
    const counts = Object.fromEntries(VISUAL_VERDICTS.map((v) => [v, hereRatings.filter((r) => r.verdict === v).length])) as Record<VisualVerdict, number>;
    const used = here.filter((o) => o.use).length;
    const source = hereRatings.length && used ? 'both' : hereRatings.length ? 'ratings' : used ? 'use' : null;
    const override = opts.overrides?.[kind];
    return { kind, score, inDomain: hereRatings.length, overall: all.filter((o) => !o.use).length, counts, used, source, override, order } satisfies KindScore & { order: number };
  });
  const rank = (k: (typeof kinds)[number]) => (k.override === 'prefer' ? 2 : k.override === 'avoid' ? -2 : 0) + k.score;
  kinds.sort((a, b) => rank(b) - rank(a) || a.order - b.order);
  const scoped = domainId ? ratings.filter((r) => r.domainId === domainId && isKind(r.kind)) : ratings.filter((r) => isKind(r.kind));
  const complex = scoped.filter((r) => r.verdict === 'complex').length;
  const simple = scoped.filter((r) => r.verdict === 'simple').length;
  const tilt = scoped.length >= 3 && complex >= 2 * Math.max(1, simple) ? 'simpler' : scoped.length >= 3 && simple >= 2 * Math.max(1, complex) ? 'deeper' : null;
  return { domainId, kinds: kinds.map(({ order: _order, ...k }) => k), tilt, rated: scoped.length };
}

/**
 * About one turn in five, a kind to try that has little evidence, so the
 * ranking does not freeze. `roll` is a number in [0, 1).
 */
export function pickExploration(ranking: VisualRanking, roll: number): VisualKind | null {
  if (roll >= 0.2) return null;
  const open = ranking.kinds.filter((k) => k.override !== 'avoid');
  if (!open.length) return null;
  const fewest = Math.min(...open.map((k) => k.inDomain));
  const candidates = open.filter((k) => k.inDomain === fewest);
  return candidates[Math.floor((roll / 0.2) * candidates.length) % candidates.length]!.kind;
}

/** The lines the tutor reads: what has worked, what to avoid, how deep to go. Empty when nothing is known. */
export function visualGuidance(ranking: VisualRanking, domainLabel?: string): string {
  const where = domainLabel ? ` in ${domainLabel}` : '';
  const lines: string[] = [];
  const preferred = ranking.kinds.filter((k) => k.override === 'prefer').map((k) => k.kind);
  const avoided = ranking.kinds.filter((k) => k.override === 'avoid').map((k) => k.kind);
  const good = ranking.kinds.filter((k) => !k.override && k.inDomain + k.overall + k.used > 0 && k.score >= 0.25).map((k) => k.kind);
  const weak = ranking.kinds.filter((k) => !k.override && k.inDomain + k.overall + k.used > 0 && k.score <= -0.25).map((k) => k.kind);
  if (preferred.length) lines.push(`The learner asked for these kinds when they fit: ${preferred.join(', ')}.`);
  if (avoided.length) lines.push(`Never use: ${avoided.join(', ')} (the learner turned them off).`);
  if (good.length) lines.push(`Worked well${where}: ${good.join(', ')}.`);
  if (weak.length) lines.push(`Helped less${where}: ${weak.join(', ')}; choose another kind when one fits as well.`);
  if (ranking.tilt === 'simpler') lines.push('Visuals have often been "too much": fewer parts, one idea each.');
  if (ranking.tilt === 'deeper') lines.push('Visuals have often been "too simple": show more of the real mechanism.');
  return lines.length ? `Visual preferences (from the learner's ratings and how they used visuals):\n${lines.map((l) => `- ${l}`).join('\n')}` : '';
}

/** "You learn best from …" for Settings. */
export function describeRanking(ranking: VisualRanking): { best: string[]; less: string[] } {
  const label = (k: KindScore) => VISUAL_LABELS[k.kind];
  return {
    best: ranking.kinds.filter((k) => k.override !== 'avoid' && (k.override === 'prefer' || (k.inDomain + k.overall + k.used > 0 && k.score >= 0.25))).map(label),
    less: ranking.kinds.filter((k) => k.override === 'avoid' || (k.inDomain + k.overall + k.used > 0 && k.score <= -0.25)).map(label),
  };
}
