#!/bin/sh
# Claude Code hook: line 1 = chat id, rest = the raw hook JSON, sent to the app's Unix socket.
# Prints nothing (UserPromptSubmit stdout would enter Claude's context) and always exits 0.
if [ -n "$AGENT_CONTROL_CHAT_ID" ] && [ -S "$AGENT_CONTROL_SOCKET" ]; then
  { printf '%s\n' "$AGENT_CONTROL_CHAT_ID"; cat; } | /usr/bin/nc -U -w 1 "$AGENT_CONTROL_SOCKET" >/dev/null 2>&1
else
  cat >/dev/null
fi
exit 0
