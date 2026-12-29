#!/bin/sh
# Claude Code status line for chats the app starts (api.md §12): reports the JSON to the app's Unix socket,
# then runs the user's own status line with the same input. Prints nothing of its own.
input=$(cat; echo .)
input=${input%.}
if [ -n "$AGENT_CONTROL_CHAT_ID" ] && [ -S "$AGENT_CONTROL_SOCKET" ]; then
  # in the background with its own output: a busy or gone app must not hold up the line
  { { printf '%s\n' "$AGENT_CONTROL_CHAT_ID"
      printf '{"hook_event_name":"AgentControlStatusLine","data":%s}' "$input"
    } | /usr/bin/nc -U -w 1 "$AGENT_CONTROL_SOCKET"; } >/dev/null 2>&1 &
fi
# $1: the user's own status line command, written into the app-owned settings file
[ -n "$1" ] || exit 0
printf '%s' "$input" | /bin/sh -c "$1"
