---
name: earshot-freshness-review
description: Use when reviewing freshness. Probe settings and retries.
---
# Earshot per-channel freshness verification

- Resolve current publication authority from the live ticket before selecting a worktree; local-only candidates remain unmerged and retained after acceptance.
- Validate channel names and all age fields before bucket, credential or channel mutations. Exercise the actual Save button with the reserved `replies` name: the private-channel contract reserves it, while the general slug parser accepts it. A preferences guard alone can throw after partial settings writes.
- Resolve freshness from the queued item's channel at detection, queue restoration and every playback start/resume/focus/pause retry. Preserve the server clock, equality boundary, normal call-hold credit and private hard expiry independently of public overrides.
- Run `./gradlew --max-workers=1 testDebugUnitTest`, then `./gradlew --max-workers=1 -Pedition=beta testDebugUnitTest` sequentially with Java 21 and the installed Android SDK. SDK 36 Robolectric fixtures fail initialization under Java 17. Beta is an edition property, not a `testBetaDebugUnitTest` task.
- Preserve each edition's XML summary before running the next edition: both use `app/build/test-results/testDebugUnitTest`. Assert zero failures, errors and skips, not just a successful carrier process.
- Exercise controller restore, held-head resume and pause/focus expiry with divergent channel limits. Verify MISSED receipts and no STARTED receipt for expired items. Source-string wiring checks complement these fixtures but do not replace behavioral evidence.
- Describe the boundary honestly: a direct controller restore fixture is not a service-restart proof, and JVM/Robolectric evidence is not physical audio, real bucket or phone evidence.
- Warn successor work touching playback/service files that an accepted local-only checkpoint is not on main; closing its board dependency does not authorize merging it.
