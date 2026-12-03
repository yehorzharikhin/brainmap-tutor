# 0011. AI providers, including a Claude subscription through Claude Code

- Date: 2026-11-26
- Status: Accepted

## Context
The in-app tutor (0008) needs one way to talk to several kinds of model:
API keys (Anthropic, OpenAI), local OpenAI-compatible servers, and a Claude
subscription, which many learners have instead of an API key. A subscription
has no public API; Claude Code, which the learner installs and signs in to
themselves, can run headless (`claude -p`).

## Decision
- One `Provider` contract (`server/src/ai/types.ts`): a turn goes in, a stream
  of deltas (text, tool start/end, usage, the provider's own conversation id)
  comes out. API providers run the tool loop themselves through `runTool`; a
  provider that drives its own agent reaches the same tools over MCP.
- Registry order, which is also the default choice: Claude subscription,
  Anthropic API key, OpenAI-compatible (any base URL).
- **Claude subscription** runs the learner's installed, unmodified `claude`
  binary in headless mode with stream-json output: one Claude Code session
  per thread (`--session-id`, then `--resume`), Brain's tutor prompt as the
  system prompt, every built-in tool off (`--tools ""`), only Brain's MCP
  server (`--strict-mcp-config`) and only the tutor tools pre-approved
  (`--allowedTools`, `--permission-mode dontAsk`). It runs in a working folder
  inside the data directory, never the repository. API keys are removed from
  the child's environment so the subscription is what gets used.
- Brain never offers a Claude sign-in, never reads, stores or forwards Claude
  credentials, and never routes anyone else's requests: each learner runs it
  on their own computer, with their own sign-in. Settings say so in plain
  words ("your plan's terms apply"), and the product never uses Claude's
  name or logo as its own.
- Keys for the API providers live in one local file (`<private dir>/.env`,
  ignored by both repositories) or in the environment; they are sent only to
  their provider and never back to the browser.
- Protecting limits: a strong model for teaching and a light one for reviews,
  quizzes, practice and summaries; cached prompt prefixes (pedagogy, then the
  thread's context); long threads folded into summaries; a usage ledger and
  an optional daily token budget that asks before going over.

## Why the subscription provider is offered
Claude Code's legal and compliance page (read on 2026-11-26) bars third-party
developers from offering Claude.ai login in their products or routing
requests through subscription credentials on behalf of their users, and says
products built on Claude should use API keys; it also says this does not
prevent an end user from signing in to the unmodified Claude Code binary with
their own subscription, and that subscription limits assume ordinary,
individual use. Brain is a local launcher of the learner's own Claude Code
for their own study, which is the case the carve-out describes. This is a
reading, not legal advice; before any public release the owner decides
whether to ask Anthropic, and the API-key provider stays the documented path
for anyone unsure.

## Alternatives considered
- The Claude Agent SDK with subscription login: the SDK documentation says
  third parties may not offer claude.ai login through it.
- API keys only: excludes learners who have a subscription and no key.
- A provider per vendor SDK for OpenAI-compatible endpoints: plain fetch with
  a base URL covers OpenAI and local servers with no extra dependency.

## Consequences
- A new provider is one file plus a line in the registry and a
  recorded-response test (`server/test/ai.test.ts`).
- The Claude subscription provider depends on Claude Code's headless flags;
  a change there breaks it, and the test with a fake `claude` binary pins
  the arguments we rely on.
- Usage on a subscription is shown as tokens with an API-equivalent cost, not
  as a bill.
