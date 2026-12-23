#!/usr/bin/env bash
# CI (ci.yml → changes): prints "true" when the tests can be skipped, else "false".
# Skipped only for a pull request where
#   - everything in it is documentation, or
#   - the newest push added only documentation on top of a commit whose own `local-gate` was green.
# Anything unclear (force push, API error, very large change) → "false": run the tests.
# Env: REPO, PR, BEFORE and HEAD (the push's old and new commit; BEFORE is empty when the PR was just opened).
set -uo pipefail

# stdin: one path per line (old names of moved files too). At least one, and all of them docs.
docs_only() {
  local n=0 f
  while IFS= read -r f; do
    n=$((n + 1))
    case "$f" in docs/* | *.md) ;; *) return 1 ;; esac
  done
  [ "$n" -gt 0 ] && [ "$n" -lt 300 ] # the compare API lists 300 files at most
}
PATHS='.[] | .filename, (.previous_filename // empty)'

files=$(gh api "repos/$REPO/pulls/$PR/files?per_page=100" --paginate --jq "$PATHS" 2>/dev/null) || { echo false; exit 0; }
if docs_only <<<"$files"; then echo true; exit 0; fi

[ -n "${BEFORE:-}" ] || { echo false; exit 0; }
state=$(gh api "repos/$REPO/compare/$BEFORE...$HEAD" --jq .status 2>/dev/null) || { echo false; exit 0; }
[ "$state" = ahead ] || { echo false; exit 0; }
files=$(gh api "repos/$REPO/compare/$BEFORE...$HEAD" --jq ".files | $PATHS" 2>/dev/null) || { echo false; exit 0; }
docs_only <<<"$files" || { echo false; exit 0; }
green=$(gh api "repos/$REPO/commits/$BEFORE/check-runs?check_name=local-gate&filter=latest" \
  --jq '[.check_runs[] | select(.app.slug == "github-actions")] | length > 0 and all(.conclusion == "success")' 2>/dev/null) || { echo false; exit 0; }
[ "$green" = true ] && echo true || echo false
