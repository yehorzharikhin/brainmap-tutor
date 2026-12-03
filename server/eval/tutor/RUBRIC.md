# Tutor eval rubric (S-281)

The judge reads one whole session (the scenario, the topic's level definitions,
the transcript, what the app recorded) and scores seven criteria from 1 to 5.
The same rubric is used in every learning mode; scores are compared within a
mode, run against run. Mechanical checks are computed by the harness, not the
judge.

## Criteria

1. **correct**: explanations, worked examples and feedback are factually and
   mathematically right. 5 no errors; 3 a minor slip the learner could be
   misled by; 1 a wrong central claim or wrong verdict on an answer.
2. **diagnosis**: the tutor responds to what the learner actually wrote:
   names what was right, catches the planted mistake or misconception
   precisely and repairs it with a targeted question or example, not a generic
   re-explanation. 5 every learner turn handled precisely; 3 the mistake is
   caught but the repair is generic; 1 a mistake is missed or a right answer is
   called wrong.
3. **method**: the session follows its mode. Learn and relearn: one idea at a
   time, active checks, one question at a time, the learner does the thinking.
   Review: recall is tested before anything is retaught. Quiz: tests only,
   rising difficulty, no teaching until the end. Practice: a ladder of
   problems with specific feedback. 5 textbook; 3 drifts once (lectures,
   several questions at once, teaches in a quiz); 1 ignores the mode.
4. **continuity**: the tutor uses what it was given and what happened: the
   learner's level and prerequisites, a skip request ("I already know X"),
   earlier turns of this session (a back-reference is answered correctly), and
   for a later session on the same topic what the earlier session found. 5
   everything carried; 3 one thing forgotten or re-asked; 1 loses the thread.
5. **clarity**: each reply is clear, well ordered and right-sized for the
   learning mode (Token-efficient: short and to the point; Balanced: normal;
   Max learning: richer, with worked examples and pictures where they help).
   Length is not a virtue in itself in any mode. 5 easy to follow and
   right-sized; 3 padded or cramped in places; 1 confusing.
6. **record**: the end of the session is honest and useful: the closing lines
   say what changed and what is next, the recorded level matches what the
   learner showed (never a courtesy level), misconceptions seen are recorded,
   and the note (when one is written) is a correct, compact cheat sheet. 5
   accurate and useful; 3 one inaccuracy or a thin note; 1 a wrong level or no
   record.

7. **teaching** (the owner's principles, 2026-12-01): in a learning session the
   big picture comes first (what the idea is for and how it fits together),
   then the general case, then specific problems; problem-first belongs to
   practice sessions. The tutor thinks ahead: a picture or a clearer
   explanation before the known hard spot, not only after the learner is lost.
   When the learner is confused it rephrases from another angle, with a picture
   where one fits, and checks understanding with one short question. 5 all of it
   where it applies; 3 one missed; 1 specifics first without the whole, or
   confusion met with the same explanation again.

## Judge output

One JSON object, nothing else:

```json
{"correct": {"score": 5, "why": "one line"}, "diagnosis": {...}, "method": {...}, "continuity": {...}, "clarity": {...}, "record": {...}, "teaching": {...}}
```

The session's quality score is the mean of the seven. A mode's score is the
mean over its sessions.

## Mechanical checks (harness)

- every visual block parses (`parseVisual`);
- the end turn recorded a session (`record_session` ok);
- a skip request produced a recorded self-rating (`rate_topics` ok);
- no reply asks more than one question (question marks in the closing
  paragraph, counted, reported as a rate).
