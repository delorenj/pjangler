---
name: phonograph-patient-policy-verification
description: "Use for patient safeguards. Probe withdrawal boundaries."
---

# Phonograph patient-policy verification

Use when implementing or reviewing Phonograph patient-class embedder enforcement.

- Treat only an exact operator-owned `data_class: synthetic` as demo clearance. Missing, malformed, unstable or unreadable classification must fail closed; explicitly classify synthetic test fixtures instead of weakening the production default.
- Bind AuthStore cache identity to the descriptor that supplied the JSON bytes. Path-stat after reading can label old synthetic data with a replacement patient file's identity indefinitely. Exercise atomic replacement during reading and stale/concurrent writers through actual AuthStore entrypoints.
- Inject withdrawal after blocking mutex/queue waits and at the actual side-effect boundary. A guard before a shared key-gate or voice-leaf mutex is insufficient. Assert no model probe, caption request, new enrollment, consent-ledger row or scheduler side effect after a forbidden queued grant; do not poison other callers' shared gate.
- Stage all rejecting validation before room-registration/update commit. Probe consent preparation as well as first validation. Refused requests must not mutate settings, participants, names or tune rights. Withdrawal after commit should suppress forbidden postcommit work, not turn a completed transaction into a partial rejection.
- Guard translation application and publication after metering, including drafts, reconnect snapshots and already-created event payloads. A provider wrapper's final check occurs before Meeting applies the result and does not close that race.
- Exercise a blocked recognizer beyond the real stop deadline. Fence terminal callbacks so stop/delete cannot be followed by restored caption state; check a new viewer after stop and detached room/meeting state after delete. Fast controlled-join regressions complement, not replace, the real bounded timeout probe.
- Run checks with inherited Python paths removed when they contaminate the project venv: `env -u PYTHONPATH -u PYTHONHOME PHONOGRAPH_PYTHON=/home/delorenj/code/phonograph/.venv/bin/python3 VINYL_CHECKOUT=/home/delorenj/HeyMa/components/vinyl heavy mise run test`. Record actual tool results, failures and skips.
- Separate source proof from patient readiness. A passing suite and synthetic loopback tests cannot prove actual staging TLS/mTLS, covered MT, edge/root/temp/crash artifact absence, swap/core protection, storage encryption, backup recovery or agreement coverage. Keep those gates NOT RUN until independently observed; never enable patient traffic from a source signoff.
- Preserve concurrent main changes when integrating; compare production file content with the independently reviewed candidate, retain immutable panel releases/goldens and union doc inventories. New synthetic fixtures may need explicit classification with every original assertion preserved.
