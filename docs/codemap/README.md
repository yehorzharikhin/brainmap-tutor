# Codemap

Short, current summaries of the code, so a session can find its way without
re-reading source. **Read the codemap first; open a source file only when you
need its details or are about to change it.** If a map turns out to be wrong,
fix it in the same commit as the code.

| File | Covers |
|---|---|
| [app.md](app.md) | `app/`: screens (Today, Map, Learn, Settings), store, API client, in-app tutor UI and visuals, the map (relief, lenses, focus, routes, labels) |
| [server.md](server.md) | `server/`: routes, store, level planner, undoable edits, migrations, launch, state export, AI providers and tutor threads |
| [mcp.md](mcp.md) | `mcp/`: registers the shared tutor tools, a thin HTTP client of the server |
| [core.md](core.md) | `core/`: pure domain logic: schemas, readiness, ranking, FSRS, propagation, calibration, tutor tool contract, visual specs |
| [seed-and-tooling.md](seed-and-tooling.md) | `seed/` format, scripts, hooks, CI, `.claude/` |
| [extension-points.md](extension-points.md) | Where new features plug in, and how to add one of each |

Decisions behind the code are in [`docs/decisions/`](../decisions/); the look
is in [`docs/DESIGN.md`](../DESIGN.md).

**Upkeep:** the `maintainer` agent checks every map against the code at each
phase checkpoint and fixes what drifted. Keep each file under about 90 lines:
purpose, layout, entry points, invariants, how to add, tests, gotchas.
