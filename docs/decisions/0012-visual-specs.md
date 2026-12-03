# 0012. Visuals are JSON specs in the tutor's text, drawn by the app

- Date: 2026-11-26
- Status: Accepted

## Context
Visuals have to work with every model (0008), look like Brain in both modes,
and be safe to render. Models are good at writing small JSON and poor at
drawing. Quiz questions need pictures that do not give the answer away.

## Decision
- The tutor writes a visual as a fenced block with the language `visual`
  holding one JSON spec, in the place where it is discussed. The text stays
  readable anywhere (a terminal shows the JSON), and the message history
  needs no separate storage for visuals.
- Specs are defined once with zod in `core/src/visuals.ts` (kinds `graph`,
  `plot`, `array`, each optionally with `steps`), together with the prompt
  text that teaches the format, so the two cannot drift.
- The app validates every block (`parseVisual`) and draws it with its own
  SVG renderer and tokens (`app/src/visuals/`). A bad spec becomes a quiet
  line with the reason, never a crash.
- Plot functions are parsed by a small arithmetic evaluator; nothing a model
  writes is ever run as code.
- Graph layouts are neutral (given positions, or a settled force layout),
  never layered by distance from a start node, which would answer a
  traversal question.

## Alternatives considered
- A `show_visual` tool call: needs a tool round trip, and the Claude Code
  provider would have to route it through MCP back to the browser; the
  visual would also sit apart from the sentence that uses it.
- Model-drawn SVG or HTML: inconsistent look, unsafe to render, unreliable.

## Consequences
- A new kind is a schema and prompt line in core, a figure registered in
  `app/src/visuals/Visual.tsx`, examples on `/design`, and a test.
- Steps list only what changes; a frame inherits the earlier ones.
