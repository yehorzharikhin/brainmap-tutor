# Decision records

One file per significant decision: `NNNN-short-title.md`, numbered in order,
never renumbered. A changed decision gets a new record that supersedes the old
one (and the old one's status says so). Public: no personal data.

Write one when a choice is hard to reverse, shapes several parts of the code,
or would make a newcomer ask "why is it like this?". Small choices go in the
phase's progress log instead.

## Template

```markdown
# NNNN. Title

- Date: YYYY-MM-DD
- Status: Accepted | Superseded by NNNN | Deprecated

## Context
What forced a decision.

## Decision
What we do.

## Alternatives considered
- Option: why not.

## Consequences
What gets easier, what gets harder, what to watch.
```

## Index

| # | Decision | Status |
|---|---|---|
| [0001](0001-stack.md) | TypeScript monorepo: Vite + React, Fastify + SQLite, pure `core/` | Accepted |
| [0002](0002-public-code-private-data.md) | Public code repo, personal data in a nested private repo | Accepted |
| [0003](0003-mcp-thin-client.md) | The MCP server is a stateless client of the local server | Accepted |
| [0004](0004-fsrs-memory.md) | FSRS memory cards with the classic decay curve | Accepted |
| [0005](0005-relief-terrain-rendering.md) | The map's relief is a height field drawn from cached bitmaps | Accepted (drawing superseded by 0025 on the GPU) |
| [0006](0006-design-direction-relief.md) | Design direction B, "Relief" | Accepted |
| [0007](0007-operating-model.md) | Operating model: roles, phases, project memory | Accepted |
| [0008](0008-model-agnostic-tutor.md) | In-app, model-agnostic tutor sharing the MCP tool contract | Accepted (direction) |
| [0009](0009-map-shows-verified-knowledge.md) | The map shows verified knowledge; guesses are drawn dimmer | Accepted |
| [0010](0010-extension-points.md) | Features arrive as modules at a few extension points | Accepted |
| [0011](0011-ai-providers.md) | AI providers, including a Claude subscription through the learner's own Claude Code | Accepted |
| [0012](0012-visual-specs.md) | Visuals are JSON specs in the tutor's text, drawn by the app | Accepted |
| [0013](0013-map-changes-as-proposals.md) | Map changes are proposals: drafted by the learner's model, previewed, applied in one step | Accepted |
| [0014](0014-visual-kinds-and-what-works.md) | Six visual kinds drawn by the app, and visuals that learn what works | Accepted |
| [0015](0015-inputs-everywhere.md) | Dictation in every browser, attachments in Learn, refining drafts, topics from chat | Accepted |
| [0016](0016-courses-and-visuals-from-use.md) | Courses as part of the map, and visuals that learn from use | Accepted |
| [0017](0017-composite-visuals-and-sketch.md) | Linked panels, four more kinds, and a hand-drawn style | Accepted |
| [0018](0018-one-command-and-safe-updates.md) | One command to install and start, and updates that keep everything | Accepted |
| [0019](0019-lean-tutor-turns.md) | Lean tutor turns: one request, writes in reply blocks | Accepted |
| [0020](0020-learners-on-one-install.md) | Several learners on one install | Accepted |
| [0021](0021-one-tracker-and-team-loops.md) | One tracker, team loops, scripted rituals | Accepted |
| [0022](0022-the-tutor-tunes-itself.md) | The tutor tunes itself: small changes with a log and Revert | Accepted |
| [0023](0023-steps-inside-a-level.md) | Steps of half an hour inside a level; levels shown without their evidence | Accepted |
| [0024](0024-chatgpt-and-cursor-subscriptions.md) | ChatGPT and Cursor subscriptions through the learner's own CLIs | Accepted |
| [0025](0025-relief-on-the-gpu.md) | The relief is drawn by the GPU; the 2D tiles stay as the fallback | Accepted |
| [0026](0026-themes-are-a-palette-a-mode-and-a-scene.md) | A theme is a palette, a mode and an optional scene | Accepted |
| [0027](0027-a-drop-is-solved-then-slides.md) | A drop is solved at once, then slides; nothing else moves | Accepted |
| [0028](0028-the-form-is-unreachable-from-tests.md) | The feedback form is unreachable from tests, CI and scripts | Accepted |
| [0029](0029-scenes-run-on-the-map.md) | An animated scene is a lazy module on the map's GPU path | Accepted |
| [0030](0030-a-thread-is-a-cached-append-only-prefix.md) | A tutor thread is a cached, append-only prefix | Accepted |
| [0031](0031-scenes-live-in-map-space.md) | A scene's agents and effects live in map space | Accepted |
| [0032](0032-measure-pairwise-then-cut.md) | Tokens are cut only after a pairwise eval can see the change | Accepted |
| [0033](0033-outside-design-tools-polish-only.md) | Outside design tools are for polish only; the design is locked | Accepted |
| [0034](0034-no-personal-data-in-the-public-repo.md) | No personal data in the public repo, checked from the data itself; the release is a fresh repo | Accepted |
| [0035](0035-the-public-repo-is-the-main-line.md) | The public repo is the main line; old installs move on their next update | Accepted |
| [0036](0036-gemini-by-key-and-by-cli.md) | Gemini by API key, and through the learner's own Gemini CLI | Accepted |
| [0037](0037-brain-answers-only-its-own-page.md) | Brain answers only its own page on this computer | Accepted |
