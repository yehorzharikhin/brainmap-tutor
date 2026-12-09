# 0019. Lean tutor turns: one request, writes in reply blocks

- Date: 2026-11-28
- Status: Accepted (amends 0008 and 0011 for the in-app tutor; the terminal tutor keeps the MCP tools)

## Context
In the first user test one tutor message cost about 83k tokens and three
short ones about 130k. Measured: every in-app turn re-read a base of ~13k
tokens (prompt ~4.7k, 20 tool definitions ~4.8k, context ~1k, Claude Code
and the folder's CLAUDE.md ~2k) once per model request, and a turn made
several requests (start_session, update_topic, get_topic_context...), on a
Claude Code transcript that grew with every tool result and visual, with
thinking on Opus adding 2-3k output tokens.

## Decision
- **A normal turn is one model request without tools.** The app opens the
  session itself. What the tutor changes rides at the end of its reply in
  small fenced blocks (core `replyblocks.ts`): `brain` (topics the learner
  says they know, a lasting preference, the next topic), and on the end turn
  `session` and `note`. The server applies them through the same tool
  definitions as before (validation, one Undo each, live updates). A course
  topic keeps one lookup tool (its materials).
- **Brain keeps the conversation.** Claude Code runs stateless (no resume,
  no session files) from an empty temp folder, with the prompt as a file, no
  setting sources (none of the learner's effort, hooks or plugins), no
  thinking. Each turn passes the last six messages, with visuals named
  rather than repeated, and a summary of older ones.
- **Compact, stable context.** The topic context is written as short lines
  with ids (levels and checks, prerequisites, what it opens, its cluster),
  the visuals prompt keeps the list of kinds and the rules while the JSON
  shapes of the three kinds that suit the topic travel in the context (the
  shape of a kind that failed comes with the next turn's note), and the end
  instructions travel with the End message, so the cached prefix never
  changes within a thread.
- **Sonnet teaches by default** on the subscription; Opus stays a choice.

## Consequences
- Same three-turn session: 43.1k, 22.3k, 47.3k tokens before; about 7-8k
  after, of which 1.5-2.2k new (the rest a cached prefix); replies in 4-8 s
  instead of 10-28 s; "skip what I know" is one fast reply with Undo.
- The in-app tutor no longer fills in draft level definitions or proposes
  map changes by tool; the learner uses Add to map, and the tutor points to it.
- The blocks are a reply convention any model can follow; a malformed
  session block is mended where it can be (amended below).

## Amended 2026-12-08: what the End turn records
- **Only the End turn records a session, once.** A `session` or `note` block
  in any other reply is ignored (a model that wrote one early closed the
  session in the middle of it, and End then recorded a second one). End on a
  session that is already saved, or in a chat that holds none, is refused.
- **The app decides what it knows.** The kind of session comes from the
  thread's mode, the topic and the time from the session itself (minutes the
  tutor names are dropped); the End message (`endMessage(mode)`) asks the
  tutor only for what it can judge. A note is asked for after learn and
  relearn sessions, and saved when the learner took part; a review, a quiz
  and practice add nothing to the note.
- **A session that showed nothing changes no level.** When the learner sent
  nothing in the session, only its write-up is kept (the summary, the next
  steps). When they answered and the result names no level, a rating moves
  the memory card of a level that is already verified and nothing else. Both
  are recorded as `untested`: the level, how it is known and (but for that
  rating) the memory card stay as they were, and the session is stored
  without a level. Before, End on an untouched session stamped the estimated
  level as verified, and verified levels lift prerequisites; a rating alone
  did the same.
- **A result that cannot be read is not recorded.** JSON written with LaTeX's
  single backslashes is mended first. If the learner answered and the block
  is still missing or unreadable, nothing is written, the reply says so and
  End stays available. It used to be recorded as an empty result, which
  could not be told from a session that showed nothing.
- **A stopped session can still be ended** (a stop: amended below). A session closed without a result
  (a stop, half an hour of silence, another topic's session starting) is
  taken up again when the learner goes on in its chat or presses End there
  (`Tutor.resumeSession`), when no other session begun in the last six hours
  is open: the result lands on the session they were in, with its measured
  time (with another one open, End saves a line of its own). End used to disappear with the open session, and the
  conversation's work with it.
- **A relearn has no steps.** Steps lead to the next level; a relearn repairs
  the level already held, so its prompt, context and notes carry none and its
  replies tick none.
- **The context is read again** when a session ends, on a fresh start and
  after an hour without a message (0030 has the cache side); it used to stay
  as it was built at the first kickoff, so a second session read the level
  from before the first.

## Amended 2026-12-09: a later day, a stop, an Undo, a chat with no session
- **A pause is taken up; a stop is final** (the owner's call). A session the
  app closed after half an hour of silence is still taken up again by the next
  message or by End, within the six hours a session is shown. The stop button
  ends it for good: the row is marked `stopped`, its chat gets a "Stopped, not
  saved" line, End is no longer offered and a walk's Next topic leaves it. The
  button promised "without saving", and Next topic then saved it.
- **Going on after six hours begins a new session.** A message in a chat whose
  session began longer ago starts a session of the chat's kind, so the time
  spent counts toward today; End alone begins nothing. The result used to land
  on a line of 0 minutes, and the day and the streak got nothing.
- **Undo of a result keeps the time studied** (the owner's call). It takes
  back the level and the write-up; the session goes back to closed without a
  result, its minutes kept, and End saves it again. Undo used to delete the
  session with its minutes and left the chat "already saved" for good.
- **Brain closes the sessions it stopped under** at its next start, with the
  time they counted, and the session beats from the start of each turn.
- **A chat with no session is plain talk.** Never started, started fresh or
  stopped: the tutor is told once that no session is open, its context has no
  steps, and no plan or step mark from its replies is applied; after a saved
  End no step moves either.
- **A document attached just before a session rides into it** (the owner's
  call): the session reads the documents attached since the topic's last
  session ended (End, a stop or a fresh start), within the usual limit.
