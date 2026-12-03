# Performance budget (S-158)

Brain should start fast and keep the map smooth on an ordinary laptop. The
budget is checked by a script, so a change that makes Brain slower fails the
checkpoint instead of being noticed weeks later.

## How to measure
`pnpm build && pnpm perf` (`scripts/perf.mjs`). It starts one demo server on
port 4870 and one browser, measures, compares with `perf-budget.json` and
exits 1 when a size is over its budget; `--json` prints the numbers. It is
the last step of `node scripts/phase.mjs check`.

Sizes are the same on every run, so they are a hard gate. Times and frame
rates follow what else the computer is doing: on the test machine, with other
programs open and memory swapped out, the same build measured 5.9 s to start,
1.7 s to the Map and 27 to 47 frames a second, twice the quiet numbers below.
So they are printed as `slow` and fail only with `pnpm perf --strict`; run
that on a quiet machine before a release.

## Measures and budgets (2026-11-28)

| Measure | Before 6B-4 | After | Budget |
|---|---|---|---|
| Script for the first load (gzip) | 427.6 kB | 192 kB | 240 kB |
| Styles for the first load (gzip) | 32.3 kB | 24.9 kB | 31 kB |
| Largest chunk loaded on demand (gzip) | none | 102.6 kB | 130 kB |
| Server start until it answers | 2.5 s | about 3.0 s | 3.7 s |
| Today, from navigation to its title | 266 ms | 164 ms | 300 ms |
| Map, from navigation to a drawn map | 720 ms | 906 ms | 1150 ms |
| Map frame rate: idle, zooming, dragging | 60 / 60 / 60 | 60 / 60 / 60 | at least 48 each |

Budgets are the measured value plus about a quarter (frame rates: minus a
fifth). The machine these were measured on draws with a software GPU and the
browser caps at 60 frames a second, so the frame rates are a floor, not a
picture of a fast laptop. Server start and the Map's load vary by a few
hundred milliseconds from run to run.

## What was done
- The Map, Learn, Settings and the design page are loaded on demand
  (`React.lazy` in `app/src/App.tsx`); Today, the first-run screens and the
  shell load first. The entry chunk went from 1.4 MB to 409 kB.
- The map itself was already tuned in earlier phases (relief tiles, no large
  bitmap during a drag); physics by level (6B-2) kept it at the frame cap.

## When a budget fails
Find what grew (`pnpm build` prints chunk sizes; `pnpm perf --json` the
numbers). Fix it, or raise the budget in `perf-budget.json` in the same
commit with one line of why.
