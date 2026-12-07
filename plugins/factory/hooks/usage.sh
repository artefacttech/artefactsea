#!/bin/sh
# Factory usage hook, FACTORY_BUILD.md B4. Saves token counts per agent to factory/usage.csv.
# Exits at once outside factory ticket sessions. Never blocks: usage errors only warn.
[ -n "$FACTORY_TICKET" ] || exit 0
exec node "$(dirname "$0")/usage.mjs" "$@"
