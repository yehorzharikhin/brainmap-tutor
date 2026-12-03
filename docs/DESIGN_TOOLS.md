# Design tools

Three outside tools, installed as project skills and held to Brain's rules.
Why, and what was checked before they were installed:
[ADR 0033](decisions/0033-outside-design-tools-polish-only.md). The Claude Code
mods for every session (gate, cache meter, progress, dashboard, secrets):
[TOOLS.md](TOOLS.md).

**The rule for all three: polish only. The design is locked.** The direction
in [DESIGN.md](DESIGN.md), the tokens and the twelve themes are the owner's
decisions. A tool's finding is fixed when it is polish: spacing, alignment,
contrast, missing or uneven states, accessibility, performance, small
responsive defects, drift from the tokens. A finding that would change the
look (typeface, palette, layout model, density, motion language, copy voice,
a new component, a feature added or removed) is never applied: it goes to
the owner as 2-3 options with a recommendation, in the checkpoint report.

| Tool | Skill | For | When (without being asked) |
|---|---|---|---|
| Impeccable 4.12.1 (Apache 2.0) | `impeccable` | A scored UX critique, a technical audit, a finishing pass; a slop detector with no model | The detector in `pnpm check:ci`; `critique` and `audit` at the checkpoint of every phase that changed a screen |
| /jury (MIT) | `jury` | An outside critic that sees only screenshots and measurements, never the code | Phase 9, before the public release (S-301) |
| Animate 0.4.0 (MIT) | `animate` | A procedural canvas animation rendered to MP4 | Phase 9, the README demo video (S-302) |

## Rules for every browser run

Each of the three opens a headless browser. Never beside another session's
browser tests: start the command through
`node scripts/browser-turn.mjs <command>`, which waits until no other
browser run is going and 3 GB is available, then holds the lock of
`scripts/e2e.mjs` while the command works (`scripts/impeccable.mjs` takes
the same lock by itself). Only a demo Brain on its own port
(`PORT=<port> BRAIN_LAUNCH=off BRAIN_DEMO_DATA=.demo-data/<name> pnpm brain --demo --no-open`),
never the owner's on 4747; one Brain server beside the owner's; stop it and
close browsers after. Nothing is installed globally or into the home folder:
Playwright and axe-core are dev dependencies at the root, ffmpeg is on the
PATH.

## Impeccable

- **Run it only through** `.claude/skills/impeccable/scripts/impeccable`
  (which is `node scripts/impeccable.mjs`). That launcher runs `detect`,
  `shot`, `critique-storage`, `audit-storage`, `ignores list` and answers
  `context` itself; it refuses everything else. Never `npx impeccable ...`.
- **Never:** live mode (`live`, `live-server`, `generate`), `init`,
  `document`, `doctor`, `hooks`, `login`, `install`, `update`. `PRODUCT.md`
  and `DESIGN.md` are ours: `private/PRODUCT.md` and `docs/DESIGN.md` are not
  Impeccable's files and none are created at the root.
- **Telemetry off**, with the update check, the sign-in offer and saved
  reports to its service: `.impeccable/config.json` and the launcher's
  environment. Its home is `.impeccable/home` in the repo. On Linux with
  bubblewrap the engine runs sandboxed (repository read-only, the home
  folder and `private/` hidden, no network unless the verb opens the demo
  Brain; there Chrome runs inside that sandbox with its own off).
- **The polish pass** (checkpoint of a phase that changed a screen): for each
  changed screen, `critique` and `audit` in 2-3 themes, light and dark (Warm
  light, Warm dark, one more the phase touched), as the skill's `SKILL.md`
  says. `node scripts/browser-turn.mjs node scripts/polish-shots.mjs [name=path ...]`
  does the browser part in one go: a demo Brain on 4861, every screen in
  every theme at 1440x900 and 390x844, the detector on each rendered screen,
  all into `.impeccable/polish/` (git-ignored). Then one sub-agent for the
  design review from those captures, and the detector's findings after it. Sort the findings: polish is fixed, re-shot and committed;
  the rest are options in the report. At most 2 rounds per screen.
- **The detector** (`pnpm check:design`, part of `check:ci`, about 2 s, no
  model, no key) scans `app/src` and `app/index.html`. A finding fails the
  check. Fix it; when the rule itself fights the design system, switch it
  off in `.impeccable/config.json` and add a row here.

### Detector rules switched off

| Rule | Why |
|---|---|
| `bounce-easing` | It reads the `--spring` token (`cubic-bezier(0.2, 0.9, 0.25, 1.25)`, a small overshoot) as dated bounce. Short springs are a design decision: DESIGN.md §1.2 ("settle with a little spring", "short springs") and §7 (a level-up "brightens with a short spring"). |

Rules that only run on a rendered page (contrast, text sizes, line length,
overflow) are not part of `check:ci`; they run in the polish pass, where a
finding is judged against DESIGN.md before anything changes.

## /jury

Brain is one page, so no `--crawl`: one run per screen (Today, Map, Learn,
Settings) against the production build on a demo Brain with the neutral
seed. Run the scripts from the repo root; evidence in `.jury/<host>/`
(git-ignored). The critic is a fresh sub-agent that gets only the rubric,
the screenshots and the audit, a new one for every re-score. Its Awwwards
scale is a yardstick for a marketing site: the fix list matters, not the
band. SEO and Open Graph findings do not apply to a local app.

## Animate

- The owner approves the **story**, then the **storyboard**, before anything
  is rendered (the skill's own check-ins; do not skip them).
- Brain's own look: a sketchbook or math style that matches the Paper and
  Pencil space themes. Real screens only, captured from a demo Brain on the
  neutral seed and placed in the piece's `assets/`; no personal data, no
  screenshots of the owner's Brain.
- No ElevenLabs, no `capture.mjs` on a site that is not ours, no
  `faster-whisper` install without the owner's OK.
- Pieces in `pieces/<name>/`; frames and renders are git-ignored. Export
  with `--workers 2` (a 14 GB laptop), never beside browser tests.

## Updating a tool

Read before installing: the diff between the pinned commit and the new one,
in full for what is copied. Each skill's `VENDORED.md` names its source
commit and what was changed here. A release younger than a day is not
installed (pnpm's release-age rule; no exceptions added for it).
