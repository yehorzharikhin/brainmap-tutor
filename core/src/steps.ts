import type { Level, Topic } from './schema';
import { tutoredHours } from './mastery';

/**
 * Subtopics (S-126): each level of a topic is walked as ordered steps of about
 * half an hour, so nothing is a ten-hour block. Until the tutor has planned a
 * level, its steps are derived here from the level's objectives; the tutor's
 * own plan replaces them when a session starts (a ```steps block).
 */

export const STEP_MINUTES = 30;
export const MAX_STEPS = 12;

export interface StepDraft {
  title: string;
  /** One line: what the learner can do after it. */
  note: string;
  minutes: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** How many half-hour steps a level of this length is walked in. */
export function stepCountFor(hours: number): number {
  return clamp(Math.round((hours * 60) / STEP_MINUTES), 1, MAX_STEPS);
}

const short = (text: string, max = 80) => {
  const clean = text.replace(/\s+/g, ' ').trim().replace(/[.;]$/, '');
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
};

/**
 * Steps for one level without a model: the objectives in order, each given
 * its share of the level's hours; a long objective is walked in two or more
 * sittings (first the idea, then practice), and the level ends on its check.
 */
export function deriveSteps(topic: Pick<Topic, 'title' | 'levels'>, level: Level): StepDraft[] {
  const def = topic.levels[level - 1];
  if (!def) return [];
  const objectives = def.objectives.length ? def.objectives : [`Get to know ${topic.title}`];
  const hours = tutoredHours(def.estHours);
  const count = Math.max(stepCountFor(hours), Math.min(objectives.length, MAX_STEPS));
  const minutes = Math.max(10, Math.round((hours * 60) / count / 5) * 5);
  const steps: StepDraft[] = [];
  // Spread the sittings over the objectives, earlier objectives first.
  const base = Math.floor(count / objectives.length);
  let extra = count - base * objectives.length;
  for (const objective of objectives.slice(0, count)) {
    const sittings = Math.max(1, base + (extra-- > 0 ? 1 : 0));
    for (let i = 0; i < sittings && steps.length < count; i++) {
      // A further sitting on the same objective is practice; its note says of what, so the list stays short to read.
      steps.push({ title: i === 0 ? short(objective) : 'Practice', note: i === 0 ? '' : short(objective, 160), minutes });
    }
  }
  return steps;
}

/**
 * The tutor's plan for a level, as it writes it in a ```steps block: one step
 * per line, "Title — what you can do after" (numbers, bullets and other dashes
 * are fine), or a JSON list. Null when there is no usable plan.
 */
export function parseStepsBlock(text: string, minutesEach = STEP_MINUTES): StepDraft[] | null {
  // A word after the language and Windows line ends are fine, as in the other blocks (replyblocks.ts).
  const blocks = [...text.matchAll(/```steps(?![\w-])[^\n]*\n([\s\S]*?)(?:```|$)/g)];
  const body = blocks.at(-1)?.[1]?.trim();
  if (!body) return null;
  let steps: StepDraft[] = [];
  if (body.startsWith('[') || body.startsWith('{')) {
    try {
      const raw = JSON.parse(body) as unknown;
      const list = Array.isArray(raw) ? raw : ((raw as { steps?: unknown }).steps ?? []);
      steps = (Array.isArray(list) ? list : []).flatMap((item) => {
        const s = typeof item === 'string' ? { title: item } : (item as { title?: unknown; note?: unknown; minutes?: unknown });
        if (typeof s?.title !== 'string' || !s.title.trim()) return [];
        const m = Number((s as { minutes?: unknown }).minutes);
        return [{ title: short(s.title), note: typeof (s as { note?: unknown }).note === 'string' ? short((s as { note: string }).note, 160) : '', minutes: Number.isFinite(m) && m > 0 ? clamp(Math.round(m), 5, 120) : minutesEach }];
      });
    } catch {
      steps = [];
    }
  } else {
    steps = body.split('\n').flatMap((line) => {
      const clean = line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim();
      if (!clean) return [];
      const [title, ...rest] = clean.split(/\s+[—–-]\s+|:\s+/);
      if (!title?.trim()) return [];
      return [{ title: short(title), note: short(rest.join(' — '), 160), minutes: minutesEach }];
    });
  }
  return steps.length ? steps.slice(0, MAX_STEPS) : null;
}
