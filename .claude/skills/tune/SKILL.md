---
name: tune
description: Propose concrete improvements to the tutor skill from accumulated feedback, ratings and session outcomes, as a reviewable diff. Load it for /tune.
---

# Tune

In the app the tutor tunes itself (ADR 0022): small adjustments to one
learner's preference list, logged in Settings with Revert. This skill is for
what that cannot do: changes to the shared tutor instructions, proposed as a
diff and approved one by one.

Turns what the learner said and how sessions went into better instructions.
Nothing changes without the learner's yes, change by change.

## Where changes go

- **Personal** (this learner's taste: pace, examples, tone, what to skip):
  `private/skills/tutor/PREFERENCES.md`. Create it if missing, with a short
  heading and one bullet per preference. The tutor skill reads it first.
- **Generic** (would help any learner: a missing step, an unclear rule, a
  repeated failure of the method): `.claude/skills/tutor/SKILL.md`. This file
  is public. It must never contain personal details, names, employers, goals
  or anything from `private/`.
- When unsure, it is personal.

## Steps

1. Call `get_tuning_data`. Read `private/skills/tutor/PREFERENCES.md` and
   `.claude/skills/tutor/SKILL.md`. Read `private/TUNING_LOG.md` if it exists,
   so you do not propose something already rejected.
2. Look for patterns, not single remarks: the same complaint twice, a style
   note that keeps recurring, struggles that cluster (always at the gate, always
   with abstract definitions), sessions that end below their target level, or
   learner remarks after a session.
3. Propose at most five changes. For each, show:
   - the file,
   - a unified diff of the exact lines,
   - one line on why, citing the evidence (dates or counts).
4. Ask about each change separately: apply, edit, or reject. Apply only what is
   approved, exactly as approved. A rejected change leaves no trace in the
   skill files.
5. Append to `private/TUNING_LOG.md` one row per proposal:
   `| date | file | change | why | approved/edited/rejected |`
   (create the file with that header if missing). Leave a last column, "effect
   noticed later", empty.
6. Commit: approved generic changes in the main repository
   (`chore(tutor): <what changed>`); the overlay and the log in `private/`
   (`docs: tuning <date>`). Run the privacy check before the public commit:
   `scripts/check-personal-markers.sh --staged`.
7. Call `mark_tuned`. Summarise in two lines.

If there are fewer than five sessions with feedback, say so, show what is
there, and stop without proposing anything.
