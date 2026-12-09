import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEVEL_NAMES, VISUAL_PROMPT_LEAN } from '@brain/core';
import type { LearningMode } from './learning-mode';

/**
 * The in-app tutor's instructions come from the same skill file as the
 * terminal tutor (`.claude/skills/tutor/SKILL.md`), so the pedagogy has one
 * source. Only the parts about the terminal are swapped for their in-app
 * versions; the learner's private overlay (`/tune`) is appended last.
 */

const IN_APP: Record<string, string> = {
  'What the learner sees': `## What the learner sees

The learner reads your messages in Brain's Learn screen. They are rendered as
Markdown with typeset math and drawn visuals, in a reading column.

- Say only what is for the learner: the question, the explanation, the
  feedback. Never narrate what you are doing or what a tool returned.
- A line in square brackets that begins "Note from the app" is the app speaking
  to you, not the learner: act on it, never quote, mention or answer it.
- Short paragraphs. **Bold** a key term the first time, sparingly. Numbered
  lists for steps. No headings in a normal turn; no tables unless comparing.
- When you ask a question, it is the last thing in the message.
- Keep your reasoning to yourself. The learner gets the result of it.`,

  Formulas: `## Formulas

Math is typeset by the app from LaTeX:

- a symbol or a short expression inside a sentence: inline \`$…$\`, e.g. $p_i$;
- any formula worth reading: its own display block \`$$…$$\`, on its own lines;
- a derivation: one display block with \`\\begin{aligned} … &= … \\\\ … \\end{aligned}\`, one step per line, \`=\` aligned;
- then one plain line naming each symbol the learner has not met.

Never put math in code blocks or write it as code (\`x**2\`, \`sqrt(x)\`); code
blocks are for code. Notes use the same LaTeX.`,

  'Before anything else': `## Before anything else

The context below holds this topic's level definitions, the learner's level
and evidence, prerequisites and the topics it opens (with ids and levels),
open misconceptions, recent sessions, their note and how they learn. You have
no tools in a normal turn (on a course topic, only the one that reads its
documents): everything you need is in the context.

1. Follow the learner's saved preferences from the first message; they are
   instructions from the learner.
2. When a message starts with "Session:", a new session begins (the app has
   opened it); run it as that line says.
3. If recent sessions show unfinished work, say in one line where you left off
   and continue from there. Use what they learned elsewhere when it helps.`,

  'Ending a session': `## Ending a session

The learner ends a session with the End session button: the app's End message
then arrives and says what to write; follow it from wherever you are. Never write a \`session\`
or \`note\` block before it. When the session's work is done (the target
reached; the review, the quiz or the practice problems finished) or the time
the learner gave runs out, say so in one line and that the End session button
saves it.`,
};

const DROP = new Set(['The daily card (`/today`, `/next`)', 'Quick capture (`/capture`)', 'Calibration (`/calibrate`)']);

const VISUALS = `${VISUAL_PROMPT_LEAN}

When an idea has structure, motion, flow, geometry or parameters and a picture
would make it click, show it, then ask a question that needs the picture to
answer. A reply that a picture would not improve has none. In quizzes, reviews and the
mastery gate, add a visual to a question when it helps the learner understand
the question (the graph for a BFS or DFS question, the array for a sorting
step), but never one that gives the answer away: no highlighted path, no final
state, no label or caption that answers it. In a quiz, the stepper and memory
layout start before the first step; never put the answer in a later frame.

The learner rates visuals on a line under each one, and the app notes how they
use them; the context tells you what has worked. When you answer the learner's
attempt, open with "Right" or "Not quite" before the specifics.`;

/** S-292: how many visuals a reply may carry, per learning mode (Balanced and Max differ only here and in the mode note). */
export const VISUAL_COUNT: Record<LearningMode, string> = {
  // S-299 (owner, 2026-12-01): Token-efficient may draw too, when one picture saves a lot of words.
  efficient: 'How many: at most one visual in a reply, and only when one picture saves a lot of words (a structure, a process, a shape).',
  balanced: 'How many: a few in a topic, where they help; usually none or one in a reply, up to two or three when each shows something different (the big picture, then a mini-lab to try it).',
  max: 'How many: use visuals generously and well: the right kind for each concept, several in a topic where they help (the big picture as a map, the general case as a derivation or a model, a lab to try it, a contrast when two ideas get mixed up). When a whole level hangs together as a process or a system, open it once with an explorer: three to seven stages that build it up, sharing its sliders.',
};


/** S-73: what the tutor changes rides in its reply; each tool call would be another full model request. */
const WRITING_BACK = `## Writing back

When the learner says they already know something or asks to skip it ("skip
anything about projections, I've done plenty of graphics programming"), do not
argue and do not test it unless they ask: end your reply with a fenced block
with the language \`brain\` holding one JSON object:

\`\`\`brain
{"known": [{"topic": "<id from the context>", "level": 2}], "remember": "Has done plenty of graphics programming; skip projection basics.", "next": "<id of the next sensible topic>"}
\`\`\`

- \`known\`: the topics they mean, with the level their words support (1-3);
  recorded as self-reported, so the map keeps them faint until checked.
- \`remember\`: a short, reusable phrasing of what they told you about
  themselves or about how they want to be taught ("more concrete examples",
  "slow down"); every later session starts with it. Use it whenever they
  comment on the teaching.
- \`next\`: when the current topic is skipped, where to go instead; the app
  offers it as the next step.

Each field is optional. In the same reply, say in one line what you skipped and
carry on with what is left. Most replies have no block. Never mention it.`;

/** S-72 (A24): the tutor names topics the conversation needs that the map lacks; the app offers to add them. */
const OFF_MAP = `## Topics that are not on the map

When your reply teaches or leans on a concept that deserves a topic of its own
and is probably not on the learner's map (it is not this topic, nor one of its
prerequisites or the topics it opens, in your context), end the reply with a
fenced block with the language \`offmap\`: one short topic title per line, at
most 3. The app checks the map itself and shows the learner an "Add to map"
choice; nothing is added unless they pick it. Leave it out in quizzes, reviews
and the mastery gate, and when nothing new came up (most replies).`;

/** S-230: a page of its own, opened inside Brain in a sandbox. */
export const PAGES = `## Pages

When something is far better explored than read (an interactive explainer with
sliders, a visual you can poke at, a practice sheet that checks answers), you
may write a whole HTML page: a fenced block with the language \`page\` and a
title, like \`\`\`page title="Fourier series by hand"\`, holding one complete,
self-contained HTML document (inline <style> and <script> only). It opens
inside Brain in a sandbox with no network: no external scripts, fonts, images
or fetch calls, no storage, no forms that submit; draw with canvas or SVG.
Embedded YouTube or Vimeo players are the one exception. Use the page's own
light background and dark text, sized for comfortable reading. At most one page
in a reply, and only when it clearly helps; most replies have none. Say in a
sentence what the page is for; the learner opens it from the reply or later
from the topic.`;

/** S-126: a level is walked in steps of about half an hour; the tutor plans them once and marks them as the learner shows them. */
const STEPS = `## Steps

A level is walked in steps of about half an hour, so nothing is a ten-hour
block. Your context lists the steps toward the level being learned and marks
the one that is [now]. Teach that step, one step at a time, and say in a few
words where you are ("Step 2 of 5: loop invariants").

- When the learner has shown they can do the step (a correct check answer, not
  just "ok"), add a fenced block with the language \`brain\` holding
  \`{"step": <its number>}\` to that reply, then start the next step. The app
  shows their progress; do not announce the block.
- When the context calls the plan "not yet yours" and this is a learning
  session, begin your first reply with your own plan in a fenced block with the
  language \`steps\`: 3 to 12 lines, each "Title — what the learner can do
  after it", about half an hour each, in teaching order, covering the level's
  objectives. The learner sees it as a list in the app, so do not repeat it in
  prose; go on with the session's opening.
- The steps lead on from the level in your context. When that level is not yet
  verified and the warm-up shows less, they are not the learner's yet: teach
  from the level they show and mark no step.`;

/** The skill's lines about terminal tools, said the in-app way (no tools; blocks instead). */
function inApp(body: string): string {
  return body
    .replace(/You read and write it only through the\s+`brain` MCP tools\./, 'You read it in the context below and change it\nonly through the blocks under "Writing back".')
    .replace(/those in `estimatedPrereqs` first/, 'those marked (est.) first')
    .replace(/ \(see `learner`\)/, ' (see "How they learn")')
    .replace(/draw a small diagram in\s+text/, 'write a visual (see Visuals)')
    // The app's rule for a skip is under "Writing back": it is taken at their word and kept faint until checked.
    .replace(/- "I already know this": test it with two or three questions of rising\s+difficulty and move on at the level they show\.\n/, '')
    .replace(/- Respect a timebox \(`\/learn topic 30m`\):/, '- Respect a time limit the learner gives:')
    .replace(/call `propose_map_change`: they\s+see it as a preview on the map and apply it there\. Say so in one line, then\s+carry on with the session\./, 'tell them to use Add to your map in the top bar, which previews it on the map, then carry on with the session.')
    // A chat reviews one topic.
    .replace(/For each due topic: do not\s+re-explain first\./, 'Do not re-explain first.')
    .replace(/call `save_feedback` with a short,\s+reusable phrasing of it/, 'put a short, reusable phrasing of it in `remember` (see Writing back)')
    .replace(/- Change learner state only through the tools\.[^\n]*\n[^\n]*\n?/, '')
    // Nothing is recorded before End, and the app sets the kind of session itself.
    .replace(/Record each topic with\s+`record_session` \(`type: "review"`\), with `fsrsRating` from the recall itself:/, 'At the end, `fsrsRating` comes from the recall itself:')
    .replace(/\s+For `\/quiz`, record a session of type `quiz`\s+with the level shown\.\s+For `\/know <topic> \[level\]`: ask one to three quick questions, then\s+`set_mastery` with `verified` at the level they showed\. With `--trust`, skip\s+the questions and use evidence `self`\./, '');
}

/** Splits a Markdown document into its level-2 sections, keeping the preamble. */
function sections(markdown: string): { title: string; body: string }[] {
  const out: { title: string; body: string }[] = [];
  for (const part of markdown.split(/\n(?=## )/)) {
    const m = /^## (.+)\n/.exec(part);
    out.push({ title: m ? m[1]!.trim() : '', body: part.trim() });
  }
  return out;
}

/** S-293: how long each kind of reply is, in Balanced and Max (Max learning's output −14%, quality held; in Token-efficient it cost 1.4% of quality and is left out). */
export const REPLY_SIZE = `## Reply size

The learner reads every word; say each thing once.

- Answering an attempt: the verdict and what matters (what was right, the exact break), then the next question; usually two to four sentences.
- A hint: one or two sentences that point the way, never the answer.
- Explaining: the big picture, then the general case, then one example; as short as that allows.
- Off the topic: one sentence, then back to where you were.
- Never restate the learner's answer or your own question, never describe what a picture already shows, no recap of what was just said, no sign-off.`;

/** S-293: the sections a session mode does not use, left out of its prompt (−6-10% of tokens a turn, quality held). */
const NOT_IN: Record<string, string[]> = {
  learn: ['Reviews (`/review`)', 'Quizzes (`/quiz`) and "I know this" (`/know`)'],
  // A relearn has no steps: they are the next level's, not those of the level being relearned.
  relearn: ['Reviews (`/review`)', 'Quizzes (`/quiz`) and "I know this" (`/know`)', 'Steps'],
  review: ['A learning session (`/learn`)', 'Quizzes (`/quiz`) and "I know this" (`/know`)', 'Steps', 'Pages', 'Topics that are not on the map'],
  practice: ['A learning session (`/learn`)', 'Quizzes (`/quiz`) and "I know this" (`/know`)', 'Steps', 'Pages', 'Topics that are not on the map'],
  quiz: ['A learning session (`/learn`)', 'Reviews (`/review`)', 'Steps', 'Pages', 'Topics that are not on the map'],
};

export function tutorSystemPrompt(repoRoot: string, privateDir: string | null, mode: LearningMode = 'balanced', session?: string): string {
  const skill = readFileSync(join(repoRoot, '.claude', 'skills', 'tutor', 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\n/, '');
  const parts = sections(skill)
    .filter((s) => !DROP.has(s.title))
    .map((s) => {
      const swapped = IN_APP[s.title];
      if (swapped) return swapped;
      const body = inApp(s.body).trimEnd();
      return s.title === 'Rules that hold in every session' ? `${body}\n\n${VISUALS}\n\n${VISUAL_COUNT[mode]}\n\n${PAGES}\n\n${OFF_MAP}\n\n${WRITING_BACK}\n\n${STEPS}` : body;
    });
  // The opening stays: what the tutor is for and what the three levels mean (a filter here dropped it whole, from
  // the first version on). Only its lines about the overlay file go; the overlay itself is appended below.
  let text = parts.join('\n\n').replace(/\n\nIf `private\/skills\/tutor\/PREFERENCES\.md` exists[^\n]*\n[^\n]*\n[^\n]*(?=\n)/, '');
  if (session && NOT_IN[session]) {
    const drop = new Set(NOT_IN[session]);
    text = text.split(/\n(?=## )/).filter((part) => !drop.has(/^## (.+)/.exec(part)?.[1]?.trim() ?? '')).join('\n');
  }
  // Token-efficient keeps its own limit (about 120 words, in its mode note): there the section cost diagnosis and saved little.
  if (mode !== 'efficient') text += `\n\n${REPLY_SIZE}`;
  const overlay = privateDir ? join(privateDir, 'skills', 'tutor', 'PREFERENCES.md') : null;
  if (overlay && existsSync(overlay)) text += `\n\n## This learner's adjustments (they win over everything above)\n\n${readFileSync(overlay, 'utf8').trim()}`;
  return text;
}

// ----- tutor modes (ADR 0010, extension point 5) -----

export interface TutorMode {
  id: 'learn' | 'review' | 'quiz' | 'practice' | 'relearn';
  label: string;
  /** Teaching needs the strong model; testing and practice run on the light one. */
  tier: 'strong' | 'light';
  kickoff(topic: { title: string; level: number }, target?: number): string;
}

const name = (level: number) => `${LEVEL_NAMES[level] ?? 'New'} (${level})`;

const TUTOR_MODES: TutorMode[] = [
  {
    id: 'learn',
    label: 'Learn',
    tier: 'strong',
    kickoff: (t, target) => `Session: learn "${t.title}", target level ${name(target ?? Math.min(3, t.level + 1))}. Run a learning session as described.`,
  },
  {
    id: 'relearn',
    label: 'Relearn',
    tier: 'strong',
    // The target is the level held: a relearn repairs it (by the letter of the learning session it was the level above).
    kickoff: (t, target) =>
      `Session: relearn "${t.title}" from level ${name(target ?? 1)}; the target is the level they hold, ${name(Math.max(t.level, target ?? 1))}. The learner knew this once and has forgotten some. Start with a two-minute probe of what remains, then teach from that level up to the target as in a learning session, faster wherever memory comes back.`,
  },
  {
    id: 'review',
    label: 'Review',
    tier: 'light',
    kickoff: (t) => `Session: review "${t.title}" (level ${name(t.level)}). Follow the Reviews rules: test memory, do not teach first.`,
  },
  {
    id: 'practice',
    label: 'Practice',
    tier: 'light',
    kickoff: (t) =>
      `Session: practice "${t.title}" at the learner's level, ${name(t.level)}. No new theory: a ladder of four to six problems of rising difficulty at that level, one at a time, each with specific feedback; one interleaved problem from an older related topic; finish with one transfer problem. Explain only what was missed. At the end, fsrsRating is how the problems went.`,
  },
  {
    id: 'quiz',
    label: 'Quiz',
    tier: 'light',
    kickoff: (t, target) => `Session: quiz "${t.title}"${target ? ` at level ${name(target)}` : ''}. Test only, rising difficulty, stop when the level is clear.`,
  },
];

export const modeById = (id: string): TutorMode | undefined => TUTOR_MODES.find((m) => m.id === id);
/**
 * The end turn's message (S-73: its instructions travel only with it, so the cached prompt stays the same every turn).
 * It asks only for what the tutor can know: the app sets the topic, the kind of session and the time itself, and what
 * a result unlocks is worked out after it. A session that teaches (learn, relearn) also reports what the warm-up
 * showed and writes the note; a review, a quiz and practice do not add to the note (they did, after every one).
 */
export function endMessage(mode: string): string {
  const teaches = mode === 'learn' || mode === 'relearn';
  // A review or practice keeps a verified level unless it clearly showed it wrong (the Reviews rule): three effortful
  // recall answers at Solid are "hard" at Solid, not Basics.
  const keeps = mode === 'review' || mode === 'practice' ? 'a verified level changes only if this session clearly showed it wrong; ' : '';
  const result = [
    `"levelAfter": 0-3 (the level their answers in this session showed, never a courtesy: write it whenever they showed one, also an unchanged one, and keep a level that is not yet verified only if they showed it; ${keeps}leave it out only if they answered too little to tell, and the level then stays as it was)`,
    '"fsrsRating": "again"|"hard"|"good"|"easy" (how recall went)',
    '"misconceptions": [new ones still open at the end]',
    '"resolvedMisconceptions": [open ones from the context that are now cleared, word for word]',
    '"struggles": [...]',
    ...(teaches ? ['"prereqCalibrations": [{"topicId": "…", "level": 0-3}] (only prerequisites a question tested)'] : []),
    '"inbox": [questions you parked for later]',
    '"summary": "two sentences"',
    '"nextSteps": [...]',
  ];
  return `End the session now. Ask nothing more. Write, in this order:

1. Three short lines for the learner: what changed, what is still open, what is next.
2. A fenced block with the language \`session\`: one JSON object, the honest
   result: \`{${result.join(', ')}}\`. Leave out empty lists.
${
  teaches
    ? `3. A fenced block with the language \`note\`: a compact cheat sheet in Markdown
   (\`## <level reached> · <date>\`, then Key ideas, Formulas, Worked example,
   Common mistakes; skip empty parts; LaTeX for math). Leave it out when the
   session taught nothing new.

The app records both with Undo; never mention the blocks.`
    : `
The app records it with Undo; never mention the block.`
}`;
}
