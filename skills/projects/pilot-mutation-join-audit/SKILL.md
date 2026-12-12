---
name: pilot-mutation-join-audit
description: Use when auditing Plane joins. Prove commit identity.
---

# Plane command-to-write join audit

Use for Pilot/Bloodbank/Candystore interface coordination, not implementation dispatch. Load `pilot`, `bloodbank-integration`, and `hindsight`; current provider source and live reads outrank historical context.

1. Read the existing child and parent context; reuse the child instead of duplicating intake. Coordination is not permission to dispatch implementation, change another owner's ticket, or run production write probes.
2. Inspect Pilot's provider Adapter, HTTP result handling, retries, label deltas and guards. A local fresh read is not compare-and-swap, a desired-state readback is not causation, and a command-level correlation is not a per-operation identity.
3. Identify the deployed Plane image with a read-only Docker query, then copy only relevant source files into the active profile's scratch directory using `docker cp`. Read the API save path, native activity generator, webhook generator/signer and relation serializer. Record exact source anchors; do not read environment secrets or alter containers.
4. Trace whether the issue commit, immutable native activities, request/mutation identity, response and signed webhook share an exact durable witness. Separate asynchronous activity and webhook generators can have different cardinality and no common activity ID. A later entity fetch can describe a concurrent write.
5. Reject timestamp/actor proximity, post-write comments, arbitrary headers and mutable business fields as generic commit joins. A native comment ID identifies that comment only. A source fork is not the only possible provider-boundary change, so scope the negative finding to the exposed deployed contract; proposed DB/transaction instrumentation still requires an owner and proof.
6. If proposing a witness, require one stable identity per intended provider operation across attempts, payload/context conflict binding, authenticated original-command retention and delegation, native writer verification, actual transaction-bound before/after deltas, immutable activity membership, durable outbox and exact recovery lookup. All relevant label/UI/hold/background writers must participate in the locking/revision protocol. Do not use updated_at as a guarded revision without proving who changes it.
7. Preserve unknown outcomes: absent lookup is not proof an in-flight write cannot commit. Return an existing identical committed receipt without re-executing; only provider-proven idempotency permits uncertain resend. Split multi-operation partial results, noop, rejected, dry-run and projection status. Positive manual provenance is required; unproven automation remains unresolved.
8. Give the root one executable choice: authorize/name a provider owner for the missing capability, or explicitly accept weaker guarantees. Bloodbank chooses registered schemas/names, Candystore owns retained history, Pilot owns its opt-in adapter. Never invent an event or reuse a retired engine receipt.
9. Send the answer via the canonical `bloodbank.agent.invocation.start` command, with distinct retained envelope id and command_id, exact actor/source/producer and parent/child context. Validate against the installed schema; verify durable gateway acceptance separately from a transport PONG, and verify the decision event in Candystore. Do not use lifecycle-only `bb call` for agent command receipt verification.

Require an independent reasoning review for concurrency/crash claims. Keep source excerpts and illustrative placeholders distinct from live execution evidence. Never claim a proposed provider endpoint or witness already exists.
