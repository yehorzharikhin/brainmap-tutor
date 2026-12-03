---
description: Add an idea or a piece of feedback to the tracker's inbox
argument-hint: <text>
---

Add a new entry to the **Inbox** section of `private/TRACKER.md` (use
`$BRAIN_PRIVATE_DIR` instead of `private/` when that variable is set).

The entry: $ARGUMENTS

1. If the text above is empty, ask what to add and stop.
2. Take the highest `S-<n>` anywhere in the file and use the next number.
3. Decide yourself whether it is `feedback` (about something that exists) or
   an `idea` (something new). Never ask the user to label it.
4. Add it to Inbox (replace `_Nothing new._` if it is there) as
   `- **S-<n>** · <a title of at most eight words> · <feedback|idea> · new`
   followed by the user's text on the next line, indented (fix dictation slips
   only). Long text also goes to `private/TRACKER_DETAILS.md`.
5. Do not act on it now, unless the user calls it urgent (then right after the
   current step). The tracker's rules say when each kind is handled.
6. Confirm in one line, for example `Added S-18 (feedback): graph nodes too
   small.`, and carry on with what you were doing.

The tracker is personal: never copy its text into the public repository.
