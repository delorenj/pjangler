---
name: emulator-bind-attribution
description: "Use for fake ADB bind failures. Prove second-lease cause."
---

# Fake emulator bind attribution

- Capture stderr in lease-result assertions before diagnosing a bare exit 1; otherwise the failed stage and server error are lost.
- Emit one compact bind code/syscall/address line from the fake server before exiting nonzero, because the canonical emulator reader retains only a bounded log tail.
- Reproduce a second-lease collision with private scratch fixtures: first obtain successful leases, pause scratch avdmanager after port selection, then bind the selected loopback port with a test-owned server before resuming. Assert EADDRINUSE, failed-second cleanup and unchanged first-record/process lifetimes.
- Compare the same controlled mechanism against unchanged main before changing the production allocator; independent fixture lock roots can race over one fixed host port range even when suites within one run use disjoint ranges.
- Keep historical attribution honest: a reproduced mechanism on both trees is not proof of stderr that an earlier gate never recorded. Preserve the red gate and report the later exact-candidate result separately.
- Run the authorized full gate once after attribution and required integration, verify the actual exit artifact plus complete footer, and do not replace a failure with retries or introduce an alternate lock/store to make diagnostics pass.
