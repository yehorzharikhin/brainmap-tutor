# 0033. Outside design tools are for polish only; the design is locked

- Date: 2026-12-01
- Status: Accepted

## Context
The owner asked for three third-party tools to run in future phases without
being asked: Impeccable (design review and a slop detector), /jury (an
outside, code-blind critic) and Animate (canvas animation to MP4). The
design direction is his and is decided (`docs/DESIGN.md`, the twelve themes,
ADR 0006 and 0026); a review tool with opinions of its own could restyle the
product one "improvement" at a time. Third-party skills are also code and
instructions that run with the developer's permissions, on a computer that
holds private data, so each is read before it is installed.

## Decision
- **Polish only.** A tool's finding is fixed when it is spacing, alignment,
  contrast, states, accessibility, performance or drift from the tokens.
  Anything that would change the look goes to the owner as options and is
  never applied. The rule, the commands and the switched-off detector rules
  are in `docs/DESIGN_TOOLS.md`; `phase-kickoff` adds the polish pass to any
  phase that changes a screen, `phase-checkpoint` runs it.
- **Vendored at a read commit.** Each skill is a copy in `.claude/skills/`
  with a `VENDORED.md` (source, commit, what was changed). No marketplace
  install, no `npx ... install`, no auto-update.
- **Impeccable is cut down** to what was read in full: the `critique`,
  `audit` and `polish` playbooks and three references, under a `SKILL.md`
  written for Brain. Its design and restyling commands, `init`/`document`
  (they write `PRODUCT.md` and `DESIGN.md`), live mode and its 0.6 MB of
  browser script, the edit hook and the sub-agents are not installed.
- **One guarded launcher** (`scripts/impeccable.mjs`) is the only way its
  engine runs: an allow-list of verbs; telemetry, update check, sign-in
  offer and report upload off (environment and `.impeccable/config.json`);
  the engine's home inside the repo; URLs only on this computer and never
  port 4747; the browser lock shared with `scripts/e2e.mjs`; on Linux a
  bubblewrap sandbox (repository read-only, home and `private/` hidden, no
  network unless a browser needs the demo Brain). Chrome cannot build its
  own sandbox inside bubblewrap's ("No usable sandbox"), so for a rendered
  scan it runs with its own off, inside that outer one, and only ever loads
  the demo Brain.
- **The engine is a prebuilt binary** (0.1.33). It is installed by pnpm into
  `tools/design/` with its own lockfile, so a learner's install never
  downloads it, and it runs only when its checksum equals the one pinned in
  the skill. The release is the newest one older than pnpm's release-age
  rule: 4.13.0 was hours old on the day and would have needed an exception.
- **The detector is in `check:ci`** (`pnpm check:design`, about 2 s, no
  model, no key) on `app/src`. Rules that fight the design system are
  switched off one by one with the reason written down (`bounce-easing`
  first: short springs are a design decision).
- **/jury and Animate** are copied whole; each `SKILL.md` starts with a note
  of Brain's rules. Playwright and axe-core are root dev dependencies
  (already in the lockfile through the test packages), so nothing is
  installed globally, into the home folder or from a CDN.

## What was read
- /jury: the skill in full (instructions, both references, the four
  scripts). The repo's other skill and its tests are not installed.
- Animate: every tool, the score code and every instruction file in full;
  the drawing kits and demos scanned for network, dynamic code and storage.
- Impeccable: everything installed, in full. Its engine source (about
  340,000 lines of Rust) was audited for network, telemetry, file writes and
  process spawning in the parts our verbs reach, at the commit after 4.13.0;
  the rest was searched, not read, and 0.1.33's source differs from it by
  about 15,000 lines. The binary cannot be checked against the source. That
  is why it runs behind the launcher and the sandbox; a traced source scan
  made no network connection.

## Consequences
- A phase that changes a screen ends with a polish pass; the report lists
  look-changing findings as options.
- Updating a tool is a deliberate read of a diff, never automatic.
- Without bubblewrap (macOS, Windows, some CI runners) the engine runs with
  telemetry off but unconfined; the launcher says so on Linux.
- Critique runs its read-only path (no live overlay), so findings that only
  the overlay would show are not seen.
