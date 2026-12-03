# 0024. ChatGPT and Cursor subscriptions through the learner's own CLIs

- Date: 2026-11-28
- Status: Accepted (the terms reading below is for the owner to confirm before the public release)

## Context
Friends who would use Brain pay for ChatGPT or Cursor, not for Claude or an
API key (S-167, S-168). Like Claude (0011), neither plan has a public API of
its own, but each ships an official command-line agent that the learner
installs and signs in to themselves, with a documented non-interactive mode:
OpenAI's Codex CLI (`codex exec`) and the Cursor CLI (`agent -p`).

## What the terms say (read on 2026-11-28; quoted, not paraphrased)

### Codex (ChatGPT plan)
For:
- The Codex pricing page lists the row "Codex SDK, `codex exec`, and
  scriptable workflows" as available on Plus, Pro, Business and Enterprise
  (learn.chatgpt.com/docs/pricing).
- Codex SDK page: "Use the SDK when you need to: … Build Codex into your own
  internal tools and workflows; Integrate Codex within your own application".
- Non-interactive mode: "`codex exec` reuses saved CLI authentication by
  default."
- Usage Policies (effective 2026-11-20): the prior-approval rule for
  "a model-access intermediary platform or other service that enables third
  parties to directly access OpenAI models" … "does not apply solely because
  an application integrates OpenAI models to power its features or
  functionality."

Against, or to keep in mind:
- Terms of Use: "You may not share your account credentials or make your
  account available to anyone else"; under what you cannot do: "Modify,
  copy, lease, sell or distribute any of our Services", "Automatically or
  programmatically extract data or Output", "circumvent any rate limits or
  restrictions or bypass any protective measures or safety mitigations".
- Codex authentication page: "Use API key authentication for programmatic
  Codex CLI workflows, such as CI/CD jobs. Don't expose Codex execution in
  untrusted or public environments." (a recommendation, aimed at CI).
- Help Center: "When you sign in to Codex using an existing ChatGPT account,
  the ChatGPT Terms of Use and Privacy Policy … apply".

Reading: **allowed**. The learner runs OpenAI's own, unmodified client, on
their own computer, under their own account, through the scripting
interface OpenAI documents for their plan. Brain never sees credentials,
shares an account, resells anything or routes anyone else's requests. The
"programmatically extract" line is about scraping, not the documented exec
mode. OpenAI also runs "Sign in with ChatGPT" for open-source apps (preview,
Plus and Pro), which is the route to take if the owner wants an explicit
approval rather than a reading.

### Cursor (Cursor plan)
For:
- CLI overview: "Use print mode for non-interactive scenarios like scripts,
  CI pipelines, or automation".
- Help: "Can I use the CLI for automation? Yes. Use headless mode for
  scripts, CI pipelines, and GitHub Actions".
- Headless docs: "Use Cursor CLI in scripts and automation workflows"; teams
  have a control to "Disable CLI headless mode", so it is on unless an admin
  turns it off.
- API keys page: a personal key is for "Your own scripts, the Cursor CLI, and
  the SDK"; the SDK page: "User API keys bill to that user's plan."

Against, or to keep in mind:
- Acceptable Use Policy (2026-08-11), which applies "regardless of
  subscription tier or how the Service is accessed", lists "Accessing the
  Service through automated or non-human means, whether through a bot,
  script, or otherwise", and "Misleading others or not being transparent
  regarding your use of AI, including by … providing services that appear to
  be from you, when they are in fact from Anysphere".
- Terms of Service (2026-09-03) §1.5: no "rent, lease, lend, or sell the
  Service", no use "to develop or train a model that is competitive with the
  Service", no "harvest, scrape, or extract data from the Service".

Reading: **unclear, leaning allowed**. Cursor's own documentation invites
exactly this use (the learner's own scripts driving the CLI in print mode);
the one AUP line, read literally, would also forbid the scripts and CI runs
Cursor documents, so it is read as aimed at bots and abuse. Brain says
plainly that the replies come from the learner's Cursor. Before the public
release the owner decides whether to ask Cursor (the contact in its terms);
until then this option is labelled like the others: "your plan's terms
apply".

Neither is "clearly not allowed", so both are built. If either turns out not
to be allowed, the closest allowed paths already exist: the OpenAI API key
option (and, for Cursor, a personal Cursor API key is documented for the CLI),
or a local model through the OpenAI-compatible option.

## Decision
- Two providers beside Claude Code (`server/src/ai/providers/codex.ts`,
  `cursor.ts`) on a shared helper (`cli.ts`: find the binary per OS, start it
  without a shell, read its output by line). Registry order: Claude, ChatGPT
  (Codex), Cursor, then the two API-key options; Connect your AI shows them in
  two rows (plans, keys).
- **Stateless turns, like Claude Code (S-73):** Brain keeps one thread per
  topic and passes the compact history in; neither CLI keeps a session
  (`codex exec --ephemeral`; Cursor gets no `--resume`). Resuming the CLI's own
  session would replay a growing transcript every turn. The tutor contract is
  unchanged: the same prompt, blocks at the end of the reply, visuals as
  specs, compact context.
- **Codex:** `codex exec --json --ephemeral --skip-git-repo-check --sandbox
  read-only --ignore-user-config --ignore-rules`, `approval_policy="never"`,
  hooks, apps, memories, sub-agents and web search off, no update check,
  reasoning low (medium for the strong summary) and not shown. The tutor
  prompt replaces Codex's built-in coding instructions
  (`model_instructions_file`), so a turn carries Brain's prompt and little
  else; if a plan refuses that, the prompt goes in as the working folder's
  `AGENTS.md` instead, from then on. The message goes on stdin. Pictures with
  `-i`.
- **Cursor:** `agent -p --output-format stream-json --stream-partial-output
  --mode ask --trust --workspace <Brain's own folder>`, never `--force`. The
  CLI has no system-prompt flag, so the prompt is that folder's `AGENTS.md`
  (one folder per prompt, reused), and the folder's `.cursor/cli.json` denies
  writes, shell and web. The message is the last argument, or a file in the
  folder when it is long or a shell is unavoidable; pictures as files the
  agent reads.
- **The lookup tool:** on a course topic Brain's MCP server is added for that
  turn, listing only `get_course_materials` (`BRAIN_TOOLS`), approved in
  advance (Codex `default_tools_approval_mode="approve"`, Cursor
  `--approve-mcps`).
- **Sign-in:** Brain never signs anyone in and never reads credential files.
  It asks the CLI (`codex login status`, `agent status`), and shows Ready, not
  signed in, or not found with the install command for this OS and the
  sign-in command. Keys in the environment that would move billing away from
  the plan (`CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `OPENAI_API_KEY`,
  `CURSOR_API_KEY`, `CURSOR_AUTH_TOKEN`) are removed from the child's
  environment; a Codex signed in with an API key is ready with a warning.
- The OpenAI API option is renamed "OpenAI key or compatible" and says "A
  ChatGPT subscription isn't an API key; use the ChatGPT (Codex) option."

## Alternatives considered
- Resuming the CLI's own session per topic (`codex exec resume`, Cursor
  `--resume`): fewer bytes sent, but each turn re-reads the whole transcript,
  so more tokens; and a lost session breaks the thread.
- "Sign in with ChatGPT" in Brain (OpenAI's open-source programme): explicit
  approval, but Brain would hold OAuth tokens, and it is a preview for some
  plans only. Kept as the route if the owner wants it.
- Cursor's ACP mode (`agent acp`) for a custom client: richer, but more code
  for the same turn; print mode is enough.

## Consequences
- Codex sends each message whole: its text appears a message at a time, not
  word by word. Cursor streams word by word.
- Some of the learner's own setup cannot be switched off for one run:
  Codex's global `~/.codex/AGENTS.md`; Cursor's User Rules, global MCP
  servers and hooks, and Claude Code's hooks and skills that Cursor imports
  while "Include Third-Party Plugins, Skills, and Other Configs" is on.
  Cursor also keeps its own agent prompt under ours, so its turns cost more
  tokens than Codex or Claude Code.
- Both providers depend on documented but young CLI flags; the
  recorded-response tests (`server/test/cli-providers.test.ts`) pin the
  arguments and the event shapes we rely on. Several details could only be
  read, not run (listed in the handoff): they are checked on a real install.
- Model names differ per plan and change often: both default to the
  account's own default model ("default" passes no model flag), and Test
  connection reads the account's list (`codex debug models`, `agent models`).
