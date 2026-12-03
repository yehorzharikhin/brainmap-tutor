# Claude Code mods

Five outside mods for the build sessions. Each one is installed per machine
from a pinned commit that was read in full before it was installed. None is
committed to this repository: their folders are in `.gitignore`. They are
the default set for a new project too (the Phase 10 operating-model kit).

| Mod | From (commit) | Does | Set to |
|---|---|---|---|
| human-gate | davila7/claude-code-templates `3e02837a6540`, `cli-tool/components/mods/security/human-gate` | Holds for a person (auto mode and allow rules cannot approve it): pushes to `main`, package and release publishes, deploys, outbound messages and artifact publishes, destructive SQL | Plus our extra patterns: `gh repo create/delete/fork/rename/archive/edit`, `gh release delete`, `gh api` DELETE, remote branch deletes, `git branch -D`, `git clean -f`, `git reset --hard`, `rm -r`/`-f`, `find -delete`, any MCP `delete_`/`remove_`/`unpublish_` tool. The read-only fast lane is off, so permissions are otherwise unchanged. `/human-gate` lists the rules |
| Cache Control | davila7/claude-code-templates `3e02837a6540`, `…/observability/prompt-cache-control` | A prompt-cache meter above the prompt: hit rate, countdown to expiry, when to `/compact` | Defaults. `/cache` opens the table |
| plan-progress | zycck/claude-mods `aa1c260a1fd0`, `plugins/plan-progress` | Progress bars for the model's plan, one strip per subagent, a tok/s figure | Its sounds removed. Our Stop/Notification hook (`[done]`/`[waiting]` loud, a permission prompt soft) is the one sound system. A folder install, so it never checks for updates or updates itself |
| Flightdeck | scasella/claude-flightdeck `626cc0b46d41` | A watch-only dashboard: context and cost, every permission check, subagent cards. It docks beside the transcript in a terminal ≥ 144 columns; `/flightdeck` opens it anywhere | Defaults. No network, processes or files |
| secret-box | ray-amjad/claude-code-mods `d0e729f92483`, `plugins/secret-box` | Keys never reach the conversation. `request_secret` opens a masked box and writes `.env`; keys in prompts and tool output come back as `[REDACTED-SECRET-…]`; committing `.env` is refused | Defaults (`pii` off) |

**Install** (from the repository root; a clone of each repository at the
commit above):

```sh
rsync -a --exclude .git --exclude tests --exclude media <mod folder>/ .claude/skills/<name>/
claude plugin validate .claude/skills/<name>
```

Use plan-progress without its `sounds/` folder. Do not use the
`npx claude-code-templates` installer: it fetches the newest copy, not the
one that was read, and it reports each install to the site's analytics.
`human-gate`'s options sit in the user settings, under
`pluginConfigs["human-gate@skills-dir"]`. The mods load at the next session
start. To update one, read the new commit's diff first.

**Not installed:** Time Machine (midudev/better-claude). Its snapshots are
commits under `refs/time-machine/*`, labelled with the first 60 characters
of each prompt and holding untracked files. The privacy check's `history`
and `--publish` modes read every ref (`git log --all`), so they would scan
those snapshots. Claude Code's own `/rewind` covers file-tool edits.
