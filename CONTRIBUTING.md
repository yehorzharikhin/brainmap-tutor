# Contributing to Brain

Thanks for looking. Brain is an early release maintained by one person, so
small, focused changes land fastest. Bugs, rough edges and "this confused me"
are as welcome as code.

## Reporting

- **A bug:** [open an issue](../../issues/new/choose) with what you did, what
  you expected and what happened. Settings → Help → **Copy diagnostics** gives
  the version and setup without any of your data.
- **An idea:** an issue too; say what you were trying to learn when you
  missed it.
- **A security problem:** not in an issue; see [SECURITY.md](SECURITY.md).

Never paste your notes, chats, keys or the contents of `private/` into an
issue.

## The code

```
brain.mjs  One command for learners: install, start, update, back up, restore
app/       Web UI (Vite + React + TypeScript)
server/    Local API server (Fastify + SQLite, the only writer), the in-app tutor, AI providers
mcp/       MCP server: the tutor in Claude Code <-> learner state
core/      Pure domain logic (graph, frontier, memory, visuals), unit-tested
seed/      The starting map (YAML, one file per cluster; seed/README.md)
demo/      A made-up learner for `node brain.mjs --demo`
e2e/       Browser tests (Playwright)
scripts/   The launcher behind brain.mjs, checks and developer tools
docs/      Design, decisions (ADRs), codemap
```

Start with `docs/codemap/` (what lives where), `docs/decisions/` (why it is
that way) and `docs/DESIGN.md` (the look, which is settled: polish is welcome,
restyling is not).

## Working on it

Node 22+, git and pnpm (`corepack enable` gives you pnpm).

```
pnpm install
pnpm dev          # server and app with hot reload (app on http://localhost:5173)
pnpm test         # unit and integration tests
pnpm typecheck
pnpm seed:check   # validate the seed map
pnpm build && pnpm test:e2e:key   # the key browser tests
pnpm check:ci     # everything CI runs; pass it before you open a pull request
```

The development server runs on demo data unless a `private/` folder exists;
`BRAIN_DEMO=1` forces demo data.

## Pull requests

- One change per pull request, with a short description of what and why.
- Small conventional commits (`fix(map): ...`, `feat(learn): ...`).
- Tests for what you change: a unit test in the package, or a browser test in
  `e2e/` for a screen. `pnpm check:ci` green.
- A screen change: a screenshot in the light and a dark theme.
- Install the hooks once with `pre-commit install`: `gitleaks` for secrets and
  `scripts/check-personal-markers.sh`, which refuses files under `private/`
  and unreviewed images. Never commit with `--no-verify`.
- Examples and fixtures are invented: never a real person's data, yours
  included.

## Licence

By contributing you agree that your contribution is licensed under the
[MIT licence](LICENSE).
