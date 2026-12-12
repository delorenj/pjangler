---
name: mobile-advisory-license-hold
description: Use for license-held scans. Separate inventory from proof.
---

# License-held advisory preparation

- Preserve unresolved upstream-license holds in source, not runtime environment overrides; adapter preparation and verified hashes are not permission to execute, vendor or distribute upstream code.
- Produce real read-only per-policy-lane inventories with explicit source/export paths and captured-byte digests while reporting `unknown/license_hold`; a native candidate is not an executed scan or store approval.
- Keep different-pin evaluation evidence separate from the requested immutable revision; recover hashes from Git blobs without reconstructing a missing original report.
- Test original adapter fixtures independently of upstream execution; disclose that upstream hook behavior and real scanner baselines remain unverified while held.
- Probe OS-sandbox availability with a separate minimal command before adversarial tests; skipping on the adversarial probe's own failure can hide credential, network or source-write regressions.
- Treat missing runtime helpers as unknown even when a tool emits complete coverage; sanitized output and successful exit cannot compensate for an unperformed check.
- Keep exact candidate checks immutable while running; record actual command exit, fail and cancelled counts rather than wrapper notifications.
