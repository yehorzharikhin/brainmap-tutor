import { LEVEL_NAMES, formatHours } from '@brain/core';

/** The four levels' names live in core (`LEVEL_NAMES`), the one place to change them. */
export { LEVEL_NAMES, formatHours };

/** What each level means, in one line, for tooltips and hints. */
export const LEVEL_MEANS = [
  'Not learned yet.',
  'You can explain the idea, see where it applies and follow an example.',
  'You can solve standard problems alone and avoid the usual mistakes.',
  'You can apply it somewhere unfamiliar, weigh trade-offs and teach it.',
];


export function levelLabel(level: number): string {
  return LEVEL_NAMES[Math.max(0, Math.min(3, Math.round(level)))]!;
}
