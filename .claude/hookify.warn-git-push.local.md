---
name: warn-git-push
enabled: true
event: bash
pattern: \bgit\s+(-C\s+\S+\s+)?push\b
action: warn
---
⚠️ **git push detected.** Pushing is outward-facing. Agents never push on their own — only push if the user explicitly asked for it in this conversation.
