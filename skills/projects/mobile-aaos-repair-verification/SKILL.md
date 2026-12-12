---
name: mobile-aaos-repair-verification
description: "Use for AAOS repair review. Prove real boundary behavior."
---

# AAOS repair verification

Use alongside `mobile-aaos-target-proof` and the current hub's `docs/android-automotive-monorepo.md`. Keep policy/device activation held until actual app adoption, signed APK and target facts exist.

- Reproduce review findings on the exact original commit before repair; deliberately asserted bad outcomes can pass a probe, so never label that green result correctness.
- Gather all declared target adb ports through the existing snapshot worker and serve cached observations on warm requests; live per-port queries on the request path serialize behind hung devices.
- Prove request-path behavior with the actual service listener and a hung target wire; count refreshes and retain cached timestamps so a fast fake query cannot conceal the defect.
- Prove cancellation separately with the real asynchronous adb adapter and a live fixture child; assert child exit and Resource lock cleanup, not only promise rejection.
- Project status from the live Registry, not only static seed declarations; otherwise runtime QA Resources disappear and redaction proofs become vacuous.
- Recheck inflight under each Resource lock and after artifact preparation immediately before install; an earlier device batch or download can stale the initial observation.
- Separate global package version/code from pinned-user presence; never hash a null user-scoped APK path, and require user-scoped presence and bytes after in-place installation.
- Cover missing user, matching user, mismatched bytes, persistent missing user and wrong readback bytes in both direct and delayed delivery lanes; delayed consumers need the same safety proof.
- Use explicit bounded policy/device fixtures and dynamic preservation invariants instead of freezing full production digests; unrelated app onboarding must not rewrite regression fixtures.
- Run focused tests including runtime QA leak coverage, then the full Node24/actionlint suite on the committed candidate; record SHA, exit and real log results before handoff.
- Keep source regression proof, current enabled-app conformance and live release acceptance distinct; a clean source candidate does not establish absent app adoption or target identity.
