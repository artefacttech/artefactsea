#!/usr/bin/env bash
# PreToolUse hook for Bash. In any Orca worktree, deny a git commit or a gh pr create/edit whose message,
# body or message file carries a Co-Authored-By trailer or a "Generated with Claude Code" line.
# Exits at once everywhere else, so the plugin changes nothing outside Orca worktrees.
set -euo pipefail
dir="${CLAUDE_PROJECT_DIR:-$PWD}"
case "$dir" in
  */orca/workspaces/*) ;;
  *) exit 0 ;;
esac
command -v jq >/dev/null 2>&1 || { echo "orca-no-attribution: jq is missing, so commit messages cannot be checked in $(basename "$dir")" >&2; exit 2; }
cmd=$(jq -r '.tool_input.command // ""')
commit='(^|[^[:alnum:]_-])git([[:space:]]+(-[Cc][[:space:]]+[^[:space:]]+|--?[^[:space:]]+))*[[:space:]]+commit([^[:alnum:]_-]|$)'
pr='(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+(create|edit)([^[:alnum:]_-]|$)'
printf '%s' "$cmd" | grep -Eq "$commit|$pr" || exit 0
attribution='co-authored-by:|generated with \[?claude code'
text="$cmd"
# Message and body files named on the command line: -F, --file, --body-file.
while read -r f; do
  [ -n "$f" ] || continue
  case "$f" in /*) p="$f" ;; *) p="$dir/$f" ;; esac
  [ -f "$p" ] && text="$text"$'\n'"$(cat "$p")"
done < <(printf '%s' "$cmd" | grep -oE -- '(-F|--file|--body-file)(=|[[:space:]]+)[^[:space:];|&]+' | sed -E 's/^(-F|--file|--body-file)(=|[[:space:]]+)//; s/^["'\'']//; s/["'\'']$//')
if printf '%s' "$text" | grep -Eiq "$attribution"; then
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"orca-sdlc: commits and pull requests carry no Co-Authored-By trailer and no Generated with Claude Code line. Remove that line and run the command again."}}\n'
fi
