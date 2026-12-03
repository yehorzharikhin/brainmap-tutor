# 0021. One tracker, team loops, scripted rituals

- Date: 2026-11-28
- Status: Accepted (revises 0007)

## Context
After the R1 review, item status still lived in two files (a suggestions
inbox and a roadmap), the two phase rituals were long skills that the main
session read and carried out by hand (measured at roughly 29% and 12% of a
week's usage), every request carried instructions and skill listings the
project does not use, and QA, design review and cleanup ran only when the
owner asked for them.

## Decision
- **One tracker.** Every item lives in one private file and moves through
  idea → planned (in a phase) → in progress → done → archived. The roadmap is
  a section of it; the status page is a summary of it. No other file holds
  status.
- **Rituals are a script first.** `scripts/phase.mjs` does the mechanical
  part without a model: `kickoff` prints what a session starts from in one
  call; `check` verifies (typecheck, tests, build, browser tests), measures
  usage, runs the cost check, compares sizes with the last checkpoint, lists
  open GitHub issues and says when cleanup is due; `record` counts the
  checkpoint. The skills shrink to a short list around it.
- **The team works in loops without the owner.** After a screen changes, the
  QA agent walks it as a new user and the design lead reviews its screenshots
  against the design rules; the main session fixes and re-runs, at most two
  rounds each. The maintainer runs every second checkpoint and when the size
  check flags growth; the product lead triages batches. The cost check is a
  script. Reviews run on the cheapest model that does the job.
- **The owner is asked only for big product calls.** In an unattended run the
  safer, reversible option is built and the question waits in the status page.
- **Small per-request context.** The project instructions file holds rules
  and pointers only (its size is checked); unused skills, plugins and
  connectors are switched off for the project in the owner's local settings.
- **Decisions are kept:** an ADR per architecture decision, a one-line why
  per product choice in the product description.

## Consequences
- A checkpoint costs one script run plus the records; its numbers are
  measured, not remembered.
- Loops add agent usage per screen; the round cap and the cheaper models
  bound it, and the cost check reports the agents' share.
- The script reads private records when they exist and still works for a
  contributor without them.
