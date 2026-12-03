# Operating model

How the owner and Claude Code build Brain together. The owner acts as CEO;
Claude Code is the team and works in loops without him. Why:
[ADR 0007](decisions/0007-operating-model.md) and
[ADR 0021](decisions/0021-one-tracker-and-team-loops.md).

## 1. Roles (each with a trigger)

| Role | Owns | Runs as | Model | Trigger |
|---|---|---|---|---|
| Engineering lead | Architecture, code, the phase's build; calls the other roles | The main session | The session's model, high effort for builds | Every phase |
| QA tester | Walks a feature as a first-time user, reports friction with screenshots | `qa-tester` agent | Haiku | After every feature or screen change (loop, §4); a full new-user walk at a phase end |
| Design lead | `docs/DESIGN.md`; critique of every UI change; options for a decision the owner must make | `design-lead` agent | Sonnet for reviews; the agent's own model for options rounds and the final pass | Every UI change (loop, §4); a visible decision for the owner; Phase 7 |
| Maintainer | Dead code, unused styles and dependencies, stale docs and codemap, test gaps, a direction check | `maintainer` agent | Sonnet | Every second checkpoint (the script counts); a package growing by a quarter or a file passing 900 lines |
| Product lead | Triage of new items, scope cuts | `product-lead` agent | Sonnet | An ideas batch; more than five new entries or issues; usage or a deadline at risk |
| Cost check | Measured usage and waste flags | `node scripts/phase.mjs cost` (a script, no model) | — | Every checkpoint |

At most 3 background agents at once. A role or ritual without a trigger is
removed.

## 2. Decision policy

- **Ask the owner** only when a choice strongly changes what the product does
  for users, its scope or deadline, its overall look, or anything public or
  irreversible: 2-3 options with a recommendation, batched.
- **Decide yourself** everything else and record it: an architecture choice as
  an ADR, a product choice as a one-line why in `PRODUCT.md`, a small one in
  the handoff.
- **Unattended runs** (the owner is away): never stop to ask. Take the safer,
  reversible option, record it, and put what truly needs the owner under
  "When you're back" at the top of `STATUS.md` with options and a
  recommendation; stub around it and continue. A repeated failure is noted and
  left for later, not looped on.
- **Stops:** at the end of a phase or sub-phase, unless the owner asked for a
  run across sub-phases; then a light checkpoint at each and no stop.

## 3. One record per change

| File | Holds |
|---|---|
| `TRACKER.md` (private) | Every item and its state: idea → planned (phase) → in progress → done → archived; the phases; the inbox. The only place status lives |
| `STATUS.md` (private) | A short summary of the tracker for the owner: now, next, when you're back, usage, a 5-minute try-list, top risks |
| `PRODUCT.md` (private) | What Brain does today, by area, each product choice with its one-line why |
| `PROGRESS.md` (private) | The current brief and the last handoff (older: `archive/PROGRESS_ARCHIVE.md`) |
| `docs/decisions/` | One ADR per architecture decision |
| `docs/codemap/` | What the code is and where, kept in the same commits as the code |

**How an idea ships:** the owner (`/suggest`, chat, a batch), a tester
(GitHub issue) or a user (Send feedback → the form → `node scripts/feedback.mjs
pull` → `private/feedback/INBOX.md`, read at every kickoff) → the tracker's Inbox → triage (type, "done when", smallest
version, phase) → built with its loops → checkpoint → `PRODUCT.md` updated,
state set, archived.

## 4. Loops (run by the main session, without the owner)

- **QA loop**, after every feature or screen change: start a demo or scratch
  server, give `qa-tester` the screen, what changed and the port; it walks it
  as a new user and returns ranked friction with screenshots. Fix, re-test.
  **At most 2 rounds** per screen; what is left becomes a tracker entry.
- **Design loop**, for every UI change: light and dark screenshots to
  `design-lead` (review mode) with the change in one line; it checks them
  against `docs/DESIGN.md` §2, §4 and the tokens and returns must-fix and
  nice-to-have points. Fix the must-fix ones, re-shoot. **At most 2 rounds.**
  One agent call may cover several screens of the same sub-phase.
- **User's-eye gate** (S-171), before any UI change is accepted, by the main
  session and the design lead: would this annoy or confuse someone? Is it
  logical and consistent with the rest? Simple and uncluttered (minimal text,
  icons over words)? Pleasant in both themes? A "no" is a must-fix; iterate
  with screenshots until all four are yes. Only big look calls go to the
  owner.
- **Polish pass** (ADR 0033), at the checkpoint of a phase that changed a
  screen: Impeccable `critique` and `audit` on each changed screen in 2-3
  themes; polish findings fixed, look-changing ones to the owner as options
  (`docs/DESIGN_TOOLS.md`). Its detector runs in `pnpm check:ci`.
- **Cleanup and direction check:** the checkpoint script says when it is due;
  the maintainer runs then, and also when the size check flags growth.
- **Triage:** the product lead sorts a batch; the main session writes the
  entries.
- **The tutor tunes itself** in the app ([ADR 0022](decisions/0022-the-tutor-tunes-itself.md));
  the `/tune` skill is only for changes to the shared tutor instructions.

## 5. Rituals and report

- **Kickoff** (skill `phase-kickoff`): one script call, the codemap, a short
  brief with the start time.
- **Checkpoint** (skill `phase-checkpoint`): `node scripts/phase.mjs check`
  does the mechanical part (verify, usage, cost, sizes, issues, cleanup due);
  the session writes records, handoff and STATUS.md.
- **The owner's Brain** (port 4747) is restarted with
  `node scripts/restart-brain.mjs` at every checkpoint and whenever server
  code changed, so he always tests the latest. The script finds the process
  by its port and checks it serves this checkout; nothing is stopped by name.
  One Brain server at a time beside it (a demo or a test server), and
  browsers are closed after a walk.
- **Tests while working:** none after each small step; when a piece of work is finished, only what it touches
  (`pnpm exec vitest related <files>`, `node scripts/e2e.mjs <spec> --grep <title>`); long runs in the background
  while the work goes on. Browser tests share one Brain server per run; the ones that only read it run on as many
  workers as the free memory allows (`scripts/e2e.mjs`: (available - 3 GB) / 0.75 GB, at most half the cores, printed),
  the ones that change it one at a time after them. A guard restarts the run on half the workers when available
  memory drops under 2 GB or swap grows fast, and a run waits while another session's is going (a lock in the temp
  folder, and any headless browser it did not start). **Push** once per finished piece of work, its commits batched, and only when
  `pnpm check:ci` passes locally (about 5 minutes: typecheck, unit tests, build, the key browser tests tagged `@key`,
  the first-run smoke test, the privacy scan). Actions minutes are capped while the repo is private (2,000 a month;
  macOS counts 10x, Windows 2x), so CI runs on Linux only, on a push that changes more than docs, and runs what
  `pnpm check:ci` runs: the unit tests and the privacy scan, the key browser tests, the first run (about 4 minutes,
  about 8 billed). Every browser test runs by hand (Run workflow, `full`: two machines, about 17 minutes billed) and
  locally with `pnpm check:full` at a phase end. macOS and Windows run only by hand before a release
  (`release.yml`); the nightly full run returns with them once the repo is public (Phase 9). **CI failures:** never re-run or re-push to see whether CI passes. One failed run: read it
  (`gh run view --log-failed`), reproduce it locally, fix it, and run `pnpm check:ci` until it is green. If it does
  not reproduce or the fix is not clear, stop and ask the owner. If the minutes run out, CI pauses and the local
  checks carry on. At a phase end run `pnpm check:full` (every browser test, one worker) before the push. Both
  repositories at a checkpoint.
- **Chat and notifications:** the terminal shows results, decisions and
  questions, not a running narration. A sound only when the session cannot
  go on without the owner (a question, a permission); never when an agent or
  a sub-task ends; a soft one.
- **Report:** what's new · watch it and try it in 5 minutes · screenshots ·
  decisions needed · suggestions processed · usage · top risks and one
  proposal · next.

## 6. Sessions and usage

- A fresh session (or `/clear`) per phase, after one or two sub-phases, when
  switching tasks, and when the cost check flags a long context.
- Usage is measured (`scripts/usage.mjs`, Claude Code's own logs); the owner
  adds a `/usage` figure when he wants. Above about 70% of the week: finish the
  sub-phase, write the handoff, stop.
- Per-request overhead stays small: `CLAUDE.md` is rules and pointers only
  (under 2900 characters, checked by the script); skills, plugins and
  connectors this project does not use are switched off in the owner's
  `.claude/settings.local.json`; agents get narrow briefs and the cheapest
  model that does the job.
- Screenshots and recordings at the end of a task, not after every edit.
  Targeted reads: the codemap first, a section rather than a whole file.

## 7. Memory between sessions

`node scripts/phase.mjs kickoff <phase>` prints what a session starts from.
Nothing may live only in a conversation.
