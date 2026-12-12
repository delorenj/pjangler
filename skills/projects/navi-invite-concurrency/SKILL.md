---
name: navi-invite-concurrency
description: Use when changing Navi invites. Test real PG contention.
---

# Invite/removal concurrency

- Run complete PostgreSQL locking transactions on a worker thread, including roster I/O and commit; a synchronous advisory or row-lock wait on the ASGI loop can prevent the request holding that lock from resuming.
- Exercise simultaneous requests through one lifespan-managed TestClient so they share the actual ASGI loop. Delay roster writes with threading events and set fixture-only PostgreSQL lock/statement timeouts to bound a regressed test; assert completion before the lock timeout rather than accepting eventual error responses.
- Revoke old invite tokens and short-code aliases durably before clearing a removed-person marker in the separate roster store. Recheck its revision under the person lock and refuse a raced removal; a failed final invite commit must not resurrect old credentials.
- Populate Surface activity fixtures with the publisher's immutable crm_user_id. Never repair them by restoring phone-to-person attribution, which moves history when a handset is reassigned.
- Bound Vitest workers when running the entire Surface suite alongside database checks; distinguish load-related timeouts from focused reproducible failures, and report both actual outcomes.
