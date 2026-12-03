# 0002. Public code repo, personal data in a nested private repo

- Date: 2026-11-25
- Status: Accepted

## Context
The project is meant to be open source, but the owner's learner profile,
levels, notes, goals and session history are personal and must never reach
public history.

## Decision
- Two repos: the public code repo, and a private repo checked out at
  `private/` (gitignored by the public one).
- Code reads personal paths only through `BRAIN_PRIVATE_DIR` (default
  `./private`). The app runs from the public repo alone with demo data.
- Pre-commit hooks in the public repo: gitleaks, plus
  `scripts/check-personal-markers.sh`, which blocks staged paths under
  `private/` and any content, path, message or author email matching a marker
  list kept in the private repo. CI runs tests and a gitleaks scan.
- Going public for the first time needs a full history audit and the owner's OK.
- The live database is not committed; the daily JSON snapshot is.

## Alternatives considered
- One private repo, publish a filtered copy later: easy to leak during the copy.
- Encrypted files in one repo: keys to manage, and history still leaks names.

## Consequences
- Contributors never see personal data; the owner's data has its own history.
- Every new personal path must go through the config, or the hook catches it.
