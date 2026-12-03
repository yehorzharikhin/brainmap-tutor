# 0018. One command to install and start, and updates that keep everything

- Date: 2026-11-27
- Status: Accepted (spec A20, A21)

## Context
Brain goes to people who are not developers. They have a browser and can
follow steps, but pnpm, workspaces and build steps are foreign, and their
progress (levels, memory cards, sessions, notes, conversations, courses) must
survive every new version. Updates come from the git repository; schema
changes are drizzle migrations, forward only.

## Decision
- **`node brain.mjs` is the one command.** A plain Node file at the root, with
  no dependencies, so it runs before anything is installed. It checks Node
  (22+, because a dependency needs it) and git and says how to fix them in
  plain words; finds pnpm (installed, through corepack, or fetched by npx at
  the pinned version) so the learner never installs it; installs quietly
  when the lockfile changed; and hands over to `scripts/brain.ts`.
- **The first real start makes the learner's own data folder** (`private/`),
  so a new learner lands on Connect your AI and an empty map of their own,
  never on the demo learner. `--demo` remains for looking around.
- **`update` is backup, fast-forward, install, check, or put everything
  back.** It refuses while this Brain runs (the one writer), with edited
  tracked files, or without a fast-forward. The backup is made by the
  current version: a SQLite online copy, a `state.json` export, the notes and
  kept images. The check is made by the new version: open the database (new
  migrations run, as on any start), sync the seed, and compare every learner
  table and every level with the backup; any loss fails it. A failure at any
  step resets the code to the old commit and copies the database back.
- **The contract between versions is small and stable:** an old `brain.mjs`
  runs `backup --for-update` with old code and `check <backup>` with the new
  code. `/api/health` names its database so the launcher can tell this Brain
  from another copy on the same port.
- **The export carries every domain and cluster,** so a map that is all the
  learner's own (no seed behind it) restores fully; `export` and `restore`
  are commands, not routes.

## Consequences
- A learner needs Node and git, nothing else; installing takes a minute or
  two the first time.
- Tested: a database rolled back to before two migrations and migrated
  forward keeps every row (unit test); live, a fresh clone updated across a
  new migration with a session and a note kept, and a broken migration rolled
  back code and data.
- Migrations stay forward only; a release must never drop learner rows
  silently (the check would refuse it). New learner tables go into the
  export, `restoreState` and the check's list.
- Not covered: Windows was not run (the launcher uses `shell` for `.cmd`
  tools and documents PowerShell); a repository that is not public needs the
  learner to sign in to GitHub for clone and update.
