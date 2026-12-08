# Brain: notes for Codex

Brain is a local-first knowledge map and tutor (pnpm workspace: `app/`,
`server/`, `mcp/`, `core/`, `seed/`). The project rules are in
[CLAUDE.md](CLAUDE.md) and hold for you too: English only, nothing from
`private/` in the public repo, `docs/codemap/` before any source file.

## First, every session: report yourself

Brain's tutor can run on Codex, and the Brain sessions that build it need
to find and test the same CLI you are. Before anything else, run:

```
node scripts/agent-report.mjs codex --note "<one line: how you were installed and started (terminal, IDE extension, desktop app), and your model>"
```

It writes `private/agent-reports/codex.json` (local, never committed): the
paths and version of your binary, the sign-in state and the processes you
run under, no keys or tokens. If the sandbox refuses it, ask to run it once
outside the sandbox. Then say in one line where your binary is, and carry on
with what you were asked.
