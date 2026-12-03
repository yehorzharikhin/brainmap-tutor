#!/usr/bin/env bash
# S-316: before every push. Only the public repo's own history goes up (it starts from the first public commit,
# so the old private history can never follow), and nothing personal is in the commits being pushed.
# Run by pre-commit's pre-push hook (`pre-commit install` installs it), which sets PRE_COMMIT_FROM_REF / _TO_REF.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

public_root=482dd43f7a873e3513a9f4b2f8b2f64ee751569f
to="${PRE_COMMIT_TO_REF:-HEAD}"
from="${PRE_COMMIT_FROM_REF:-}"

# The old private repo (ADR 0035) gets only the bridge that moves old copies; it keeps its own history.
case "${PRE_COMMIT_REMOTE_URL:-}" in
  *github.com:yehorzharikhin/brain | *github.com:yehorzharikhin/brain.git | *github.com/yehorzharikhin/brain | *github.com/yehorzharikhin/brain.git) old_home=1 ;;
  *) old_home=0 ;;
esac

roots="$(git rev-list --max-parents=0 "$to")"
if [[ $old_home -eq 0 && "$roots" != "$public_root" ]]; then
  echo "pre-push: $to does not start from the public repo's first commit (${public_root:0:7}); the old private history never goes public. Nothing was pushed." >&2
  exit 1
fi

range="$to"
if [[ -n "$from" && ! "$from" =~ ^0+$ ]] && git cat-file -e "$from^{commit}" 2>/dev/null; then range="$from..$to"; fi
# Secrets in the commits being pushed (CI scans the whole history again).
if command -v gitleaks >/dev/null; then gitleaks git --redact --no-banner --log-opts="$range" >/dev/null 2>&1 || { echo "pre-push: gitleaks found a secret in $range (run it again with -v to see it). Nothing was pushed." >&2; exit 1; }; fi
exec scripts/check-personal-markers.sh --push "$range"
