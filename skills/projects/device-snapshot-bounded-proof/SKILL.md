---
name: device-snapshot-bounded-proof
description: "Use when proving snapshot bounds. Isolate blocked readers."
---

# Bounded read-only snapshot verification

- Reuse the current Registry, Claims/status, lock/queue and emulator authorities rather than introducing a parallel inventory. Declared capability or capacity is not a live observation.
- Bind independent specification and quality reviews to the exact committed candidate; passing tests alone do not satisfy a required review gate. Keep branch preservation separate from landing permission.
- Bound synchronous filesystem and subprocess reads with a disposable Node child in a new process group, not only a Promise race or worker-thread cancellation. Terminate only that newly created reader group, never discovered managed/foreign process ids.
- Exercise the production entrypoint against a FIFO inside the configured scratch directory to prove a blocking filesystem read cannot hang the caller. Also exercise the real CLI and assert self-exit with no watchdog signal; an injected async hang does not prove synchronous containment.
- Send an IPC declaration checkpoint before potentially blocking Claims reads so a later deadline can preserve readable Registry/capacity while explicitly marking availability unknown. Test both a blocked Registry and a later blocked lock read.
- Hash nonempty scratch Registry, lock owner, queued ticket, emulator records, Event Log and fake process inventory before/after a read; preserve a test-created unrelated live sentinel. Empty directories alone do not prove noninterference.
- Sanitize stale caller lease/device/ADB and Node preload exports while retaining the canonical host authority selection. Never run a supposedly hermetic child with host lock paths or private QA defaults: provide scratch HOME, explicit HUB_LOCK_DIR and injected observations.
- Inspect concurrent main changes before normal-merging them into the owned worktree. Rerun the required gate after synchronization, and report test totals for that exact base rather than an earlier green tree.
- Read Bloodbank-owned naming/schema conventions before documenting request/fact payloads. If no registered domain/entity fits, document non-routable payload candidates and owner activation gates; do not invent a publishable type or deploy a subscriber.
