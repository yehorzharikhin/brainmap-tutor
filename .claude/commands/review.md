---
description: Run the reviews that are due
argument-hint: "[topic]"
---

Load the `tutor` skill and follow "Reviews".

Request: $ARGUMENTS

With a topic, review that topic. Without one, call `get_reviews` and run them
most forgotten first, recording each one before the next, until the learner
stops. If nothing is due, say so in one line and offer the top suggestion from
`get_today` instead.
