# Integrations

Brain can take evidence of real work from other tools: a merged pull request,
a finished project, a review you gave. The other tool describes the work as an
*evidence event*; Brain maps it to topics and raises their levels as `verified`.

This page is the contract. It contains no personal data, and neither should
the examples you add to it.

## Evidence event, version 1

| Field | Type | Required | Meaning |
|---|---|---|---|
| `source` | string | yes | Name of the sending tool, e.g. `github-tracker` |
| `kind` | `commit` \| `pr` \| `review` \| `issue` \| `project` | yes | What kind of work it was |
| `url` | URL | yes | Where the work can be seen |
| `title` | string | yes | One line describing it |
| `summary` | string | no | A few sentences on what was done |
| `repo` | string | no | `owner/name`, when it applies |
| `mergedAt` | ISO date-time or `null` | no | When it was merged or finished |
| `impact` | number 0..1 | no | Rough size of the work |
| `topics` | topic ids | no | Topics the work touched, if the sender knows them |
| `levelsSuggested` | `[{ topicId, level }]` | no | Levels (1 to 3) the work demonstrates |

```json
{
  "source": "github-tracker",
  "kind": "pr",
  "url": "https://github.com/example/project/pull/42",
  "title": "Tile the matrix multiply for cache locality",
  "summary": "Blocked the inner loops; 3.1x faster on 2048x2048.",
  "repo": "example/project",
  "mergedAt": "2026-11-20T14:03:00Z",
  "impact": 0.6,
  "levelsSuggested": [{ "topicId": "cache-blocking", "level": 2 }]
}
```

## Sending events

Over HTTP, to the local server:

```
POST http://localhost:4747/api/evidence
Content-Type: application/json

{ "events": [ <event>, ... ] }
```

Or from a Claude Code session, with the MCP tool `ingest_evidence({ events })`.

Both answer with the same shape:

```json
{
  "ok": true,
  "undoId": 17,
  "label": "Evidence applied to 1 topic",
  "applied": [{ "topicId": "cache-blocking", "title": "Cache blocking", "from": 1, "to": 2, "url": "https://…" }],
  "parked": 0
}
```

## What Brain does with an event

- An event that names known topics in `levelsSuggested` raises each of them to
  the suggested level with evidence `verified`. Evidence never lowers a level.
- An event without usable topics is not dropped: it lands in the inbox as
  "Evidence to map", to be attached to a topic by hand or by the tutor.
- Every call is one change. The app shows what changed, with Undo;
  `POST /api/undo/<undoId>` does the same.
- A request with a malformed event is refused as a whole (HTTP 400) and
  changes nothing.

The server listens on localhost only. There is no authentication, so do not
expose the port.

## Versioning

Fields may be added in later versions; existing fields keep their meaning.
Senders should ignore fields in the answer that they do not know.
