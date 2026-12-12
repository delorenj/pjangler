---
name: relay-delayed-delivery-review
description: Use when reviewing queued sends. Probe execution boundaries.
---
# Delayed relay delivery review

- Correlate watchdog evidence to the exact message key; an unrelated or unknown-key receipt must not erase an earlier missing delivery.
- Recheck current authorization when persisted work executes after restart; permission at enqueue time does not authorize a revoked alarm/channel later.
- Send again after the coalescing deadline but before the flusher runs; a fixed window must not depend on a timely scheduler wakeup.
- Replay an Idempotency-Key after suppression and cooldown expiry; preserve suppression as an outcome instead of creating a later duplicate.
- Retain a sanitized terminal failure receipt for accepted delayed work; deleting its queue row must not turn an accepted id into unexplained not-found.
- Measure decoded audio onset relative to the provider source; encoder delay and pre-echo can make container duration or an Ogg signature misleading proof of lead-in.
- Re-read the bound ticket after long delegation; a concurrent owner closure supersedes the original dispatch. Inspect bound activity/comments once, preserve remotely pushed work, and do not reopen or overwrite another owner's resolution under stale authority.
- Use `git merge-tree --write-tree main <pushed-branch>` for a non-mutating conflict preflight; stop on shared owner-touched conflicts rather than resolving another writer's files.
