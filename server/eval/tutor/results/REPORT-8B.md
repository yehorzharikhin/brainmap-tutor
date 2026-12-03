# Phase 8B: tokens per hour of study, before and after

Every row is recomputed from saved transcripts with the same metrics and judged by the same fixed judge (Opus; the tutor is Sonnet). Tokens/h counts cache reads in full; "without cache reads" is new input, cache writes and output. "$/h (list)" prices cache writes at 1.25× input as Phase 8 did; Claude Code on a plan keeps its cache for an hour, whose writes cost 2× input: that is the next column. The study pace includes reading and thinking time (200 words a minute, half a minute per picture, three quarters of a minute per answer).

### The six original sessions

| Mode | Version | Tokens/h | Without cache reads/h | $/h (list) | $/h on a plan (1-hour cache) | Tokens per objective | p95 tokens/turn | Quality (Opus, 1-5) | First token p50 | Reply p50 |
|---|---|---|---|---|---|---|---|---|---|---|
| Token-efficient | Original baseline | 528k | 175k | $0.76 | $0.96 | - | 11k | 3.93 ±0.35 (runs 3.86, 4.00) | - | - |
|  | Phase 8 | 464k (−12%) | 85k (−51%) | $0.47 (−39%) | $0.56 | - | 11k | 4.24 ±0.39 (runs 4.19, 4.28) | - | - |
|  | Phase 8B | 387k (−27%) | 104k (−41%) | $0.50 (−34%) | $0.62 | 83k | 10k | 4.17 ±0.35 | 2.8 s | 5.4 s |
| Balanced | Original baseline | 432k | 174k | $0.80 | $0.98 | - | 12k | 3.9 ±0.5 (runs 3.97, 3.83) | - | - |
|  | Phase 8 | 475k (+10%) | 74k (−57%) | $0.46 (−43%) | $0.53 | - | 14k | 4.25 ±0.53 (runs 4.31, 4.19) | - | - |
|  | Phase 8B | 463k (+7%) | 99k (−43%) | $0.51 (−37%) | $0.62 | 116k | 12k | 4.31 ±0.32 | 2.8 s | 5.7 s |
| Max learning | Original baseline | 407k | 198k | $0.95 | $1.14 | - | 14k | 3.56 ±0.65 (runs 3.67, 3.44) | - | - |
|  | Phase 8 | 493k (+21%) | 88k (−56%) | $0.55 (−43%) | $0.63 | - | 17k | 3.9 ±0.5 (runs 3.69, 4.11) | - | - |
|  | Phase 8B | 483k (+19%) | 110k (−44%) | $0.59 (−38%) | $0.71 | 67k | 15k | 4.17 ±0.45 | 4.0 s | 7.1 s |

### All twenty sessions (fourteen tuning, six held out)

| Mode | Version | Tokens/h | Without cache reads/h | $/h (list) | $/h on a plan (1-hour cache) | Tokens per objective | p95 tokens/turn | Quality (Opus, 1-5) | First token p50 | Reply p50 |
|---|---|---|---|---|---|---|---|---|---|---|
| Token-efficient | Phase 8 | 404k | 84k | $0.44 | $0.54 | 49k | 11k | 3.81 ±0.48 | 2.3 s | 5.2 s |
|  | Phase 8B | 359k (−11%) | 82k (−3%) | $0.44 (−2%) | $0.52 | 42k | 11k | 4.13 ±0.42 | 2.7 s | 5.5 s |
| Balanced | Phase 8 | 413k | 77k | $0.47 | $0.55 | 143k | 14k | 4.06 ±0.58 | 3.2 s | 6.9 s |
|  | Phase 8B | 425k (+3%) | 83k (+7%) | $0.49 (+3%) | $0.57 | 91k | 13k | 4.14 ±0.47 | 3.0 s | 6.1 s |
| Max learning | Phase 8 | 413k | 82k | $0.51 | $0.59 | 131k | 16k | 3.94 ±0.48 | 3.3 s | 8.2 s |
|  | Phase 8B | 426k (+3%) | 89k (+9%) | $0.54 (+5%) | $0.62 | 85k | 15k | 3.94 ±0.55 | 4.1 s | 8.1 s |

Per session (the same twenty sessions in both): Token-efficient tokens −10%, $ −1%, study minutes +2%; Balanced tokens −8%, $ −8%, study minutes −11%; Max learning tokens −7%, $ −5%, study minutes −10%.

### Each cut on its own (forced replay on the tuning set, per session against the clean baseline b0-c: total tokens · uncached · $ · output)

| Cut | Token-efficient | Balanced | Max learning |
|---|---|---|---|
| cut-modenote | −2% · −6% · −2% · +2% | +0% · +10% · +7% · +6% | −3% · −6% · −7% · −10% |
| cut-lazy | −10% · −3% · −2% · +2% | −7% · +6% · +4% · +7% | −6% · +5% · +1% · +1% |
| cut-tight | +2% · −7% · −3% · −2% | +1% · −1% · −2% · −4% | +0% · −5% · −8% · −14% |
| cut-endnote | −0% · −1% · −3% · −5% | +0% · +0% · +0% · +1% | −0% · −1% · −2% · −3% |
| cut-context | −3% · −1% · −0% · +2% | −2% · +4% · +4% · +8% | −2% · +1% · +2% · +5% |
| cut-vislean | −1% · −1% · −0% · +0% | −3% · +8% · +4% · +3% | −3% · +0% · −0% · +1% |
| final-f | −10% · −3% · −2% · +2% | −6% · +1% · −3% · −7% | −6% · −2% · −9% · −14% |

### Pairwise (blind, Opus, order drawn per point; b − a in rubric points and as a share of a)

| Comparison | Mode | Points | b − a | % | 95% interval | Detectable (80%) | b preferred : a preferred |
|---|---|---|---|---|---|---|---|
| b0-a → b0-b (turns) | Token-efficient | 101 | +0.019 | 0.4% | -0.049 to 0.090 | ±2.1% | 34 : 34 |
| b0-a → b0-b (turns) | Balanced | 101 | -0.046 | -1.0% | -0.146 to 0.064 | ±3.3% | 29 : 42 |
| b0-a → b0-b (turns) | Max learning | 101 | +0.024 | 0.5% | -0.085 to 0.144 | ±3.7% | 39 : 42 |
| b0-a+b0-c → cut-lazy (turns) | Token-efficient | 101 | -0.056 | -1.2% | -0.140 to 0.028 | ±2.6% | 37 : 45 |
| b0-a+b0-c → cut-lazy (turns) | Balanced | 101 | +0.014 | 0.3% | -0.029 to 0.062 | ±1.4% | 49 : 36 |
| b0-a+b0-c → cut-lazy (turns) | Max learning | 101 | +0.100 | 2.2% | 0.036 to 0.158 | ±1.9% | 51 : 36 |
| b0-a+b0-c → cut-tight (turns) | Token-efficient | 101 | -0.067 | -1.4% | -0.138 to -0.004 | ±2.1% | 34 : 45 |
| b0-a+b0-c → cut-tight (turns) | Balanced | 101 | +0.026 | 0.6% | -0.044 to 0.086 | ±2.0% | 37 : 34 |
| b0-a+b0-c → cut-tight (turns) | Max learning | 101 | -0.008 | -0.2% | -0.112 to 0.095 | ±3.3% | 37 : 50 |
| b0-a+b0-c → final-f (turns) | Token-efficient | 101 | -0.059 | -1.3% | -0.134 to 0.017 | ±2.3% | 38 : 47 |
| b0-a+b0-c → final-f (turns) | Balanced | 101 | +0.055 | 1.2% | -0.011 to 0.121 | ±2.0% | 42 : 40 |
| b0-a+b0-c → final-f (turns) | Max learning | 101 | +0.030 | 0.7% | -0.040 to 0.091 | ±2.1% | 41 : 44 |
| b0-h → final-h (turns) | Token-efficient | 41 | -0.005 | -0.1% | -0.083 to 0.062 | ±2.2% | 11 : 11 |
| b0-h → final-h (turns) | Balanced | 41 | +0.029 | 0.6% | -0.045 to 0.090 | ±2.1% | 16 : 12 |
| b0-h → final-h (turns) | Max learning | 41 | -0.139 | -2.9% | -0.290 to 0.026 | ±5.1% | 14 : 18 |
| ref-p8 → b0-h (turns) | Token-efficient | 41 | -0.137 | -2.8% | -0.277 to 0.010 | ±4.2% | 11 : 18 |
| ref-p8 → b0-h (turns) | Balanced | 41 | -0.159 | -3.3% | -0.272 to -0.037 | ±3.5% | 8 : 20 |
| ref-p8 → b0-h (turns) | Max learning | 41 | -0.127 | -2.7% | -0.185 to -0.073 | ±1.7% | 10 : 15 |
| ref-p8 → final-h (turns) | Token-efficient | 41 | -0.163 | -3.4% | -0.379 to 0.058 | ±6.4% | 11 : 19 |
| ref-p8 → final-h (turns) | Balanced | 41 | -0.090 | -1.9% | -0.151 to -0.032 | ±1.8% | 8 : 12 |
| ref-p8 → final-h (turns) | Max learning | 41 | -0.229 | -4.8% | -0.326 to -0.137 | ±2.9% | 6 : 18 |
| ref-p8 → final-8b (sessions) | Token-efficient | 20 | +0.179 | 4.2% | -0.021 to 0.408 | ±7.2% | 10 : 8 |
| ref-p8 → final-8b (sessions) | Balanced | 20 | +0.071 | 1.7% | -0.183 to 0.338 | ±9.0% | 9 : 10 |
| ref-p8 → final-8b (sessions) | Max learning | 20 | +0.117 | 2.8% | -0.075 to 0.300 | ±6.4% | 11 : 7 |

Read the comparisons against `ref-p8` turn by turn with care: there the before side is the reference reply itself, and the judge sees the conversation continue from exactly that reply, which favours it. The control (`ref-p8 → b0-h`, the code before the cuts on the held-out set) shows that bias at about −3%; the held-out check without it is `b0-h → final-h` (candidate against candidate).

### 10 hours of study as a share of a plan

| Plan | Token-efficient | Balanced | Max learning | Measured or estimated |
|---|---|---|---|---|
| Claude Max 20x (one week) | 0.1-0.4% | 0.1-0.4% | 0.1-0.5% | rate measured (Claude Code, Sonnet); weekly limit estimated from third-party measurements ($1,100-3,900 API-equivalent) |
| ChatGPT Plus (Codex) (one week) | 13.0-54.8% | 14.8-62.3% | 15.2-59.7% | request per turn measured (Codex 0.172, local fake), turns and output from the Claude evals; low if OpenAI’s prompt cache reuses each turn’s prefix, high if it does not (not yet checked on a real account); weekly limit estimated from a community measurement (about 6.0M uncached tokens) |
| Cursor Pro (one month) | 13.2-22.0% | 14.7-24.5% | 16.2-27.0% | estimated: Claude’s token counts (Cursor was not run here) priced between Cursor’s Auto rates and Sonnet’s, against about $20 of included usage a month |

Variance of the absolute scores: Token-efficient: session scores sd 0.39 (Phase 8), runs 4.19 / 4.28 (spread 0.06); Balanced: session scores sd 0.53 (Phase 8), runs 4.31 / 4.19 (spread 0.08); Max learning: session scores sd 0.5 (Phase 8), runs 3.69 / 4.11 (spread 0.29).
