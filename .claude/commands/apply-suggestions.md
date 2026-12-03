---
description: Triage and process every entry in the tracker's inbox now
---

Process the **Inbox** section of `private/TRACKER.md` (or under
`$BRAIN_PRIVATE_DIR`) now, by the rules at the top of that file. Finish a step
in progress first.

1. Small feedback (under 30 minutes, no architecture change): apply it, verify
   it (tests; light and dark screenshots for anything visible), commit, set it
   `done (<sha>)`.
2. Ideas and big feedback: more than five at once go to the `product-lead`
   agent; otherwise triage them yourself: add-on, foundation or big feature; a
   "done when" line and the smallest version; into a phase section or Ideas.
   Ask the owner only for a big product call (options and a recommendation).
3. Prefer extending the architecture over changing it. Never delete or
   renumber an entry.
4. End with "Suggestions processed": per entry the decision, where it lands and
   any cost. Commit the private repository. Never copy tracker text into the
   public repository.
