# 0034. No personal data in the public repo, checked from the data itself; the release is a fresh repo

- Date: 2026-12-01
- Status: Accepted

## Context
Brain is built on its owner's own learning data, and the repository is meant
to go public. The first privacy check matched a short hand-written list
(addresses, the full name). A scan on the day this was written showed what
that let through, all of it committed by build sessions in good faith: the
owner's surname inside a recorded tutor reply in an eval fixture, the school's
address and real course codes in test fixtures that were modelled on the
owner's own course, a local path in a scratch test, and the GitHub handle in
the install instructions and the licence. Every commit also carries the
owner's handle as its author.

## Decision
- **The rule (the owner's, permanent; `CLAUDE.md`):** the public repo never
  holds the owner's data or life: email, school, courses, Canvas, locations,
  their topics and seed map, notes, chats, learning data, screenshots of
  their data, or anything from `private/`: in code, tests, fixtures, eval
  recordings, docs, commit messages and git history. Examples are invented;
  a fixture is never modelled on the owner's data.
- **The owner's name and GitHub handle are not secret** (the owner, the same
  day: Brain is published under their own account and real name, as a
  portfolio project). They stand in four places only: the README's author
  line, the `LICENSE` copyright line, the repository's own address (the clone
  commands) and the commit's author. Anywhere else (a fixture, a comment, a
  path, a commit message) they are still a hit: there they would be the
  owner's data, not the project's byline.
- **One check, six parts** (`scripts/check-personal-markers.sh`; pre-commit
  on staged content and on the commit message, `pnpm check:privacy` in
  `check:ci`, CI), each failing on any hit:
  1. no path under `private/`;
  2. the hand-written list of patterns in `private/personal-markers.txt`:
     addresses, the school, its course codes, places;
     and `private/personal-identity.txt`, the name and the handle: a line
     that holds one is a hit unless it is the licence's copyright line, the
     README's "Made by" line, or the name is inside the repository's address
     (`github.com/<account>/brain`);
  3. **the data itself:** `scripts/privacy-derive.mjs` reads every Brain
     database under `private/` (the owner's, other learners', the backups),
     the profile, the goals, the vault and the feedback, and writes
     `private/personal-derived.txt`: course and goal names, the learner's
     own topics, and every line of notes, chats, materials and requests, cut
     at quotes so that a copy inside a JSON fixture is still found. It is
     rebuilt whenever the data is newer, so nobody has to remember to add a
     new course. What the app itself wrote into the data (hidden
     instructions, the seed's own words, diagnostics) is left out; a
     coincidence goes into `private/personal-allow.txt`;
  4. **what cannot be read as text:** every binary file and every text file
     with an embedded image must be listed with its checksum in
     `scripts/privacy-media.sha256`, and gets there only by
     `--approve <path>` after someone has looked at it. A screenshot cannot
     be scanned for a name; it can be refused until it has been seen;
  5. `--publish`: one commit and no other refs; no personal email on it
     (GitHub's noreply address is fine) and no name in its message; no remote
     other than the repository's own address; and a seed map that was
     approved as not the owner's own (`--approve-seed`, run once the neutral
     seed is in and the owner has looked at it).
- **The public release is a fresh repository** with one initial commit made
  from a tree that passes `--publish`, under the owner's own account, with
  the owner's name as its author and GitHub's noreply address as its email.
  Nothing of this repository's history goes public, so the history is not
  rewritten here.

## Consequences
- Lists and data stay in `private/`; CI and other contributors run parts 1
  and 4 only.
- The seed map is still the owner's own (their topics, as a selection):
  replaced before the release (the neutral seed, Phase 9). No pattern can
  decide that, so `--publish` refuses a seed nobody has approved.
- A new picture, PDF or archive fails the commit until it is approved by
  name; that is one command, on purpose.
- A phrase from the owner's notes that is also an everyday phrase can block
  a commit; the allow-list is the way out, never `--no-verify`.
- `--history` keeps failing on this repository (the old commits); it is the
  tool for auditing, `--publish` is the gate.
