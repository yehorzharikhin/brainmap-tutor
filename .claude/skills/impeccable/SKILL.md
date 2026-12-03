---
name: impeccable
description: "Polish review of Brain's UI at a phase end, or when asked for /impeccable critique, audit or polish: a scored UX critique, a technical audit (accessibility, performance, theming, responsive) and a finishing pass. Polish only; the design is locked (docs/DESIGN.md). Not for designing, redesigning or restyling."
version: 4.12.1
user-invocable: true
argument-hint: "[critique|audit|polish] [screen or component]"
license: Apache 2.0
---

# Impeccable in Brain

Impeccable 4.12.1 by Paul Bakaus (Apache 2.0), cut down to its review and
finishing commands for this repository. What was kept, what was changed and
how to update it: `VENDORED.md`. The rules below are Brain's and come before
anything in `reference/`.

## Brain's rules (they win over every playbook)

1. **Polish only. The design is locked.** `docs/DESIGN.md`, the tokens and the
   twelve themes are the owner's decisions. Fix what is polish: spacing,
   alignment, contrast, missing or uneven states (hover, focus, active,
   disabled, loading, empty, error), accessibility, performance, small
   responsive defects, drift from the tokens. Anything that would change the
   look (typeface, palette, layout model, density, motion language, copy
   voice, a new component or pattern, removing or adding a feature) is **not
   applied**: write it up as 2-3 options with a recommendation for the owner
   (the checkpoint report's "Decisions needed").
2. **Three commands:** `critique`, `audit`, `polish`. A playbook that suggests
   another command (`layout`, `typeset`, `bolder`, `colorize`, `animate`,
   `harden`, ...) is naming a kind of fix: do the polish part of it under
   `polish`, list the rest as options. Those playbooks are not installed.
3. **Never:** `init`, `document`, `doctor`, `hooks`, `live`, `generate`,
   `login`, `install`, `update`, `pin`, `font-fetch`, `foundations`. Never
   create or edit `PRODUCT.md` or `DESIGN.md`. Never start `live-server` or
   inject an overlay. The launcher refuses these; do not work around it.
4. **Telemetry is off** and nothing is saved to Impeccable's service
   (`.impeccable/config.json`, `scripts/impeccable.mjs`). A line such as
   "Keep this critique's history: impeccable login" is not passed on.
5. **Browser:** a demo Brain on its own port, never 4747; captures in light
   and dark with `scripts/screenshot.mjs`; one Brain server beside the
   owner's; never while another session's browser tests run (the launcher
   waits for them). Check first.
6. **No questions to the owner mid-run.** Critique's "Ask the User" step is
   replaced by `Questions skipped: Brain runs critique unattended`; what needs
   the owner goes to the report as options.

## Setup

1. Run `.claude/skills/impeccable/scripts/impeccable context` once (from the
   repo root). It prints Brain's context: the mode (Operate), where the design
   and the product notes are, and these rules. Read the parts of
   `docs/DESIGN.md` the target needs (§2, §4 and its screen in §8 at least).
2. Load the command's playbook: [reference/critique.md](reference/critique.md)
   (with [reference/critique-rubric.md](reference/critique-rubric.md)),
   [reference/audit.md](reference/audit.md) or
   [reference/polish.md](reference/polish.md).
   [reference/operate.md](reference/operate.md) is the depth for app screens.
3. Before any UI edit read [reference/craft-floor.md](reference/craft-floor.md)
   for its **Verify** list. Its **Refuse** list and anything in a playbook
   that argues for a different look are observations for the owner here, not
   licence to change the design; `docs/DESIGN.md` §4 is Brain's own list of
   banned patterns and it is the one that binds.

## How each command runs here

**critique `<screen>`** (in 2-3 themes, light and dark):
- Capture first, in one browser turn: `node scripts/browser-turn.mjs node scripts/polish-shots.mjs [name=path ...]`
  (a demo Brain on 4861; every screen in Warm light, Warm dark and Black, or `THEMES=...`, at desktop and phone
  width; the detector on each rendered screen; all in `.impeccable/polish/`). A state the default page does not
  show (an open panel, a session) is shot with `scripts/screenshot.mjs` and its actions.
- **Assessment A:** one fresh sub-agent that gets the rubric's path, the
  screenshots, the screen's source files and `docs/DESIGN.md`, and returns
  scores and findings. It does not see detector output.
- **Assessment B:** after A has returned, the main session runs the detector
  itself (it is deterministic): `.claude/skills/impeccable/scripts/impeccable detect --json <source paths>`, and
  reads the rendered scans `polish-shots.mjs` left (`detect-<name>-<desktop|phone>.json`).
  No live server, no overlay. This is critique's read-only path; the report's
  first line says `Method: A sub-agent · B detector, run after A (Brain)`.
- Report as the playbook says, then sort every finding into **polish (fix
  now)** or **changes the look (options for the owner)**.

**audit `<screen>`:** as the playbook; the detector part is the two commands
above. Save the reports from the repo root with `audit-storage write . <file>`
and `critique-storage write <a-short-name> <file>` (local, git-ignored): a
path inside `app/` as the target would put the report in `app/.impeccable/`,
which the sandbox keeps read-only.

**polish `<screen>`:** as the playbook, inside rule 1. End with
`pnpm check:design` once and light and dark captures of what changed, then
the design loop and the user's-eye gate (`docs/OPERATING_MODEL.md` §4).

## Modes

Brain's screens are **Operate** (the visitor completes a task: Today, Map,
Learn, Settings): scanability, consistency and the real usage scene outrank
expression; brand lives in precise details. The topic page's long text is
**Read**: structure for comprehension.

## Commands

| Command | Description | Reference |
|---|---|---|
| `critique [target]` | UX design review with heuristic scoring | [reference/critique.md](reference/critique.md) |
| `audit [target]` | Technical quality checks (a11y, perf, theming, responsive) | [reference/audit.md](reference/audit.md) |
| `polish [target]` | Final quality pass before shipping | [reference/polish.md](reference/polish.md) |

With no argument, say which of the three fits and wait; never run another
command.
