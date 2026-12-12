---
name: launch-proposal-refusal
description: Use when extending launch guards. Reuse refusal seam.
---

# Launch proposal refusal extensions

- Extend the existing shared Board protected-proposal seam rather than building another guard engine; unavailable provider capability cannot be repaired with GET, locks or a new transport hook.
- Represent actor, captured workspace/board/scope/ticket, complete expected state/labels/assignments and exact payload in the client fingerprint; strict grammar is not provider validation, authorization or durable operation identity.
- Keep resume with holds retained and final unhold as distinct constituents; a readback reference is unverified proposal data, never proof derived from a refused resume. Require separately named relation-change and no-open-blocker predicates for the final step.
- Require both endpoint snapshots and incident-relation revisions for relation proposals; native human/worker/triage/assignment/scope/blocker drift fixtures prove zero sending only, not provider conflict detection.
- Assert exact required/missing capability names per constituent and fence either endpoint independently; configuration and historical deployment identity never establish runtime support.
- Keep invocation effects separate from prior uncertain ordinary writes; exercise applied-then-error plus denied-comment partial failure and duplicate/recreated-Board proposals without adoption, replay or rollback.
- Preserve legacy proposal fingerprints/requirements and ordinary CLI contracts; run focused shared-plus-launch tests and full offline suites on minimum and pinned Node versions, recording external integration skips as missing evidence.
- Check skill realpaths before maintenance when cross-repo writes are prohibited; installed skills may be symlinks into a separately owned registry. Record new lessons in the active profile rather than modifying that registry without authority.
