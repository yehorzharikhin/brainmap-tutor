# 0009. The map's light is verified knowledge

- Date: 2026-11-26
- Status: Accepted

## Context
Starting levels come from a profile, so most of a new map is guesses. Drawn
like confirmed levels, a guessed map looked almost fully known, and it said so
("83% charted"). The map has to tell the truth at a glance.

## Decision
- Every level carries a weight by its evidence: a guess (estimated) 0.3, a
  level inferred from a checked one 0.7, shown in a session or set by the
  learner 1. The relief's height and glow use it, so guesses barely raise the
  land.
- Guessed topics are faint dashed pencil outlines; inferred ones solid but a
  little dimmer; verified ones solid ink.
- Counts say "verified" and "guessed" separately (domain names, Today), and
  the server reports a `verified` count next to `known`.
- Topics: no lines at rest; a hover draws at most five direct prerequisites
  and five direct unlocks with arrowheads; selecting a topic shows all.
- Contours never come closer than about 7 screen pixels: on steep ground the
  upper lines give way, the coastline stays whole.

## Alternatives considered
- Hide guessed levels entirely: the map would look empty for a new user and
  the profile's work would be invisible.
- A separate "honest" view: the default view would still mislead.

## Consequences
- A new user's map starts dark and brightens as sessions and quick ratings
  confirm levels, which is the point of calibration.
- Anything that summarises knowledge must use the verified count, not
  `known`, when it claims what the learner knows.
