# 0036. Gemini by API key, and through the learner's own Gemini CLI

- Date: 2026-12-07
- Status: Accepted

## Context
Learners asked to use Gemini. Google offers two ways a local app can reach it:
the Gemini API with a key from Google AI Studio (a free tier covers the Flash
models up to a daily limit), and Gemini CLI, Google's command-line agent,
signed in with a Google account, a key or Vertex AI. ADR 0024 added ChatGPT and
Cursor plans by running their official CLIs; this is the same question for
Google.

## What the terms say (read on 2026-12-07; quoted)
Gemini CLI's terms and privacy page (last updated 2026-04-10) lists as a
violation: "Directly accessing the services powering Gemini CLI (for example,
the Gemini Code Assist service) using third-party software, tools, or
services", with the example "(for example, using OpenClaw with Gemini CLI
OAuth) is a violation of applicable terms and policies", and: "Such actions may
be grounds for suspension or termination of your account." Its pages also say
free-tier and Google One users were moved from Gemini CLI to Antigravity CLI on
2026-06-18. Brain does not touch the sign-in or the service: it runs the
official `gemini` binary, as it runs `codex` and `agent`. That is not what the
example describes, but it is close enough that a learner's Google account is
at some risk. API-key use falls under the Gemini API terms, which allow apps.

## Decision
- **Gemini API key** (`providers/gemini.ts`): Google's OpenAI-compatible
  endpoint through the existing `openai.ts` streaming and tool calls, Gemini's
  own key name (`GEMINI_API_KEY`), model ranking, prices and error wording.
  The recommended way.
- **Gemini CLI** (`providers/gemini-cli.ts`): the learner's own `gemini`,
  headless with stream-json, one stateless turn at a time. The tutor prompt
  replaces Gemini's (`GEMINI_SYSTEM_MD`). It runs from a folder of Brain's own
  whose `.gemini/settings.json` (workspace settings win over the learner's;
  system settings would need a folder owned by root) allows only Brain's MCP
  tools by name (`tools.core`: `mcp_brain_<tool>`, so no built-in or future
  tool), reads no GEMINI.md (`context.fileName` set to a name no file has), and
  turns off skills, hooks, sub-agents, telemetry and update checks;
  `--extensions none`, `--allowed-mcp-server-names brain`. Flash by default:
  the CLI's `auto` adds two router requests a turn. Settings shows Google's
  warning whenever the CLI is signed in with a Google account.
- Checked against Gemini CLI 0.72.1 pointed at a local fake endpoint: the
  request carried only the tutor prompt, the CLI's short session note and the
  message, no tools without a lookup, and only `mcp_brain_search_topics` with
  one; a tool call ran without an approval prompt.

## Consequences
- Seven ways to connect; the CLI one says plainly that a key is safer.
- A future CLI that renames MCP tools would drop Brain's lookup (a turn still
  works without it); `server/test/cli-providers.test.ts` pins the names.
