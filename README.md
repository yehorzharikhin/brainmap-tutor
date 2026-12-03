https://github.com/user-attachments/assets/fd663918-3438-4364-ae6c-231b7504aebf

# Brain

**A map of everything you know, and a tutor that teaches you on it.**
Local-first. Runs on your computer, with the AI you already have.

<p align="center">
  <a href="docs/images/demo.mp4"><img src="docs/images/demo-poster.jpg" alt="Brain's 70-second demo: one map, one question at a time" width="100%"></a>
  <br><a href="docs/images/demo.mp4"><b>▶ Watch the 70-second demo</b></a>
</p>

<p align="center">
  <img src="docs/images/themes.jpg" alt="The Brain map in six of its twelve themes: Paper, Pencil space, Sea, Dark mirrors, Grass and Wood" width="100%">
</p>

> **Early release.** Brain works end to end, but it is young.
> It is most tested with Claude Code; the Codex and Cursor CLIs and API
> keys work and are tested against stand-ins, less on real accounts.
> Every test passes on Linux. On macOS and Windows the install and unit tests
> pass, but a few browser tests still fail (on macOS, one of them is the cheat
> sheet's instructions box); the fixes are under way.
> [Tell me what breaks](https://github.com/yehorzharikhin/brainmap-tutor/issues).

## What it is

Brain helps you learn anything, and prepare for your midterms and exams.

Every topic you know or want to know sits on one map: mathematics next to
cooking, your course next to the language you are picking up. Each topic has
three levels (Basics, Solid, Mastered), the prerequisites it stands on and an
honest time estimate. The map shows what you know and what you are ready for
next. Pin an exam and Brain plans what to cover before it.

Press **Start** and the tutor teaches the next step inside the app: it asks
before it explains, draws interactive visuals when a picture helps, checks you
before you move on and writes the result back to your map by itself. Reviews
come back before you forget.

## Why

Over the last few years, learning with AI has been much more efficient for me than university courses. But I kept asking it for visuals again and again, and every new chat started from zero. I had to retell what I know, what I'm studying and what I've already covered. So I built Brain to keep everything in one place and minimize the friction around learning. It remembers what I know, shows it as a map and explains with visuals by default. It helps me learn new things and prepare for exams while it handles the rest, so as much of my time as possible goes to actually learning.

## Start

You need [Node](https://nodejs.org) 22 or newer and git. Then:

```
git clone https://github.com/yehorzharikhin/brainmap-tutor.git
cd brainmap-tutor
node brain.mjs
```

The first start installs everything (a minute or two) and opens Brain at
<http://localhost:4747>. It asks what you already know and what you are
studying, and draws your own map from that; **See an example map** shows a
made-up student's first, if you want to look around. `node brain.mjs` starts it again any day;
`node brain.mjs update` gets a new version and keeps all your progress.
Windows, macOS and Linux; step by step in **[HOW_TO_USE.md](HOW_TO_USE.md)**.

Just looking? `node brain.mjs --demo` opens the example learner's map, with
nothing of yours in it.

## Connect your AI

Brain has no AI of its own and no account with any AI company. For tutoring it
starts a tool you installed and signed in to yourself, on your own computer,
or uses an API key you paste in:

| Brain runs | Notes |
|---|---|
| [Claude Code](https://claude.com/claude-code) | The most tested. |
| [OpenAI Codex CLI](https://developers.openai.com/codex/cli) | |
| Cursor CLI | Tested least; Cursor's CLI may change. |
| An Anthropic or OpenAI API key, or any OpenAI-compatible server | You pay the provider per use. |
| A local model (Ollama, LM Studio and similar) | No key, no network. |

## How much of my plan does it use?

If the tool you connected runs on a plan, **10 hours of study** in Brain took
about:

- **0.1-0.5%** of a Claude Max 20x week (measured on a real account)
- **2-10%** of a Claude Pro week
- **13-62%** of a ChatGPT Plus week, with Codex
- **13-27%** of a Cursor Pro month

The ranges go from the token-efficient learning mode to the richest. Only the
Claude Max numbers are measured on a real account: Claude Pro is scaled from
them, and ChatGPT and Cursor are estimates (vendors do not publish their limits
in tokens). Settings → Learning mode shows the estimate for your plan, and
`node brain.mjs usage-report` measures your own.

## Your data stays yours

Everything Brain knows about you, your map, levels, notes and chats, lives in
one folder on your computer (`private/`), which is never part of the code you
downloaded. Nothing is hosted; there is no telemetry. The only things that
leave your computer are the requests to the AI you connected. Back up, export
and restore with one command each ([ADVANCED.md](ADVANCED.md)).

## Which AI can I use?

Your use stays under your own agreement with that company and counts against
your plan's limits. Brain never sees, stores or shares your sign-in, and it
runs the tool only when you start a lesson. Long or frequent sessions can use
up a plan's allowance. For anything beyond your own personal study (a class, a
team, a hosted copy), use an API key.

## More

- **[HOW_TO_USE.md](HOW_TO_USE.md)**: install, connect, build your map, every
  day, exams, shortcuts, when something goes wrong.
- **[ADVANCED.md](ADVANCED.md)**: the tutor in a terminal, where data lives,
  updates and restores, environment variables.
- **[CONTRIBUTING.md](CONTRIBUTING.md)**: how the code is laid out and how to
  work on it. **[SECURITY.md](SECURITY.md)**: reporting a vulnerability.
- **[CHANGELOG.md](CHANGELOG.md)**: what is new.

## License

MIT ([LICENSE](LICENSE)).

Made by [Yehor Zharikhin](https://www.linkedin.com/in/yehor-zharikhin/).
