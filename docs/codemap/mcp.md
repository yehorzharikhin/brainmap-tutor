# mcp

`@brain/mcp` (`mcp/`): the MCP stdio server the tutor (Claude Code) talks to. It holds no state and has no database: every tool is an HTTP call to the local Brain server (`docs/decisions/0003`), which stays the only writer and pushes changes to the open app. The tool names and Zod payloads are the public tutor contract (`0008`: any model can use the same contract).

## Layout (`mcp/src`)
- `main.ts`: stdio entry. Connects `createBrainMcp(new BrainClient())` to `StdioServerTransport`; on stdin end/close or SIGTERM/SIGHUP/SIGINT calls `brain.release()` then exits. Never print to stdout (it is the protocol).
- `index.ts`: `createBrainMcp(client, only)` builds the `McpServer` (name `brain`, `INSTRUCTIONS` string shown to the model; none when `BRAIN_TOOLS` narrows it to the in-app tutor's lookup, whose app has its own); exports `BrainClient`, `BrainError`.
- `client.ts`: `BrainClient` HTTP client (`get/post/put/request`), autostart, heartbeat.
- `tools.ts`: `registerTools(server, brain, only)` loops over `brainTools()` from `@brain/core` (`core/src/tools.ts`, shared with the in-app tutor) and registers each (`def.shape`, `readOnlyHint`); errors become `isError` text results, results are JSON text. `only` comes from `BRAIN_TOOLS` (`toolList`, a comma list): the in-app tutor on Claude Code, Codex, the Cursor CLI or the Gemini CLI gets only its lookup tool (S-167). `BrainClient` satisfies core's `BrainPort`.
- `.mcp.json` (repo root): `node --import tsx mcp/src/main.ts` as server `brain`.

## Starting and finding the server
- Base URL: `BRAIN_URL`, else `http://127.0.0.1:${PORT ?? 4747}`. `BRAIN_AUTOSTART=0` disables autostart.
- On first request `ensure()` checks `GET /api/health` (1.5 s timeout). If down, it spawns detached `node --import tsx scripts/brain.ts --no-open` in the repo root (private data unless `BRAIN_PRIVATE_DIR` is absent) and polls up to 40 s (80 x 500 ms); then throws a `BrainError` telling the user to run `node brain.mjs`.
- A failed fetch resets readiness so the next call retries. Server error bodies `{error}` become the tool error text.

## Heartbeat / session behaviour
- `start_session` posts `/api/sessions/start`, then `brain.watch(sessionId)`: `POST /api/sessions/beat` immediately and every 8 s (unref'd timer).
- `record_session` posts the result, then `unwatch()`. If the process dies or stdin closes first, `release()` posts `/api/sessions/close` (1.5 s timeout) so the app stops showing a session in progress. The server also reaps sessions silent for 40 s.

## Tools (tool, HTTP route it calls)
Read-only: `get_today` (`GET /api/today`, trimmed to card/alsoReady), `get_frontier` (`/api/frontier`), `search_topics` (`/api/search`), `get_topic_context` (`/api/topics/:id/context`; call before any session), `get_goal_path` (`/api/goals/:id/path`), `get_reviews` (`/api/reviews`), `get_calibration_set` (`/api/calibration/:id?questions=1`), `get_foundations` (`/api/foundations`), `get_tuning_data` (`/api/tune`).
Writes: `start_session` (`POST /api/sessions/start`, starts heartbeat), `record_session` (`POST /api/sessions/record`; payload = core `SessionPayloadSchema`), `set_mastery` (`POST /api/topics/:id/mastery`), `rate_topics` (`POST /api/calibration`), `save_note` (`PUT /api/topics/:id/note`), `add_inbox` (`POST /api/inbox`), `save_feedback` and `update_profile` (`POST /api/profile/preferences`, source feedback/rating or session), `add_resources` (`POST /api/topics/:id/resources`), `add_topics` (`POST /api/topics/batch`), `update_topic` (`PUT /api/topics/:id/content`), `ingest_evidence` (`POST /api/evidence`), `mark_tuned` (`POST /api/tune/done`), `propose_map_change` (`POST /api/map/proposals`, origin tutor; a preview the learner applies or drops, ADR 0013).
Read-only too: `get_course_materials` (A25: `GET /api/topics/:id/course-materials` or `/api/courses/:id/materials`, optional `query`).
Levels everywhere: 0 New, 1 Basics, 2 Solid, 3 Mastered. Evidence: `verified` only after correct check answers, `self`, `inferred`.

## How to add a tool
1. Make sure the server route exists in `server/src/index.ts` or `routes-tutor.ts` (Zod body, goes through `Editor.run` if it writes levels or graph; see `server.md`). Writes must be undoable and broadcast.
2. Add the tool in `core/src/tools.ts` inside `brainTools()` (not here): `tool('name', 'description for the model', { zod shape }, args => brain.get/post/put(...), readOnly)`, encode path params with `enc`, set `inApp` (see `core.md`). It then appears in MCP and, if `inApp`, in the app's tutor.
3. Add the name to the expected list (25 tools now, incl. `get_course_materials`, incl. `propose_map_change` and `rate_visual`) in `mcp/test/mcp.test.ts` ("lists the tutor tools") and a behaviour test. Update the tutor skill/`INSTRUCTIONS` if the model must know when to call it.

## Tests
`mcp/test/mcp.test.ts`: starts a real `buildServer({demo:true, dbPath: tmp, port:0})` from `@brain/server` (a devDependency) and talks to it through an in-memory MCP client transport (and one stdio case). Run `pnpm test` or `pnpm --filter @brain/mcp test`; `pnpm typecheck`.

## Gotchas
- Tool results are JSON text; `get_today` and `get_frontier` reshape server output via `brief()`, so a server view change can silently drop fields here.
- `update_profile` loops one HTTP call per note (no batch route).
- Zod shapes in `ToolDef.shape` are raw shapes (`SessionPayloadSchema.shape`), not schema objects.
- A demo server on another port needs `BRAIN_URL` in the MCP's environment; launches from the app set it automatically.
- Autostart uses private data by default; tests and CI must pass `autostart:false`.
