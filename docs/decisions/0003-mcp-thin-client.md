# 0003. The MCP server is a stateless client of the local server

- Date: 2026-11-25
- Status: Accepted

## Context
The tutor (Claude Code) reads and writes learner state through MCP tools while
the app may be open. Two writers on one SQLite file would race, and the app
must show changes the moment a session ends.

## Decision
- Every MCP tool is an HTTP call to the local server, which it starts in the
  background if needed. The server is the only writer.
- The server pushes every change over a WebSocket, so the open app updates live.
- A session result is applied as one undoable change (level, prerequisites,
  new topics, misconceptions, inbox items, preferences, the session row).
  Every level change, from any source, goes through one level planner.
- The tool contract (names, zod payloads) is the public interface for any tutor.

## Alternatives considered
- The MCP server opens the database directly: two writers, no live push.

## Consequences
- One place for validation, Undo and memory cards.
- The same contract can back function calling for an in-app tutor (see 0008).
