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
- Tools run silently; the app shows a quiet line for each. Group them: what you
  need to read at the start, what you write at the end.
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
blocks are for code. In notes saved with \`save_note\`, use the same LaTeX.`,

  'Before anything else': `## Before anything else

The context below holds this topic's level definitions, the learner's level
and evidence, prerequisites and the topics it opens (with ids and levels),
past misconceptions, recent sessions, notes and how they learn. You have no
tools in a normal turn: everything you need is in the context, and what you
change goes in the blocks described under "Writing back".

1. Follow the learner's saved preferences from the first message; they are
   instructions from the learner.
2. When a message starts with "Session:", a new session begins (the app has
   opened it); run it as that line says.
3. If recent sessions show unfinished work, say in one line where you left off
   and continue from there. Use what they learned elsewhere when it helps.`,

  'Ending a session': `## Ending a session

End when the target is reached or the timebox runs out: then write what the
app's End message asks for (below). When the learner presses End, that message
arrives on its own; follow it from wherever you are.`,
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
  prose; go straight on to the first step.
- In reviews, quizzes and practice there are no steps to mark.

A line in square brackets that begins "Note from the app" is the app speaking
to you, not the learner: act on it, never quote it, mention it or answer it.`;

/** The skill's lines about terminal tools, said the in-app way (no tools; blocks instead). */
function inApp(body: string): string {
  return body
    .replace(/through the\s+`brain` MCP tools/, 'through the blocks under "Writing back"')
    .replace(/use the `visualize` skill if\s+it is available; otherwise a small\s+diagram in text/, 'write a visual (see Visuals)')
    .replace(/- Park tangents with `add_inbox` and return to the thread\./, '- Park tangents in one line ("worth a look later: …") and return to the thread.')
    .replace(/call `propose_map_change`: they\s+see it as a preview on the Atlas and apply it there\. Say so in one line, then\s+carry on with the session\./, 'tell them to use Add to map (key A), which previews it on the Atlas, then carry on with the session.')
    .replace(/call `save_feedback` with a short,\s+reusable phrasing of it/, 'put a short, reusable phrasing of it in `remember` (see Writing back)')
    .replace(/- Change learner state only through the tools\.[^\n]*\n[^\n]*\n?/, '')
    .replace(/`record_session` \(`type: "review"`\)/, 'the `session` block (`type: "review"`)')
    .replace(/For `\/quiz`, record a session of type `quiz`/, 'In a quiz, record a session of type `quiz`')
    .replace(/`set_mastery` with `verified` at the level they showed/, 'record the level they showed in the `session` block')
    .replace(/With `--trust`, skip\s+the questions and use evidence `self`\./, '');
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
  relearn: ['Reviews (`/review`)', 'Quizzes (`/quiz`) and "I know this" (`/know`)'],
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
      const body = inApp(s.body);
      return s.title === 'Rules that hold in every session' ? `${body}\n\n${VISUALS}\n\n${VISUAL_COUNT[mode]}\n\n${PAGES}\n\n${OFF_MAP}\n\n${WRITING_BACK}\n\n${STEPS}` : body;
    })
    .filter((body) => !/^If `private\/skills\/tutor\/PREFERENCES\.md` exists/m.test(body));
  let text = parts.join('\n\n').replace(/\nIf `private\/skills\/tutor\/PREFERENCES\.md` exists[^\n]*\n[^\n]*\n[^\n]*\n/, '\n');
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
    kickoff: (t, target) =>
      `Session: relearn "${t.title}" from level ${name(target ?? 1)}. The learner knew this once and has forgotten some. Start with a two-minute probe of what remains, then teach from that level up as in a learning session, faster wherever memory comes back. Record type learn with the level they show at the gate.`,
  },
  {
    id: 'review',
    label: 'Review',
    tier: 'light',
    kickoff: (t) => `Session: review "${t.title}" (level ${name(t.level)}). Follow the Reviews rules: test memory, do not teach first. Record type review.`,
  },
  {
    id: 'practice',
    label: 'Practice',
    tier: 'light',
    kickoff: (t) =>
      `Session: practice "${t.title}" at the learner's level, ${name(t.level)}. No new theory: a ladder of four to six problems of rising difficulty at that level, one at a time, each with specific feedback; one interleaved problem from an older related topic; finish with one transfer problem. Explain only what was missed. Record type review, with fsrsRating from how the problems went and levelAfter the level shown.`,
  },
  {
    id: 'quiz',
    label: 'Quiz',
    tier: 'light',
    kickoff: (t, target) => `Session: quiz "${t.title}"${target ? ` at level ${name(target)}` : ''}. Test only, rising difficulty, stop when the level is clear. Record type quiz.`,
  },
];

export const modeById = (id: string): TutorMode | undefined => TUTOR_MODES.find((m) => m.id === id);
/** The end turn's message (S-73: its instructions travel only with it, so the cached prompt stays the same every turn). */
export const END_MESSAGE = `End the session now. Ask nothing more. Write, in this order:

1. Three short lines for the learner: what changed, what unlocked, what is next.
2. A fenced block with the language \`session\`: one JSON object, the honest
   result: \`{"topicId": "…", "type": "learn"|"review"|"quiz", "minutes": n,
   "levelAfter": 0-3 (the level actually shown, never a courtesy),
   "fsrsRating": "again"|"hard"|"good"|"easy", "misconceptions": [...],
   "resolvedMisconceptions": [...], "struggles": [...], "styleNotes": [...],
   "summary": "two sentences", "nextSteps": [...]}\`. Use the topic id from the
   context. Leave out empty lists.
3. A fenced block with the language \`note\`: a compact cheat sheet in Markdown
   (\`## <Level name> · <date>\`, then Key ideas, Formulas, Worked example,
   Common mistakes; skip empty parts; LaTeX for math). Leave it out when the
   session taught nothing new.

The app records both with Undo; never mention the blocks.`;
