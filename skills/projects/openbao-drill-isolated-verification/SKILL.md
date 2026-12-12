---
name: openbao-drill-isolated-verification
description: Use when testing OpenBao drills. Guard live paths.
---

# OpenBao drill isolated verification

- Treat historical exit status as phase-agnostic; inspect only filtered container metadata and redacted historical evidence. If containers/logs are gone, document the gap rather than assigning a cause.
- Never invoke the production drill or read its config, seal key, token, router configuration, snapshot, or live endpoint during synthetic verification.
- Import the actual drill function with a synthetic-source adapter. Keep generated keys, values, raft snapshot, and work files under the active Hermes `TMPDIR`; allocate random test-owned Docker names and loopback ports.
- Guard Docker command targets, mounts, image, and network flags; reject all unowned names and live paths. Guard HTTP requests to allocated test ports and deny `op` and live endpoint access.
- Use a genuine disposable OpenBao raft instance to create a KV v2 value and snapshot; wait until unsealed *and active* before writes, and retry KV-v2's brief post-mount upgrade response. Exercise actual restore, readiness and readback through the drill function.
- Inject malformed config, corrupt snapshot, post-restore readiness timeout, value mismatch, port collision with partially created container, and removal failure. Assert failure reports carry phase and teardown status, and an existing named resource and neighboring service are preserved.
- Test cleanup must remove only resources created by the test, including those deliberately left after an injected cleanup failure. Check test-name-filtered container and volume inventory afterward; never prune globally.
- Separate synthetic API restore proof from production restore assurance and actual op-router verification. Commit only bounded source, test and safe evidence paths; request independent review before publication.
