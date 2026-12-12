---
name: public-shortener-acceptance-qa
description: "Use when QAing public shorteners. Preserve challenge gates."
---
# Public shortener acceptance QA

- Use a fresh normal Chrome in an owned hidden workspace; prove the browser command lacks headless mode, leave permissions at defaults, and stop the workspace after QA.
- Observe real managed Turnstile passively. A closed shadow tree may hide frame text from ordinary DOM inspection; use owned-workspace screenshots for human-verification prompts. Stop success flows when human verification is requested; never click, solve, replace, or replay the challenge.
- Keep live mutations to authorized harmless test links and their own reports. Without a created test link, mark clipboard, redirect, collision, report, takedown, and preserved-redirect-during-pause flows blocked rather than touching unrelated inventory.
- Resolve admin credentials into process memory; never put them in browser URLs/storage, command arguments, logs, or evidence. Filter authenticated report-list responses before any output so unrelated inventory is not disclosed.
- Put pause/resume in a try/finally and verify a successful resume response; use browser-origin JSON requests for public negative probes without forged connecting-IP headers.
- Keep invalid-token probes within the authorized cap. Record actual statuses and elapsed timing; missing 429 means rate refusal was not proven, not permission to stress or bypass approximate limiter semantics.
- Reapply viewport emulation after each new CDP connection and record innerWidth against scrollWidth on the actual page, since session-scoped overrides can disappear between helpers.
- Separate live PASS, observed FAIL, and BLOCKED gates from earlier local-only fixtures. A default clipboard read with no created link is not copy proof; exact equality to a real created short URL is required.
- Preserve sanitized JSON/screenshots under profile scratch and hash the evidence; do not change application source or deployment configuration during acceptance QA.
