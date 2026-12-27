#!/bin/sh
# PermissionRequest hook for Allow / Deny on the board (src/main/asks.ts): sends line 1 = chat id, the raw hook JSON and a NUL,
# then waits for the app's answer. Prints a decision only when the reply is exactly one of the two below; anything else
# (app gone, socket error, timeout, chat ended, junk) prints nothing, and the terminal's prompt decides. Always exits 0.
s="${AGENT_CONTROL_SOCKET%ac.sock}ak.sock"
if [ -n "$AGENT_CONTROL_CHAT_ID" ] && [ -n "$AGENT_CONTROL_SOCKET" ] && [ -S "$s" ]; then
  r=$( { printf '%s\n' "$AGENT_CONTROL_CHAT_ID"; cat; printf '\000'; } | /usr/bin/nc -U "$s" 2>/dev/null | /usr/bin/tail -n 1 )
  case $r in
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}' | \
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from Agent Control"}}}')
      printf '%s\n' "$r" ;;
  esac
else
  cat >/dev/null
fi
exit 0
