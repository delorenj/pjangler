---
name: mobile-aaos-target-proof
description: "Use for AAOS onboarding. Separate source and live proof."
---

# AAOS target onboarding proof

- Generalize a requested Automotive app through policy-selected Android targets, not a per-app phone bypass; this keeps other phone consumers unchanged.
- Verify the actual APK package, version/code and certificate before enabling an app pin; an existing signed AAB proves its own certificate only and cannot satisfy mandatory APK delivery.
- Treat simulator script defaults as hints, never production target pins; verify the real adb server port, emulator id and AVD or physical serial, automotive feature and foreground user.
- Reuse schema-2 repository-root version/export hooks for monorepos; reject invented root/cwd/target manifest keys and keep version authority independent of unrelated workspaces.
- Trace delayed catch-up, dedicated QA, Quickdrop, advisory preflight, metadata and reservation release along with the direct installer; a correct immediate path does not prevent later phone installation.
- Keep a target Resource id equal to its existing broker lock name and reuse Registry seed, Reservations and FIFO; do not add a second device store or queue.
- Preserve observation timestamps per Resource/server, including null for never-observed snapshots; a fresh target query must not freshen an unobserved phone.
- Run the full Node24/actionlint check after focused fixtures; inspect exact failures and rerun proven flaky files without changing unrelated tests merely to get green.
- Keep production policy/device activation held when app adoption, signed APK or target evidence is absent; commit a durable prerequisites checkpoint rather than guessed target declarations.
- Separate source regression proof, live conformance and parent-controlled release proof in handoffs; only released tooling and verified adoption justify all-app strict dry runs.

Read the current repository's `docs/android-automotive-monorepo.md` before operating this feature. Source candidates can precede host rollout: do not enable a target-app policy while catch-up/broker consumers still run phone-only code.
