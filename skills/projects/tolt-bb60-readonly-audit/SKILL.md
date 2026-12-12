---
name: tolt-bb60-readonly-audit
description: Use when auditing BB60 receipts. Verify bounded proof.
---

# Read-only BB60 handoff audit

- Download only into the active profile's private scratch; never rerun the fixture or a test suite when the assignment is evidence-only. Re-running fixture helpers appends journals and invalidates immutable handback proof.
- Compare downloaded text with original-byte inventory hashes after removing only one leading publisher-added UTF-8 BOM, preserving the downloaded bytes. The artifact publisher adds that marker to non-ASCII text; report raw and normalized matches separately rather than treating a BOM-only difference as corruption.
- Reconstruct persisted five-case command objects through actual Krebs `loadBloodbank()` without a directory override and compare an in-memory TypeScript compile with canonical `dist/fleet.js`. Pure constructor calls prove adoption without tick, publishing, builds or services.
- Read accessible checkpoint Git objects with `git --no-optional-locks` and native worker call/result rows through SQLite `mode=ro` plus `PRAGMA query_only=ON`. Join exact task, fixture revision/hash, commit, unchanged check definitions, raw logs, independent reviews and final lifecycle actions.
- Keep the evidence layers separate: preparation/self-test is not actual worker proof; ordinary authority decision is not ordinary landing; synthetic review/Done is not live Plane handback; a green pinned candidate is not current-main green; mechanism acceptance is not TOLT child copy/retention acceptance.
- Resolve only the superseded shared dependency through its owning PM workflow after verification. Leave child eligibility/restoration, registry review policy, other holds, slot checks, child-specific reviews and launch acceptance with their owners; Krebs alone dispatches.
