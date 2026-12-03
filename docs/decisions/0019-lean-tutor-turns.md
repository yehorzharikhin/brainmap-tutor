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
  session block is mended or recorded minimally, never lost.
