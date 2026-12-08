# Extension points

New features should arrive as additive modules at one of these points, not as
rewrites ([ADR 0010](../decisions/0010-extension-points.md)). Each point has
one registry (a list in one file) and one contract (a type). Adding a module
means: write it, register it, test it. If a feature fits no point, say so at
the checkpoint: it is a foundation change, not an add-on.

Status: **live** points exist in the code today; **planned** points get their
registry and contract in the phase named, with the first module.

## 1. Learning sources (importers) · live (Phase 4C)
Turn outside material into text the map drafter reads; the change it drafts is previewed, trimmed and applied with one Undo (ADR 0013).
- Contract: `Source { id; label; accepts(input); extract(input) }` in `server/src/sources/index.ts`; `extractSource` picks the first that accepts, cuts at `MAX_SOURCE_CHARS`. Route `POST /api/sources/extract` (base64 file or text); the app sends the texts with `POST /api/map/draft`.
- Modules: PDF (`unpdf`), Word `.docx` (`mammoth`), a ChatGPT or Claude export (`history.ts`), Markdown, plain text and notes (also HTML stripped); by address, one public web page (`web.ts`, `POST /api/sources/fetch`). Pictures go to the model as images, not through a source. Later: crawling a site, signed-in course sites, transcripts.
- Add one: implement `Source`, put it in `SOURCES`, add a test in `server/test/map.test.ts`. Never write to the database from a source; only an applied proposal writes, through `Editor.run`.

## 2. AI providers · live (Phase 4B)
Talk to a model with tools.
- Contract: `Provider` in `server/src/ai/types.ts` (`id`, `label`, `blurb`, `needsKey`, `keepsHistory`, `models`, `status(settings)`, `chat(request, settings): AsyncIterable<Delta>`; optional `transcribe(wav, settings, signal)` for dictation (only OpenAI-compatible has it) and `request.images` for attachments, each provider in its own format). Tools are `brainTools()` from `core/src/tools.ts`, the same list MCP serves, passed as `request.tools` and run through `request.runTool`.
- Modules: `server/src/ai/providers/` `claude-code.ts` (subscription, drives its own agent over MCP), `codex.ts`, `cursor.ts`, `gemini-cli.ts` (the learners' own CLIs, ADR 0024, 0036), `anthropic.ts`, `openai.ts` (base URL for compatible servers), `gemini.ts` (a Gemini key through `openai.ts` at Google's address), `scripted.ts` (tests only).
- Add one: implement `Provider` in that folder, add it to `providerRegistry` in `providers/index.ts` (order = Settings order and default), add a recorded-response test in `server/test/ai.test.ts`. A key-based one also needs a name in `KEY_NAMES` (`ai/keys.ts`) and `KEY_OF` (`ai/chat.ts`). Keys live in `<private>/.env`, never in the repo. Settings UI is `app/src/components/TutorSettings.tsx` (reads `GET /api/ai`, no change needed).

## 3. Visual types · live (4B: graph, plot, array; Phase 5: explorable, plot-lab, stepper, system-flow, memory-layout, scene-3d; 5D A22: state-machine, timeline, sim-sandbox, zoom-stack, composite)
Interactive teaching visuals from a model-agnostic spec; the tutor writes a ```visual block of JSON.
- Contract: a zod schema in `core/src/visuals/schema.ts` (member of `VisualSpecSchema`), its reference and formula checks in `checkSpec` (`visuals/index.ts`), a line in `VISUAL_USES` and an example in `VISUAL_PROMPT` (`prompt.ts`), plus a renderer registered in `FIGURES` in `app/src/visuals/Visual.tsx`. `parseVisual` validates; a bad spec shows an error note, not a crash, and is told to the model on the next turn. Stepped kinds report `stepCount` (`visuals/steps.ts`); sliders come from `params`. Verdicts (A3) need nothing per kind. Rendered inside `RichText` (`app/src/components/RichText.tsx`). Specs are not stored in the `visuals` table; they live in the thread's message text.
- Composites and looks: a composite holds 2-3 panels of any other kind (`PanelSpecSchema`); its sliders feed every panel (`simulate.ts` `panelWithShared`) and one player steps them (`panelStep`). `style: sketch` is a per-spec look (`LOOKS`), not a kind. Kinds: `VISUAL_KINDS` (13).
- Add one: schema, checks and prompt text in core, any maths as a pure function in `core/src/visuals/`, a sample in `samples.ts` (the test checks every sample parses and every kind has one; `/design` and the scripted tutor show it automatically), `XFigure.tsx` in `app/src/visuals/`, entry in `FIGURES`, styles in `visuals.css`, a rejection test in `core/test/visuals.test.ts`.

## 4. Map views (lenses) · live
A way of looking at the map (What I know, Ready next, Fading, Not yet verified, Weak foundations).
- Today a lens is spread over a few places; the list is in [app.md](app.md#how-to-add) ("Lens"). In Phase 4C, when the next view arrives, gather it into one `MapView { id; label; caption(stats); emphasis(node); mark?(node); names?(model) }` registry so a new view is one file.
- A course is not a lens but a focus: `MapScope.kind 'course'` (`store.ts`; `GraphCanvas` derives `scopeTopics` from `graph.courses`, `emphasis` dims others, `GraphScreen` words the caption, `StartHere` and Today's Courses set it). A new focus kind follows that path.
- Add one: until then, follow the "Lens" recipe in app.md and add the view to the e2e lens test.

## 5. Tutor modes · live
How a session runs: learn, relearn, review, practice, quiz (and, terminal only, know, calibrate, capture; later exam prep, project).
- In the app: `TUTOR_MODES` in `server/src/ai/prompt.ts` (`TutorMode { id; label; tier strong|light; kickoff(topic, target) }`); the app starts one with `learnTopic(topicId, mode)` and `POST /api/threads/:id/turn {mode}`. In the terminal: a section of `.claude/skills/tutor/SKILL.md`, a command in `.claude/commands/`, and an entry in `LAUNCH_ACTIONS` (`server/src/launch.ts`) if the app can start it. The app's system prompt is built from the same skill file, so a rule written there reaches both.
- Add an app mode: add it to `TutorMode['id']` and `TUTOR_MODES`, to `ModeId` in `app/src/lib/learn.ts`, and a button (`PanelFoot` in `TopicPanel.tsx`, `MODES`/`Starters` in `LearnScreen.tsx`). Add the skill section for the terminal too if wanted.

## Animated scenes · live (Phase 7, ADR 0029)
The animated twin of a still theme, drawn on the map (ground shader, agents, points) with a quiet backdrop on the other screens.
- Contract: `Scene` in `app/src/scenes/types.ts`; the runtime is `scenes/runtime.ts`, the ground `scenes/ground.ts`, every timing number `scenes/schedule.ts`.
- Built (one folder each, all six): `paper/`, `space/`, `sea/`, `mirrors/`, `grass/`, `wood/` (see app.md).
- Add one: a folder `scenes/<id>/index.ts` ported from its prototype (ADR 0029 has the mapping; route planning pure and sliced per frame, as `sea/routes.ts` or `grass/route.ts`), one line in `scenes/registry.ts`, `app/test/scene-<id>.test.ts`, `e2e/scene-<id>.spec.ts`, its tile in the picker lists of `e2e/shell.spec.ts` and `e2e/a11y.spec.ts`, and `node scripts/fps-theme.mjs` at both window sizes.

