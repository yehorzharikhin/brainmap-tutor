# How to use Brain

Brain is a map of what you know and what you want to learn, with a tutor that
teaches you inside the app. It runs on your own computer, with an AI you
connect yourself. Nothing is stored anywhere else.

You do not need to be a developer. You will type three short commands once;
after that it is one command to start Brain.

## 0. Install (once, about 5 minutes)

You need two free programs, **Node** (version 22 or newer) and **git**, then
three commands. Follow the part for your computer.

### Windows

1. Install **Node**: the "LTS" installer from [nodejs.org](https://nodejs.org);
   keep the default options.
2. Install **git** from [git-scm.com/downloads](https://git-scm.com/downloads);
   keep the default options.
3. Open **PowerShell** (Start menu, type "PowerShell") and type, pressing Enter
   after each line:

   ```
   git clone https://github.com/yehorzharikhin/brainmap-tutor.git
   cd brainmap-tutor
   node brain.mjs
   ```

   If Windows asks whether Node may use the network, allow it for private
   networks.

### macOS

1. Install **Node**: the "LTS" installer from [nodejs.org](https://nodejs.org).
2. **git** comes with the Mac: the first time you type `git`, the Mac offers to
   install its developer tools; say yes and wait for it to finish.
3. Open **Terminal** (Cmd+Space, type "Terminal") and type:

   ```
   git clone https://github.com/yehorzharikhin/brainmap-tutor.git
   cd brainmap-tutor
   node brain.mjs
   ```

### Linux

1. Install **Node** 22 or newer (from [nodejs.org](https://nodejs.org), or your
   distribution's package if it is new enough: `node --version` tells you) and
   **git** (`sudo apt install git` on Ubuntu or Debian).
2. In a terminal:

   ```
   git clone https://github.com/yehorzharikhin/brainmap-tutor.git
   cd brainmap-tutor
   node brain.mjs
   ```

The first start installs what Brain needs (a minute or two) and opens Brain in
your browser at **http://localhost:4747**. Keep the terminal window open while
you use Brain; it is Brain's engine.

## 1. Build your map

Brain starts with no map of its own: the first screen is **Build your map**.
It asks what you already know and what you are studying. One box, all of it
optional: your courses and exams, what you know well, what you want to learn
next. Under it: the **microphone** to talk instead of typing, the
**paperclip** for files or pictures (a CV, a syllabus, notes, a screenshot; you
can also paste or drop them), the **link** for a public web page such as a
course page. Press **Build my map** (the first time, Brain asks you to connect
your AI first: see below). It takes one to two minutes; then you see
the map before anything is kept, and **Apply** keeps it. Brain estimates your
level in every topic from what you told it, so the map shows where you stand
from the first day; the estimates are yours to correct (point at a topic:
**Know it** or **New to me**), and sessions and quick checks replace them. If you close the
window before that, the start page says the draft is waiting.

Want to see what a map looks like first? **See an example map** opens a
made-up student's map to drag and zoom around in; nothing of it is yours, and
**Build my map** brings you back. Once your map exists, a one-minute **tour**
of the app is under **Settings → Help**.

## 2. Connect your AI

**Connect your AI** opens when you first press **Build my map** (or anything
else that needs the tutor); later you reach it from the red **No AI** mark at
the top right. When the test passes, Brain carries on with what you asked for. The top row is for a plan you already
pay for, the second for an API key (point at one to read what it is):

- **Claude Code** (the most tested): Claude Code on this computer, as you
  signed in to it. If it says **found on this computer**, press **Test
  connection**. If it says **not found here**: install Claude Code
  ([claude.com/claude-code](https://claude.com/claude-code)), open a new
  terminal, type `claude`, sign in, close it, then press **Check again**.
- **Codex CLI**: OpenAI's Codex CLI, signed in with your ChatGPT account. See
  [ChatGPT or Cursor plan](#chatgpt-or-cursor-plan) below.
- **Cursor CLI**: the Cursor CLI, as you signed in to it. Same
  section below.
- **Gemini CLI**: Google's Gemini CLI, as you signed in to it. Google's terms
  warn that a Google sign-in used through other tools may get the account
  suspended, so Brain says so; the **Gemini API key** option is the safe way.
  Install it with `npm install -g @google/gemini-cli`, type `gemini` once in a
  terminal and sign in, then **Check again**.
- **Anthropic API key**: paste a key (**Get a key** opens the page). You pay
  Anthropic for what you use.
- **Gemini API key**: paste a key from Google AI Studio (**Get a key** opens
  it). A free key covers the Flash models up to a daily limit; past it, you pay
  Google.
- **OpenAI key or compatible**: paste your OpenAI API key and leave the address
  empty. A ChatGPT subscription isn't an API key; use the Codex CLI
  option. For another compatible service or a local model (Ollama, LM Studio;
  no key needed), enter its address. **Test connection** finds the models your
  account has. These two have been tested less than Claude Code.

When it says **Connected**, Brain carries on by itself after a moment. The small dot at the top right
is the tutor: green when it is ready, red when it is not; click it to change
your AI. **Connect later** skips this for now.

Your keys stay on your computer (in `private/.env`) and are only sent to the
service they belong to.

### ChatGPT or Cursor plan

Brain runs the official command-line tool of your plan on your computer,
signed in with your own account. It never sees your password, and each
reply counts against your plan like any other use; your plan's terms apply.
Brain runs the tool read-only: it cannot change files, run commands or browse.

**ChatGPT (Plus, Pro, Business): install Codex once**, then sign in:

| Your computer | Type in a terminal |
|---|---|
| macOS or Linux | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` |
| Windows (PowerShell) | `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 \| iex"` |
| Any, with Node | `npm install -g @openai/codex` |

If you use Codex only inside VS Code, Cursor or Windsurf (the ChatGPT
extension), Brain finds the copy the extension carries; nothing to install.

Then open a **new** terminal, type `codex login` and sign in with your ChatGPT
account in the browser. Close the terminal. If you once signed Codex in with
an API key, Brain says so: type `codex logout`, then `codex login`.

**Cursor: install the Cursor CLI once**, then sign in:

| Your computer | Type in a terminal |
|---|---|
| macOS or Linux | `curl https://cursor.com/install -fsS \| bash` |
| Windows (PowerShell) | `irm 'https://cursor.com/install?win32=true' \| iex` |

Then open a **new** terminal, type `agent login` and sign in in the browser.
Close the terminal. Tip: in Cursor's settings, turning off **Include
Third-Party Plugins, Skills, and Other Configs** keeps your other tools'
settings out of Brain's lessons and makes each reply cheaper.

Back in Brain, choose the option, press **Check again** until it says
**ready**, then **Test connection**. To use a different model, see
**Settings → Your AI → Models** after the test (it lists the ones your plan
has); **default** lets your plan choose.

## 3. Every day

Open **Today** and press **Start session** on the topic it recommends. The
tutor teaches you in the app: it starts with the big picture, asks before it
explains, draws a picture when one helps, and checks you before you move on.
Press **End session** when you are done: the tutor sums up, your level and
your note update, and you can **Undo**. If you just walk away, the
conversation and your time are kept and your level stays as it was; **End
session** stays in that conversation for six hours, so you can still save it
after a break. The stop button in the top bar ends a session for good,
without saving it.

Today also shows your minutes against your daily goal (set it in Settings),
the last seven days and your streak. Not in the mood for the suggestion? Open
**Learn** and type what you want, then press Enter: a topic (typos are fine)
opens; for a goal ("Fourier analysis for my exam") the tutor picks the topics
and walks you through them with **Next topic**, which saves the session you
are in first.

Already know part of it? Say so ("skip this, I did it at work"): the tutor marks
those topics as known, remembers it, and moves on.

In Learn, the two small panel buttons open your threads (left) and your level,
the topics around this one and your notes (right). Notes can be saved as
Markdown or PDF. Code the tutor writes has a **Copy** button; the `<>` button
lets you send code of your own.

**Review topics** on Today lists what is starting to fade; a review takes
about ten minutes.

**Settings** has a few things worth knowing: **Learning mode** (Token-efficient
uses less of your AI; Max learning explains more and draws more, including
small labs where you drag points and watch what changes), your **daily goal**,
and under **Help**: a one-minute **tour**, **What's new** after an update, and
**Send feedback**, which saves your note (and a screenshot, if you add one) on
your computer and can open a GitHub issue draft for you to send.

## 4. When you want something specific

- Click a topic on the **Map**: its card shows your level, the steps to the
  next one (about half an hour each) and one main button: **Learn**, or
  **Continue**, **Review** or **Practice** when that is what is due. **Quiz
  me** checks you without teaching. Tick a step when you have done it
  yourself; **More** has everything else about the topic.
- The Map has three views at the top left: **Known** (the land rises where
  you know something), **Next** (what you could start today) and
  **Foundations** (what most of the map stands on; a ring marks a weak one).
  **Key** at the bottom left explains the marks when you point at it.
- **Courses** on the Map lists your courses. Point at one to light its topics;
  click to keep it lit and to see its exams. **+ Exam** adds one; click an
  exam to choose what it covers.
- **/** finds a topic, and forgives typos.
- Press **A** (or the **+** at the top) and say what you are into: "I'm taking
  a statistics course", "add sales". The same box as Build my map: words,
  voice, files, pictures, a web page. Check the preview, then **Apply**; one
  **Undo** gives the map back as it was.
- Taking a course? In Add, write its name in **Course name** and give it the
  syllabus and worksheets (files, a link, a screenshot, or what it covers in
  your own words). Exams the syllabus
  names (midterm, final) come in with the topics each covers, dated when it
  says. The tutor reads the materials when you learn a course topic.
- A Canvas course site needs your sign-in, so Brain asks once for an access
  token and shows the two steps: open your Canvas settings (the link is
  there), press **New access token**, paste it where Brain asks. It stays on
  this computer, next to your AI keys. Any other course site behind a
  sign-in: save the page as a PDF, or take a screenshot, and attach or paste
  that.
- A **YouTube** playlist or video link is read too: every video's title and
  description (subtitles when YouTube gives them out).
- **Paste a screenshot** (Ctrl+V) anywhere: into Add, a Learn message, a
  course's materials, a session result, feedback. Pasted where no box takes
  it, it opens Add with the picture attached.
- **V** starts dictation into the text field you are in, on any screen, and
  stops it again (inside a text field: **Alt+V**). Settings has "Hold V" for
  those who prefer to hold the key while speaking.
- On the **Map** open **Courses** and click your course: **Materials** comes
  first (Files, Page, Text, or drop files on it; exams they name join the
  course), then its exams (**+ Exam** adds one; click one to tick what it
  covers), then its topics. **Prepare** (there, or on Today) walks you
  through an exam's topics one after another.
- Not sure what to add? Add's **Suggest what's next** drafts topics just past
  what you know.
- Used ChatGPT or Claude to learn before? **Settings → Import learning
  history** takes their export (the zip as downloaded) or your own notes and
  proposes starting levels; you see them before anything is kept.
- Studied a topic with another AI today? **Settings → Other chats → Add a
  session result**: paste what it said, its share link, or a screenshot (or
  say it). Press **Read**, check the level it proposes, then **Apply**.
- **Settings → Usage** shows the tokens your AI used today, this week and
  this month, with the cost where it is known (a plan shows "in your plan").
- Already know something? Open it and press **K** to rate its whole group of
  topics in under a minute.

## 5. Stop, start, update

- **Stop Brain:** in its terminal window, press **Ctrl+C**.
- **Start it again:** open a terminal, `cd brainmap-tutor`, then `node brain.mjs`.
- **Get the newest version:** when one is out, a small line says so at the
  top; press **Update**. Brain backs up your data, updates, checks that nothing
  was lost, starts again by itself, and puts everything back if the update
  fails. The same from a terminal: stop Brain, then `node brain.mjs update`.

## 6. Your data

Everything about you lives in the `private` folder inside `brain`: your map
and levels, notes, conversations, daily snapshots and backups. It never leaves
your computer except to talk to the AI you connected.

- **Backups:** Brain makes one a day by itself and keeps the last ten (in
  `private/backups`). **Settings → Back up now** makes one at once;
  **Settings → Advanced → Backups** lists them, each with **Restore** (what is
  there now is kept first). From a terminal: `node brain.mjs backup`.
- **Move to another computer:** copy the whole `private` folder into the new
  `brain` folder: that takes everything. Or save one file with
  `node brain.mjs export` (it goes into `private/exports`) and load it there
  with `node brain.mjs restore <file>`: the file holds your map, levels,
  conversations and settings, but not your notes, pictures and uploaded files,
  which travel only with the folder. Restoring replaces the data there, after
  a backup of it in `private/backups`.
- **Just looking?** `node brain.mjs --demo` opens a made-up learner's map and
  leaves your own data alone.

## 7. Someone else wants to try it

Brain learns about whoever uses it, so do not hand it over as you. In
**Settings → Learners**, choose **Guest**: the guest gets an empty map of their
own in a separate sandbox, and the top bar says "Learning as Guest". Choose
**You** to come back; **Start the guest over** wipes the guest. If they will
keep using it, **+ Add** a learner with their name instead: each learner has
their own map, notes and conversations on the same computer. Point at a
learner for the trash icon to delete them. (Learners are not shown in the
demo, which has no data folder of its own.)

## 8. If something goes wrong

| What you see | What to do |
|---|---|
| `node` is not recognised / command not found | Install Node (step 0), then open a **new** terminal window. |
| "Brain needs Node 22 or newer" | Install the current LTS from nodejs.org, open a new terminal. |
| The install stops with an error | Usually the internet connection. Run `node brain.mjs` again. |
| The browser does not open | Open http://localhost:4747 yourself. |
| "Brain is already running … Opening it" | It is open in another terminal window. Use that one, or close it there with Ctrl+C. |
| "Brain is running … Close it first" (on backup or update) | Find the terminal window where Brain runs, press Ctrl+C there, then try again. |
| "Something else is using port 4747" | Another program (or a second copy of Brain) uses Brain's address. Close it, or start with `PORT=4748 node brain.mjs` (Windows PowerShell: `$env:PORT=4748; node brain.mjs`) and open http://localhost:4748. |
| **Build my map** runs for more than three minutes, or stops with an error | Press it again; the answers you typed are still there. If it keeps failing, check **Test connection** in Settings. |
| Claude Code says **Not found** | Install Claude Code, run `claude` once and sign in, then **Check again**. |
| Codex CLI or Cursor CLI says **not found here** | Install it (the command is on the screen, with **Copy**), open a **new** terminal, sign in, then **Check again**. |
| Codex CLI or Cursor CLI says **not signed in** | In a terminal type `codex login` (ChatGPT) or `agent login` (Cursor), sign in, then **Check again**. |
| You have ChatGPT Plus and pasted nothing anywhere | That is right: choose **Codex CLI**, not the OpenAI key option. |
| **Test connection** fails | Read the message under it: a wrong key, no credit, or the service is down. |
| The microphone is slow the first time | In some browsers Brain transcribes on your computer; the first time it downloads a speech model (about 80 MB) once. |
| Something failed and you want to ask for help | Press **Copy diagnostics** on the message (or Settings → Help → Send feedback) and paste it to whoever helps you. It has no keys and nothing you wrote. |
| The update says it put everything back | Nothing was lost. Send the message to whoever gave you Brain. |

## Shortcuts

| Key | Does |
|---|---|
| `T` `G` `L` `S` | Today, Map, Learn, Settings |
| `A` | Add |
| `/` | Find a topic |
| `K` | Rate what you know in the open topic's group |
| `Esc` | Close, or zoom back out |

Every shortcut can be changed in **Settings → Advanced → Key bindings**.

More: [ADVANCED.md](ADVANCED.md) (the tutor in a terminal, settings,
developers).
