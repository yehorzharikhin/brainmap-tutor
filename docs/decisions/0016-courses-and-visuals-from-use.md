# 0016. Courses as part of the map, and visuals that learn from use

- Date: 2026-11-27
- Status: Accepted (extends 0013 and 0014)

## Context
Learners take courses with a syllabus and worksheets; they want those topics
on their own map, a way to see just the course, and a tutor that teaches to
the course's materials. Separately, most learners will not rate visuals, so
the per kind × domain ranking (0014) learned little.

## Decision
- **A course is a kind of map change.** A course draft goes through the same
  proposal, preview, Apply and Undo as any change (0013). The change carries a
  `course` (title, summary, the existing topics it covers); its new and
  updated topics belong to it too. A topic the model lists as new but the map
  already has joins the course instead of being dropped. Apply writes the
  course, its topic list and its materials in the same edit, so one Undo
  takes all of it away.
- **Materials are kept as text,** next to the course, and read back in
  excerpts (the paragraphs that share the most words with what is asked,
  about 6000 characters), never whole. The tutor's context names the courses
  a topic is in; the shared tool `get_course_materials` reads them.
- **The Course view is a focus, not a lens:** it reuses the Atlas's focus
  (`MapScope`) with a topic set, so it veils the rest of the map, names the
  course's topics and keeps the current lens.
- **Use counts, at about a third of a rating.** The Learn screen counts
  interactions inside each visual and its time on screen; the server adds a
  follow-up question, skipped visuals and how the next answer went, read from
  the first words of the tutor's feedback ("Right", "Not quite"; the prompt
  asks for them). Nothing is interpreted by a model. One visual's use becomes
  a value from -1 to 1 that enters the same ranking with weight 0.3; an
  explicit verdict weighs 1 and replaces that visual's use.

## Consequences
- New tables `courses`, `course_topics`, `course_materials` and
  `visual_signals` (migration 0007), all in the state export.
- Removing a course apart from its topics, editing a course and exam prep
  (S-52) are not built yet.
- A tutor whose feedback does not open with a verdict gives no answer signal;
  interaction and time still count.
