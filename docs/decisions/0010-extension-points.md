# 0010. New features plug into named extension points

- Date: 2026-11-26
- Status: Accepted

## Context
The idea list keeps growing: new learning sources (files, voice, links, course
sites), more AI providers, more visual types, new map views (a course view,
exam prep), new tutor modes. Built one by one into whatever code is nearest,
each would touch several places and some would need rewrites.

## Decision
- Five extension points, each with one registry and one contract: learning
  sources, AI providers, visual types, map views, tutor modes.
- A point gets its registry and contract when its first module is built (sources
  in 4C, providers in 4B, visual types in 4B/5); map views and tutor modes,
  which exist already, are gathered into registries when the next one arrives.
- Each point is documented in `docs/codemap/extension-points.md` with "how to
  add one".
- Suggestions are triaged against them: an add-on fits a point; a foundation
  change (data model, storage, export/update format, core contracts) is
  scheduled early; a big feature goes to "Later" with a smallest version.

## Alternatives considered
- A general plugin system loaded at runtime: more machinery than a local
  single-user app needs; registries in code give the same additive shape.
- Build every interface now: guesses contracts before their first real use.

## Consequences
- A new source, provider, visual, view or mode is one module plus a
  registration and a test.
- Anything that fits no point is visible as a foundation change before it is
  built.
