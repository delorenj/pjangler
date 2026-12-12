---
name: client-oracle-overflow-review
description: "Use for oracle overflow reviews. Test healthy groups."
---

# Client oracle overflow review

- Exercise storage pressure with an already-successful healthy client and a newly admitted healthy client, using normal OpenRouter headers; successful traffic may allocate no oracle state, so a record missing from an error cache is not an unknown client.
- Fill both account and route partitions through actual oracle observations and retry through request middleware; preserving A's cooldown is insufficient if capacity refusal suppresses healthy B.
- Deliver a capped client's late in-flight response after storage fills, advance beyond the original stored cooldowns, and retry unrelated healthy clients; a global conservative overflow horizon can reintroduce the cross-client outage while passing fail-closed checks.
- Prove both retention and isolation; reserve bounded state for admitted/in-flight identities or use per-group storage rather than resolving overflow by either forgetting failures or blocking every absent identity.
- Compare normalized compiler diagnostics against baseline by file and message, not raw log line counts, because added tests can inherit existing harness errors without creating a new runtime defect.
