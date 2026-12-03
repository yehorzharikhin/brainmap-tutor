---
name: phase-checkpoint
description: End a build phase or sub-phase - one script verifies and measures, then records, handoff, STATUS.md and the report.
---

# Phase checkpoint

Private files are under `$BRAIN_PRIVATE_DIR` (default `./private`).

1. `node scripts/phase.mjs check` (typecheck, tests, build, browser tests,
   measured usage, the cost check, sizes, open GitHub issues, whether cleanup
   is due). Fix what fails. If install, update or data handling changed:
   `node scripts/smoke.mjs` after committing.
2. **Loops closed:** every screen the phase changed had its QA and design
   rounds (OPERATING_MODEL §4). At a phase end (not a sub-phase), one
   `qa-tester` new-user walk on a fresh clone.
3. **Polish pass** (only when the phase changed a screen; rules and commands
   in `docs/DESIGN_TOOLS.md`): Impeccable `critique` and `audit` on each
   changed screen in 2-3 themes, light and dark (Warm light, Warm dark, and
   one more the phase touched). Fix the real findings that are polish
   (spacing, contrast, alignment, states, accessibility, performance), re-shoot
   and commit. Anything that would change the look is not applied: it goes in
   the report under "Decisions needed" as options. The design is locked
   (`docs/DESIGN.md`).
4. **Cleanup** when the script says DUE: the `maintainer` agent (cleanup,
   codemap drift, a direction check); commit its safe fixes. Otherwise bring
   `docs/codemap/` up to date yourself from the phase's diff.
5. **Recording:** a short clip of each new feature
   (`SHOTS=<dir> node scripts/record.mjs …` on demo or scratch data, never the
   owner's) and light and dark stills.
6. **Records:** tracker states (done with commits; closed entries to Archive;
   each open GitHub issue as an Inbox entry with a comment on the issue);
   `PRODUCT.md` for what users can now do, each product choice with its
   one-line why; an ADR for each architecture decision.
7. **Handoff** in `PROGRESS.md` (at most 30 lines, under `## Last handoff`;
   the older one to `archive/PROGRESS_ARCHIVE.md`) and **STATUS.md** (now,
   next, "When you're back", usage, a 5-minute try-list, top risks).
8. `node scripts/phase.mjs record <phase>`; commit and push both repos;
   `node scripts/restart-brain.mjs` (the owner's Brain on 4747, latest code).

## Report

1. **What's new** (user-visible), 5-10 lines.
2. **Watch it** (clip paths) and **Try it in 5 minutes** (3-5 steps).
3. **Screenshots**, light and dark.
4. **Decisions needed:** options and a recommendation, or "none". After a
   polish pass: what it fixed in one line, then each look-changing finding
   with its options.
5. **Suggestions processed** (with GitHub issues).
6. **Usage:** the script's numbers, its flags, waste spotted.
7. **Top risks and one proposal.**
8. **Next:** the next phase, its model and effort, fresh session or not.

A light checkpoint (a sub-phase inside an unattended run): steps 1, 6, 7, 8
and one clip; the report goes into STATUS.md instead of the chat.
