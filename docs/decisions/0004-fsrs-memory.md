# 0004. FSRS memory cards with the classic decay curve

- Date: 2026-11-25
- Status: Accepted

## Context
The map has to show what is fading, and the daily card has to schedule reviews.
The spec's thresholds are recall 0.9 (fresh), 0.75 (rusty) and 0.4 (faded).

## Decision
- `ts-fsrs` 6 with default weights, decay 0.5 (classic power curve), fuzz and
  short-term steps off, so the thresholds and the 90% due point use one curve.
- A new level starts a fresh card from the session rating; the same level is a
  review; a lower level is a lapse.
- Levels the learner set or proved by evidence get a durable card (long
  stability by level); estimated and inferred levels get no card.
- `effectiveLevel`: Working or Fluent count one level lower while recall < 0.75.
- Propagation never overwrites or lowers a level the learner set or proved.

## Alternatives considered
- SM-2: older, less accurate, no stability model.
- Hand-made decay: untested and harder to tune.

## Consequences
- Weights can be fitted to a learner later from the session log.
- Knowledge held before Brain does not fade in days.
