---
name: warn-raw-html
enabled: true
event: file
action: warn
conditions:
  - field: file_path
    operator: regex_match
    pattern: \.(html?|[cm]?jsx?|tsx?|vue|svelte)$
  - field: content
    operator: regex_match
    pattern: \.(inner|outer)HTML\s*[+]?=|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write\(
---
⚠️ **Raw HTML insertion.** If any part of this value comes from a user or the server, it's an XSS hole. Use `textContent` / `createElement` (or the framework's normal rendering) instead. Static, hard-coded markup is fine.
