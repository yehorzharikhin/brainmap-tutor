# 0022. The tutor tunes itself

- Date: 2026-11-28
- Status: Accepted (extends 0008 and 0019)

## Context
`/tune` was a terminal command that read feedback and proposed changes to
the tutor's instructions as a diff, one approval at a time. A learner in the
app never ran it, so feedback piled up without changing how they were taught.

## Decision
- **Automatic, in the app.** After five sessions with the learner's feedback
  (the existing trigger) the server makes one light request with what was
  said, what the tutor noticed and how the sessions went, next to the
  adjustments already in force, and gets back at most four changes: add,
  reword or retire.
- **Changes are the learner's preference list, not the shared prompt.** An
  adjustment is one more line on the list every session starts with, marked
  as the tutor's own. The shared tutor instructions (a tracked file, the same
  for every learner) are never edited by the app; `/tune` in a terminal
  remains for those.
- **Small steps apply themselves; big ones wait.** At most three small
  changes per run are applied at once. A change the model marks as big, a
  long one, a fourth one, or any change to a line in the learner's own words
  is kept as a proposal with Apply and Dismiss.
- **A log with Revert.** Every change is logged with its reason in the
  learner's profile (so it travels with backups and exports) and shown in
  Settings; Revert removes an added line, switches a retired one back on, or
  restores the old wording. A switch turns self-tuning off.
- It runs in the background after a session is recorded and never fails or
  delays that request; without a connected model or past the daily budget it
  simply waits for the next session.

## Consequences
- The learner sees the tutor change without doing anything, and can undo
  each step.
- A bad adjustment costs one click to revert; nothing the learner wrote is
  changed silently.
- One light request per five feedback sessions, counted in the usage ledger
  under `tune`.
