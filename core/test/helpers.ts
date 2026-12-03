import {
  buildIndex,
  createContext,
  DEFAULT_WEIGHTS,
  parsePrereq,
  type Ctx,
  type Edge,
  type Goal,
  type GraphData,
  type Level,
  type LearnerState,
  type Mastery,
  type MasteryLevel,
  type Topic,
} from '../src';

export const NOW = new Date('2026-11-25T12:00:00Z');

export function levels(hours: [number, number, number] = [1, 3, 6]) {
  return hours.map((estHours) => ({
    objectives: ['Explain it', 'Use it', 'Extend it'],
    checkQuestions: ['Why does it work?', 'Where does it break?'],
    estHours,
  }));
}

export function topic(id: string, clusterId: string, extra: Partial<Topic> = {}): Topic {
  return {
    id,
    title: id.toUpperCase(),
    clusterId,
    summary: `About ${id}.`,
    kind: 'concept',
    tier: 'core',
    levels: levels(),
    tags: [],
    interestWeight: 0.5,
    createdBy: 'seed',
    ...extra,
  };
}

/** Prereq edges from seed shorthand, e.g. prereqs('c', 'a', 'b@2'). */
export function prereqs(to: string, ...specs: string[]): Edge[] {
  return specs.flatMap((spec) =>
    parsePrereq(spec).map((r) => ({
      from: r.id,
      to,
      type: 'prereq' as const,
      requiredLevel: r.requiredLevel,
      targetLevel: r.targetLevel,
    })),
  );
}

/**
 * Two domains, three clusters:
 *
 *   math/m1:  a (root) -> b
 *   cs/c1:    c needs b@2 ;  d needs a
 *   cs/c2:    e needs c and d ;  f (root), bridged to a
 */
export function fixtureGraph(): GraphData {
  return {
    domains: [
      { id: 'math', name: 'Mathematics', hue: 280, description: '' },
      { id: 'cs', name: 'Computer Science', hue: 240, description: '' },
    ],
    clusters: [
      { id: 'm1', domainId: 'math', name: 'M1', description: '' },
      { id: 'c1', domainId: 'cs', name: 'C1', description: '' },
      { id: 'c2', domainId: 'cs', name: 'C2', description: '' },
    ],
    topics: [
      topic('a', 'm1'),
      topic('b', 'm1'),
      topic('c', 'c1'),
      topic('d', 'c1'),
      topic('e', 'c2'),
      topic('f', 'c2'),
    ],
    edges: [
      ...prereqs('b', 'a'),
      ...prereqs('c', 'b@2'),
      ...prereqs('d', 'a'),
      ...prereqs('e', 'c', 'd'),
      { from: 'f', to: 'a', type: 'bridge' },
    ],
  };
}

export function mastery(levelsById: Record<string, MasteryLevel>, extra: Partial<Mastery> = {}): Map<string, Mastery> {
  return new Map(
    Object.entries(levelsById).map(([topicId, level]) => [
      topicId,
      { topicId, level, evidence: 'estimated', confidence: 0.5, fsrs: null, ...extra },
    ]),
  );
}

export function goal(id: string, targets: Record<string, Level>, priority = 1): Goal {
  return {
    id,
    title: `Goal ${id}`,
    targetTopics: Object.entries(targets).map(([topicId, level]) => ({ topicId, level })),
    deadline: null,
    priority,
    active: true,
  };
}

export function ctxFor(
  levelsById: Record<string, MasteryLevel>,
  overrides: Partial<LearnerState> = {},
  graph: GraphData = fixtureGraph(),
): Ctx {
  const state: LearnerState = {
    mastery: mastery(levelsById),
    goals: [],
    profile: {
      about: '',
      learningStyle: [],
      learnedPreferences: [],
      preferences: {},
      weights: { ...DEFAULT_WEIGHTS },
      timeMultipliers: {},
      dailyXpGoal: 45,
    },
    ...overrides,
  };
  return createContext(buildIndex(graph), state, NOW);
}
