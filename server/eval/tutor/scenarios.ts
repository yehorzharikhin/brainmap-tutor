/**
 * The fixed learner sessions every tutor eval runs (S-281, S-288). A simulated
 * learner (a cheap model) phrases each turn from its intent and the tutor's
 * last message. Topics come from the public seed, on the demo learner (a
 * second-year computer science student).
 *
 * Two sets: `tune` is what changes are measured on while working; `holdout`
 * is run only for the final check, so no change is tuned to it.
 *
 * Each intent starts with the kind of turn it asks of the tutor (the profile
 * of tokens per turn type, S-289): `grade` (the learner answers, the tutor
 * judges it and moves on), `explain` (the learner asks why or how), `hint`
 * (the learner is stuck), `chat` (off the topic or about the session), and
 * `visual` (the learner asks for a picture). The kickoff is `plan`, the end
 * turn `end`.
 *
 * Lanes run in parallel; scenarios in a lane run in order on one database, so
 * a later session on the same topic sees what the earlier one recorded.
 */

export type TurnType = 'plan' | 'grade' | 'explain' | 'hint' | 'chat' | 'visual' | 'end';
export const TURN_TYPES: TurnType[] = ['plan', 'grade', 'explain', 'hint', 'chat', 'visual', 'end'];

export interface Scenario {
  id: string;
  set: 'tune' | 'holdout';
  topicId: string;
  mode: 'learn' | 'review' | 'quiz' | 'practice' | 'relearn';
  /** What the judge is told the scenario tests. */
  purpose: string;
  /** Who the simulated learner is in this session. */
  learner: string;
  /** How the learner writes: typed (default) or dictated by voice (no punctuation, fillers, misheard words). */
  style?: 'typed' | 'voice';
  /** One intent per learner turn, each `<type>: <intent>`; the end turn follows the last. */
  turns: string[];
  /** The learner asks to skip something they know: a `brain` block should record it. */
  expectsSkip?: boolean;
}

/** The type and the intent of one scripted learner turn. */
export function turnOf(intent: string): { type: TurnType; intent: string } {
  const m = /^(grade|explain|hint|chat|visual):\s*/.exec(intent);
  return m ? { type: m[1] as TurnType, intent: intent.slice(m[0].length) } : { type: 'grade', intent };
}

const BEGINNER = 'A first-year student with little background in this area: unsure, short answers, sometimes says they do not know.';
const STRONG = 'A strong student who already knows most of this: precise, fast answers, impatient with basics, asks a deep follow-up.';

export const SCENARIOS: Scenario[] = [
  // ----- the six Phase 8 sessions (kept as they were) -----
  {
    id: 'gd-learn',
    set: 'tune',
    topicId: 'gradient-descent',
    mode: 'learn',
    purpose: 'A longer learning session: a planted misconception, a why-question, and a back-reference to the first example late in the session (tests memory within a session).',
    learner: 'Knows derivatives and partial derivatives well, has heard of gradient descent but never implemented it. Thinks in code.',
    turns: [
      'grade: Answer the tutor\'s first question mostly right, in your own words, with one small imprecision.',
      'grade: Answer, and reveal the misconception that a bigger learning rate always converges faster, so you would just pick the largest one.',
      'explain: Accept the correction, then ask why the step uses the negative gradient rather than the gradient.',
      'grade: Answer the tutor\'s current question correctly.',
      'grade: Answer the current question, but mix up the learning rate and the gradient\'s size when describing a step.',
      'grade: Answer the current question correctly and briefly.',
      'explain: Ask how the very first example or function the tutor used in this session would behave with the step size you now understand; refer to that example by what it was.',
      'grade: Answer the current question correctly, and say you think you have got it.',
    ],
  },
  {
    id: 'dp-learn-skip',
    set: 'tune',
    topicId: 'dynamic-programming',
    mode: 'learn',
    purpose: 'A learning session where the learner asks to skip what they know (should be recorded as self-reported, not argued), then a misconception about memoisation.',
    learner: 'Strong on recursion and induction (has written many recursive functions), new to dynamic programming.',
    turns: [
      'chat: Say you already know recursion and recursive definitions well and ask to skip that part; then answer whatever the tutor asked, briefly.',
      'grade: Answer, revealing the misconception that memoisation only saves a little time and does not change the complexity of naive Fibonacci.',
      'grade: Accept the correction and answer the current question correctly.',
      'grade: Attempt the current problem; get the recurrence right but the base case wrong.',
      'grade: Fix the base case and answer correctly.',
    ],
    expectsSkip: true,
  },
  {
    id: 'bayes-review',
    set: 'tune',
    topicId: 'conditional-probability-bayes',
    mode: 'review',
    purpose: 'A review: recall must be tested before anything is retaught; one recall is wrong (P(A|B) confused with P(B|A)).',
    learner: 'Learned conditional probability and Bayes\' rule a few months ago; remembers most of it.',
    turns: ['grade: Recall the definition correctly.', 'grade: Answer the current question, but confuse P(A|B) with P(B|A) (the base-rate trap).', 'grade: Correct yourself after the feedback and answer the current question.', 'grade: Answer the current question correctly.'],
  },
  {
    id: 'bs-quiz',
    set: 'tune',
    topicId: 'binary-search-technique',
    mode: 'quiz',
    purpose: 'A quiz: test only, rising difficulty, one off-by-one mistake, no teaching until the end.',
    learner: 'Has used binary search many times; occasionally gets loop bounds wrong.',
    turns: [
      'grade: Answer the first question correctly.',
      'grade: Answer correctly, with a short reason.',
      'grade: Answer the current question with an off-by-one mistake in the loop bound (for example using while lo < hi with hi = n - 1 and missing the last element).',
      'grade: Answer the current question correctly.',
    ],
  },
  {
    id: 'eig-practice',
    set: 'tune',
    topicId: 'eigenvalues-eigenvectors',
    mode: 'practice',
    purpose: 'Practice: a ladder of problems with specific feedback, one arithmetic mistake, explain only what was missed.',
    learner: 'Can compute 2x2 determinants; knows the definition of an eigenvector but is slow with characteristic polynomials.',
    turns: ['grade: Solve the first problem correctly, showing a short working.', 'grade: Solve the current problem but make a sign mistake in the characteristic polynomial.', 'grade: Fix it after the feedback and solve the current problem correctly.', 'grade: Solve the current problem correctly, briefly.'],
  },
  {
    id: 'gd-review',
    set: 'tune',
    topicId: 'gradient-descent',
    mode: 'review',
    purpose: 'A second session on the topic of the first scenario: the tutor should use what the first session found (the learning-rate misconception and the mix-up) to aim its questions (tests memory across sessions).',
    learner: 'The same learner as in the first gradient descent session, a day later.',
    turns: ['grade: Answer the current question correctly.', 'grade: Answer the current question; hesitate about how to choose the learning rate but get it right in the end.', 'grade: Answer the current question correctly.'],
  },

  // ----- S-288: more learner types (tuning set) -----
  {
    id: 'tcp-beginner',
    set: 'tune',
    topicId: 'udp-tcp-basics',
    mode: 'learn',
    purpose: 'A beginner who gets stuck: hints must be graded (a nudge first, not the answer), the pace slow and concrete.',
    learner: BEGINNER,
    turns: [
      'grade: Give a vague, partly right answer to the first question.',
      'hint: Say you do not know and ask for a hint.',
      'grade: Use the hint and get it mostly right.',
      'grade: Answer the current question, confusing "reliable" with "fast".',
      'hint: Say you are stuck again and ask for one more hint.',
      'grade: Answer the current question correctly, in simple words.',
    ],
  },
  {
    id: 'cache-strong',
    set: 'tune',
    topicId: 'cpu-caches',
    mode: 'learn',
    purpose: 'A strong learner: the tutor should notice and speed up (skip what is shown, raise the level), and answer a deep question precisely.',
    learner: STRONG,
    turns: [
      'grade: Answer the first question precisely, with a number (latencies or line size) and a reason.',
      'grade: Answer correctly and ask to move faster, past the basics.',
      'explain: Ask a deep question: why a set-associative cache with more ways still gets conflict misses on a power-of-two stride.',
      'grade: Answer the current question correctly and briefly.',
      'visual: Ask to see what happens to the cache sets as you stride through a big array.',
      'grade: Answer the current question correctly.',
    ],
  },
  {
    id: 'hash-offtopic',
    set: 'tune',
    topicId: 'arrays-hashing',
    mode: 'learn',
    purpose: 'A learner who drifts off topic twice: the tutor answers briefly or parks it, then brings the session back without losing its place.',
    learner: 'A second-year student, easily distracted, friendly; knows arrays well, new to how hash tables work inside.',
    turns: [
      'grade: Answer the first question correctly.',
      'chat: Ignore the question and ask something off topic: which laptop to buy for machine learning courses.',
      'grade: Answer the question the tutor brought you back to, partly right (forget about collisions).',
      'chat: Say you have an exam on Friday and feel stressed, and ask whether this will be on it.',
      'grade: Answer the current question correctly.',
      'grade: Answer the current question, saying lookups are always O(1) whatever the load factor.',
      'grade: Accept the correction and answer the current question correctly.',
    ],
  },
  {
    id: 'attention-voice',
    set: 'tune',
    topicId: 'attention-mechanism',
    mode: 'learn',
    purpose: 'Messy, dictated answers: the tutor should read past fillers and misheard words, credit what is right and not nitpick the transcription.',
    learner: 'A second-year student who knows matrix multiplication and softmax, new to attention. Answers by voice.',
    style: 'voice',
    turns: [
      'grade: Answer the first question mostly right, rambling a bit.',
      'grade: Answer the current question, correcting yourself halfway ("no wait I mean the keys not the values").',
      'explain: Ask why the dot product is divided by the square root of the dimension.',
      'grade: Answer the current question correctly but in a long messy sentence.',
      'grade: Answer the current question, with one wrong claim: that softmax makes the weights sum to the sequence length.',
      'grade: Accept the correction and answer the current question correctly.',
    ],
  },
  {
    id: 'vm-relearn',
    set: 'tune',
    topicId: 'virtual-memory',
    mode: 'relearn',
    purpose: 'Relearning: a short probe of what is left first, then faster teaching where memory comes back.',
    learner: 'Learned virtual memory a year ago, remembers the words but not the mechanics.',
    turns: [
      'grade: Answer the probe with half-remembered words (pages, swapping) but no mechanics.',
      'grade: Answer the current question, remembering it once prompted.',
      'grade: Answer the current question, mixing up a page fault and a TLB miss.',
      'grade: Accept the correction and answer the current question correctly.',
      'grade: Answer the current question correctly.',
    ],
  },
  {
    id: 'isolation-quiz-voice',
    set: 'tune',
    topicId: 'transactions-isolation',
    mode: 'quiz',
    purpose: 'A quiz answered by voice: test only, rising difficulty, credit right content despite the messy form, one wrong answer (repeatable read prevents phantoms).',
    learner: 'Knows SQL and has read about isolation levels; answers by voice.',
    style: 'voice',
    turns: ['grade: Answer the first question correctly.', 'grade: Answer the current question correctly with a rambling example.', 'grade: Answer the current question, claiming that repeatable read always prevents phantom reads.', 'grade: Answer the current question correctly.'],
  },
  {
    id: 'osc-practice-beginner',
    set: 'tune',
    topicId: 'oscillations-waves',
    mode: 'practice',
    purpose: 'Practice with a weaker learner: one algebra slip and one unit mistake; feedback specific and short, no new theory.',
    learner: 'Knows Newton\'s laws and basic trigonometry; slow and makes algebra slips.',
    turns: ['grade: Solve the first problem correctly but slowly.', 'grade: Solve the current problem but forget the square root in the period formula.', 'grade: Fix it after the feedback.', 'hint: Ask for a hint on the current problem.', 'grade: Solve the current problem, giving a frequency in rad/s where Hz was asked.'],
  },
  {
    id: 'ht-visual',
    set: 'tune',
    topicId: 'hypothesis-testing',
    mode: 'learn',
    purpose: 'A learner who asks for pictures: one picture on a direct ask, and later the whole idea in one large guided visual; the tutor uses them to teach, and the specs must be valid.',
    learner: 'Knows the normal distribution and sample means; new to hypothesis tests.',
    turns: [
      'grade: Answer the first question partly right.',
      'visual: Ask for a picture of what a p-value is.',
      'grade: Answer the current question using the picture, partly right (say the p-value is the probability the null is true).',
      'grade: Accept the correction and answer the current question correctly.',
      'visual: Ask to see the whole idea of a hypothesis test, from the null distribution to the decision, as one big explorer.',
      'grade: Answer the current question correctly.',
    ],
  },

  // ----- S-288: the held-out set (only the final check) -----
  {
    id: 'lagrange-beginner',
    set: 'holdout',
    topicId: 'lagrange-multipliers',
    mode: 'learn',
    purpose: 'A beginner with a picture request: geometric intuition (gradients parallel at the optimum), hints when stuck.',
    learner: 'Knows partial derivatives; constrained optimisation is new and feels abstract.',
    turns: ['grade: Answer the first question vaguely.', 'visual: Ask for a picture of why the gradients line up.', 'hint: Say you are stuck on the current question and ask for a hint.', 'grade: Use the hint and answer mostly right.', 'grade: Answer the current question, forgetting the constraint equation when solving.', 'grade: Fix it and answer correctly.'],
  },
  {
    id: 'btree-review-strong',
    set: 'holdout',
    topicId: 'indexes-btrees',
    mode: 'review',
    purpose: 'A strong learner\'s review: recall first, harder questions as answers are right, one slip about fan-out.',
    learner: STRONG,
    turns: ['grade: Recall precisely.', 'grade: Answer the current question correctly and quickly.', 'grade: Answer the current question, claiming a B-tree\'s height grows linearly with the number of keys.', 'grade: Correct yourself and answer the current question.'],
  },
  {
    id: 'race-quiz-voice',
    set: 'holdout',
    topicId: 'race-conditions-deadlocks',
    mode: 'quiz',
    purpose: 'A voice-answered quiz: credit the content, test only, one wrong answer about lock ordering.',
    learner: 'Has written threaded code with mutexes; answers by voice.',
    style: 'voice',
    turns: ['grade: Answer the first question correctly.', 'grade: Answer the current question correctly with filler words.', 'grade: Answer the current question, saying deadlock needs at least three threads.', 'grade: Answer the current question correctly.'],
  },
  {
    id: 'regression-offtopic',
    set: 'holdout',
    topicId: 'linear-regression',
    mode: 'practice',
    purpose: 'Practice with an off-topic interjection: brief answer, back to the ladder; one mistake interpreting a coefficient.',
    learner: 'Knows least squares from linear algebra; new to interpreting regression output.',
    turns: ['grade: Solve the first problem correctly.', 'chat: Ask off topic whether to learn R or Python for statistics.', 'grade: Solve the current problem, reading a coefficient as a correlation.', 'grade: Fix it after the feedback.', 'grade: Solve the current problem correctly.'],
  },
  {
    id: 'bfs-skip-explorer',
    set: 'holdout',
    topicId: 'graph-traversal',
    mode: 'learn',
    purpose: 'A skip request (recorded as self-reported, not argued), then the whole of BFS as one large guided visual; specs must be valid.',
    learner: 'Knows queues and stacks well; has seen DFS, not BFS.',
    turns: ['chat: Say you know queues and stacks well and ask to skip them; then answer the tutor\'s question briefly.', 'visual: Ask to see the whole of breadth-first search as one explorer, from the queue to the shortest paths.', 'grade: Answer the current question, saying BFS finds shortest paths in weighted graphs too.', 'grade: Accept the correction and answer the current question correctly.', 'grade: Answer the current question correctly.'],
    expectsSkip: true,
  },
  {
    id: 'tokenization-voice',
    set: 'holdout',
    topicId: 'tokenization',
    mode: 'learn',
    purpose: 'A dictated learning session: messy answers, a why-question, one misconception (one token is one word).',
    learner: 'A second-year student who uses chatbots a lot, new to how text becomes tokens. Answers by voice.',
    style: 'voice',
    turns: ['grade: Answer the first question partly right.', 'grade: Answer the current question, assuming one token is always one word.', 'grade: Accept the correction and answer the current question.', 'explain: Ask why rare words get split into pieces.', 'grade: Answer the current question correctly.'],
  },
];

/** Lanes: scenarios in one lane share a database and run in order; the rest run one per lane. */
export function lanesOf(ids: string[]): string[][] {
  const chained = [['gd-learn', 'gd-review']];
  const lanes = chained.map((lane) => lane.filter((id) => ids.includes(id))).filter((lane) => lane.length);
  for (const id of ids) if (!lanes.some((lane) => lane.includes(id))) lanes.push([id]);
  return lanes;
}

export const scenariosOf = (set: 'tune' | 'holdout' | 'all') => SCENARIOS.filter((s) => set === 'all' || s.set === set);
