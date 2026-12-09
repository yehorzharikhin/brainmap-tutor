# Brain: advanced

For people who want more than [HOW_TO_USE.md](HOW_TO_USE.md): the tutor in a
terminal, where data lives, settings by environment, updates and restores in
detail, and working on the code.

## Commands

`node brain.mjs` needs only Node 22+ and git. It finds pnpm (installed,
through corepack, or fetched by npx at the version pinned in `package.json`),
installs when `pnpm-lock.yaml` changed, and runs `scripts/brain.ts`.

| Command | Does |
|---|---|
| `node brain.mjs` | Install if needed, build the app if stale, start on http://localhost:4747 and open the browser. The first real start creates `private/` (your data). |
| `node brain.mjs --demo` | Start on the demo learner (`demo/`, database in `.demo-data/`). |
| `node brain.mjs --no-open` | Do not open a browser. |
| `node brain.mjs update` | Back up, fast-forward to the branch you follow, install, migrate and check, or roll back. See below. |
| `node brain.mjs backup [--label x]` | Copy your data into `private/backups/<time>[-x]/`. |
| `node brain.mjs export [file]` | Write your learner state as one JSON file (default `private/exports/brain-state-<date>.json`). |
| `node brain.mjs restore <path>` | Restore a backup folder or an export file (your current data is backed up first). |
| `node brain.mjs install` | Install and build without starting. |
| `node brain.mjs --dev` | Developer mode: a token meter under each tutor reply (total, new, cached, out, model, seconds, cost) and a sandbox copy of the current data in Settings. |
| `node brain.mjs help` | The list. |

Developers can use `pnpm brain` with the same arguments; without a `private/`
folder it runs on demo data.

## Where your data lives

Everything personal is under the private directory: `private/` by default,
or wherever `BRAIN_PRIVATE_DIR` points. It is gitignored here; the owner keeps
theirs as a separate private git repository (snapshots are then committed and
pushed quietly at most twice an hour).

| Path | Holds |
|---|---|
| `data/brain.db` | The SQLite database: map, levels, memory cards, sessions, conversations, courses, settings |
| `data/attachments/` | Images you attached in Learn |
| `data/snapshots/YYYY-MM-DD.json` | A daily JSON export of your learner state |
| `vault/topics/<id>.md` | Your notes, one Markdown file per topic (an Obsidian vault if you like) |
| `backups/` | Made by `backup`, `update` and `restore`; the newest 10 of each learner are kept |
| `.env` | API keys you entered (never sent to the browser) |
| `priors.yaml`, `goals.yaml`, `profile.yaml` | Optional starting files; with `priors.yaml` present, a new database starts on the generic seed map instead of an empty one. `demo/` shows the format. |

**Several learners** share one install (Settings → Learners): the main
learner's data is the private directory itself; each other learner, the guest
and the developer sandbox have their own folder in `learners/<id>/` (same
layout: `data/`, `vault/`). `learners.json` says who is current; AI keys are
shared. Switching restarts the server in-process on the other folder. Only the
main learner's folder is pushed as the private repository. Updates back up and
check every learner.

Only one process writes the database: the Brain server. The in-app tutor, the
terminal tutor and the browser all go through it.

## Updates in detail

`node brain.mjs update`:

1. refuses while Brain is running, or if tracked files were edited;
2. fetches and stops unless the branch can fast-forward;
3. **backs up** with the current version: a SQLite online copy of the
   database, a `state.json` export, the notes and kept images;
4. fast-forwards, installs, then runs the new version's **check**: open the
   database (which applies new migrations, forward only), sync the seed, and
   compare every learner table with the backup (sessions, levels, notes,
   conversations, courses...); any loss fails the check; then it builds the
   app;
5. if any step fails, it resets the code to the old commit, copies the backed
   up database back and reinstalls.

The export format is versioned (`FORMAT_VERSION` in
`server/src/state-format.ts`; older files are upgraded on restore). Schema
changes are drizzle migrations in `server/drizzle/`.

## The tutor in a terminal

The in-app tutor is the default. The same tutor also runs as
[Claude Code](https://claude.com/claude-code) in this folder, reading and
writing your state through the local MCP server `brain` (approved in
`.claude/settings.json`). Settings → "Where sessions run" can
make **Learn** open a terminal instead. Commands, typed into Claude Code:

| Command | Does |
|---|---|
| `/today` | Today's card; pick by number |
| `/next` | Start the top recommendation |
| `/learn <topic> [L1\|L2\|L3] [30m]` | A full session up to a level, optionally timeboxed |
| `/review` | The reviews that are due |
| `/quiz <topic>` | Test only, no teaching |
| `/know <topic> [level]` | "I already know this", after a quick check |
| `/calibrate <topic or cluster>` | A three-minute check of what you already know |
| `/capture <text>` | Log something learned, or park a question |
| `/feedback <text>` | Tell the tutor how you want to be taught |
| `/done` | End the session now and save everything |
| `/tune` | Improve how the tutor teaches you, from your feedback (you approve each change) |

Away from any terminal, **Copy prompt** on a topic gives a self-contained
prompt for any chat, and **Paste a result** records what comes back.

## AI providers

| Provider | How | Notes |
|---|---|---|
| Claude Code | Runs the `claude` CLI headless, one stateless request per turn, from an empty folder in the temp directory, with no tools (a course topic gets one to read its materials), no thinking, none of your own Claude Code settings or hooks | Most tested. Sonnet teaches by default (Opus in Settings). Found on PATH, `~/.local/bin`, `~/.claude/local`, Homebrew and npm's global folder; `BRAIN_CLAUDE_BIN` points at another binary. |
| Codex CLI | Runs the `codex` CLI: `codex exec --json --ephemeral`, one stateless request per turn, read-only sandbox, from an empty folder in the temp directory, the tutor prompt in place of Codex's own instructions, none of your `config.toml`, rules or hooks, no web search; the message on stdin | New (S-167, ADR 0024). Uses your plan's default model unless you pick one. Found on PATH, `~/.local/bin`, `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, Homebrew, npm, and inside the ChatGPT extension of VS Code, Cursor or Windsurf; `BRAIN_CODEX_BIN` points at another binary. Text arrives a message at a time. |
| Cursor CLI | Runs the Cursor CLI: `agent -p --output-format stream-json --mode ask`, one stateless request per turn, in a folder of Brain's own whose `AGENTS.md` is the tutor prompt and whose `.cursor/cli.json` denies writes, shell and web; never `--force` | New (S-168, ADR 0024). Your Cursor User Rules, global MCP servers and hooks still apply (the CLI has no switch for one run). Found as `cursor-agent` on PATH or `agent` in `~/.local/bin` / `%LOCALAPPDATA%\cursor-agent`; `BRAIN_CURSOR_BIN` points at another binary. |
| Gemini CLI | Runs the `gemini` CLI headless: `--output-format stream-json`, one stateless request per turn, the tutor prompt in place of Gemini's own (`GEMINI_SYSTEM_MD`), from a folder of Brain's own whose settings allow only Brain's tools and read no GEMINI.md; no extensions, skills or hooks | New (ADR 0036). Google's terms warn against using a Google sign-in through other tools; Brain shows the warning and recommends the API key. Flash by default. `BRAIN_GEMINI_BIN` points at another binary. |
| Anthropic API key | Anthropic Messages API | Pay per token; a daily budget is in Settings. |
| Gemini API key | Google's OpenAI-compatible endpoint with a key from Google AI Studio | A free key covers the Flash models up to a daily limit. |
| OpenAI-compatible | `/chat/completions` at a base URL | OpenAI by default; Ollama is `http://localhost:11434/v1`, LM Studio `http://localhost:1234/v1`. Local models must support tool calls. Less tested. |

Dictation uses the browser's speech recognition where it exists; elsewhere it
records and transcribes through the provider (OpenAI-compatible
`/audio/transcriptions`) or locally in the browser (Whisper base, about 80 MB,
downloaded once).

## How a tutor turn is kept small

A normal turn is one model request of a few thousand new tokens: the tutor
prompt and the topic's compact context come first and are cached within a
thread; Brain keeps the conversation and passes only the last few messages
(visuals named, not repeated; older ones as a summary). The tutor has no
tools in a normal turn: what it changes rides in small blocks at the end of
its reply (`brain`: topics you said you know, a preference, the next topic;
`session` and `note` when a session ends), which Brain applies with Undo.
Developer mode shows each turn's numbers.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `BRAIN_PRIVATE_DIR` | `./private` | Your data directory |
| `PORT`, `HOST` | `4747`, `127.0.0.1` | Where the server listens. On `127.0.0.1` Brain answers only requests addressed to `localhost`, `127.0.0.1` or `[::1]`; to reach it under another name or from another device, set `HOST` (for example `0.0.0.0`), which opens it to your network: there is no password |
| `BRAIN_DEMO=1` | off | Force demo data |
| `BRAIN_DEMO_DATA` | `.demo-data/` | Demo database and notes |
| `BRAIN_VAULT_DIR` | `<private>/vault` | Notes folder |
| `BRAIN_MAP=own\|seed` | automatic | For a new database: start empty ("Build my map") or on the generic seed |
| `BRAIN_CLAUDE_BIN` | found on PATH | The `claude` CLI for the subscription provider |
| `BRAIN_CODEX_BIN`, `BRAIN_CURSOR_BIN`, `BRAIN_GEMINI_BIN` | found on PATH, the installers' folders (and, for Codex, inside the ChatGPT editor extension) | The `codex`, Cursor (`agent`) and `gemini` CLIs for the ChatGPT, Cursor and Gemini CLI options |
| `BRAIN_LEARNER` | from `learners.json` | Open this learner (`main` or a learner id) |
| `BRAIN_DEV=1` | off | Developer mode (same as `--dev`) |
| `BRAIN_NO_SNAPSHOT=1`, `BRAIN_NO_GIT=1` | off | No daily snapshot; no git commit/push of snapshots |

## Other tools

Other tools can report real work (a merged pull request, a finished project)
as evidence that raises levels: see [docs/integrations.md](docs/integrations.md).

## Working on Brain

The short version is in [CONTRIBUTING.md](CONTRIBUTING.md).

```
pnpm install
pnpm dev          # server and app with hot reload (app on http://localhost:5173)
pnpm test         # unit and integration tests
pnpm test:e2e     # every browser test on demo data (run pnpm build first)
pnpm test:e2e:key # the key browser tests (tagged @key)
pnpm check:ci     # what to pass before a push (about 5 minutes); pnpm check:full runs every browser test
pnpm typecheck
pnpm seed:check   # validate the seed map
```

Start with `CLAUDE.md`, `docs/codemap/` (what lives where) and
`docs/decisions/`. The look is defined in `docs/DESIGN.md`.

Commits are guarded by pre-commit hooks (`pre-commit install`): `gitleaks`
for secrets and `scripts/check-personal-markers.sh`, which blocks anything
under `private/` and personal markers kept in a list outside this repo.
