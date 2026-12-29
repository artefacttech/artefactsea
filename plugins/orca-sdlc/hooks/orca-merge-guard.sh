#!/usr/bin/env bash
# PreToolUse hook for Bash. Workers never merge: in any Orca worktree it denies gh pr merge.
# In a repository set up with orca-sdlc (.orca-sdlc/ at its root) it denies gh pr merge --admin,
# which would bypass the branch protection a person keeps on the default branch.
# Exits at once everywhere else.
set -euo pipefail
dir="${CLAUDE_PROJECT_DIR:-$PWD}"
worker=false
case "$dir" in
  */orca/workspaces/*) worker=true ;;
esac
if [ "$worker" = false ] && [ ! -d "$dir/.orca-sdlc" ]; then exit 0; fi
command -v jq >/dev/null 2>&1 || { echo "orca-merge-guard: jq is missing, so merges cannot be checked in $(basename "$dir")" >&2; exit 2; }
cmd=$(jq -r '.tool_input.command // ""')
merge='(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+merge([^[:alnum:]_-]|$)'
printf '%s' "$cmd" | grep -Eq "$merge" || exit 0
deny() { printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$1"; }
if [ "$worker" = true ]; then
  deny "orca-sdlc: workers never merge. Report through worker_done; the coordinator or a person merges."
elif printf '%s' "$cmd" | grep -Eq -- '(^|[[:space:]])--admin([[:space:]=]|$)'; then
  deny "orca-sdlc: gh pr merge --admin bypasses the branch protection on the default branch. Only a person merges there, by their own choice."
fi
