# 0032. Tokens are cut only after a pairwise eval can see the change

- Date: 2026-11-30
- Status: Accepted (Phase 8B, S-288 to S-296; builds on 0030)

## Context
Phase 8 judged each change by one absolute score per session, and Max
learning's score moved 3.4-4.2 between two runs of the same code: one run
could not tell a cut from noise. The owner asked for an eval that sees a 3%
change in every mode, a profile before any cut, real numbers for Codex and
Cursor, how each provider counts cache reads, and three fixes (visuals per
mode, a broken explorer shown as raw JSON, deleting a chat).

## Decision
**Forced replay, judged pairwise.** A free run (a Haiku learner answering the
tutor) is kept as a reference transcript (`server/eval/tutor/reference/`). A
forced run replays it: the learner's messages and the tutor's past replies come
from the reference, and at every point the code under test answers the very
same history. Two versions are compared point by point by a fixed judge
(Opus; the tutor is Sonnet) that sees both replies blind, in an order drawn
per point and flipped in a second sample, scores both on a turn rubric and
says which is better. Differences are reported with a bootstrap interval over
scenarios and the smallest change the comparison could detect. Absolute
session scores stay as a secondary signal. Twenty scenarios (beginner,
strong, off-topic and dictated learners; six held out for the final check
only). Each run keeps its own prompt cache (a marker at the start of the
prompt), or a second run would read the first one's cache.

**Profile first.** The probe provider splits every request into its sections
and every reply into prose, visual specs, app blocks and thinking; the report
ranks them and gives tokens per turn type, p95 per turn, first-token time,
tokens per learning objective, and a study pace that models cache expiry.

**Caches.** Claude Code on a plan already keeps the conversation's cache for an
hour (writes at 2× input); the Anthropic API now does the same; OpenAI gets a
prompt-cache key and the 24-hour cache where the model has it. All three
vendors count a cache read at about a tenth of new input, so API-equivalent
dollars are the measure to minimise for every plan.

**Visuals.** The number per reply is set per learning mode in the prompt
(Token-efficient 1, Balanced 2-3, Max the tutor decides). A spec is mended
where meaning is unchanged (comparisons in formulas, a label over its length,
a number past its range); one that still fails goes back to the model once,
then is drawn from its valid parts (`salvageVisual`), never as an error or raw
JSON.

**Codex.** Lean overrides remove what Codex adds that the tutor never uses
(about 5k tokens a turn); see `server/eval/cli/RESULTS.md`.

## Consequences
- The eval sees small changes: the same code run twice shows no difference;
  against two pooled baselines a change of 1.4-2.6% is detectable (80% power)
  in every mode, under the 3% asked for.
- Profile (Balanced, per turn): instructions 4.3k tokens (visuals 1.8k),
  history 1.5k, topic context 1.3k, visual shapes 0.5k, mode notes up to 0.7k
  (Max); output 350 prose, 220 thinking, 165 app blocks; end turns about a
  quarter of all output. Cost is mostly output and cache writes; total tokens
  are mostly cached instructions.
- Cuts, each measured on its own (forced replay, per session, against a clean
  baseline; token noise between runs ±2% for total tokens, ±7% for $ and
  uncached tokens, so total and output tokens decide):
  - **kept: a prompt per session mode** (a quiz's prompt has no learning-session,
    steps, pages or off-map sections): −6 to −10% total tokens; quality −1.2%,
    +0.3%, +2.2% (Efficient within noise, Max better).
  - **kept in Balanced and Max: a reply-size section**: Max output −14% ($ −8%),
    Balanced −4%; quality +0.6%, −0.2% (noise). In Token-efficient it cost
    1.4% of quality beyond noise for 3% saved, so it is left out there.
  - dropped, each under 3%: the mode note moved into the prompt; a shorter end
    note; a shorter topic context (retried); a compact visuals list. Three in a
    row under 3%: optimizing stopped there.
- Together (forced, against the clean baseline): total tokens −10%, −6%, −6%;
  output +2%, −7%, −14%; $ −2%, −3%, −9%. Per hour of study (free run, 20
  sessions per mode, against Phase 8 on the same sessions): Token-efficient
  −11% tokens/h; Balanced and Max +3% per hour because shorter replies make a
  session shorter (words per reply 144 → 108 and 166 → 132), while tokens per
  learning objective fell; per session (the same content) tokens −10%, −8%,
  −7% and $ −1%, −8%, −5%. Held-out set (six sessions never used while
  tuning), candidate against candidate: −0.1%, +0.6%, −2.9% (all within noise;
  ±2.2%, ±2.1%, ±5.1% detectable). Numbers: `server/eval/tutor/results/REPORT-8B.md`.
- A forced reply judged against the reference reply itself is biased toward the
  reference (the conversation continues from it): about −3% for unchanged code.
  Compare candidates with candidates.
- Visual specs: raw invalid specs fell from 24% to 8% by mending alone; the rest
  are repaired or salvaged.
- Not done, with the reason: local retrieval (notes, past sessions and other
  topics are under 1% of a turn's tokens, clipped already); per-turn-type
  context (it would break the cached prefix every turn); visual templates and
  reuse (visual specs are about 1% of tokens); turning thinking off (Claude
  Code thinks at effort low whatever `MAX_THINKING_TOKENS` says).
- Codex: a stateless `codex exec` sends a new `prompt_cache_key` every turn,
  so real cache hits are unknown; Codex stays stateless until friends' real
  runs (`node brain.mjs usage-report`) say otherwise. Cursor is not measured
  (no subscription here).
