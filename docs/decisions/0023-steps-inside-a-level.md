# 0023. Steps inside a level, and levels shown without their evidence

- Date: 2026-11-28
- Status: Accepted (extends 0004 and 0019; narrows 0009)

## Context
A topic has three levels with hour estimates; a level of five or ten hours
was one block with nothing to tick off on the way. The owner asked for
"subtopics of about 30 minutes", walked in order, with progress per subtopic.
Separately, the map told guessed levels from checked ones in words and marks
(pencil, "verified", "guessed", two extra views); the owner asked that this
stay internal.

## Decision
- **Steps belong to a level of a topic, not to the graph.** A step is not a
  topic: it has no prerequisites, no memory schedule and no place on the map.
  The table `topic_steps` (topic, level, position, title, note, minutes,
  origin, done at) holds them; they travel with exports and restores and are
  checked by the update.
- **Derived until planned.** A level without rows gets its steps on the fly
  from its objectives and hours (`core/steps.ts` `deriveSteps`: about one
  step per half hour, an objective first as an idea, then practice sittings).
  Nothing is written until a step is marked or the tutor plans the level, so
  an old database and an untouched topic cost nothing.
- **The tutor plans a level once.** In a learning session whose context calls
  the plan "not yet yours", the tutor's first reply carries a `steps` block
  (3 to 12 lines); the server stores it as the level's steps, keeping the
  count already done. It marks a step with `{"step": n}` in a `brain` block
  when the learner has shown it. Both ride on reply blocks, so a turn stays
  one lean request (0019).
- **Steps do not set levels.** Reaching a level still comes from a session
  result or the learner's own choice; reaching it makes its steps done.
  Ticking every step offers "I am at Familiar now" and nothing more.
- **Levels are shown without their evidence.** The words and marks show the
  level alone: New, Familiar, Working, Fluent. Whether a level was guessed
  from the profile, inferred or shown in a session stays in the data and
  still steers the planner, the reviews and, mildly, how much land a level
  raises (a guess 0.6, inferred 0.85, shown 1; it was 0.3 / 0.7 / 1). The map
  views are three: Known, Next, Foundations.

## Consequences
- The card, Learn and the tutor share one list of steps; progress shows as
  "2 of 5" and as a thin line beside the level.
- A level planned by the tutor is not replanned; a wrong plan is corrected by
  ticking, or later by an edit (not built).
- The map no longer answers "how much of this did I only guess"; Today's
  share of checked levels goes with it in 6B-3. If the owner wants that
  distinction back, it returns as a view, not as wording on every screen.
