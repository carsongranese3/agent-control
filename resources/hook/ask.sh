#!/bin/sh
# PermissionRequest hook for the board's Allow / Deny and question buttons (src/main/asks.ts): sends line 1 = chat id, the raw
# hook JSON and a NUL, then waits for the app's answer. Allow and Deny are printed only when the reply is exactly one of the two
# below. A question's answer varies, so jq checks it against this hook's own copy of the request (see `answer`). Anything else
# (app gone, socket error, timeout, chat ended, junk) prints nothing, and the terminal's prompt decides. Always exits 0.

# $1 = the request, $2 = the reply. Prints the reply only if the request is the main agent's AskUserQuestion and the reply is, field
# for field, an allow whose updatedInput is that request's own questions plus one answer for each, made of that question's own labels
# (one, or for multiSelect different ones joined with ", "). So no other tool's input can be changed, and no text that Claude didn't
# write itself can get in. It prints jq's output, not the reply: one line, and exactly what was checked. No jq: nothing.
answer() {
  printf '%s\n%s\n' "$1" "$2" | /usr/bin/jq -ces '
    select(length == 2) | . as [$q, $r]
    | select($q.hook_event_name == "PermissionRequest" and $q.tool_name == "AskUserQuestion" and ($q | has("agent_id") | not))
    | $q.tool_input.questions as $qs
    | $r.hookSpecificOutput.decision.updatedInput.answers as $a
    | select($r == {hookSpecificOutput: {hookEventName: "PermissionRequest", decision: {behavior: "allow", updatedInput: {questions: $qs, answers: $a}}}})
    | select(($qs | length) > 0 and ($a | keys) == ([$qs[].question] | sort))
    | select(all($qs[]; . as $x | [$x.options[].label] as $labels | $a[$x.question]
        | if $x.multiSelect == true then split(", ") else [.] end
        | length > 0 and length == (unique | length) and all(.[]; . as $l | any($labels[]; . == $l))))
    | $r' 2>/dev/null
}

s="${AGENT_CONTROL_SOCKET%ac.sock}ak.sock"
if [ -n "$AGENT_CONTROL_CHAT_ID" ] && [ -n "$AGENT_CONTROL_SOCKET" ] && [ -S "$s" ]; then
  q=$(cat)
  r=$( { printf '%s\n' "$AGENT_CONTROL_CHAT_ID"; printf '%s' "$q"; printf '\000'; } | /usr/bin/nc -U "$s" 2>/dev/null | /usr/bin/tail -n 1 )
  case $r in
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}' | \
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from Agent Control"}}}')
      printf '%s\n' "$r" ;;
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{'*)
      a=$(answer "$q" "$r") && [ -n "$a" ] && printf '%s\n' "$a" ;;
  esac
else
  cat >/dev/null
fi
exit 0
