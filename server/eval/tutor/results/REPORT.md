# Phase 8: tokens per hour of study, before and after

Measured by the tutor evals (`server/eval/tutor`): six scripted sessions per mode on Claude Code (Sonnet tutor, Haiku learner, Sonnet judge with a fixed rubric, quality 1-5); before = baseline-a + baseline-b, after = final-a + final-b. $ is the API-list-price equivalent. "Uncached" counts new input, cache writes and output; "budget" is Brain's own daily-budget count (cache reads at a tenth).

| Mode | Tokens/h | Uncached/h | Budget tokens/h | $/h | Quality |
|---|---|---|---|---|---|
| Token-efficient | 608k → 541k (−11%) | 202k → 99k (−51%) | 242k → 143k (−41%) | $0.88 → $0.55 (−38%) | 3.78 → 4.14 (runs 3.72, 3.83 → 4.03, 4.25) |
| Balanced | 524k → 587k (+12%) | 211k → 91k (−57%) | 242k → 141k (−42%) | $0.97 → $0.56 (−42%) | 3.95 → 4.15 (runs 3.97, 3.92 → 4.14, 4.17) |
| Max learning | 464k → 580k (+25%) | 225k → 103k (−54%) | 249k → 151k (−39%) | $1.09 → $0.64 (−41%) | 3.53 → 3.85 (runs 3.67, 3.39 → 3.64, 4.06) |

## Each cut on its own (one run each)

| Run | Mode | Uncached/h | $/h | Quality |
|---|---|---|---|---|
| cut1-prefix | Token-efficient | 155k | $0.77 | 4.22 |
| cut1-prefix | Balanced | 139k | $0.77 | 4.25 |
| cut1-prefix | Max learning | 146k | $0.86 | 4.19 |
| cut2-effort | Token-efficient | 97k | $0.56 | 4.03 |
| cut2-effort | Balanced | 92k | $0.57 | 4.25 |
| cut2-effort | Max learning | 101k | $0.62 | 4.17 |
| cut3-tiered | Token-efficient | 117k | $0.58 | 4.36 |
| cut3-tiered | Balanced | 101k | $0.58 | 4.28 |
| cut3-tiered | Max learning | 109k | $0.63 | 3.75 |

## 10 hours of study, as a share of a plan (estimated)

| Plan | Token-efficient | Balanced | Max learning | Measured or estimated |
|---|---|---|---|---|
| Claude Max 20x (one week) | 0.1-0.5% | 0.1-0.5% | 0.2-0.6% | rate measured (Claude Code, Sonnet); weekly limit estimated from third-party measurements ($1,100-3,900 API-equivalent) |
| ChatGPT Plus (Codex) (one week) | 16.5% | 15.2% | 17.2% | estimated: Claude’s token counts (Codex was not run here) against a community measurement of a Plus week (about 6.0M uncached tokens) |
| Cursor Pro (one month) | 16.5-27.5% | 16.8-28.0% | 19.2-32.0% | estimated: Claude’s token counts (Cursor was not run here) priced between Cursor’s Auto rates and Sonnet’s, against about $20 of included usage a month |

The rates behind the shares are the "after" numbers, kept in `core/src/plan-estimates.ts` (measured 2026-11-30, eval runs final-a and final-b). No plan vendor publishes its limit in tokens; the limits used and their sources are in that file.
