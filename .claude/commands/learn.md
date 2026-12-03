---
description: Learn a topic with the tutor
argument-hint: <topic> [L1|L2|L3] [minutes]
---

Load the `tutor` skill and run a learning session.

Request: $ARGUMENTS

The first part is a topic id or name. `L1`, `L2` or `L3` sets the target level
(default: the current level plus one). A duration such as `30m` is a timebox.
If the request is empty, do what `/next` does.
