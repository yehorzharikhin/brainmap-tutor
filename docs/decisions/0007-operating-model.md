# 0007. Operating model: roles, phases, project memory

- Date: 2026-11-26
- Status: Accepted

## Context
Work runs in many Claude Code sessions with a weekly usage limit. Long sessions
were expensive, and knowledge lived in long logs that each session re-read.

## Decision
- The owner decides product, scope, look and feel, naming, and anything public
  or irreversible; the team (Claude Code) decides implementation and records it.
- Roles: Product lead, Design lead, Engineering lead (the main session), QA / UX
  researcher, Maintainer, Cost controller. Helpers run on cheaper models.
  Details in `docs/OPERATING_MODEL.md`; agents in `.claude/agents/`.
- One phase per fresh session. Project memory lives in files: the roadmap, the
  progress log with a handoff note per phase, and these decision records.
- Every phase ends at a checkpoint with a fixed report format.

## Alternatives considered
- One long session per day: context grows, every turn costs more.
- Ask the owner about everything: slow, and not their job.

## Consequences
- A fresh session reads `CLAUDE.md`, the roadmap and the latest handoff, and
  only the spec sections it needs.
- Handoff notes must be complete, or work is lost between sessions.
