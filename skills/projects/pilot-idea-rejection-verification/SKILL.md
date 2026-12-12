---
name: pilot-idea-rejection-verification
description: Use when testing idea recovery. Isolate durable state.
---

# Verify idea-create rejection recovery

1. Bind the real Plane client/CLI to a private loopback HTTP provider with isolated config and XDG state; never test `px idea` against its default endpoint because it intentionally files on PX regardless of the current board binding.
2. Allocate a fresh mkdtemp state root for every probe invocation. Reusing a delivered durable queue makes a correct duplicate receipt look like a failed queued assertion. Preserve earlier receipts rather than deleting evidence to make a replay green.
3. Reproduce HTTP 400 on the real status-bearing request path. Assert persisted queued before return, one POST in that invocation, repeated rejection on a later explicit invocation, successful recovery in a fresh CLI flush, then no duplicate POST.
4. Probe timeout, server failure, unclassified client status and malformed success separately. Assert persisted sent and readback-only across fresh processes; prove marker adoption when the fixture applied the create but returned failure. Never infer no-create merely from a missing marker or reset legacy sent records without rejection evidence.
5. Exercise the existing bounded 429 retry setting and terminal queue recovery without modifying shared HTTP policy. Verify long-title cap plus complete original description, native identity, membership, append and read-only guards.
6. Keep scratch-only independent spec and quality probes separate from tracked regressions. Pin both reports to the exact candidate; rerun the actual probe and inspect individual exits rather than trusting a shell sequence's final exit.
7. Honor the live publication lane. A local-only checkpoint stays in its worktree and branch after acceptance; retain commit, paths and checks in an evidence record, without pushing, merging, deleting the checkpoint or running a publication gate.
