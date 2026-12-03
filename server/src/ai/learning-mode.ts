/**
 * Learning mode (S-157): how rich the tutor's explanations and visuals are,
 * and which model a turn runs on. Chosen in Settings; Balanced changes
 * nothing. The guidance rides with each message as an app note, so the cached
 * system prompt stays the same in every mode.
 */
export type LearningMode = 'efficient' | 'balanced' | 'max';

export interface ModeEffect {
  /** The model tier a turn runs on, given the tier its session mode asks for. */
  tier(asked: 'strong' | 'light'): 'strong' | 'light';
  /** A line for the tutor with each message; empty in Balanced. */
  note: string;
  /** How many visual kinds have their shapes in a topic's context. */
  shapes: number;
}

export const LEARNING_MODES: Record<LearningMode, ModeEffect> = {
  efficient: {
    tier: () => 'light',
    note: 'Learning mode: token-efficient. Keep each reply under about 120 words. One check question per step.',
    // S-299: it draws again, when one picture saves many words (the lean prompt of S-282 is gone).
    // 8C: the concept map and the contrast are always at hand; one more kind that suits the topic.
    shapes: 1,
  },
  balanced: { tier: (asked) => asked, note: '', shapes: 3 },
  max: {
    tier: () => 'strong',
    note: 'Learning mode: max learning. Go deeper than usual: a worked example for each step, the common mistake, and a link to a neighbouring topic. Prefer a visual in each new idea, and a mini-lab when the learner can find the idea by moving something; give it a goal.',
    shapes: 4,
  },
};

export const modeEffect = (mode: unknown): ModeEffect => LEARNING_MODES[(mode as LearningMode) in LEARNING_MODES ? (mode as LearningMode) : 'balanced'];
