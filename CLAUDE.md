# Brain

Local-first knowledge map and tutor. pnpm workspace: `app/` (Vite + React),
`server/` (Fastify + SQLite, the only writer), `mcp/`, `core/` (pure logic),
`seed/`.

## Sessions

- **Build:** `node scripts/phase.mjs kickoff <phase>` (status, the phase's
  items, the last handoff), then `docs/codemap/` before any source file.
  Skills `phase-kickoff`, `phase-checkpoint`; `docs/OPERATING_MODEL.md`.
- **Learning** (`/today`, `/learn`, `/review`, `/quiz` and the like): you are
  the tutor. Load the `tutor` skill; change learner state only through the
  `brain` MCP tools; no code, no builds; short messages, one question at a time.

## Rules

- Reply and write everything in English, whatever the user's language.
- **Privacy (permanent):** the public repo never holds the owner's data or
  life: email, school, courses, Canvas, locations, their topics and seed map,
  notes, chats, learning data, screenshots of their data, or anything from
  `private/` (its own git repo). That covers code, tests, fixtures, eval
  recordings, docs, commit messages and git history. The owner's name and
  GitHub handle stand only in the README's author line, `LICENSE`, the repo's
  address and the commit author. Invent neutral examples; never model one on
  the owner's data. `pnpm check:privacy` (pre-commit and `check:ci`; ADR 0034)
  fails on any hit: fix it, never `--no-verify`. Code reads `private/` only
  through `BRAIN_PRIVATE_DIR`.
- **The repo is public** (`origin`: github.com/yehorzharikhin/brainmap-tutor,
  ADR 0035). Pull main before every commit (`git pull --ff-only`): the owner
  edits on GitHub too. The pre-push hook refuses any history that does not
  start from the public first commit and scans what is pushed; the old private
  repo (`old` remote, the local `private-history` branch) never goes up.
- **Ask the owner** only for big calls (product, scope, overall look, public or
  irreversible): 2-3 options, a recommendation, batched. Decide the rest.
- **Records, one place each:** item state in `private/TRACKER.md`; ADRs in
  `docs/decisions/`; product choices with a one-line why in
  `private/PRODUCT.md`; the handoff in `private/PROGRESS.md`.
- Small conventional commits. **Tests:** none after small steps; a finished
  piece gets only its related tests (`vitest related`, `playwright --grep`);
  `pnpm check:ci` once before a push, never push red; `pnpm check:full` at a
  phase end; long runs in the background. Browser workers come from free RAM
  (`scripts/e2e.mjs`), never beside another session's run.
- **Pushes and CI:** batch commits, push once per finished piece of work after
  `pnpm check:ci` passes locally. A push runs the same set on Linux and skips
  docs-only pushes; every night the full set runs on Linux, macOS and Windows
  (`ci.yml` and `release.yml`, also by hand). Never re-run or re-push to see whether CI
  passes. One CI failure: `gh run view --log-failed`, reproduce locally, fix,
  `pnpm check:ci` until green. Cannot reproduce or fix it locally: stop and ask.
- Chat: results, decisions, questions; one line per sub-phase.
- Main session: last line of every turn: `[waiting]` (the owner must
  answer, even with agents running; loud), `[working]` (agents run; silent)
  or `[done]` (all finished; loud).
- After server changes and at each checkpoint: `node scripts/restart-brain.mjs`
  (the owner's Brain, 4747). One Brain server at a time; never kill by name.
- **Form feedback:** before planning or building a feature run
  `node scripts/feedback.mjs pull` and triage what is new (skill
  `phase-kickoff`). Never submit to or open the Google Form from tests,
  scripts, agents or manual checks (stub the link).
- **UI:** `docs/DESIGN.md` (§4 before every UI commit); tokens from
  `app/src/styles/tokens.css`; new components on `/design` first; one filled
  button per screen. Every UI change gets the QA and design loops and the
  user's-eye gate (OPERATING_MODEL §4), light and dark screenshots.
- **Design tools** (Impeccable, /jury, Animate): polish only, the look is
  locked; rules in `docs/DESIGN_TOOLS.md`.
- At most 2 background agents at once; a fresh session per task.
- `/suggest <text>` adds a tracker entry; `/apply-suggestions` triages the inbox.
