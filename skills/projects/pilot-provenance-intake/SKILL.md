---
name: pilot-provenance-intake
description: Use when triaging provenance. Gate on exact joins.
---

# Pilot provenance intake

- Inspect live PX work and the current provider seam before filing a child; keyed creates and identity-comment markers are primitives, not proof of arbitrary mutation provenance.
- Require an exact original-command payload → native Plane activity → signed webhook join agreed with root, the provider capability owner, Bloodbank and Candystore before coding. Actor, timestamp, desired-state readback and ticket correlation alone do not establish causation. Keep manual and unknown distinct.
- Gate on provider-persisted request/step bindings resolving to complete actual native activity IDs and the same exact deltas in the signed body, not merely an opaque response handle. Recover a lost response from a stable step identity established before send; a handle learned only from that lost response cannot close the gap. Require durable original-envelope ACK/readback before writes, and native concurrency/human-fence guarantees rather than a PM lease or client-only preflight.
- Preserve unassigned tickets as normal; never interpret native executor identity as a requirement to assign or claim a task. Human-held tickets allow no automatic edits or comments.
- Accept intake under a short board-driver lease and finish triage with testable acceptance criteria. An unresolved exact-join guarantee must not be claimed as delivered; use needs-input only when a real owner decision is missing, not when a bounded capability audit/refusal delivery is already authorized. Release the lease; only Krebs dispatches implementation. Send the child key and proposed contract to the parent through the registered agent invocation command.
- Split unsupported provider guarantees from useful authorized work: inspect the deployed native/API writers before assuming conditional headers work, route server gaps to the active infrastructure owner, and keep protected automatic mutation disabled while allowing read-only observation, owner routing and authorized PM dispositions. A client refusal contract is not an atomic provider implementation.
- Store BMAD proposal artifacts in a wt worktree; scope their evidence as planning, not live implementation. Verify push and live board readback. Baseline offline tests do not prove a provenance trace; live writes are TEST scratch only.
- Validate decision data.repo before publication: record-decision.py can derive the board identifier when the binding lacks project_slug. Use the correct repo slug through canonical bb emit instead of editing registry-owned bindings. If misrouted, publish a correction referencing the old event.
- Verify canonical invocations through a Candystore agent.invocation.queued row matching command_id and target; a broker PONG alone is not durable execution evidence. Do not wait for peer completion while holding the board lease.
