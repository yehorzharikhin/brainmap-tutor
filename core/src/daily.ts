import { goalFoundation } from './goals';
import type { Ctx } from './mastery';
import { dueReviews } from './memory';
import { frontier, type RankedItem } from './ranking';

export interface ReviewItem {
  topicId: string;
  /** Current retrievability, 0..1. */
  retrievability: number;
  /** Why this review matters right now. */
  reason: string;
}

export interface DailyCard {
  reviews: ReviewItem[];
  suggestions: RankedItem[];
}

export interface DailyOptions {
  reviews?: number;
  suggestions?: number;
}

/**
 * Today's card: the most-forgotten topics that still matter (on a goal path or
 * feeding the frontier) plus the top learn suggestions. Empty review slots are
 * given to suggestions so the card always offers a full set.
 */
export function dailyCard(ctx: Ctx, options: DailyOptions = {}): DailyCard {
  const wantReviews = options.reviews ?? 2;
  const wantSuggestions = options.suggestions ?? 2;
  const ranked = frontier(ctx, { limit: 20 });

  const matters = new Map<string, string>();
  for (const goal of ctx.state.goals) {
    if (!goal.active) continue;
    for (const id of goalFoundation(ctx, goal).keys()) matters.set(id, `Foundation of ${goal.title}`);
  }
  for (const item of ranked) {
    for (const e of ctx.index.prereqsInto.get(item.topicId) ?? []) {
      if (!matters.has(e.from)) {
        const title = ctx.index.topicById.get(item.topicId)?.title ?? item.topicId;
        matters.set(e.from, `Prerequisite of ${title}`);
      }
    }
  }

  // The most-forgotten topics first, but only those something still rests on.
  const due: ReviewItem[] = [];
  for (const item of dueReviews(ctx)) {
    const reason = matters.get(item.topicId);
    if (reason) due.push({ topicId: item.topicId, retrievability: item.retrievability, reason });
  }
  const reviews = due.slice(0, wantReviews);

  const suggestions = ranked.slice(0, wantSuggestions + (wantReviews - reviews.length));
  return { reviews, suggestions };
}
