# 0008. In-app, model-agnostic tutor sharing the MCP tool contract

- Date: 2026-11-26
- Status: Accepted (direction; implementation details are decided in the phase that builds it)

## Context
The tutor ran only in Claude Code, launched in a terminal. Other people should
use Brain with their own AI (Anthropic, OpenAI, local models), inside the app,
with nothing hosted by the project. An in-app tutor was rejected earlier and is
now wanted.

## Decision
- The main tutor path is a chat inside the app; terminal launch stays as an
  advanced fallback.
- A provider layer gives one interface over model APIs: Anthropic, an
  OpenAI-compatible adapter (OpenAI, Ollama and other local or hosted
  endpoints), and possibly Claude Code in headless mode.
- The model reaches learner state through function calling with the same tools
  and payloads as the MCP server; both call one shared implementation, never a
  fork.
- Visuals are emitted as JSON specs and rendered by the app in its own theme.
- Keys are stored locally and sent only to the provider the user chose.
- Usage is protected: a cheap and a strong model per task, prompt caching where
  supported, compact context, thread summaries, a usage meter and budget.

## Alternatives considered
- Keep Claude Code only: excludes users of other AIs and needs a terminal.
- A hosted backend proxying model calls: costs money and holds user data.

## Consequences
- The tutor skill's pedagogy must be expressed as provider-neutral prompts.
- Tool definitions become the single contract for MCP and in-app use.
