#!/bin/sh
# Factory guard hook, FACTORY_BUILD.md B4. Scope guard, read guard, commit guard and the qa command guard.
# Exits at once outside factory ticket sessions. Exit 2 blocks the tool call.
[ -n "$FACTORY_TICKET" ] || exit 0
exec node "$(dirname "$0")/guard.mjs" "$@"
