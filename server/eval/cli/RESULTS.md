# What Codex and Cursor send per Brain turn (S-290)

Written by `server/eval/cli/report.ts` from `results/`. Codex: codex-cli 0.172.0 (`npm i --prefix .tools/codex @openai/codex`), measured 2026-11-30. Cursor CLI: 2026.11.30-6facbbb, downloaded, not signed in: not measured yet.

## How

Real Brain turns (`buildServer` on a fresh demo database, the real `codexProvider` and the real Codex CLI) for one fixed session per learning mode: a learn kickoff on gradient descent, four learner messages, the end turn (`session.ts`). Codex’s built-in OpenAI provider is pointed at a local fake Responses endpoint (`fake-openai.ts`, WebSocket and SSE, a short canned reply of about 70 tokens), so no account or network is used. Every request is counted with o200k_base (`js-tiktoken`) and split into parts (`tokens.ts`); tool definitions are counted as their JSON. "Prefix shared" is the run of tokens a request has in common with the previous one: what a prompt cache could reuse. Real replies are longer than the canned one, so the conversation part grows faster in real use.

```
pnpm eval:cli:codex --label after          # the fake, all three modes
pnpm eval:cli:codex --label real --real    # your own signed-in Codex: real cache hits (spends a little of the plan)
pnpm eval:cli:cursor --label first         # the Cursor CLI, signed in (spends a little of the plan)
pnpm --filter @brain/server exec tsx eval/cli/report.ts
```

## Codex: tokens per turn, before and after the lean overrides

| Mode | Tokens per turn (mean of 6) | Codex’s own part per turn | Brain’s prompt and context | Prefix shared with the last turn | Effort sent | prompt_cache_key |
|---|---|---|---|---|---|---|
| efficient | 11612 → 6466 (−44%) | 7641 → 2495 | 3456 | 99% → 97% | low | new every turn |
| balanced | 13063 → 7915 (−39%) | 7643 → 2495 | 4948 | 99% → 98% | low | new every turn |
| max | 13488 → 8342 (−38%) | 7641 → 2495 | 5045 | 98% → 97% | low | new every turn |

Lean (in `CODEX_OVERRIDES`, `server/src/ai/providers/codex.ts`): each cut measured alone on a bare one-line turn (tokens it saves): sub-agent tools and role messages `agents.enabled=false` 2,052; web search off (already there) 2,859; shell `features.shell_tool=false` 758; goals 664; `tools.experimental_request_user_input.enabled=false` 563; skills list `skills.include_instructions=false` 511; collaboration-mode message 206; environment context (cwd, shell, date) 172; sleep tool 112; image viewing 100; permissions message 70. The rest of the list (plugins, browser and computer use, image generation, tool suggestions, plan tool, unified exec, apps) changed nothing here, signed in with a key; they stay off in case a ChatGPT sign-in turns them on. Codex’s own coding instructions (5k tokens) were already replaced by Brain’s prompt (`model_instructions_file`).

What stays: Codex’s code-mode tool `exec` with `wait` and `send_message_to_user_async`, 2,495 tokens. Every model in Codex 0.172’s catalog is `code_mode_only`; switching its host off (`features.code_mode_host=false`) leaves the tool in place and only makes it fail, and Brain’s lookup tool runs through it. The effort Brain asks for is sent (`reasoning.effort` low on every tutor turn), with `text.verbosity` low.

Found on the way:

- **The lookup tool never reached the model.** Codex starts MCP servers lazily and leaves one that is not ready out of the first request; a stateless turn has only that request. `mcp_optional_startup_grace_ms=10000` (only when a lookup is offered) makes it wait; the request then lists `mcp__brain` as a deferred tool namespace.
- **The prompt cache key changes every turn.** Codex sends `prompt_cache_key` = its thread id, and every `codex exec --ephemeral` is a new thread. OpenAI routes its cache by that key with the prefix, so a stateless turn may get few or no cache hits even though its prefix is stable (97-99% of each request is the previous request). No config key or environment variable sets it. `codex exec resume <thread>` keeps the key (checked with the fake) and sends exactly the previous request plus the reply and the new message; its `turn.completed` usage then counts the whole thread, not the turn. Whether real turns hit the cache is one command on a signed-in account: `pnpm eval:cli:codex --label real --real`.
- Each turn also opens a WebSocket warm-up (`generate: false`) with no input; it is not counted.

### Per turn and part, before

| Mode | Turn | Codex's own instructions | Brain's prompt and topic context | Tool definitions | Environment context, AGENTS.md, repo | The conversation (stdin) | Other Codex additions | Total | Stable prefix | Effort |
|---|---|---|---|---|---|---|---|---|---|---|
| efficient | 1 kickoff | 0 | 3456 | 6150 | 142 | 58 | 1349 | 11155 | 0 | low |
| efficient | 2 message | 0 | 3456 | 6150 | 142 | 230 | 1349 | 11327 | 11206 | low |
| efficient | 3 message | 0 | 3456 | 6150 | 142 | 391 | 1349 | 11488 | 11378 | low |
| efficient | 4 message | 0 | 3456 | 6150 | 142 | 552 | 1349 | 11649 | 11539 | low |
| efficient | 5 message | 0 | 3456 | 6150 | 142 | 730 | 1349 | 11827 | 11700 | low |
| efficient | 6 end | 0 | 3456 | 6150 | 142 | 1126 | 1349 | 12223 | 11878 | low |
| balanced | 1 kickoff | 0 | 4948 | 6150 | 144 | 65 | 1349 | 12656 | 0 | low |
| balanced | 2 message | 0 | 4948 | 6150 | 144 | 217 | 1349 | 12808 | 12707 | low |
| balanced | 3 message | 0 | 4948 | 6150 | 144 | 358 | 1349 | 12949 | 12859 | low |
| balanced | 4 message | 0 | 4948 | 6150 | 144 | 499 | 1349 | 13090 | 13000 | low |
| balanced | 5 message | 0 | 4948 | 6150 | 144 | 657 | 1349 | 13248 | 13141 | low |
| balanced | 6 end | 0 | 4948 | 6150 | 144 | 1033 | 1349 | 13624 | 13299 | low |
| max | 1 kickoff | 0 | 5045 | 6150 | 142 | 160 | 1349 | 12846 | 0 | low |
| max | 2 message | 0 | 5045 | 6150 | 142 | 406 | 1349 | 13092 | 12897 | low |
| max | 3 message | 0 | 5045 | 6150 | 142 | 641 | 1349 | 13327 | 13143 | low |
| max | 4 message | 0 | 5045 | 6150 | 142 | 876 | 1349 | 13562 | 13378 | low |
| max | 5 message | 0 | 5045 | 6150 | 142 | 1128 | 1349 | 13814 | 13613 | low |
| max | 6 end | 0 | 5045 | 6150 | 142 | 1598 | 1349 | 14284 | 13865 | low |

### Per turn and part, after

| Mode | Turn | Codex's own instructions | Brain's prompt and topic context | Tool definitions | Environment context, AGENTS.md, repo | The conversation (stdin) | Other Codex additions | Total | Stable prefix | Effort |
|---|---|---|---|---|---|---|---|---|---|---|
| efficient | 1 kickoff | 0 | 3456 | 2495 | 0 | 58 | 0 | 6009 | 0 | low |
| efficient | 2 message | 0 | 3456 | 2495 | 0 | 230 | 0 | 6181 | 6036 | low |
| efficient | 3 message | 0 | 3456 | 2495 | 0 | 391 | 0 | 6342 | 6208 | low |
| efficient | 4 message | 0 | 3456 | 2495 | 0 | 552 | 0 | 6503 | 6369 | low |
| efficient | 5 message | 0 | 3456 | 2495 | 0 | 730 | 0 | 6681 | 6530 | low |
| efficient | 6 end | 0 | 3456 | 2495 | 0 | 1126 | 0 | 7077 | 6708 | low |
| balanced | 1 kickoff | 0 | 4948 | 2495 | 0 | 65 | 0 | 7508 | 0 | low |
| balanced | 2 message | 0 | 4948 | 2495 | 0 | 217 | 0 | 7660 | 7535 | low |
| balanced | 3 message | 0 | 4948 | 2495 | 0 | 358 | 0 | 7801 | 7687 | low |
| balanced | 4 message | 0 | 4948 | 2495 | 0 | 499 | 0 | 7942 | 7828 | low |
| balanced | 5 message | 0 | 4948 | 2495 | 0 | 657 | 0 | 8100 | 7969 | low |
| balanced | 6 end | 0 | 4948 | 2495 | 0 | 1033 | 0 | 8476 | 8127 | low |
| max | 1 kickoff | 0 | 5045 | 2495 | 0 | 160 | 0 | 7700 | 0 | low |
| max | 2 message | 0 | 5045 | 2495 | 0 | 406 | 0 | 7946 | 7727 | low |
| max | 3 message | 0 | 5045 | 2495 | 0 | 641 | 0 | 8181 | 7973 | low |
| max | 4 message | 0 | 5045 | 2495 | 0 | 876 | 0 | 8416 | 8208 | low |
| max | 5 message | 0 | 5045 | 2495 | 0 | 1128 | 0 | 8668 | 8443 | low |
| max | 6 end | 0 | 5045 | 2495 | 0 | 1598 | 0 | 9138 | 8695 | low |

Parts: Codex's own instructions; Brain's prompt and topic context; Tool definitions; Environment context, AGENTS.md, repo; The conversation (stdin); Other Codex additions.

## ChatGPT Plus: an hour of study (estimated)

The rate in `core/src/plan-estimates.ts` (`PLANS["chatgpt-plus"].uncachedPerHour`): turns per hour, new tokens per turn and output per turn from the Claude evals (`server/eval/tutor/results/final-a.json`, `final-b.json`; Claude Code’s own additions are nearly nothing: no tools, its prompt replaced), Codex’s 2,495 tokens of tools added to every request (counted once per session when the cache works). Low: OpenAI’s cache serves each turn’s prefix, so a turn costs its new part and its output. High: no cache hits, so every turn costs its whole request. Same tokenizer assumed; output at low effort assumed like Claude’s. The Plus limit (about 6.0M uncached tokens a week) is a community measurement, still an estimate.

| Mode | Uncached tokens per hour, cache works → no cache hits | 10 hours of a Plus week |
|---|---|---|
| efficient | 128k → 705k | 21% → 118% |
| balanced | 115k → 723k | 19% → 121% |
| max | 124k → 698k | 21% → 116% |

Before the lean overrides the same estimate was 26-30% (cache works) to 157-174% (no cache hits) per 10 hours; the former estimate from Claude’s numbers alone was 15-17%.

## Cursor

The CLI (`agent`, version 2026.11.30-6facbbb) is Node: the installer script only downloads `downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz` and links it into `~/.local/bin`; it was unpacked into `.tools/cursor/<version>/` instead. It refuses to send anything before sign-in (`Authentication required`), and it is not signed in here, so nothing was measured. Cursor adds its own system prompt and tools on its servers, so a fake endpoint would not show them; the CLI’s own usage report does. What was checked offline:

- `--endpoint <url>` (or `CURSOR_API_ENDPOINT`) is honoured over plain HTTP: with a dummy key, its first request (`/auth/exchange_user_api_key`) reached the counting proxy (`cursor-proxy.ts`, HTTP/2 without TLS and HTTP/1.1 on one port, forwarding to `api2.cursor.sh` over TLS, Connect/gRPC frames unpacked into protobuf strings). So the proxy can count what the client uploads, with no certificate tricks.
- Brain’s Cursor run is already lean where it can be checked offline: an empty workspace of Brain’s own per prompt (AGENTS.md and `.cursor/cli.json` only), `--mode ask`, `--trust`, writes, shell and web denied, no `--force`, MCP only for a lookup. The CLI has hidden flags that would cut more, not yet measured: `--exclude-workspace-context` strips rules, skills, transcripts and notes, AGENTS.md included (the `bare` variant of the measurement puts Brain’s prompt in the message instead); effort rides on the model id (`--model "name[effort=low]"`), which needs a named model, not the account default.
- `CURSOR_EMIT_MODEL_CALL_USAGE=1` makes the CLI report usage per model call; the measurement sets it.

To measure, once signed in (the owner, in a terminal at the repo root):

```
.tools/cursor/2026.11.30-6facbbb/cursor-agent login
pnpm eval:cli:cursor --label first
pnpm eval:cli:cursor --label first --variant bare
pnpm --filter @brain/server exec tsx eval/cli/report.ts
```
