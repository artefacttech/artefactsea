#!/usr/bin/env bash
# PreToolUse hook for Bash. In an Orca worktree named design-*, qa-* or gate-*, deny git commit and git push:
# those workers report through worker_done and PR comments. Only agent-<KEY> and retro-<KEY> commit and push.
# Exits at once everywhere else, so the plugin changes nothing outside Orca read-only workers.
set -euo pipefail
dir="${CLAUDE_PROJECT_DIR:-$PWD}"
case "$dir" in
  */orca/workspaces/*) ;;
  *) exit 0 ;;
esac
name=$(basename "$dir")
case "$name" in
  design-*|qa-*|gate-*) ;;
  *) exit 0 ;;
esac
command -v jq >/dev/null 2>&1 || { echo "orca-readonly: jq is missing, so commit and push cannot be checked in $name" >&2; exit 2; }
cmd=$(jq -r '.tool_input.command // ""')
if printf '%s' "$cmd" | grep -Eq '(^|[^[:alnum:]_-])git([[:space:]]+(-[Cc][[:space:]]+[^[:space:]]+|--?[^[:space:]]+))*[[:space:]]+(commit|push)([^[:alnum:]_-]|$)'; then
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Worktree %s is read-only: only the coder worker (agent-<KEY>) commits and pushes. Report through worker_done and PR comments."}}\n' "$name"
fi
