---
description: Run the reviews that are due
argument-hint: "[topic]"
---

Load the `tutor` skill and follow "Reviews".

Request: $ARGUMENTS

With a topic, review that topic. Without one, call `get_today` and run every
due review back to back, recording each one before moving to the next. If
nothing is due, say so in one line and offer the top suggestion instead.
