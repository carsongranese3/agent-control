---
name: warn-orchestration-edit
enabled: true
event: file
action: warn
conditions:
  - field: file_path
    operator: regex_match
    pattern: (^|/)CLAUDE\.md$
  - field: old_text
    operator: contains
    pattern: "## Orchestration"
---
⚠️ **Editing CLAUDE.md's `## Orchestration` section.** That section comes from the team template and is never changed unless the user asked. Revert unless this edit was requested.
