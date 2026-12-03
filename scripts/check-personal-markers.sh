#!/usr/bin/env bash
# Keeps personal data out of the public repo (CLAUDE.md "Privacy", ADR 0034).
#
# What may never be here: the owner's data and life: email, school, courses,
# Canvas, locations, their topics and seed map, notes, chats and learning data,
# screenshots of their data, anything from private/. In code, tests, fixtures,
# recordings, docs, commit messages and history alike. The owner's name and
# GitHub handle (the project is published under them) may stand in four places
# only: the licence's copyright line, the README's author line, the
# repository's own address, the commit's author.
#
# Six checks, each fails on any hit:
#   1. Paths: nothing under private/ is staged or tracked.
#   2. Markers: no content, path, commit message or commit identity matches a
#      "personal marker": an extended regex (case ignored, one a line, '#'
#      comments) in $BRAIN_PRIVATE_DIR/personal-markers.txt (default
#      ./private), written by hand: addresses, the school, places.
#  2b. Identity: the name and handle ($BRAIN_PRIVATE_DIR/personal-identity.txt,
#      same format) outside the four places above.
#   3. The data itself: no piece of the owner's own data (courses, goals,
#      their own topics, notes, chats, profile, feedback) is here. The list,
#      $BRAIN_PRIVATE_DIR/personal-derived.txt, is rebuilt from the data by
#      scripts/privacy-derive.mjs whenever the data is newer than it.
#   4. Files that cannot be read as text (images, video, PDFs, archives,
#      databases), and text files that carry an image inside (data: URIs):
#      each must be listed with its checksum in scripts/privacy-media.sha256.
#      A file gets there only after someone has looked at it:
#      `check-personal-markers.sh --approve <path>...`.
#   5. (--publish) The repository that goes public is one commit, no other
#      refs, no personal email on it, and a seed map that was approved as not
#      the owner's own (`--approve-seed`, after the neutral seed is in).
#
# Without a private directory (CI, other contributors) checks 1 and 4 run.
#
# Usage:
#   check-personal-markers.sh               staged changes (pre-commit hook)
#   check-personal-markers.sh --message F   commit message file (commit-msg hook)
#   check-personal-markers.sh --all         every tracked file (pnpm check:privacy)
#   check-personal-markers.sh --history     every commit reachable from any ref
#   check-personal-markers.sh --push RANGE  the --history checks on the commits being pushed (pre-push hook, S-316)
#   check-personal-markers.sh --publish     --all, and check 5 (before the public release)
#   check-personal-markers.sh --approve P.. record files as looked at and free of personal data
#   check-personal-markers.sh --approve-seed record the seed map in the index as neutral (not the owner's)
set -euo pipefail

mode="staged"
message_file=""
scope=(--all)
approve=()
case "${1:-}" in
  "" | --staged) mode="staged" ;;
  --message) mode="message"; message_file="${2:?--message needs a file}" ;;
  --all) mode="all" ;;
  --history) mode="history" ;;
  --push) mode="history"; scope=("${2:?--push needs a range of commits}") ;;
  --publish) mode="publish" ;;
  --approve) mode="approve"; shift; approve=("$@") ;;
  --approve-seed) mode="approve-seed" ;;
  *) message_file="$1"; mode="message" ;; # pre-commit passes the file as $1
esac

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"
# Patterns hold letters outside ASCII (a name in its own script).
export LC_ALL=C.UTF-8
private_dir="${BRAIN_PRIVATE_DIR:-$repo_root/private}"
markers_file="${BRAIN_MARKERS_FILE:-$private_dir/personal-markers.txt}"
identity_file="$private_dir/personal-identity.txt"
derived_file="$private_dir/personal-derived.txt"
seed_file="$private_dir/seed-approved.sha256"
media_file="scripts/privacy-media.sha256"
empty_tree="4b825dc642cb6eb9a060e54bf8d69288fbee4904"

sha() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

if [[ "$mode" == "approve" ]]; then
  [[ ${#approve[@]} -gt 0 ]] || { echo "usage: check-personal-markers.sh --approve <path>..." >&2; exit 64; }
  touch "$media_file"
  for p in "${approve[@]}"; do
    [[ -f "$p" ]] || { echo "personal-markers: $p is not a file" >&2; exit 1; }
    grep -v -F "  $p" "$media_file" >"$media_file.tmp" || true
    sha "$p" >>"$media_file.tmp"
    sort -k2 "$media_file.tmp" >"$media_file"
    rm -f "$media_file.tmp"
    echo "personal-markers: $p recorded as looked at (no personal data in it)." >&2
  done
  exit 0
fi

# The seed map as it stands in the index, as one checksum.
seed_sum() { git ls-files -s -- seed | sha | cut -d' ' -f1; }
if [[ "$mode" == "approve-seed" ]]; then
  [[ -d "$private_dir" ]] || { echo "personal-markers: --approve-seed needs the private directory" >&2; exit 1; }
  seed_sum >"$seed_file"
  echo "personal-markers: the seed map in the index is recorded as neutral (not the owner's own map)." >&2
  exit 0
fi

patterns="$(mktemp)"
ident="$(mktemp)"
every="$(mktemp)"
hits="$(mktemp)"
trap 'rm -f "$patterns" "$ident" "$every" "$hits"' EXIT

# Where the owner's name and handle may stand: this repository's own address (any account's, so the handle is not
# written here), and two whole lines: the licence's copyright line and the README's author line.
# The repository's name is brain unless BRAIN_REPO_NAME says otherwise (the public one may need another, S-306).
repo_addr="(github\\.com[:/]|gh repo clone )[A-Za-z0-9-]+/${BRAIN_REPO_NAME:-brain}"
identity_line='^(LICENSE:[0-9]+:Copyright \(c\) |README\.md:[0-9]+:(Made by|Author:) )'

have_markers=0
have_identity=0
have_derived=0
if [[ -f "$markers_file" ]]; then
  grep -Ev '^[[:space:]]*(#|$)' "$markers_file" >"$patterns" || true
  [[ -s "$patterns" ]] && have_markers=1
  if [[ -f "$identity_file" ]]; then
    grep -Ev '^[[:space:]]*(#|$)' "$identity_file" >"$ident" || true
    [[ -s "$ident" ]] && have_identity=1
  fi
  # Both lists together: for what has no allowed place (a path, a commit message).
  cat "$patterns" "$ident" >"$every"
  if command -v node >/dev/null; then
    node scripts/privacy-derive.mjs --if-stale
  fi
  [[ -s "$derived_file" ]] && have_derived=1
elif [[ -d "$private_dir" ]]; then
  echo "personal-markers: $private_dir exists but $markers_file is missing." >&2
  echo "Refusing to continue without the marker list." >&2
  exit 1
else
  echo "personal-markers: no marker list found, running the path and media checks only." >&2
fi

fail=0
report() {
  printf '  %s\n' "$1" >&2
  fail=1
}

# Reports every line collected in $hits, then empties it.
report_hits() {
  local prefix="$1" line
  while IFS= read -r line; do
    [[ -n "$line" ]] && report "$prefix$line"
  done <"$hits"
  : >"$hits"
}

check_paths() { # stdin: newline-separated paths
  local p
  while IFS= read -r p; do
    [[ -z "$p" ]] && continue
    if [[ "$p" == private/* ]]; then
      report "$p: files under private/ must never be committed here"
    fi
    if [[ $have_markers -eq 1 ]] && printf '%s\n' "$p" | grep -Eiq -f "$every"; then
      report "$p: file path matches a personal marker"
    fi
  done
}

# Text in the index: both lists. Arguments: the paths (none: every tracked file).
check_index() {
  if [[ $have_markers -eq 1 ]]; then
    git grep --cached -I -n -o -E -i -f "$patterns" -- "$@" >"$hits" || true
    report_hits ""
  fi
  if [[ $have_identity -eq 1 ]]; then
    # The name and handle: the whole line, less the places they may stand in; what is left of them is a hit.
    git grep --cached -I -n -E -i -f "$ident" -- "$@" | grep -Ev "$identity_line" | sed -E "s#$repo_addr##g" |
      grep -E -i -f "$ident" | cut -c1-200 >"$hits" || true
    report_hits "the owner's name or handle outside its four places: "
  fi
  if [[ $have_derived -eq 1 ]]; then
    git grep --cached -I -n -o -F -i -f "$derived_file" -- "$@" >"$hits" || true
    report_hits "the owner's own data: "
  fi
}

# The checksum a path was looked at with, if it was.
listed() {
  [[ -f "$media_file" ]] || return 0
  awk -v p="$1" '{ h = $1; sub(/^[^ ]+  /, ""); if ($0 == p) { print h; exit } }' "$media_file"
}

# Files the lists cannot read. stdin: newline-separated paths in the index.
check_media() {
  local p want have
  while IFS= read -r p; do
    [[ -z "$p" ]] && continue
    have="$(git show ":$p" | sha | cut -d' ' -f1)"
    want="$(listed "$p")"
    if [[ -z "$want" ]]; then
      report "$p: an image, a binary file or a file with an image inside; look at it, then: scripts/check-personal-markers.sh --approve $p"
    elif [[ "$want" != "$have" ]]; then
      report "$p: changed since it was looked at; look again, then: scripts/check-personal-markers.sh --approve $p"
    fi
  done
}
# Binary files (git cannot count their lines) and text files with a data: URI of an image, a video or a PDF.
media_in() { # arguments: paths (none: every tracked file)
  {
    git diff --cached --numstat --diff-filter=ACMR "$empty_tree" -- "$@" | awk -F'\t' '$1 == "-" { print $3 }'
    git grep --cached -I -l -E 'data:(image|video|audio|application/pdf)[^;,"]*;base64,[A-Za-z0-9+/]{64}' -- "$@" || true
  } | sort -u
}

export GIT_LITERAL_PATHSPECS=1

case "$mode" in
  staged)
    staged="$(git diff --cached --name-only --diff-filter=ACMR)"
    check_paths <<<"$staged"
    if [[ -n "$staged" ]]; then
      staged_paths=()
      while IFS= read -r p; do staged_paths+=("$p"); done <<<"$staged"
      check_index "${staged_paths[@]}"
      check_media < <(media_in "${staged_paths[@]}")
    fi
    if [[ $have_markers -eq 1 ]]; then
      # The commit's author may be the owner's name and handle (GitHub's noreply address carries the handle);
      # a personal email address may not.
      for who in GIT_AUTHOR_IDENT GIT_COMMITTER_IDENT; do
        email="$(git var "$who" | sed -E 's/.*<([^>]*)>.*/\1/')"
        if printf '%s\n' "$email" | grep -Eiq -f "$patterns"; then
          report "$who email is a personal address; use the GitHub noreply email in this repo"
        fi
      done
    fi
    ;;
  message)
    if [[ $have_markers -eq 1 ]]; then
      grep -v '^#' "$message_file" | grep -n -o -E -i -f "$every" >"$hits" || true
      report_hits "commit message:"
    fi
    if [[ $have_derived -eq 1 ]]; then
      grep -v '^#' "$message_file" | grep -n -o -F -i -f "$derived_file" >"$hits" || true
      report_hits "commit message, the owner's own data:"
    fi
    ;;
  all | publish)
    check_paths < <(git ls-files)
    check_index .
    check_media < <(media_in)
    # A line of the list for a file that is gone is only noise, but it should not pile up.
    if [[ -f "$media_file" ]]; then
      while IFS= read -r line; do
        p="${line#*  }"
        [[ -n "$p" ]] && ! git ls-files --error-unmatch -- "$p" >/dev/null 2>&1 && report "$media_file lists $p, which is not tracked; remove the line"
      done <"$media_file"
    fi
    if [[ "$mode" == "publish" ]]; then
      [[ "$(git rev-list --all --count)" == "1" ]] || report "this repository has $(git rev-list --all --count) commits; what goes public is one commit in a fresh repository"
      [[ -z "$(git stash list)" ]] || report "there are stashes; a fresh repository has none"
      [[ -f "$seed_file" && "$(cat "$seed_file")" == "$(seed_sum)" ]] || report "the seed map in this tree is not approved as neutral (the owner's own map never goes public): once the neutral seed is in and the owner has looked, scripts/check-personal-markers.sh --approve-seed"
      if [[ $have_markers -eq 1 ]]; then
        # The author's name may be the owner's; the email may not be a personal one, and the message names nobody.
        git log --all --format='%ae%n%ce' | grep -n -o -E -i -f "$patterns" | sort -u >"$hits" || true
        report_hits "the commit's email: "
        git log --all --format='%B' | grep -n -o -E -i -f "$every" | sort -u >"$hits" || true
        report_hits "the commit's message: "
        git remote -v | sed -E "s#$repo_addr##g" | grep -o -E -i -f "$every" | sort -u >"$hits" || true
        report_hits "a remote's address: "
      else
        report "--publish needs the marker list (run it where private/ is)"
      fi
    fi
    ;;
  history)
    check_paths < <(git log "${scope[@]}" --name-only --format= | sort -u)
    if [[ $have_markers -eq 1 ]]; then
      # Who made the commits: the name and handle may be there, a personal email may not. One line for all of them.
      n="$(git log "${scope[@]}" --format='%ae %ce' | grep -c -E -i -f "$patterns" || true)"
      [[ "$n" != "0" ]] && report "$n commits carry a personal email address as author or committer"
      # Every commit's message and diff, against one list: the lines that hit, under the commit they are in.
      scan_history() { # arguments: grep's options for the list; $allow: the name's places are let through first
        local current="(unknown)" line
        while IFS= read -r line; do
          if [[ "$line" =~ ^__COMMIT__\ ([0-9a-f]{40})$ ]]; then
            current="${BASH_REMATCH[1]:0:10}"
          elif [[ "$line" != *"__COMMIT__ "* ]]; then
            report "commit $current: ${line:0:160}"
          fi
        done < <(git log "${scope[@]}" -p --no-color --format='__COMMIT__ %H%n%B' | { if [[ -n "${allow:-}" ]]; then grep -a -Ev '^[-+ ]?(Copyright \(c\) |Made by |Author: )' | sed -E "s#$repo_addr##g"; else cat; fi; } | grep -a -i "$@" -e '__COMMIT__ ' || true)
      }
      scan_history -E -f "$patterns"
      [[ $have_identity -eq 1 ]] && allow=1 scan_history -E -f "$ident"
      [[ $have_derived -eq 1 ]] && scan_history -F -f "$derived_file"
    fi
    # Files that cannot be read as text, anywhere in the history: each is to be looked at. (Where the lists are:
    # this history is not what goes public, so CI does not fail on a picture that was removed long ago.)
    if [[ $have_markers -eq 1 ]]; then
      git log "${scope[@]}" --numstat --format= | awk -F'\t' '$1 == "-" { print $3 }' | sort -u >"$hits" || true
      while IFS= read -r p; do
        [[ -n "$p" && -z "$(listed "$p")" ]] && report "history holds $p (binary), not on the looked-at list"
      done <"$hits"
      : >"$hits"
    fi
    ;;
esac

if [[ $fail -ne 0 ]]; then
  {
    echo
    echo "personal-markers: personal data detected ($mode check). Nothing was committed."
    echo "Remove it. A false alarm: fix the pattern in $markers_file, or add the piece to $private_dir/personal-allow.txt."
  } >&2
  exit 1
fi

if [[ $have_markers -eq 1 ]]; then
  echo "personal-markers: clean ($mode check)." >&2
else
  echo "personal-markers: clean ($mode check, paths and media only)." >&2
fi
