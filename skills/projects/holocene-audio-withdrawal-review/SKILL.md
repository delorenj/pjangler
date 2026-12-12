---
name: holocene-audio-withdrawal-review
description: Use for audio withdrawal QA. Trace actual consumer cues.
version: 1.0.0
author: holocene-pm
license: MIT
metadata:
  hermes:
    tags: [holocene, audio, review]
    related_skills: [code-reviewer]
---

# Audio withdrawal acceptance

## When to Use

Use when implementing or reviewing cancellation, retraction, or cleanup of audio advertised to car or phone clients.

## Verification rules

Treat withdrawal as a protocol spanning producer, advertisements, and consumers, not as moving an rm outside a lock.

1. Read the live acceptance contract and source-delivery restrictions before edits. A PM delegates application changes and obtains independent review. Preserve source on the authorized remote branch when review blocks ordinary delivery; do not deploy rejected work.
2. Trace each actual discovery edge before designing a barrier. Earshot may enumerate playable bucket keys; Agent Pad may ingest reply listings and push/replay keys independently of status JSON. Verify current source. Uploading an unconsumed sibling status document is never consumer-visible withdrawal confirmation. Speaker offer/take/release arbitration and heard telemetry are not revocation acknowledgements unless current consumers prove otherwise.
3. Require exact-generation durable intent, authoritative absence/revocation receipts, and serialization against old publication, new attempt, delete, and acknowledgement. Test stale list/push replay and queued/downloaded items. Keep failures queued with backoff; only confirmed exact-key successes are acknowledged durably. An absent object is idempotent success; crash repeats are expected.
4. Check lock ownership at the outermost caller. Exiting an inner RLock block does not release an outer-held lock. Use blocked fake object I/O while a second thread tries to acquire the mutex. Keep production-reachable findings separate from constructed public-method misuse.
5. Test deterministic-key reuse with a later generation and a paused delete/ack. Permanent key fences can suppress legitimate later publications; removing fences without generation identity can resurrect stale audio. Distinct-key newer-round tests do not prove same-key safety.
6. Prove regression using an unchanged existing public entrypoint on the named baseline. Require the actual behavioral assertion to fail, not a missing-helper exception. Confirm the candidate passes that same regression while independently testing uncovered lock paths.
7. Run the full watcher suite with the intended interpreter. Heavy wrappers may resolve a different mise Python; distinguish interpreter capability failures (for example missing os.memfd_create) from source regressions. Record the exact interpreter and real command exit. Green synthetic status tests do not override a failing consumer contract review.
8. If an owning consumer interface is absent, file a bounded prerequisite on its own board and verify a blocks relation. Keep the implementation ticket In Progress with lifecycle:blocked, preserve the original safety criterion, and record owned paths, candidate, actual checks, review findings, dependency owner, and executable recovery commands in the remote checkpoint. Do not ask a person to waive a safety criterion or infer deployment readiness from passing tests.
