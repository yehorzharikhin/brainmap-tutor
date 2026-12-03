# 0035. The public repo is the main line; old installs move on their next update

- Date: 2026-12-03
- Status: Accepted

## Context
Brain went public as a fresh repository with one clean commit (ADR 0034), so
its history does not continue the private repository it was built in. Work
had to move there without the old history ever following, and the people who
installed Brain from the private address had to arrive on the public one
without losing anything: their update refuses a history that is not a
fast-forward.

## Decision
- **One line of work:** `origin` is the public repo. The private history stays
  local (the `private-history` branch, the `old` remote) and is never pushed.
  Main is pulled before every commit: the owner edits on GitHub too.
- **A pre-push hook** (`scripts/pre-push.sh`, installed by `pre-commit
  install`): it refuses any push whose history does not start from the public
  first commit, then runs gitleaks and the privacy checks
  (`check-personal-markers.sh --push`) on the commits being pushed. CI scans
  the whole history again.
- **The owner's form link** (`feedback.json`) lives in the data folder, never
  in the code; the public build drafts a GitHub issue instead.
- **The move:** `node brain.mjs update` in a copy cloned from the old address
  points it at the public one, fetches, and sets the copy to the public main
  (no fast-forward exists), with the usual backup, check and put-back, the
  address included. The data in `private/` is in neither history and stays.
  The old repo gets one last commit carrying this code, so an old copy moves
  on its second update (the app and `node brain.mjs` both say so). The old
  repo is archived once everyone has moved.
- **CI** runs on the public repo, where minutes are free: the key set on every
  push, the full set nightly on Linux, macOS and Windows.

## Consequences
- An old install needs two updates (the first brings the code that moves).
- The move relies on the copy's own files being unchanged, as every update
  does; a copy with changes of its own is told so and left alone.
