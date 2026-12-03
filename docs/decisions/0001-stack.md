# 0001. TypeScript monorepo: Vite + React, Fastify + SQLite, pure `core/`

- Date: 2026-11-25
- Status: Accepted

## Context
Brain is local-first: one person's knowledge graph on their own machine, with a
web UI, a tutor that writes state, and domain logic (readiness, ranking,
memory) that must be trustworthy.

## Decision
- pnpm workspace with four packages: `core/` (pure domain logic, zod schemas,
  unit-tested, no I/O), `server/` (Fastify, `better-sqlite3`, Drizzle, WebSocket
  push), `app/` (Vite, React, TypeScript, zustand, `react-force-graph-2d` with
  d3-force), `mcp/` (MCP server over stdio).
- SQLite is the source of truth for state; Markdown files hold note bodies; a
  daily JSON snapshot is the versioned copy.
- One port (4747); the server also serves the built app.

## Alternatives considered
- A desktop shell (Electron/Tauri): more install weight, no gain for v1.
- A hosted database or sync service: contradicts local-first and "host nothing".
- `sigma.js` for the graph: kept as the fallback if canvas performance drops
  below 50 fps at 1,500 nodes; not needed so far.

## Consequences
- Domain rules are tested once in `core/` and shared by server and MCP.
- Everything runs with Node alone; no external services are required.
