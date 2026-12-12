---
name: deckard-m0-pipe-verification
description: Use when rerunning M0 pipe. Isolate and correlate trials.
---

# Safe M0 pipe verification

- Use the corrected standalone `spikes/m0-pipe/run-spike.sh --out <new-dir>` rig, never the historical shared-permission-cache version; shared append/restore races zellij shutdown.
- Set private HOME, XDG config/cache/data/state/runtime, TMPDIR, ZELLIJ_CONFIG_DIR and ZELLIJ_SOCKET_DIR; use unique `tmux -L` and zellij names and exact cleanup. Keep names short because zellij appends `contract_version_1` to its socket path before enforcing Linux's 108-byte limit.
- Add empty `[workspace]` tables to throwaway Cargo manifests when nested-worktree discovery otherwise escapes to the outer repository; do not modify the production workspace to accommodate a spike.
- Establish latency causality by renaming the distinct inactive target to a unique trial marker, observing its inactive event as a sequence barrier, and draining queued lines before the real switch. Match stable ID, marker, newer sequence and post-issuance receipt. Timestamp completion only after successful JSON decode and active-tab match.
- Require every requested sample and fail nonzero for zero trials, too few tabs, missing events, failed actions, timeouts or threshold breaches; stdout receipt is not parsed-event latency.
- Retain untruncated child stdout through EOF by killing/reaping the exact child and joining its reader. Preserve failed attempts and explicit command outcomes separately from authoritative final-source runs.
- Compare operator permission-cache hashes before/after without writing the shared file, and keep private grants keyed to the exact private absolute WASM path.
