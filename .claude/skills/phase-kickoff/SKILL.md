---
name: phase-kickoff
description: Start a build phase or sub-phase - one script prints what to read, then a short brief and the plan.
---

# Phase kickoff

0. **Form feedback first** (also before any feature outside a phase):
   `node scripts/feedback.mjs pull`, then read the entries marked `new` in
   `private/feedback/INBOX.md`. Note in the brief any that touch the work at
   hand; add the rest to `private/TRACKER.md` as ideas (`Source: form
   feedback`, with the entry's date); then `node scripts/feedback.mjs triaged`.
   The form itself is for real users: never submit to it or open it.
1. `node scripts/phase.mjs kickoff <phase>`: status, the phases, the phase's
   tracker items and the last handoff in one call. Then only the codemap files
   (`docs/codemap/`) for the packages the phase touches. Nothing else up front.
2. More than about two hours of build or more than three areas: split into
   sub-phases, each with its own checkpoint.
3. Write the brief at the top of `private/PROGRESS.md` (5-8 lines: goal, items,
   out of scope, done when, model) with `**Started:** <ISO time, UTC>`; set the
   phase and its items to `in progress` in `private/TRACKER.md`.
   **If any item changes a screen**, the brief's items and the plan end with
   "Impeccable polish pass at the end" (run at the checkpoint, polish only:
   `docs/DESIGN_TOOLS.md`). No need to ask.
4. Build. Commit after each working step. Decisions and loops:
   `docs/OPERATING_MODEL.md` §2 and §4.
