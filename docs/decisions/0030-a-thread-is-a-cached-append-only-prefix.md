# 0030. A tutor thread is a cached, append-only prefix

- Date: 2026-11-30
- Status: Accepted (amends S-73's history window; Phase 8, S-282)

## Context
The Phase 8 baseline (`server/eval/tutor`, six scripted sessions per learning
mode, two runs) showed where a tutor hour goes on Claude Code: cache writes
and output, not input. Every turn re-wrote 1-3k tokens because the history
was a sliding window of the last six messages inside one text, so no turn's
message was a prefix of the next; a thread summary (after 12k characters)
changed the system prompt and re-wrote all of it; and Claude Code thought at
its default effort although Brain asked for low, because the provider never
passed `--effort` (`alwaysThinkingEnabled: false` does not stop it): about
half of a reply's output was hidden thinking.

## Decision
**A thread's turn is the last turn plus the reply and the new message.**
`ChatRequest.thread` marks a tutor turn; the history is every message since the
last summary (no window), each rendered the same way it was sent, the app's
notes included (`meta.notes`), so the provider's cache matches the whole
previous turn. Claude Code gets the prompt as a file that is the same for every
topic (`THREAD_FRAME` added) and the message as stream-json blocks: the context,
the summary, each past message, the new one; the cache matches at block edges.
Codex and Cursor get the same parts as one text (OpenAI caches by token
prefix); the Anthropic and OpenAI API providers send the history as messages,
the summary after the context.

**Summaries come late and cheap.** `SUMMARIZE_AFTER` is 32k characters: a longer
history is read back at a tenth of the price, a summary re-writes everything
after the context. The summary runs on `models.cheap` (Haiku on Claude Code
and the Anthropic API) while the learner keeps the default light model.

**Claude Code gets the request's effort** (`--effort low` for tutor turns).

**Token-efficient leaves the visual format out of the prompt** (`lean`, a second
cached system prompt, about 1.2k tokens shorter, and no visual shapes in the
context); a message that asks for a picture brings the format and two shapes
as an app note.

## Consequences
- Measured per cut (`server/eval/tutor/results/`, `REPORT.md`): the prefix cut
  lowered API-equivalent $/h by 9-21% and cache writes by 20-50%; effort a
  further 25-27%; the lean prompt Token-efficient's total tokens/h by 24%.
  Quality stayed within the runs' noise or rose.
- Total tokens per hour (cache reads counted in full) can rise while cost
  falls: reads replace writes. The report shows total, uncached and budget
  tokens side by side.
- A new summary breaks the prefix once; the next turn re-caches. So did a
  learner's message over 1,500 characters, which was clipped in the history
  until 2026-12-08: the tutor lost an attached document after one turn. A
  learner's message now reads back exactly as it was sent; only the tutor's
  replies are compacted.
- An attached document is not conversation (2026-12-08). It does not bring a
  summary nearer and is not sent to be summarised; once its message is folded
  the document travels after the thread's context for the rest of that session
  (`foldedDocuments`), where later summaries leave it cached. Before, a large
  document made the thread fold on every turn, and the fold then lost it. A
  fold also has to take a quarter of the limit out of the history, or it does
  not run. A document is read whole only in the session it was attached in,
  and a chat carries at most `MAX_ATTACHED_CHARS` of their text, the newest
  first (`carriedDocuments`); any other is a line that names it and says its
  text is not sent again, so the tutor asks for it instead of guessing.
  Without that a sheet rode into every later session of the chat until a fold
  happened to take its message.
- The context is part of the prefix, so it changes only where the prefix is
  written again anyway: a session kickoff, a fresh start, another provider,
  and after an hour without a message (the cache is gone by then). An End turn
  clears it for the next turn. The tutor's replies in the history keep their
  last 500 characters when clipped: the question the learner answers next
  stood there.
- The tool list comes first in the prefix, so every turn of a thread offers the
  same tools, the end turn included (it dropped the course lookup until
  2026-12-08 and wrote the whole thread again). `server/test/token-budget.test.ts`
  checks the order itself: each turn of a session starts with the whole of the
  turn before it.
- Tried and reverted: check questions only for the held and next level and a
  shorter cluster list in the context (Max learning scored 3.75 with it). The
  final runs without it scored Max 3.64, and Max ranges 3.4-4.2 between runs,
  so the drop was most likely noise; it stays out, since it saved only 3%.
- The evals' learner and judge run without `--effort` (`ClaudeCodeOptions.effort:
  false`) so they stay what they were at the baseline.
