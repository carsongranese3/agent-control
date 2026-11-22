---
name: block-prod-deploy
enabled: true
event: bash
pattern: (--target[\s=]+prod\b|vercel\b.*--prod\b|fly(ctl)?\s+deploy\b|terraform\s+(apply|destroy)\b|kubectl\s+(apply|delete)\b|railway\s+up\b|gh\s+workflow\s+run\b|az\s+(webapp|functionapp)\s+(deploy|up)\b|az\s+webapp\s+deployment\b)
action: block
---
🛑 **Production deploy / prod write blocked.**

Deploying or writing to production is the user's call, not an agent's (see CLAUDE.md "Surface for the user to confirm"). Prepare the command and hand it to the orchestrator for the user to run.
